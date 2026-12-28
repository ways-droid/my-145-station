<?php
// Stock de pièces de la station : emplacements, lots, mouvements.
//
//  POST stock/locs       {items [{store, rack, shelf, bin}], kind, name}        crée des emplacements (en lot)
//  POST stock/loc        {id, name, notes, kind, active}                        modifie un emplacement
//  POST stock/part       {pn, desc, min, unit, notes}                           stock minimum d'un P/N
//  POST stock/receive    {inspId, locId, qty}                                   entrée depuis une inspection de réception signée
//  POST stock/direct     {inspId, qty, reg, reason}                             pièce inspectée montée directement, sans passer par le stock
//  POST stock/opening    {pn, desc, serial, batch, qty, unit, expires, cert, certNo, supplier, amosRef, owner, notes, files, locId}
//                                                                               pièce déjà en magasin avant l'outil
//  POST stock/move       {lotId, locId, qty, reason}                            change d'emplacement ; vers / depuis la quarantaine = blocage / libération
//  POST stock/issue      {lotId, qty, kind aircraft|station|supplier|shop|scrap, reg, ref, to, reason}
//  POST stock/return     {txId, locId, qty, intact, reason}                     retour d'une pièce sortie
//  POST stock/count      {locId, reason, lines [{lotId, seen, qty}]}            comptage d'un emplacement
//  Chaque appel porte « op », choisi par le navigateur : le même op envoyé deux fois ne s'enregistre qu'une fois.
//
//  stockLocs/<id>  = { code, store, rack, shelf, bin, kind serviceable|quarantine|unserviceable, name, notes, active }
//  stock/<id>      = un lot à un emplacement : { no ST-<année>-<suite>, pn, desc, cls, serial, batch, qty, unit, locId, cond S|Q|U, expires, cert…,
//                    inspId, inspNo (ou opening: true), heldAt, holdReason, countedAt }. Un lot partagé garde son n° dans chaque emplacement.
//  stockTx/<id>    = journal des mouvements { at, type, no, lotId, pn, qty, delta, from, to, … }, jamais modifié (sauf back = quantité déjà rendue)
//  stockParts/<id> = { pn, desc, min, unit, notes }
//
//  L'état d'un lot suit l'emplacement : serviceable = S, quarantine = Q, unserviceable = U. Quantités et emplacements ne changent que par ces
//  appels (stock_write refuse toute écriture directe) : la somme des « delta » d'un lot est toujours égale à son stock.

const STOCK_COND = ['serviceable' => 'S', 'quarantine' => 'Q', 'unserviceable' => 'U'];
const STOCK_ISSUE = ['aircraft', 'station', 'supplier', 'shop', 'scrap'];
const STOCK_KEEPERS = ['lead', 'foreman', 'storekeeper'];      // fonctions qui gèrent le magasin, avec le bureau (comme js/stock.js)
const STOCK_EDIT = ['notes', 'amosRef', 'owner'];              // champs descriptifs d'un lot, modifiables directement

function stock_keeper($role) { return is_office($role) || in_array((string) ((me_staff() ?? [])['function'] ?? ''), STOCK_KEEPERS, true); }
/* appelé par perm_write, pour tous les rôles ; la clé d'API (sauvegardes) passe */
function stock_write($role, $coll, $op, $old, $new) {
    if (($GLOBALS['ME_UID'] ?? '') === '*') return $new;
    if ($coll === 'stock' && $op !== 'delete' && is_array($old) && stock_keeper($role)) {
        $a = array_diff_key($old, array_flip(STOCK_EDIT)); $b = array_diff_key((array) $new, array_flip(STOCK_EDIT));
        if (sign_ksort($a) == sign_ksort($b)) return $new;
    }
    deny('Stock changes only through a stock movement (Parts Stock page).');
}
function stock_today() { return (new DateTime('now', station_tz()))->format('Y-m-d'); }
function stock_qty($v) { return is_numeric($v) && abs((float) $v) < 1e9 ? round((float) $v, 3) : 0.0; }
function stock_expired(array $l) { $e = (string) ($l['expires'] ?? ''); return $e !== '' && $e < stock_today(); }

/* une pièce peut avoir plusieurs inspections (quarantaine, puis suivi) : toutes celles de la même pièce, et la dernière signée */
function stock_chain($inspId) {
    $all = coll_docs('inspections'); $root = (string) $inspId; $n = 0;
    while (!empty($all[$root]['prevId']) && isset($all[(string) $all[$root]['prevId']]) && $n++ < 50) $root = (string) $all[$root]['prevId'];
    $ids = [$root]; for ($i = 0; $i < count($ids); $i++) foreach ($all as $id => $d) if ((string) ($d['prevId'] ?? '') === $ids[$i] && !in_array((string) $id, $ids, true)) $ids[] = (string) $id;
    $last = null; foreach ($ids as $id) if (!empty($all[$id]['signs']['inspector']['at']) && (!$last || $all[$id]['signs']['inspector']['at'] >= $last['signs']['inspector']['at'])) $last = ['id' => $id] + $all[$id];
    return [$ids, $last];
}
/* quantité de ces inspections déjà entrée en stock ou montée directement */
function stock_taken(array $ids) { $q = 0.0; foreach (coll_docs('stockTx') as $t) if (in_array($t['type'] ?? '', ['receive', 'direct'], true) && in_array((string) ($t['inspId'] ?? ''), $ids, true)) $q += (float) $t['qty']; return round($q, 3); }
function stock_from_insp(array $d) {
    $o = ['inspId' => $d['id'], 'inspNo' => (string) ($d['no'] ?? '')];
    foreach (['pn', 'desc', 'cls', 'serial', 'batch', 'unit', 'expires', 'cert', 'certNo', 'certDate', 'certOrg', 'certStatus', 'supplier', 'amosRef'] as $k) $o[$k] = (string) ($d[$k] ?? '');
    $o['files'] = array_values((array) ($d['files'] ?? []));
    return $o;
}

/* refus : réponse HTTP pour l'écran, exception (message rendu à Huginn) quand c'est lui qui agit */
function stock_no($code, $msg) { if (!empty($GLOBALS['PERM_THROW'])) throw new RuntimeException($msg); fail($code, $msg); }

function stock_routes($route, $parts, $method, $who, $role) {
    if ($route !== 'stock') return;
    if ($method !== 'POST') fail(405, 'Méthode non permise');
    out(['ok' => true] + stock_run($who, $role, (string) ($parts[1] ?? ''), body_json()));
}
/* un mouvement de stock, demandé par l'écran ou par Huginn (api/assistant.php) */
function stock_run($who, $role, $act, array $b) {
    if (($who['kind'] ?? '') !== 'session') stock_no(403, 'Only a signed-in person can move stock.');
    $user = !empty($GLOBALS['AI_WRITE']) ? ai_by($who) : $who['label'];
    $keeper = stock_keeper($role); $sp = me_staff(); $active = $sp && ($sp['active'] ?? true) !== false;
    if (!$keeper && !($active && in_array($act, ['issue', 'return'], true))) stock_no(403, 'Only the Store Keeper, Shift Foreman, Station Lead or the office can do this.');
    $op = (string) ($b['op'] ?? ''); if (!preg_match('/^[A-Za-z0-9_-]{8,60}$/', $op)) stock_no(400, 'Missing operation number. Reload the page.');
    $s = fn($k, $n = 200) => mb_substr(trim((string) (is_scalar($b[$k] ?? '') ? ($b[$k] ?? '') : '')), 0, $n);

    $pdo = db(); $pdo->beginTransaction();
    try {
        next_rev();   // verrou : un seul mouvement à la fois
        if (sign_doc('stockTx', "$op-0")) { $pdo->commit(); return ['repeat' => true]; }
        $n = 0; $label = 'Stock updated';
        $tx = function (array $t) use ($op, &$n, &$label, $user, $who, $sp) {
            if (!empty($GLOBALS['AI_WRITE'])) $t['ai'] = true;
            $label = trim("Stock {$t['type']}: " . (0 + $t['qty']) . " {$t['unit']} {$t['pn']} " . implode(' → ', array_filter([(string) ($t['from'] ?? ''), (string) (($t['to'] ?? '') ?: ($t['reg'] ?? '') ?: ($t['dest'] ?? ''))])));
            write_doc('stockTx', "$op-$n", $t + ['at' => gmdate('Y-m-d\TH:i:s\Z'), 'by' => (string) ($sp['name'] ?? $who['user']['name'] ?? ''), 'byUid' => (string) $who['user']['id']], $user);
            return "$op-" . $n++;
        };
        $loc = function ($id) { $l = (string) $id !== '' ? sign_doc('stockLocs', (string) $id) : null; if (!$l || ($l['active'] ?? true) === false) stock_no(422, 'Choose a storage location.'); return ['id' => (string) $id] + $l; };
        $lot = function ($id) { $l = (string) $id !== '' ? sign_doc('stock', (string) $id) : null; if (!$l) stock_no(404, 'This stock line no longer exists.'); return ['id' => (string) $id] + $l; };
        $need = function ($q, $max = null, $unit = '') { if ($q <= 0) stock_no(422, 'Fill in the quantity.'); if ($max !== null && $q > $max + 0.0005) stock_no(422, 'Only ' . (0 + $max) . ' ' . ($unit ?: 'EA') . ' available.'); };
        /* ce qui identifie un lot dans le journal */
        $tag = fn($l) => ['no' => $l['no'], 'lotId' => $l['id'], 'pn' => $l['pn'], 'desc' => $l['desc'] ?? '', 'serial' => $l['serial'] ?? '', 'batch' => $l['batch'] ?? '', 'unit' => $l['unit'] ?? 'EA'];
        $put = function ($l) use ($user) { $id = $l['id']; unset($l['id']); write_doc('stock', $id, $l, $user); };
        /* ajoute une quantité d'un lot à un emplacement (même n° de lot au même endroit : une seule ligne) */
        $add = function (array $base, array $to, $q, array $set = []) use ($put, $op, &$n) {
            $id = null; $have = 0.0;
            foreach (coll_docs('stock') as $i => $x) if (($x['no'] ?? '') === $base['no'] && ($x['locId'] ?? '') === $to['id']) { $id = (string) $i; $have = (float) $x['qty']; $base += ['notes' => $x['notes'] ?? '']; break; }
            $l = ['id' => $id ?? "l-$op-$n", 'qty' => round($have + $q, 3), 'locId' => $to['id'], 'cond' => STOCK_COND[$to['kind']]] + $set + $base;
            if ($l['cond'] === 'S') unset($l['heldAt'], $l['holdReason']); elseif (empty($l['heldAt'])) $l['heldAt'] = gmdate('Y-m-d\TH:i:s\Z');
            $put($l); return $l;
        };
        $latest = fn($l) => !empty($l['inspId']) ? stock_chain($l['inspId'])[1] : null;
        $same = function ($pn, $sn) { if ($sn !== '') foreach (coll_docs('stock') as $x) if ((float) $x['qty'] > 0 && strcasecmp((string) $x['pn'], $pn) === 0 && strcasecmp((string) ($x['serial'] ?? ''), $sn) === 0) stock_no(409, "This P/N and S/N are already in stock ({$x['no']})."); };
        $res = [];

        if ($act === 'locs') {
            $kind = $s('kind'); if (!isset(STOCK_COND[$kind])) stock_no(422, 'Choose the type of location.');
            $items = array_values(array_filter((array) ($b['items'] ?? []), 'is_array')); if (!$items || count($items) > 300) stock_no(422, 'Create 1 to 300 locations at a time.');
            $have = array_map(fn($l) => (string) ($l['code'] ?? ''), coll_docs('stockLocs')); $done = $skip = 0;
            foreach ($items as $i => $x) {
                $p = []; foreach (['store', 'rack', 'shelf', 'bin'] as $k) { $p[$k] = strtoupper(trim((string) (is_scalar($x[$k] ?? '') ? ($x[$k] ?? '') : ''))); if (!preg_match('/^[A-Z0-9_.]{0,16}$/', $p[$k])) stock_no(422, 'Use only letters and digits in store, rack, shelf and bin (16 characters at most).'); }
                if ($p['store'] === '') stock_no(422, 'Fill in the store.');
                $code = implode('-', array_filter(array_values($p), fn($v) => $v !== ''));
                if (in_array($code, $have, true)) { $skip++; continue; }
                if (sign_doc('stockLocs', "loc-$op-$i")) stock_no(409, 'This request was already used.');   // jamais écraser un emplacement
                write_doc('stockLocs', "loc-$op-$i", ['code' => $code] + $p + ['kind' => $kind, 'name' => $s('name', 80), 'notes' => '', 'active' => true], $user); $have[] = $code; $done++;
            }
            $res = ['created' => $done, 'existing' => $skip];
        } elseif ($act === 'loc') {
            $l = $s('id') !== '' ? sign_doc('stockLocs', $s('id')) : null; if (!$l) stock_no(404, 'Location not found.');
            $kind = $s('kind'); if (!isset(STOCK_COND[$kind])) stock_no(422, 'Choose the type of location.'); $on = !empty($b['active']);
            if ($kind !== $l['kind'] || !$on) foreach (coll_docs('stock') as $x) if (($x['locId'] ?? '') === $s('id') && (float) $x['qty'] > 0) stock_no(409, 'This location still holds parts: move them first.');
            write_doc('stockLocs', $s('id'), ['kind' => $kind, 'name' => $s('name', 80), 'notes' => $s('notes', 1000), 'active' => $on] + $l, $user);
        } elseif ($act === 'part') {
            $pn = mb_strtoupper($s('pn', 80)); if ($pn === '') stock_no(422, 'Fill in the part number.');
            $id = 'pn-' . md5($pn);
            write_doc('stockParts', $id, ['pn' => $pn, 'desc' => $s('desc'), 'min' => max(0, stock_qty($b['min'] ?? 0)), 'unit' => $s('unit', 12), 'notes' => $s('notes', 1000)] + (sign_doc('stockParts', $id) ?? []), $user);
        } elseif ($act === 'receive' || $act === 'direct') {
            $iid = $s('inspId'); $d = $iid !== '' ? sign_doc('inspections', $iid) : null; if (!$d || empty($d['signs']['inspector'])) stock_no(422, 'Only a part with a signed receiving inspection can go to stock.');
            if (($d['cls'] ?? '') === 'tool') stock_no(422, 'Tools stay in the tooling register.');
            [$ids, $last] = stock_chain($iid); if ($last['id'] !== $iid) stock_no(409, "A later inspection was signed for this part: use {$last['no']}.");
            if ($d['status'] === 'rejected') stock_no(422, 'A rejected part does not enter stock.');
            $q = stock_qty($b['qty'] ?? 0); $need($q, round((float) $d['qty'] - stock_taken($ids), 3), (string) ($d['unit'] ?? ''));
            $base = stock_from_insp(['id' => $iid] + $d);
            if ($d['status'] === 'accepted' && stock_expired($base)) { if ($act === 'direct' || $loc($s('locId'))['kind'] === 'serviceable') stock_no(422, 'The shelf life has expired: put this part in quarantine.'); }
            if ($act === 'direct') {
                if ($d['status'] !== 'accepted') stock_no(422, 'This part is in quarantine: it cannot be used.');
                $reg = mb_strtoupper($s('reg', 12)); if ($reg === '') stock_no(422, 'Fill in the aircraft.');
                $tx(['type' => 'direct', 'no' => '', 'lotId' => '', 'qty' => $q, 'delta' => 0, 'reg' => $reg, 'reason' => $s('reason', 500)] + array_diff_key($base, ['files' => 1]));
            } else {
                $to = $loc($s('locId'));
                if ($d['status'] === 'quarantine' && $to['kind'] !== 'quarantine') stock_no(422, 'This part was put in quarantine by its inspection: choose a quarantine location.');
                $same((string) $base['pn'], (string) $base['serial']);
                $no = ''; foreach (coll_docs('stock') as $x) if (($x['inspId'] ?? '') === $iid) { $no = (string) $x['no']; break; }   // réception rangée à plusieurs endroits : même n° de lot
                $l = $add($base + ['no' => $no ?: doc_number('ST', 'stock'), 'at' => gmdate('Y-m-d\TH:i:s\Z'), 'holdReason' => $to['kind'] === 'serviceable' ? '' : (string) ($d['reason'] ?? '')], $to, $q);
                $tx(['type' => 'receive', 'qty' => $q, 'delta' => $q, 'to' => $to['code'], 'inspId' => $iid, 'inspNo' => (string) $d['no']] + $tag($l)); $res = ['lotId' => $l['id'], 'no' => $l['no']];
            }
        } elseif ($act === 'opening') {
            $to = $loc($s('locId')); $q = stock_qty($b['qty'] ?? 0); $need($q);
            $l = ['opening' => true]; foreach (['pn', 'desc', 'serial', 'batch', 'unit', 'cert', 'certNo', 'supplier', 'amosRef', 'owner', 'expires', 'notes'] as $k) $l[$k] = $s($k, $k === 'notes' ? 1000 : 200);
            foreach (['pn', 'serial', 'batch'] as $k) $l[$k] = mb_strtoupper($l[$k]); $l['unit'] = $l['unit'] ?: 'EA';
            if ($l['pn'] === '' || $l['desc'] === '') stock_no(422, 'Fill in the part number and the description.');
            if ($l['serial'] === '' && $l['batch'] === '') stock_no(422, 'Fill in the serial number or the batch number.');
            if ($l['serial'] !== '' && $q != 1) stock_no(422, 'A part with a serial number has a quantity of 1.');
            if ($l['expires'] !== '' && !preg_match('/^\d{4}-\d{2}-\d{2}$/', $l['expires'])) stock_no(422, 'The expiry date is not valid.');
            if ($to['kind'] === 'serviceable') {
                if ($l['cert'] === '' || $l['certNo'] === '') stock_no(422, 'Without its certificate, a part goes to quarantine: fill in the certificate, or choose a quarantine location.');
                if (stock_expired($l)) stock_no(422, 'The shelf life has expired: put this part in quarantine.');
            }
            $same($l['pn'], $l['serial']);
            $l['files'] = array_values(array_filter((array) ($b['files'] ?? []), fn($f) => is_array($f) && preg_match('/^[a-f0-9]{32}$/', (string) ($f['id'] ?? ''))));
            $l = $add($l + ['no' => doc_number('ST', 'stock'), 'at' => gmdate('Y-m-d\TH:i:s\Z'), 'holdReason' => $to['kind'] === 'serviceable' ? '' : 'Opening stock'], $to, $q);
            $tx(['type' => 'opening', 'qty' => $q, 'delta' => $q, 'to' => $to['code']] + $tag($l)); $res = ['lotId' => $l['id'], 'no' => $l['no']];
        } elseif ($act === 'move') {
            $l = $lot($s('lotId')); $to = $loc($s('locId')); $q = stock_qty($b['qty'] ?? 0); $need($q, (float) $l['qty'], (string) $l['unit']); $why = $s('reason', 500);
            if ($to['id'] === $l['locId']) stock_no(422, 'The part is already in this location.');
            $c = STOCK_COND[$to['kind']]; $set = []; $type = 'move';
            if ($c !== $l['cond']) {
                $type = $c === 'S' ? 'release' : 'hold';
                if ($c === 'S') {
                    if (!empty($GLOBALS['AI_WRITE'])) stock_no(403, 'Huginn does not release a part from quarantine: a person does it in Parts Stock.');
                    if ($l['cond'] === 'U') stock_no(422, 'An unserviceable part comes back only with a new certificate and a new receiving inspection.');
                    $d = $latest($l);
                    if ($d && $d['status'] !== 'accepted') stock_no(422, "Its inspection {$d['no']} is not accepted: sign a follow-up inspection first.");
                    if ($d && (string) $d['id'] !== (string) $l['inspId'] && $d['signs']['inspector']['at'] >= (string) ($l['heldAt'] ?? '')) { $set = stock_from_insp($d); $why = $why ?: (string) $d['no']; }   // libérée par l'inspection de suivi
                    else { if (empty($sp['recvAuth'])) stock_no(403, 'Releasing a part from quarantine needs the receiving inspection authorisation.'); if ($why === '') stock_no(422, 'Give the reason.'); }
                    if (!$d && (trim((string) ($l['cert'] ?? '')) === '' || trim((string) ($l['certNo'] ?? '')) === '')) stock_no(422, 'This part has no certificate on record: do a receiving inspection, and count this line to zero.');
                    if (stock_expired($set + $l)) stock_no(422, 'The shelf life has expired: this part cannot be released.');
                } else { if ($why === '') stock_no(422, 'Give the reason.'); $set = ['heldAt' => gmdate('Y-m-d\TH:i:s\Z'), 'holdReason' => $why]; }
            }
            $from = sign_doc('stockLocs', (string) $l['locId']); $put(['qty' => round((float) $l['qty'] - $q, 3)] + $l);
            $k = $add(array_diff_key($l, ['id' => 1, 'countedAt' => 1, 'countedBy' => 1]), $to, $q, $set);
            $tx(['type' => $type, 'qty' => $q, 'delta' => 0, 'from' => (string) ($from['code'] ?? ''), 'to' => $to['code'], 'toLotId' => $k['id'], 'reason' => $why] + $tag($l)); $res = ['lotId' => $k['id']];
        } elseif ($act === 'issue') {
            $l = $lot($s('lotId')); $q = stock_qty($b['qty'] ?? 0); $need($q, (float) $l['qty'], (string) $l['unit']); $kind = $s('kind'); $why = $s('reason', 500); $reg = mb_strtoupper($s('reg', 12)); $dest = $s('to', 80);
            if (!in_array($kind, STOCK_ISSUE, true)) stock_no(422, 'Choose what the part is issued for.');
            if (!$keeper && !in_array($kind, ['aircraft', 'shop'], true)) stock_no(403, 'Only the Store Keeper, Shift Foreman, Station Lead or the office can do this.');
            if (in_array($kind, ['aircraft', 'shop', 'station'], true)) {
                if ($l['cond'] !== 'S') stock_no(422, 'This part is not serviceable: it cannot be used.');
                if (stock_expired($l)) stock_no(422, 'The shelf life has expired: this part cannot be used. Move it to quarantine.');
                if (($d = $latest($l)) && $d['status'] !== 'accepted') stock_no(422, "The latest inspection {$d['no']} does not accept this part: move it to quarantine.");
            }
            if ($kind === 'aircraft' && $reg === '') stock_no(422, 'Fill in the aircraft.');
            if (in_array($kind, ['station', 'supplier'], true) && $dest === '') stock_no(422, 'Fill in the destination.');
            if (in_array($kind, ['shop', 'scrap', 'supplier'], true) && $why === '') stock_no(422, 'Give the reason.');
            $mid = '';
            if (in_array($kind, ['station', 'supplier'], true)) {   // la pièce part : transfert préparé avec ses données
                $mid = "pm-$op"; $here = (string) ((coll_docs('settings')['company'] ?? [])['stationCode'] ?? 'TLV');
                write_doc('partMoves', $mid, ['dir' => 'out', 'kind' => $kind, 'status' => 'prep', 'aog' => false, 'date' => stock_today(), 'pn' => $l['pn'], 'desc' => $l['desc'] ?? '', 'serial' => ($l['serial'] ?? '') ?: ($l['batch'] ?? ''), 'qty' => $q, 'unit' => $l['unit'],
                    'cond' => $l['cond'] === 'S' ? 'S' : 'U', 'cert' => ($l['cert'] ?? '') === 'Other' ? 'Autre' : ($l['cert'] ?? ''), 'certNo' => $l['certNo'] ?? '', 'amosRef' => $l['amosRef'] ?? '', 'from' => $here, 'to' => mb_strtoupper($dest), 'reg' => $reg, 'files' => $l['files'] ?? [], 'notes' => $why, 'stockNo' => $l['no']], $user);
            }
            $from = sign_doc('stockLocs', (string) $l['locId']); $put(['qty' => round((float) $l['qty'] - $q, 3)] + $l);
            $tx(['type' => 'issue', 'kind' => $kind, 'qty' => $q, 'delta' => -$q, 'from' => (string) ($from['code'] ?? ''), 'reg' => $reg, 'ref' => $s('ref', 80), 'dest' => $dest, 'reason' => $why, 'moveId' => $mid] + $tag($l)); $res = ['moveId' => $mid];
        } elseif ($act === 'return') {
            $t = $s('txId') !== '' ? sign_doc('stockTx', $s('txId')) : null; if (!$t || $t['type'] !== 'issue' || $t['kind'] === 'scrap') stock_no(422, 'Only an issued part can be returned.');
            $q = stock_qty($b['qty'] ?? 0); $need($q, round((float) $t['qty'] - (float) ($t['back'] ?? 0), 3), (string) $t['unit']); $l = $lot($t['lotId']); $to = $loc($s('locId')); $why = $s('reason', 500); $set = [];
            if ($to['kind'] === 'serviceable') {
                if (!$keeper) stock_no(403, 'Put the returned part in quarantine: the store checks it before it goes back on the shelf.');
                if (empty($b['intact'])) stock_no(422, 'A part goes back on the shelf only if it is unused, undamaged and still with its tag and certificate. Otherwise choose quarantine or unserviceable.');
                /* sortie en quarantaine ou inutilisable (retour fournisseur annulé) : ne revient pas sur l'étagère */
                if ($l['cond'] !== 'S') stock_no(422, 'This part was not serviceable when it left: choose quarantine or unserviceable.');
                if (stock_expired($l)) stock_no(422, 'The shelf life has expired: put this part in quarantine.');
                if (($d = $latest($l)) && $d['status'] !== 'accepted') stock_no(422, "The latest inspection {$d['no']} does not accept this part: put it in quarantine.");
            } else { if ($why === '') stock_no(422, 'Give the reason.'); $set = ['heldAt' => gmdate('Y-m-d\TH:i:s\Z'), 'holdReason' => $why]; }
            $k = $add(array_diff_key($l, ['id' => 1, 'countedAt' => 1, 'countedBy' => 1]), $to, $q, $set);
            write_doc('stockTx', $s('txId'), ['back' => round((float) ($t['back'] ?? 0) + $q, 3)] + $t, $user);
            $tx(['type' => 'return', 'qty' => $q, 'delta' => $q, 'to' => $to['code'], 'reg' => $t['reg'] ?? '', 'reason' => $why, 'ofTx' => $s('txId')] + $tag($k)); $res = ['lotId' => $k['id']];
        } elseif ($act === 'count') {
            $at = $loc($s('locId')); $lines = array_values(array_filter((array) ($b['lines'] ?? []), 'is_array')); if (!$lines) stock_no(422, 'Nothing to count here.'); $why = $s('reason', 500); $diff = 0; $seenIds = [];
            foreach ($lines as $x) {
                $l = $lot($x['lotId'] ?? ''); if ($l['locId'] !== $at['id'] || isset($seenIds[$l['id']])) stock_no(409, 'The stock changed in the meantime: open the count again.'); $seenIds[$l['id']] = 1;
                if (!is_numeric($x['qty'] ?? null) || (float) $x['qty'] < 0) stock_no(422, 'Fill in every counted quantity.');
                if (abs(stock_qty($x['seen'] ?? 0) - (float) $l['qty']) > 0.0005) stock_no(409, 'The stock changed in the meantime: open the count again.');
                $q = stock_qty($x['qty']); $dq = round($q - (float) $l['qty'], 3);
                if ($dq != 0.0 && $why === '') stock_no(422, 'Give the reason for the difference.');
                if (($l['serial'] ?? '') !== '' && $q > max(1.0, (float) $l['qty'])) stock_no(422, 'A part with a serial number has a quantity of 1.');
                $put(['qty' => $q, 'countedAt' => gmdate('Y-m-d\TH:i:s\Z'), 'countedBy' => (string) ($sp['name'] ?? $who['user']['name'] ?? '')] + $l);
                if ($dq != 0.0) { $diff++; $tx(['type' => 'count', 'qty' => abs($dq), 'delta' => $dq, 'from' => $at['code'], 'to' => $at['code'], 'reason' => $why] + $tag($l)); }
            }
            $res = ['differences' => $diff];
        } else stock_no(404, 'Route inconnue');
        $pdo->commit();
    } catch (Throwable $e) { if ($pdo->inTransaction()) $pdo->rollBack(); throw $e; }
    return $res + ['label' => $label];
}
