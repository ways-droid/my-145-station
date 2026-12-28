<?php
// Signature numérique, réutilisable par tout l'outil.
//
//  POST sign/{coll}/{id}   {slot, code, seen}   signe la fiche ; code = 6 chiffres de l'application d'authentification
//  GET  sign/{coll}/{id}                        vérifie les signatures d'une fiche
//
//  • Nominative : session d'une personne reliée à sa fiche Personnel (même e-mail). La clé d'API et Huginn ne signent jamais.
//  • Sous son seul contrôle : code TOTP retapé à chaque signature (usage unique, 5 essais en 15 minutes).
//  • Liée au contenu : empreinte SHA-256 de la fiche et de chaque fichier joint. « seen » = la fiche telle qu'affichée :
//    si quelqu'un l'a changée entre-temps, la signature est refusée.
//  • Registre ways_signs : lignes jamais modifiées par l'outil, chacune chaînée à la précédente.
//
// Pour rendre une autre collection signable : l'ajouter à SIGN_DOCS et écrire ses fonctions
//   check(doc, staff) → message d'erreur ou null ; apply(id, doc, staff, user) → doc final ; et la verrouiller dans perm_write.

const SIGN_DOCS = [
    'inspections' => ['slots' => ['inspector'], 'check' => 'insp_sign_error', 'apply' => 'insp_sign_apply'],
];
const SIGN_FAILS = 5;

function sign_tables() {
    if (kv_get('sign_schema') === '1') return;
    db()->exec('CREATE TABLE IF NOT EXISTS ways_signs (id VARCHAR(32) NOT NULL PRIMARY KEY, seq BIGINT NOT NULL, coll VARCHAR(64) NOT NULL, doc_id VARCHAR(191) NOT NULL, slot VARCHAR(32) NOT NULL, user_id VARCHAR(191) NOT NULL, staff_id VARCHAR(191) NOT NULL, name VARCHAR(191) NOT NULL, at VARCHAR(32) NOT NULL, content_hash CHAR(64) NOT NULL, prev_hash CHAR(64) NOT NULL, row_hash CHAR(64) NOT NULL, content LONGTEXT NOT NULL)');
    kv_set('sign_schema', '1');
}
function sign_ksort($v) {
    if (!is_array($v)) return $v;
    if (!array_is_list($v)) ksort($v, SORT_STRING);
    return array_map('sign_ksort', $v);
}
/* contenu signé : toute la fiche sauf les signatures elles-mêmes */
function sign_canon(array $d) {
    unset($d['signs'], $d['id'], $d['_rev']);
    return json_encode(sign_ksort($d), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}
function sign_file_ids(array $d) { $o = []; foreach ((array) ($d['files'] ?? []) as $f) if (is_array($f) && preg_match('/^[a-f0-9]{32}$/', (string) ($f['id'] ?? ''))) $o[] = $f['id']; return array_values(array_unique($o)); }
function sign_content(array $d) {
    $fh = []; foreach (sign_file_ids($d) as $id) { $p = upload_dir() . '/' . $id; $fh[$id] = is_file($p) ? hash_file('sha256', $p) : null; }
    ksort($fh, SORT_STRING);
    return json_encode(['doc' => sign_canon($d), 'files' => $fh], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}
function sign_row_hash($r) { return hash('sha256', implode('|', [$r['prev_hash'], $r['id'], $r['seq'], $r['coll'], $r['doc_id'], $r['slot'], $r['user_id'], $r['staff_id'], $r['name'], $r['at'], $r['content_hash']])); }

/* un fichier joint à une fiche signée ne s'efface plus */
function sign_file_locked($fid) {
    foreach (st_all_keys() as $st) if (st_with($st, function () use ($fid) {   // toutes les stations
        foreach (array_keys(SIGN_DOCS) as $c) foreach (coll_docs($c) as $d) if (!empty($d['signs']) && in_array($fid, sign_file_ids($d), true)) return true;
        return false;
    })) return true;
    return false;
}
function sign_doc($coll, $id) { $r = get_doc($coll, $id); return ($r && !$r['deleted']) ? (json_decode($r['data'], true) ?: []) : null; }

function sign_verify($coll, $id, array $d) {
    $out = [];
    foreach ((array) ($d['signs'] ?? []) as $slot => $s) {
        if (!empty($s['test'])) { $out[$slot] = ['ok' => false, 'reason' => 'Signed in the test environment: no legal value.']; continue; }
        $st = db()->prepare('SELECT * FROM ways_signs WHERE id = ? AND coll = ? AND doc_id = ? AND slot = ?'); $st->execute([(string) ($s['id'] ?? ''), $coll, $id, $slot]); $r = $st->fetch();
        $why = null;
        if (!$r) $why = 'This signature is not in the signature register.';
        elseif (!hash_equals($r['row_hash'], sign_row_hash($r)) || !hash_equals($r['content_hash'], hash('sha256', $r['content']))) $why = 'The signature register entry was altered.';
        elseif (!hash_equals($r['content_hash'], hash('sha256', sign_content($d)))) $why = 'The record or an attached file changed after it was signed.';
        elseif ((string) ($s['name'] ?? '') !== $r['name'] || (string) ($s['at'] ?? '') !== $r['at'] || (string) ($s['staffId'] ?? '') !== $r['staff_id']) $why = 'The signatory shown is not the one in the signature register.';
        $out[$slot] = $why ? ['ok' => false, 'reason' => $why] : ['ok' => true, 'name' => $r['name'], 'at' => $r['at'], 'hash' => $r['content_hash']];
    }
    return $out;
}

function sign_routes($route, $parts, $method, $who, $role) {
    if ($route !== 'sign') return;
    $coll = (string) ($parts[1] ?? ''); $id = check_id(rawurldecode((string) ($parts[2] ?? '')));
    $def = SIGN_DOCS[$coll] ?? null; if (!$def) fail(404, 'This record type cannot be signed.');
    sign_tables();
    $d = sign_doc($coll, $id);
    if ($d === null || perm_view($role, $coll, $d, $id) === null) fail(404, 'Record not found.');
    if ($method === 'GET') out(['ok' => true, 'signs' => (object) sign_verify($coll, $id, $d)]);
    if ($method !== 'POST') fail(405, 'Méthode non permise');

    if (($who['kind'] ?? '') !== 'session') fail(403, 'Only a signed-in person can sign.');
    $u = $who['user']; $b = body_json(); $slot = (string) ($b['slot'] ?? '');
    if (!in_array($slot, $def['slots'], true)) fail(400, 'Unknown signature field.');
    $sid = me_staff_id(); $sp = $sid !== '' ? sign_doc('staff', $sid) : null;
    if (!$sp || ($sp['active'] ?? true) === false) fail(403, 'Your account is not linked to an active Staff record (same e-mail): you cannot sign.');
    if (!tfa_on($u['id'])) fail(403, 'Turn on two-factor authentication in your profile first: its code is your signature.');
    /* tout est contrôlé avant de consommer le code, puis de nouveau sous verrou */
    $check = function ($d) use ($def, $slot, $sp, $b) {
        if ($d === null) fail(404, 'Record not found.');
        if (!empty($d['signs'][$slot])) fail(409, 'This record is already signed.');
        if (!is_array($b['seen'] ?? null) || sign_canon($b['seen']) !== sign_canon($d)) fail(409, 'This record was changed in the meantime. Close it, open it again and check it before signing.');
        foreach (sign_file_ids($d) as $f) if (!is_file(upload_dir() . '/' . $f)) fail(409, 'An attached file is missing on the server. Remove it and attach it again.');
        if ($e = $def['check']($d, $sp)) fail(422, $e);
    };
    $check($d);
    $fk = 'signfail:' . substr(hash('sha256', (string) $u['id']), 0, 40); $fails = sec_recent($fk, 15);
    if (count($fails) >= SIGN_FAILS) fail(429, 'Too many wrong codes. Try again in 15 minutes.');
    if (tfa_verify_user($u['id'], $b['code'] ?? '', false) !== 'totp') {
        $fails[] = sec_now(); kv_set($fk, json_encode($fails));   // 422 et non 401 : pour le navigateur, 401 = session expirée
        fail(422, 'Wrong code, or code already used. Wait for the next code in your authenticator app.');
    }
    kv_set($fk, '[]');

    $pdo = db(); $pdo->beginTransaction();
    try {
        next_rev();   // verrou : une seule signature ou écriture à la fois
        $r = get_doc($coll, $id); $d = ($r && !$r['deleted']) ? (json_decode($r['data'], true) ?: []) : null;
        $check($d);
        $d = $def['apply']($id, $d, $sp, $who['label']);
        $content = sign_content($d); $test = (bool) sbx_id();
        $row = ['id' => bin2hex(random_bytes(12)), 'seq' => 1, 'coll' => $coll, 'doc_id' => $id, 'slot' => $slot, 'user_id' => (string) $u['id'], 'staff_id' => $sid,
            'name' => (string) ($sp['name'] ?? $u['name']), 'at' => gmdate('Y-m-d\TH:i:s\Z'), 'content_hash' => hash('sha256', $content), 'prev_hash' => str_repeat('0', 64)];
        if (!$test) {
            $last = $pdo->query('SELECT seq, row_hash FROM ways_signs ORDER BY seq DESC LIMIT 1')->fetch();
            if ($last) { $row['seq'] = (int) $last['seq'] + 1; $row['prev_hash'] = $last['row_hash']; }
            $row['row_hash'] = sign_row_hash($row); $row['content'] = $content;
            $pdo->prepare('INSERT INTO ways_signs (' . implode(', ', array_keys($row)) . ') VALUES (' . implode(', ', array_fill(0, count($row), '?')) . ')')->execute(array_values($row));
        }
        $s = ['id' => $row['id'], 'staffId' => $sid, 'name' => $row['name'], 'fn' => (string) ($sp['function'] ?? ''), 'at' => $row['at'], 'hash' => $row['content_hash']];
        if ($test) $s['test'] = true;
        $d['signs'] = [$slot => $s] + (array) ($d['signs'] ?? []);
        write_doc($coll, $id, $d, $who['label']);
        $pdo->commit();
    } catch (Throwable $e) { if ($pdo->inTransaction()) $pdo->rollBack(); throw $e; }
    out(['ok' => true, 'data' => $d]);
}

/* ======================= Part Receiving Inspection =======================
   inspections/<id> = { no, status draft|accepted|quarantine|rejected, date, cls component|standard|material, pn, desc, serial, batch, qty, unit,
     cert, certNo, certDate, certOrg, certStatus, certRemarks, spec, supplier, amosRef, dn, reg, expires, location, checks { clé: { r: ok|nok|na, note } },
     decision accept|quarantine|reject, reason, notes, files [], moveId, prevId, by, byUid, at, signs { inspector } }
   Classe tool = outil de la station qui revient d'étalonnage (145.A.40(b)) : toolId, pn = n° d'outil, supplier = laboratoire, calDate, calDue,
   calResult conforme|ajuste|non_conforme. Signée, elle met à jour la fiche de l'outil (en service, ou hors service si quarantaine / rejet).
   Base : 145.A.42 (a) classement, (b)(i) acceptation (contrôle physique + documents), (c) ségrégation. Mêmes clés que js/inspection.js. */
const INSP_CHECKS = [
    'component' => ['pack', 'type', 'caps', 'ident', 'qty', 'shelf', 'cert', 'remarks', 'adllp', 'elig', 'supplier', 'sup', 'tag'],
    'standard'  => ['pack', 'type', 'ident', 'qty', 'shelf', 'coc', 'source', 'elig', 'supplier', 'sup', 'tag'],
    'material'  => ['pack', 'type', 'ident', 'qty', 'shelf', 'store', 'coc', 'source', 'elig', 'supplier', 'sup', 'tag'],
    'tool'      => ['pack', 'acc', 'tident', 'calcert', 'calstd', 'calres', 'found', 'label', 'func', 'ttag'],
];
const INSP_NA = ['type', 'caps', 'shelf', 'adllp', 'store', 'acc', 'found', 'func'];          // points qui peuvent être « sans objet »
const INSP_DECISION = ['accept' => 'accepted', 'quarantine' => 'quarantine', 'reject' => 'rejected'];

/* n° donné par le serveur : <préfixe>-<année>-<suite> (autre station que la principale : <préfixe>-<CODE>-<année>-<suite>), jamais réutilisé (inspections RI, lots de stock ST) */
function doc_number($pre, $coll) {
    if (st_cur() !== '') $pre .= '-' . st_cur();
    if (sbx_id()) return "$pre-TEST-" . strtoupper(bin2hex(random_bytes(2)));
    $y = gmdate('Y'); $k = strtolower($pre) . "_$y"; $pdo = db();
    $up = $pdo->prepare('UPDATE ways_meta SET v = v + 1 WHERE k = ?'); $up->execute([$k]);
    if ($up->rowCount() === 0) {   // première de l'année (ou sauvegarde restaurée) : on repart du plus grand n° existant
        $max = 0; foreach (coll_docs($coll) as $d) if (preg_match("/^$pre-$y-(\d+)$/", (string) ($d['no'] ?? ''), $m)) $max = max($max, (int) $m[1]);
        $pdo->prepare('INSERT INTO ways_meta (k, v) VALUES (?, ?)')->execute([$k, $max + 1]);
    }
    $st = $pdo->prepare('SELECT v FROM ways_meta WHERE k = ?'); $st->execute([$k]);
    return sprintf('%s-%s-%04d', $pre, $y, (int) $st->fetchColumn());
}
/* appelé par perm_write, pour tous les rôles */
function insp_write($role, $op, $old, $new) {
    if (!empty(($old ?? [])['signs'])) deny('This inspection is signed: it is locked. Start a follow-up inspection instead.');
    if ($op === 'delete') {
        if (!is_office($role) && (string) (($old ?? [])['byUid'] ?? '') !== (string) ($GLOBALS['ME_UID'] ?? '')) deny('Only its author or the office can delete a draft inspection.');
        return $new;
    }
    if (!empty($GLOBALS['AI_WRITE'])) foreach (['checks', 'decision', 'reason'] as $k)
        if (json_encode($new[$k] ?? null) !== json_encode(($old ?? [])[$k] ?? null)) deny('Huginn prepares the form only: a person answers the checks and takes the decision.');
    unset($new['signs']);
    $new['status'] = 'draft';
    if ($old === null) { $new['no'] = doc_number('RI', 'inspections'); $new['by'] = (string) ($GLOBALS['ME_NAME'] ?? ''); $new['byUid'] = (string) ($GLOBALS['ME_UID'] ?? ''); $new['at'] = gmdate('c'); }
    else foreach (['no', 'by', 'byUid', 'at'] as $k) { if (isset($old[$k])) $new[$k] = $old[$k]; else unset($new[$k]); }
    return $new;
}
/* la fiche peut-elle être signée par cette personne ? (message d'erreur, ou null) */
function insp_sign_error(array $d, array $sp) {
    if (empty($sp['recvAuth'])) return 'You are not authorised for receiving inspection. The Station Lead office ticks this on your Staff record.';
    $t = fn($k) => trim((string) ($d[$k] ?? ''));
    $keys = INSP_CHECKS[$t('cls')] ?? null; if (!$keys) return 'Choose the class of the part.';
    $tool = $t('cls') === 'tool';
    if ($tool) {
        $x = $t('toolId') !== '' ? sign_doc('tools', $t('toolId')) : null; if (!$x) return 'Choose the tool from the tooling register.';
        if (!empty($x['out'])) return 'This tool is signed out: return it to the tool store first.';
        if (in_array($x['status'] ?? '', ['lost', 'retired'], true)) return 'This tool is marked lost or retired in the tooling register.';
        if ((string) ($x['toolNo'] ?? '') !== $t('pn')) return 'The tool number does not match the tooling register. Choose the tool again.';
    }
    foreach (['pn' => 'part number', 'desc' => 'description', 'supplier' => $tool ? 'laboratory' : 'supplier', 'date' => 'inspection date'] as $k => $l) if ($t($k) === '') return "Fill in the $l.";
    if ((float) ($d['qty'] ?? 0) <= 0) return 'Fill in the quantity.';
    if (!$tool && $t('serial') === '' && $t('batch') === '') return 'Fill in the serial number or the batch number.';
    $dec = $t('decision'); if (!isset(INSP_DECISION[$dec])) return 'Choose the decision: accepted, quarantine or rejected.';
    $nok = 0;
    foreach ($keys as $k) {
        $c = (array) ($d['checks'][$k] ?? []); $r = (string) ($c['r'] ?? '');
        if (!in_array($r, ['ok', 'nok', 'na'], true) || ($r === 'na' && !in_array($k, INSP_NA, true))) return 'Answer every check before signing.';
        if ($r === 'nok') { $nok++; if (trim((string) ($c['note'] ?? '')) === '') return 'Describe the discrepancy on every check marked Not OK.'; }
    }
    if ($dec !== 'accept') return $t('reason') === '' ? 'Give the reason for the quarantine or the rejection.' : null;
    if ($nok) return 'A part with a check marked Not OK cannot be accepted: use quarantine or rejected.';
    if ($tool) {
        if (!in_array($t('calResult'), ['conforme', 'ajuste'], true)) return 'Only a tool found conforming, or adjusted and conforming, can be accepted.';
        if ($t('certNo') === '' || $t('calDate') === '' || $t('calDue') === '') return 'Fill in the certificate number, the calibration date and the next due date.';
        $now = (new DateTime('now', station_tz()))->format('Y-m-d');
        if ($t('calDate') > $now) return 'The calibration date is in the future.';
        if ($t('calDue') <= $now || $t('calDue') <= $t('calDate')) return 'The next calibration due date must be in the future.';
        return sign_file_ids($d) ? null : 'Attach the calibration certificate (photo or PDF) before accepting the tool.';
    }
    if ($t('cls') === 'component' && in_array($t('cert'), ['', 'CoC'], true)) return 'A component needs an EASA Form 1 or equivalent release certificate to be accepted (145.A.42(a)).';
    if ($t('cert') === '' || $t('certNo') === '') return 'Fill in the certificate type and number.';
    if (($d['checks']['shelf']['r'] ?? '') === 'ok' && $t('expires') === '') return 'Fill in the expiry date, or mark the shelf life check N/A.';
    if ($t('expires') !== '' && $t('expires') < (new DateTime('now', station_tz()))->format('Y-m-d')) return 'The shelf life has expired: this part cannot be accepted.';
    if (!sign_file_ids($d)) return 'Attach the certificate (photo or PDF) before accepting the part.';
    return null;
}
/* signature : la décision devient le statut ; le transfert de pièce lié est noté reçu */
function insp_sign_apply($id, array $d, array $sp, $user) {
    $d['status'] = INSP_DECISION[$d['decision']];
    if ($d['cls'] === 'tool') { insp_tool_back($d, $sp, $user); return $d; }
    $mid = (string) ($d['moveId'] ?? '');
    if ($mid !== '' && ($m = sign_doc('partMoves', $mid))) {
        if (!in_array($m['status'] ?? '', ['received', 'cancel'], true)) { $m['status'] = 'received'; $m['receivedAt'] = (string) $d['date']; $m['receivedBy'] = (string) ($sp['name'] ?? ''); }
        $m['certOk'] = $d['status'] === 'accepted';
        write_doc('partMoves', $mid, $m, $user);
    }
    return $d;
}
/* outil revenu d'étalonnage : certificat, échéance et statut repris sur sa fiche ; sans acceptation, il reste hors service */
function insp_tool_back(array $d, array $sp, $user) {
    $t = sign_doc('tools', (string) $d['toolId']); $ok = $d['status'] === 'accepted'; $no = trim((string) ($d['certNo'] ?? ''));
    $date = (string) (($d['calDate'] ?? '') ?: $d['date']);
    if ($no !== '') {
        $certs = array_values(array_filter((array) ($t['certs'] ?? []), fn($c) => (string) ($c['number'] ?? '') !== $no));   // nouvelle inspection du même certificat : remplacé
        $certs[] = ['number' => $no, 'date' => $date, 'validUntil' => $ok ? (string) $d['calDue'] : $date, 'result' => (string) ($d['calResult'] ?? ''), 'file' => sign_file_ids($d)[0] ?? '', 'lab' => (string) $d['supplier'], 'note' => (string) $d['no']];
        $t['certs'] = $certs;
    }
    if ($ok) { $t['lastCalDate'] = $date; $t['nextDue'] = (string) $d['calDue']; }
    $t['status'] = $ok ? 'service' : 'us'; unset($t['job']);
    foreach ((array) ($t['shipments'] ?? []) as $i => $x) if (($x['dir'] ?? '') === 'vers_labo' && empty($x['delivered'])) $t['shipments'][$i]['delivered'] = (string) (($x['date'] ?? '') ?: $date);
    $t['history'] = array_slice(array_merge((array) ($t['history'] ?? []), [['at' => gmdate('c'), 'type' => $ok ? 'cal' : 'us', 'text' => implode(' · ', array_filter([(string) $d['no'], $no, $ok ? '' : (string) $d['reason']])), 'by' => (string) ($sp['name'] ?? '')]]), -300);
    write_doc('tools', (string) $d['toolId'], $t, $user);
}
