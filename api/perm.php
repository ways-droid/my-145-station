<?php
// Droits par rôle, appliqués par le serveur (l'interface masque déjà les menus ; ici on garantit).
//
//  Administrateur (et clé d'API) : tout.
//  Bureau  : tout, sauf la gestion des utilisateurs (auth.php) et les coordonnées de l'entreprise
//            (nom, TVA, adresse, e-mail, téléphone) qui restent celles fixées par un administrateur.
//  Terrain : articles et prix, Charge Sheet, documents administratifs : invisibles ; clients en lecture seule ;
//            paramètres : ne peut rien y modifier ; export / import complets : refusés ;
//            personnel : lecture seule (pour le bureau aussi : seuls les administrateurs et Headquarters modifient), fiche complète pour soi (même e-mail), sinon l'essentiel
//            (nom, fonction, licences sans numéro, qualifications) sans documents ni données personnelles ;
//            roster : lecture seule, sans les remarques du bureau ;
//            shifts (handovers, shiftItems) : saisie permise tant que le shift n'est pas repris (clôturé).
//  (Les rôles propres à la station — Station Lead, Shift Foreman, Engineer… — arrivent avec le module Personnel.)

const TERRAIN_HIDDEN     = ['products', 'adminDocs', 'adminFolders', 'chargeLines', 'invoices'];
const TERRAIN_READONLY   = ['clients', 'settings', 'staff', 'roster', 'labs', 'hotels', 'travel', 'aircraft', 'actypes', 'expiries', 'forms', 'contacts'];
const STAFF_PUBLIC       = ['name', 'function', 'stations', 'contract', 'employer', 'base', 'active', 'ratings', 'typeRatings', 'approvals', 'recvAuth', 'shift', 'demo'];

/* fiche du personnel vue par un rôle terrain : la sienne en entier, celles des autres réduites */
function staff_mine($d) { $me = (string) ($GLOBALS['ME_EMAIL'] ?? ''); return $me !== '' && mb_strtolower(trim((string) ($d['email'] ?? ''))) === $me; }
/* roster vu par le terrain : sans les remarques du bureau */
function roster_public($d) { if (is_array($d) && is_array($d['days'] ?? null)) foreach ($d['days'] as $k => $x) if (is_array($x)) unset($d['days'][$k]['note']); return $d; }
/* voyage de l'utilisateur connecté (sa fiche personnel a la même adresse e-mail) */
function travel_mine($d) { static $st = null; if (!is_array($d) || empty($d['staffId'])) return false; $st ??= coll_docs('staff'); $p = $st[(string) $d['staffId']] ?? null; return is_array($p) && staff_mine($p); }
function staff_public($d) {
    if (!is_array($d) || staff_mine($d)) return $d;
    $o = array_intersect_key($d, array_flip(STAFF_PUBLIC));
    if (isset($d['licences']) && is_array($d['licences'])) $o['licences'] = array_values(array_map(fn($l) => ['cat' => (string) ($l['cat'] ?? '')], array_filter($d['licences'], 'is_array')));
    return $o;
}
const COMPANY_IDENTITY   = ['name', 'vat', 'iban', 'address', 'email', 'phone', 'logo'];

function role_of($who) {
    if (($who['kind'] ?? '') !== 'session') return 'admin';
    $r = $who['user']['role'] ?? 'terrain';
    return in_array($r, ['admin', 'bureau', 'terrain'], true) ? $r : 'terrain';
}
/* bureau ou administrateur (accès complet aux modules de gestion) */
function is_office($r) { return in_array($r, ['admin', 'bureau'], true); }

function deny($msg = "Votre rôle ne permet pas cette action.") { if (!empty($GLOBALS['PERM_THROW'])) throw new RuntimeException($msg); fail(403, $msg); }

/* ---------- Notes : personnelles (auteur seul) ou d'équipe (tout le monde) ----------
   L'auteur courant est $GLOBALS['ME_UID'] (personne connectée, ou personne qui parle à Huginn) ; « * » = clé d'API (sauvegardes). */
function notes_uid($who) { return ($who['kind'] ?? '') === 'session' ? (string) ($who['user']['id'] ?? '') : '*'; }
function notes_mine($d) { $me = (string) ($GLOBALS['ME_UID'] ?? ''); return $me === '*' || ($me !== '' && (string) ($d['owner'] ?? '') === $me); }
function notes_write($role, $op, $old, $new) {
    $me = (string) ($GLOBALS['ME_UID'] ?? '');
    if ($old !== null && empty($old['team']) && !notes_mine($old)) deny('Cette note personnelle appartient à quelqu\'un d\'autre.');
    if ($op === 'delete') {
        if (!empty($old['team']) && !notes_mine($old) && !is_office($role)) deny('Seul son auteur ou le bureau peut supprimer cette note d\'équipe.');
        return $new;
    }
    if ($old === null) { if ($me !== '*' || empty($new['owner'])) { $new['owner'] = $me; $new['ownerName'] = (string) ($GLOBALS['ME_NAME'] ?? ($new['ownerName'] ?? '')); } }
    else { $new['owner'] = $old['owner'] ?? ''; $new['ownerName'] = $old['ownerName'] ?? ''; }   // l'auteur ne change jamais
    if ($old !== null && !empty($old['team']) && empty($new['team']) && !notes_mine($old)) deny('Seul son auteur peut rendre une note d\'équipe personnelle.');
    $new['team'] = !empty($new['team']);
    if ($new['team']) { $st = $old !== null && !empty($old['team']) ? (string) ($old['station'] ?? '') : st_cur(); if ($st !== '') $new['station'] = $st; else unset($new['station']); }   // note d'équipe = celle de la station
    $new['updatedAt'] = gmdate('c');
    return $new;
}

// Ce qu'un rôle peut lire d'un document : null = invisible, sinon les données (éventuellement réduites).
/* préférences personnelles (tableau de bord…) : document « p-<id utilisateur> », visible et modifiable par lui seul */
function prefs_mine($id) { $me = (string) ($GLOBALS['ME_UID'] ?? ''); return $me === '*' || ($me !== '' && $id === 'p-' . $me); }
function perm_view($role, $coll, $data, $id = null) {
    if ($coll === 'userPrefs') return $id === null || prefs_mine($id) ? $data : null;
    if ($coll === 'notes' && is_array($data) && $data && (empty($data['team']) ? !notes_mine($data) : (string) ($data['station'] ?? '') !== st_cur())) return null;
    if ($role !== 'terrain' || $data === null) return $data;
    if (in_array($coll, TERRAIN_HIDDEN, true)) return null;
    if ($coll === 'staff') return staff_public($data);
    if ($coll === 'roster') return roster_public($data);
    if ($coll === 'travel') return travel_mine($data) ? $data : null;
    return $data;
}
// Ligne d'API (doc_out) filtrée : null = à ne pas envoyer.
function perm_out($role, $out) {
    if ($out['coll'] === 'userPrefs') return prefs_mine($out['id']) ? $out : null;
    if ($out['coll'] === 'notes' && !$out['deleted'] && perm_view($role, 'notes', $out['data'], $out['id']) === null) { $out['deleted'] = true; $out['data'] = null; return $out; }   // note devenue personnelle : retirée chez les autres
    if ($role !== 'terrain') return $out;
    if (in_array($out['coll'], TERRAIN_HIDDEN, true)) return null;
    if ($out['coll'] === 'staff' && is_array($out['data'])) $out['data'] = staff_public($out['data']);
    if ($out['coll'] === 'roster' && is_array($out['data'])) $out['data'] = roster_public($out['data']);
    if ($out['coll'] === 'travel' && is_array($out['data']) && !travel_mine($out['data'])) return null;
    return $out;
}

// Vérifie une écriture et renvoie les données à enregistrer.
//   $op : 'put' | 'patch' | 'delete' ; $old : document actuel (null s'il n'existe pas) ;
//   $new : document final (après fusion pour un patch), $patch : corps brut d'un patch.
/* ---------- Shift remis (handed over) : verrouillé pour tous ----------
   Après « Je remets le shift » (out.at), plus aucune modification du shift ni de ses lignes, sauf réactivation
   (handover.reopen = {by, at}) par le Station Lead (fonction « lead » dans Personnel, même e-mail) ou un administrateur,
   ou par un Shift Foreman si le Station Lead l'a autorisé (paramètre reopenForemen). Restent permis sur un shift verrouillé :
   la reprise (in) par l'équipe suivante, l'envoi Notion et la mise à jour Flightradar24. La clé d'API (sauvegardes) passe. */
function me_staff_id() { foreach (coll_docs('staff') as $id => $d) if (is_array($d) && staff_mine($d)) return (string) $id; return ''; }
function me_staff() { static $memo = []; $k = (string) ($GLOBALS['ME_EMAIL'] ?? ''); if (array_key_exists($k, $memo)) return $memo[$k]; $p = null; foreach (coll_docs('staff') as $d) if (is_array($d) && staff_mine($d) && ($p === null || ($p['active'] ?? true) === false)) $p = $d; return $memo[$k] = $p; }
function can_reopen_shift($role) {
    if ($role === 'admin') return true;
    $fn = (string) ((me_staff() ?? [])['function'] ?? '');
    if ($fn === 'lead') return true;
    return $fn === 'foreman' && !empty((coll_docs('settings')['company'] ?? [])['reopenForemen']);
}
const HO_LOCKED_OK = ['in', 'notion', 'fr24At', 'reopen'];
/* tâches encodées par Huginn pas encore validées par une personne, dans les avions d'un shift */
function ai_unverified($ho) {
    foreach (coll_docs('shiftItems') as $x) if (is_array($x) && ($x['ho'] ?? '') === $ho && ($x['kind'] ?? '') === 'visit')
        foreach ((array) ($x['tasks'] ?? []) as $t) {
            if (!is_array($t) || empty($t['ai']) || !empty($t['ok'])) continue;
            /* tâche spéciale cochée Done par une personne = validée (pas de case « J'ai vérifié » à part) */
            $by = (string) (($t['spDone'] ?? [])['by'] ?? '');
            if (!empty($t['sp']) && $by !== '' && !in_array($by, ['Huginn', 'Muninn', 'Sindri'], true)) continue;
            return true;
        }
    return false;
}
function shift_lock_write($role, $coll, $op, $old, $new, $patch) {
    $hoId = $coll === 'handovers' ? null : (string) (($old ?? $new)['ho'] ?? '');
    $ho = $coll === 'handovers' ? $old : ($hoId !== '' ? (coll_docs('handovers')[$hoId] ?? null) : null);
    $locked = is_array($ho) && !empty($ho['out']['at']) && empty($ho['reopen']['at']);
    if ($coll === 'handovers' && $op !== 'delete' && !empty(($new ?? [])['out']['at']) && empty(($old ?? [])['out']['at'])
        && ai_unverified((string) (($new ?? [])['date'] ?? '') . '-' . (string) (($new ?? [])['shift'] ?? ''))) deny('Des tâches du Tech Log encodées par Huginn ne sont pas encore vérifiées : une personne doit les valider avant de remettre le shift.');
    if ($coll === 'handovers' && is_array($old)) {
        $keys = array_unique(array_merge(array_keys($old), array_keys($new ?? [])));
        $changed = array_values(array_filter($keys, fn($k) => json_encode($old[$k] ?? null) !== json_encode(($new ?? [])[$k] ?? null)));
        if (in_array('reopen', $changed, true) && !empty(($new ?? [])['reopen']['at']) && !can_reopen_shift($role)) deny('Seul le Station Lead (ou un Shift Foreman qu\'il a autorisé) peut réactiver un shift remis.');
        if (in_array('out', $changed, true) && !empty($old['out']['at']) && !can_reopen_shift($role)) deny('Seul le Station Lead (ou un Shift Foreman qu\'il a autorisé) peut annuler la remise d\'un shift.');
        if ($locked && array_diff($changed, HO_LOCKED_OK, ['out'])) deny('Ce shift a été remis : il est verrouillé. Le Station Lead peut le réactiver.');
        return;
    }
    /* une ligne ne se déplace pas non plus vers un shift remis */
    if (!$locked && $coll === 'shiftItems' && $op !== 'delete' && is_array($old) && ($to = (string) (($new ?? [])['ho'] ?? '')) !== '' && $to !== $hoId) {
        $t = coll_docs('handovers')[$to] ?? null; $locked = is_array($t) && !empty($t['out']['at']) && empty($t['reopen']['at']);
    }
    if (!$locked) return;
    if ($coll === 'shiftItems' && $op === 'patch' && is_array($patch) && !array_diff(array_keys($patch), ['fr24'])) return;
    deny('Ce shift a été remis : il est verrouillé. Le Station Lead peut le réactiver.');
}
/* résumé ratings { type: "E+I" } recalculé d'après les Type Ratings détaillés (lignes avec autorisation compagnie) */
function staff_ratings($trs, $appr = []) {
    $o = [];
    foreach ((array) $trs as $r) if (is_array($r) && ($t = trim((string) ($r['t'] ?? ''))) !== '' && ($r['crs'] ?? true) !== false) {
        $codes = explode('+', (string) ($r['lic'] ?? ''));
        foreach ((array) $appr as $a) if (is_array($a) && empty($a['types']) || is_array($a) && in_array($t, (array) $a['types'], true)) $codes[] = (string) ($a['code'] ?? '');
        foreach ($codes as $c) if (preg_match('/^[A-Za-z0-9&.\-]{1,16}$/', $c)) $o[$t][$c] = true;
    }
    $out = []; foreach ($o as $t => $h) $out[$t] = implode('+', array_keys($h));
    return $out;
}
function perm_write($role, $coll, $op, $old, $new, $patch = null, $id = null) {
    /* fiches du personnel et licences : Headquarters et administrateurs système ; le personnel de station (Station Lead compris) consulte */
    if ($coll === 'staff') { if ($role !== 'admin') deny('Staff records and licences are managed by Headquarters or a system administrator: your role can only view them.'); if ($op !== 'delete' && is_array($new)) $new = st_staff_clean($old, $new); }
    if ($coll === 'staff' && !empty($GLOBALS['AI_WRITE'])) {   // Huginn ne touche jamais aux droits : une personne le fait dans l'écran Staff
        $mail = fn($d) => mb_strtolower(trim((string) (($d ?? [])['email'] ?? ''))); $hq = fn($d) => (($d ?? [])['function'] ?? '') === 'hq';
        if ($op !== 'delete' && !empty(($old ?? [])['sysAdmin']) !== !empty(($new ?? [])['sysAdmin'])) deny('Huginn cannot grant or remove the System administrator right: do it on the Staff page.');
        if (($hq($old) || $hq($new) || !empty(($old ?? [])['sysAdmin'])) && ($op === 'delete' || $hq($old) !== $hq($new) || $mail($old) !== $mail($new))) deny('Headquarters or system administrator record: Huginn cannot grant or remove this right, change its e-mail or delete it. Do it on the Staff page.');
    }
    if ($coll === 'stations') return st_write($role, $op, $old, $new, $id);
    if ($coll === 'settings' && $id === 'company' && $op !== 'delete') st_main_guard($old, $new);
    if ($coll === 'staff' && is_array($new) && isset($new['typeRatings']) && is_array($new['typeRatings'])) $new['ratings'] = staff_ratings($new['typeRatings'], is_array($new['approvals'] ?? null) ? $new['approvals'] : []);
    if (($coll === 'handovers' || $coll === 'shiftItems') && ($GLOBALS['ME_UID'] ?? '') !== '*') shift_lock_write($role, $coll, $op, $old, $new, $patch);
    /* remise du shift, d'où qu'elle vienne (écran, Huginn, WhatsApp) : l'horaire du moment est figé sur la fiche */
    if ($coll === 'handovers' && $op !== 'delete' && $id !== null && ($GLOBALS['ME_UID'] ?? '') !== '*' && !empty(($new ?? [])['out']['at']) && empty(($old ?? [])['out']['at']) && !isset($new['shDef']['a'])) $new['shDef'] = shift_def_doc($id);
    if ($coll === 'settings' && is_array($old) && !in_array($role, ['admin', 'bureau'], true) && (string) ((me_staff() ?? [])['function'] ?? '') === 'lead' && $op !== 'delete') {
        $o = $old; $n = $new ?? []; unset($o['reopenForemen'], $n['reopenForemen'], $o['jobTypes'], $n['jobTypes']);   // le Station Lead règle lui-même la délégation et les Standard jobs
        if (json_encode($o) === json_encode($n)) return $new;
    }
    if ($coll === 'induction' && ($GLOBALS['ME_UID'] ?? '') !== '*') induction_write($role, $op, $old, $new, (string) $id);
    if ($coll === 'inspections') return insp_write($role, $op, $old, $new);   // Part Receiving Inspection : api/sign.php
    if (in_array($coll, ['stock', 'stockTx', 'stockLocs', 'stockParts'], true)) return stock_write($role, $coll, $op, $old, $new);   // stock de pièces : api/stock.php
    if ($coll === 'invoices') invoice_guard($op, $old, $new, (string) $id);
    if ($coll === 'userPrefs') { if ($id === null || !prefs_mine($id)) deny('Préférences d\'un autre utilisateur.'); return $new; }
    if ($coll === 'notes') return notes_write($role, $op, $old, $new);
    if ($role === 'admin') return $new;
    if ($coll === 'settings') {
        if ($op === 'delete' || $role !== 'bureau') deny();
        $base = $old ?: [];
        foreach (COMPANY_IDENTITY as $k) { if (array_key_exists($k, $base)) $new[$k] = $base[$k]; else unset($new[$k]); }
        return $new;
    }
    if ($role === 'bureau') return $new;
    // terrain
    if ($coll === 'handovers' || $coll === 'shiftItems') {   // saisie du shift par l'équipe ; shift repris (handover terminé) : verrouillé
        $ho = $coll === 'handovers' ? $old : (($o = (string) (($old ?? $new)['ho'] ?? '')) !== '' ? (coll_docs('handovers')[$o] ?? null) : null);
        if (is_array($ho) && !empty($ho['in']['at'])) deny('Ce shift est clôturé : seul le bureau peut encore le modifier.');
        if ($coll === 'handovers' && $op === 'delete') deny();
        return $new;
    }
    if ($coll === 'tools') return tools_terrain_write($op, $old, $new);
    if ($coll === 'partMoves' && $op === 'delete') deny();
    if (($coll === 'needs' || $coll === 'situations') && $op === 'delete') deny();
    if ($coll === 'instructions' && (string) ((me_staff() ?? [])['function'] ?? '') !== 'lead') {   // consignes : le Station Lead (ou le bureau) les écrit ; chacun signe « lu et compris » pour lui-même
        $me = me_staff_id(); if ($op === 'delete' || !is_array($old) || $me === '') deny('Seul le Station Lead ou le bureau publie les consignes.');
        $o = $old; $n = $new ?? []; $oa = (array) ($o['acks'] ?? []); $na = (array) ($n['acks'] ?? []); unset($o['acks'], $n['acks']);
        if (json_encode($o) !== json_encode($n)) deny('Seul le Station Lead ou le bureau modifie les consignes.');
        $oo = $oa; $nn = $na; unset($oo[$me], $nn[$me]);
        if (json_encode($oo) !== json_encode($nn) || (isset($oa[$me]) && json_encode($oa[$me]) !== json_encode($na[$me] ?? null))) deny('Vous ne pouvez signer que pour vous-même, une seule fois.');
        return $new;
    }   // le bureau supprime ; une situation résolue se clôture
    if ($coll === 'needs' && (string) ((me_staff() ?? [])['function'] ?? '') !== 'lead') {   // approuver, refuser, commander : Station Lead ou bureau
        $a = (string) (($old ?? [])['status'] ?? 'asked'); $b = (string) (($new ?? [])['status'] ?? 'asked');
        if ($a !== $b && !($b === 'received' && $a === 'ordered')) deny('Seul le Station Lead ou le bureau peut approuver, refuser ou commander un besoin.');
        if (!is_array($old) && $b !== 'asked') deny('Seul le Station Lead ou le bureau peut approuver, refuser ou commander un besoin.');
    }   // le magasinier saisit et met à jour, le bureau supprime
    if ($coll === 'contacts' && $op !== 'delete' && (string) ((me_staff() ?? [])['function'] ?? '') === 'lead') return $new;   // contacts de la station : Station Lead ou bureau
    if (in_array($coll, TERRAIN_HIDDEN, true) || in_array($coll, TERRAIN_READONLY, true)) deny();
    return $new;
}
/* formation station : chaque point et la signature finale sont faits par un formateur relié à sa fiche Personnel,
   jamais par la personne formée ; rien ne s'efface (sauf par un administrateur) */
function induction_write($role, $op, $old, $new, $id) {
    if ($op === 'delete') { if ($role !== 'admin') deny(); return; }
    $me = me_staff_id(); $o = is_array($old) ? $old : []; $n = is_array($new) ? $new : [];
    $oi = (array) ($o['items'] ?? []); $ni = (array) ($n['items'] ?? []);
    if ($role !== 'admin') {
        foreach ($oi as $k => $v) if (json_encode($v) !== json_encode($ni[$k] ?? null)) deny('Un point validé ne se modifie pas.');
        if (!empty($o['signed']) && json_encode($o['signed']) !== json_encode($n['signed'] ?? null)) deny('La formation est déjà signée.');
    }
    $changed = array_filter($ni, fn($v, $k) => json_encode($v) !== json_encode($oi[$k] ?? null), ARRAY_FILTER_USE_BOTH);
    if (!empty($n['signed']) && json_encode($n['signed']) !== json_encode($o['signed'] ?? null)) $changed['_signed'] = $n['signed'];
    foreach ($changed as $v) {
        if ($me === '' || (string) ($v['by'] ?? '') !== $me) deny('Validez en votre nom : votre compte doit être relié à votre fiche Personnel.');
        if ($me === $id) deny('La personne formée ne valide pas sa propre formation : un formateur le fait.');
    }
}
/* outillage : le terrain sort et rentre les outils (champs out et history), le registre reste au bureau */
function tools_usable(array $t) {
    $st = (string) ($t['status'] ?? 'service'); if ($st === '') $st = 'service';
    if ($st !== 'service') return false;
    return ($t['calRequired'] ?? true) === false || empty($t['nextDue']) || (string) $t['nextDue'] >= gmdate('Y-m-d');
}
function tools_terrain_write($op, $old, $new) {
    if ($op === 'delete' || !is_array($old)) deny();
    $hist = (array) ($new['history'] ?? []); $oh = (array) ($old['history'] ?? []);
    // l'historique ne fait que s'allonger (les plus anciennes lignes peuvent tomber au-delà de 300)
    if (count($hist) < min(count($oh), 299) || ($oh && !in_array(end($oh), $hist, false) && count($oh) < 300)) deny('Historique de l\'outil non modifiable.');
    $out = $old; $out['history'] = $hist;
    if (!empty($new['out'])) {
        if (empty($old['out']) && !tools_usable($old)) deny('Outil hors service, au labo ou étalonnage dépassé : il ne peut pas sortir.');
        $out['out'] = $new['out'];
    } else unset($out['out']);
    return $out;
}

/* Roster ← shifts. Une personne est « sur » un shift si le roster la met dessus (D, N), si elle a été ajoutée
   à son Manpower (handovers.extra) ou si elle est CRS / mécanicien d'un avion du shift (shiftItems visit crs, mech).
   La case du roster suit ce qui est ajouté, sans le mode édition du roster :
   - ajoutée au jour seulement → D ; à la nuit seulement → N ; au jour ET à la nuit (en plus du roster ou non) → C 08:00-08:00 « Day + Night »
   - la case d'origine est gardée dans prev (et revient quand on la retire des shifts) ; fromShift marque une case calculée.
   Un horaire libre C saisi à la main n'est jamais changé. Recalculé à chaque écriture d'un shift (write_doc). */
/* découpage des shifts (Paramètres → shiftPlan ; même logique que js/shift.js) : [k, name, code, a, b] en minutes depuis minuit
   du jour du shift. Un shift remis garde son horaire (handovers.shDef). */
const SHIFT_PRESETS = [
    '2x12' => [['k' => 'day', 'name' => 'Day', 'code' => 'D', 'start' => '08:00', 'end' => '20:00'], ['k' => 'night', 'name' => 'Night', 'code' => 'N', 'start' => '20:00', 'end' => '08:00']],
    '3x8' => [['k' => 'day', 'name' => 'Day', 'code' => 'D', 'start' => '08:00', 'end' => '16:30'], ['k' => 'evening', 'name' => 'Evening', 'code' => 'E', 'start' => '16:00', 'end' => '00:30'], ['k' => 'night', 'name' => 'Night', 'code' => 'N', 'start' => '00:00', 'end' => '08:30']],
];
const SHIFT_LEGACY = ['day' => ['k' => 'day', 'name' => 'Day', 'code' => 'D', 'a' => 480, 'b' => 1200], 'evening' => ['k' => 'evening', 'name' => 'Evening', 'code' => 'E', 'a' => 960, 'b' => 1470], 'night' => ['k' => 'night', 'name' => 'Night', 'code' => 'N', 'a' => 1200, 'b' => 1920]];
const SHIFT_ID_RE = '/^(\d{4}-\d{2}-\d{2})-([a-z0-9]{1,24})$/';
function plan_defs($list) {
    $l = array_values(array_filter((array) $list, fn($x) => is_array($x) && !empty($x['k']) && hm_min($x['start'] ?? '') !== null && hm_min($x['end'] ?? '') !== null));
    if (!$l) return null; $base = hm_min($l[0]['start']); $out = [];
    foreach ($l as $x) { $st = hm_min($x['start']); $a = $base + (($st - $base + 1440) % 1440); $d = ((hm_min($x['end']) - $st + 1440) % 1440) ?: 1440;
        $out[] = ['k' => (string) $x['k'], 'name' => (string) ($x['name'] ?? $x['k']), 'code' => strtoupper((string) ($x['code'] ?? '')), 'a' => $a, 'b' => $a + $d]; }
    usort($out, fn($p, $q) => $p['a'] <=> $q['a']); return $out;
}
function shift_plan() {
    static $memo = []; $k = st_cur(); if (isset($memo[$k])) return $memo[$k];   // par station
    return $memo[$k] = plan_of((array) (coll_docs('settings')['company'] ?? []));
}
/* découpage décrit par des paramètres (settings/company) */
function plan_of(array $company) {
    $p = (array) ($company['shiftPlan'] ?? []); $pre = (string) ($p['preset'] ?? '2x12');
    return ($pre === 'custom' ? plan_defs($p['shifts'] ?? []) : null) ?: plan_defs(SHIFT_PRESETS[$pre] ?? SHIFT_PRESETS['2x12']);
}
/* horaire d'un shift tel qu'il est gardé sur sa fiche (shDef) */
function shift_def_doc($hoId) { $x = shift_def($hoId); return ['k' => $x['k'], 'name' => $x['name'], 'code' => $x['code'], 'start' => min_hm($x['a']), 'end' => min_hm($x['b']), 'a' => $x['a'], 'b' => $x['b']]; }
/* le découpage va changer : les shifts déjà remis gardent leur horaire. Le serveur le fige lui-même sur les fiches qui ne
   l'ont pas encore ; le verrou d'un shift remis reste donc entier pour tout le monde. À appeler juste avant d'enregistrer
   les paramètres, dans la même transaction. */
function shift_plan_freeze($coll, $id, $old, $new, $user) {
    if ($coll !== 'settings' || $id !== 'company' || plan_of((array) $old) == plan_of((array) $new)) return;
    foreach (coll_docs('handovers') as $ho => $h)
        if (!empty($h['out']['at']) && !isset($h['shDef']['a']) && preg_match(SHIFT_ID_RE, (string) $ho)) write_doc('handovers', (string) $ho, ['shDef' => shift_def_doc((string) $ho)] + $h, $user);
}
function shift_def($hoId) {
    $k = (string) substr((string) $hoId, 11);
    $h = get_doc('handovers', (string) $hoId); $hd = ($h && !$h['deleted']) ? (json_decode($h['data'], true) ?: []) : [];
    if (is_array($hd['shDef'] ?? null) && isset($hd['shDef']['a'], $hd['shDef']['b'])) return ['k' => $k, 'name' => (string) ($hd['shDef']['name'] ?? $k), 'code' => (string) ($hd['shDef']['code'] ?? ''), 'a' => (int) $hd['shDef']['a'], 'b' => (int) $hd['shDef']['b']];
    foreach (shift_plan() as $x) if ($x['k'] === $k) return $x;
    return SHIFT_LEGACY[$k] ?? ['k' => $k, 'name' => ucfirst($k), 'code' => '', 'a' => 480, 'b' => 1200];
}
function shift_name($hoId) { return shift_def($hoId)['name']; }
function shift_keys() { return array_column(shift_plan(), 'k'); }
/* shift (id) qui contient un instant, heure de la station : le dernier shift commencé */
function shift_of_utc(DateTimeImmutable $t, DateTimeZone $tz) {
    $l = $t->setTimezone($tz); $best = null; $bt = null;
    foreach ([0, 1, 2] as $back) { $d = $l->modify("-$back day")->format('Y-m-d'); $mid = new DateTimeImmutable("$d 00:00", $tz);
        foreach (shift_plan() as $x) { $st = $mid->modify('+' . $x['a'] . ' minutes'); if ($st <= $t && ($bt === null || $st > $bt)) { $bt = $st; $best = "$d-" . $x['k']; } } }
    return $best ?: $l->format('Y-m-d') . '-' . shift_plan()[0]['k'];
}
/* ids des shifts d'une date : découpage + ceux qui existent déjà (ancien découpage) */
function date_shift_ids($date) {
    $ids = array_map(fn($k) => "$date-$k", shift_keys());
    foreach (coll_docs('handovers') as $id => $d) if (strpos((string) $id, "$date-") === 0 && preg_match(SHIFT_ID_RE, (string) $id)) $ids[] = (string) $id;
    foreach (coll_docs('shiftItems') as $x) { $ho = (string) ($x['ho'] ?? ''); if (strpos($ho, "$date-") === 0 && preg_match(SHIFT_ID_RE, $ho)) $ids[] = $ho; }
    $ids = array_values(array_unique($ids)); usort($ids, fn($p, $q) => shift_def($p)['a'] <=> shift_def($q)['a']); return $ids;
}
function shift_people($hoId) {
    $h = get_doc('handovers', $hoId); $hd = ($h && !$h['deleted']) ? (json_decode($h['data'], true) ?: []) : [];
    $ids = array_map('strval', (array) ($hd['extra'] ?? []));
    foreach (coll_docs('shiftItems') as $x) if (is_array($x) && ($x['ho'] ?? '') === $hoId && ($x['kind'] ?? '') === 'visit')
        foreach (array_merge((array) ($x['crs'] ?? []), (array) ($x['mech'] ?? [])) as $sid) $ids[] = (string) $sid;
    return array_values(array_unique(array_filter($ids, fn($x) => $x !== '')));
}
function roster_base_cell($cur) { while (is_array($cur) && isset($cur['fromShift'])) $cur = is_array($cur['prev'] ?? null) ? $cur['prev'] : null; return is_array($cur) ? $cur : null; }
/* horaires standards par type de contrat (Paramètres → contractShifts), heure locale de la station */
const CONTRACT_SHIFTS = ['contractor' => [['c' => 'D', 'start' => '08:00', 'end' => '20:00'], ['c' => 'N', 'start' => '20:00', 'end' => '08:00']],
    'employee' => [['c' => 'E', 'start' => '16:00', 'end' => '00:30'], ['c' => 'N', 'start' => '00:00', 'end' => '08:30'], ['c' => 'D', 'start' => '08:00', 'end' => '16:30']]];
function contract_hours($sp, $code) {
    $k = (($sp['contract'] ?? '') === 'employee') ? 'employee' : 'contractor';
    $set = (array) (coll_docs('settings')['company'] ?? []); $list = (array) (($set['contractShifts'] ?? [])[$k] ?? []);
    if (!$list) $list = CONTRACT_SHIFTS[$k];
    foreach ($list as $x) if (($x['c'] ?? '') === $code) return [(string) $x['start'], (string) $x['end']];
    foreach (CONTRACT_SHIFTS['contractor'] as $x) if ($x['c'] === $code) return [$x['start'], $x['end']];
    return null;
}
/* intervalle en minutes depuis minuit (heure locale) du jour du roster ; une nuit qui commence après minuit est le lendemain */
function hm_min($hm) { return preg_match('/^(\d{1,2}):(\d{2})$/', (string) $hm, $m) ? (int) $m[1] * 60 + (int) $m[2] : null; }
function code_span($sp, $code) {
    $h = contract_hours($sp, $code); if (!$h) return null;
    $a = hm_min($h[0]); $b = hm_min($h[1]); if ($a === null || $b === null) return null;
    if ($code === 'N' && $a < 12 * 60) $a += 1440;
    while ($b <= $a) $b += 1440;
    return [$a, $b];
}
function station_tz() { return function_exists('ai_station_tz') ? ai_station_tz() : new DateTimeZone('Asia/Jerusalem'); }
/* heures réelles des avions du jour où la personne est CRS / mécanicien (ATA/ATD sinon ETA/ETD, UTC → heure locale) */
function visit_spans($date, $sid) {
    $out = []; $tz = station_tz(); $mid = new DateTime($date . ' 00:00', $tz);
    foreach (coll_docs('shiftItems') as $x) {
        if (!is_array($x) || ($x['kind'] ?? '') !== 'visit' || strpos((string) ($x['ho'] ?? ''), "$date-") !== 0) continue;
        if (!in_array($sid, array_map('strval', array_merge((array) ($x['crs'] ?? []), (array) ($x['mech'] ?? []))), true)) continue;
        $hoDay = substr((string) $x['ho'], 0, 10);
        $t = function ($hm, $d) { if (!preg_match('/^\d{1,2}:\d{2}$/', (string) $hm)) return null; try { return new DateTime(($d ?: '') . ' ' . $hm, new DateTimeZone('UTC')); } catch (Throwable $e) { return null; } };
        $a = $t((($x['ata'] ?? '') ?: ($x['arr'] ?? '')), (string) (($x['arrDate'] ?? '') ?: $hoDay));
        $b = $t((($x['atd'] ?? '') ?: ($x['dep'] ?? '')), (string) (($x['depDate'] ?? '') ?: (($x['arrDate'] ?? '') ?: $hoDay)));
        if ($a && $b && $b <= $a) $b->modify('+1 day');
        if (!$a && !$b) continue;
        $am = $a ? (int) round(($a->getTimestamp() - $mid->getTimestamp()) / 60) : null; $bm = $b ? (int) round(($b->getTimestamp() - $mid->getTimestamp()) / 60) : null;
        $out[] = [$am ?? $bm, $bm ?? $am];
    }
    return $out;
}
function min_hm($m) { $m = (($m % 1440) + 1440) % 1440; return sprintf('%02d:%02d', intdiv($m, 60), $m % 60); }
/* $in = ids des shifts de la date où la personne a été mise (Manpower ou avion) */
function roster_cell_for($date, $sid, $in, $cur, $sp = []) {
    $base = roster_base_cell($cur); $c = (string) ($base['c'] ?? '');
    if ($c === 'C' && !empty($base['start'])) return $cur;                 // horaire libre saisi à la main : on n'y touche pas
    $plan = shift_plan(); $baseIds = [];
    foreach ($plan as $x) if ($c !== '' && $x['code'] === $c) $baseIds[] = "$date-" . $x['k'];
    if (!$baseIds && $c === 'E') foreach ($plan as $x) if (in_array($x['code'], ['D', 'N'], true)) $baseIds[] = "$date-" . $x['k'];
    $all = array_values(array_unique(array_merge($baseIds, (array) $in)));
    if (!array_diff($all, $baseIds)) return $base;                          // rien d'ajouté au-delà du roster
    usort($all, fn($p, $q) => shift_def($p)['a'] <=> shift_def($q)['a']);
    if (count($all) > 1) {
        /* plusieurs shifts : C avec les heures réelles. Avions où la personne travaille (heures ARR → DEP) + son horaire du roster ;
           sans avion, les horaires standards (contrat, sinon découpage) des shifts. Corrigé à la main dans le roster (manual) : gardé. */
        $spans = visit_spans($date, $sid);
        if ($spans) { if ($baseIds) $spans[] = code_span($sp, $c); }
        else foreach ($all as $id) { $d = shift_def($id); $spans[] = ($d['code'] !== '' ? code_span($sp, $d['code']) : null) ?: [$d['a'], $d['b']]; }
        $spans = array_values(array_filter($spans));
        $st = $spans ? min(array_column($spans, 0)) : 480; $en = $spans ? max(array_column($spans, 1)) : 1920;
        $names = implode(' + ', array_map('shift_name', $all));
        $cell = ['c' => 'C', 'start' => min_hm($st), 'end' => min_hm($en), 'note' => $names, 'fromShift' => "$date-" . implode('+', array_map(fn($id) => substr($id, 11), $all))];
        if (is_array($cur) && !empty($cur['manual']) && ($cur['c'] ?? '') === 'C') $cell = ['start' => $cur['start'] ?? $cell['start'], 'end' => $cur['end'] ?? $cell['end'], 'manual' => true] + $cell;
        $cell = ['c' => 'C'] + $cell;
    } else { $d = shift_def($all[0]); $cell = ['c' => $d['code'] !== '' ? $d['code'] : strtoupper(substr($d['name'], 0, 1)), 'fromShift' => $all[0]]; }
    if ($base && !empty($base['duty'])) $cell['duty'] = $base['duty'];
    if ($base) $cell['prev'] = $base;
    return $cell;
}
function roster_sync_day($date, $sids, $user) {
    if (!preg_match('/^(\d{4}-\d{2})-(\d{2})$/', (string) $date, $m) || !$sids) return;
    $staff = coll_docs('staff'); $by = []; foreach (date_shift_ids($date) as $id) $by[$id] = shift_people($id); $k = (string) (int) $m[2];
    foreach (array_unique($sids) as $sid) {
        if (!isset($staff[$sid])) continue;
        $id = "{$sid}_{$m[1]}"; $r = get_doc('roster', $id); $doc = ($r && !$r['deleted']) ? (json_decode($r['data'], true) ?: []) : ['staffId' => $sid, 'month' => $m[1], 'days' => []];
        $days = (array) ($doc['days'] ?? []); $cur = $days[$k] ?? null;
        $in = array_keys(array_filter($by, fn($ppl) => in_array($sid, $ppl, true)));
        $cell = roster_cell_for($date, $sid, $in, $cur, (array) $staff[$sid]);
        if (json_encode($cell) === json_encode($cur)) continue;
        if ($cell === null) unset($days[$k]); else $days[$k] = $cell;
        $doc['days'] = $days;
        write_doc('roster', $id, $doc, $user);
    }
}
/* appelé par write_doc pour handovers et shiftItems : jours et personnes touchés, avant et après */
function shift_roster_sync($coll, $docId, $old, $new, $user) {
    $pairs = [];
    $add = function ($d) use ($coll, $docId, &$pairs) {
        if (!is_array($d)) return;
        $ho = $coll === 'handovers' ? (string) $docId : (string) ($d['ho'] ?? '');
        if (!preg_match(SHIFT_ID_RE, $ho, $m)) return;
        $ids = $coll === 'handovers' ? (array) ($d['extra'] ?? []) : (($d['kind'] ?? '') === 'visit' ? array_merge((array) ($d['crs'] ?? []), (array) ($d['mech'] ?? [])) : []);
        foreach ($ids as $sid) $pairs[$m[1]][] = (string) $sid;
    };
    $add($old); $add($new);
    foreach ($pairs as $date => $sids) roster_sync_day($date, $sids, $user);
}
/* une fois : recalcule les cases du roster pour tous les shifts existants (après la mise à jour de cette règle) */
function roster_resync_all($user = 'system') {
    $pairs = [];
    foreach (coll_docs('handovers') as $id => $d) if (preg_match(SHIFT_ID_RE, (string) $id, $m)) foreach ((array) ($d['extra'] ?? []) as $sid) $pairs[$m[1]][] = (string) $sid;
    foreach (coll_docs('shiftItems') as $d) if (($d['kind'] ?? '') === 'visit' && preg_match(SHIFT_ID_RE, (string) ($d['ho'] ?? ''), $m)) foreach (array_merge((array) ($d['crs'] ?? []), (array) ($d['mech'] ?? [])) as $sid) $pairs[$m[1]][] = (string) $sid;
    foreach ($pairs as $date => $sids) roster_sync_day($date, $sids, $user);
}

/* facture émise : plus de modification ni de suppression (sauf paiement et annulation par avoir) ; numéro unique */
function invoice_guard($op, $old, $new, $id) {
    $st = (string) (($old ?? [])['status'] ?? '');
    if (is_array($old) && $st !== '' && $st !== 'draft') {
        if ($op === 'delete') deny('Issued invoice: it cannot be deleted, cancel it with a credit note.');
        $o = $old; $n = is_array($new) ? $new : [];
        foreach (['status', 'paid', 'creditedBy'] as $k) unset($o[$k], $n[$k]);
        if (json_encode($o) !== json_encode($n)) deny('Issued invoice: it can no longer be changed, cancel it with a credit note.');
        if (!in_array((string) ($new['status'] ?? ''), ['issued', 'paid', 'credited'], true)) deny('Issued invoice: it cannot go back to draft.');
    }
    $num = (string) (is_array($new) ? ($new['number'] ?? '') : '');
    if ($num !== '') foreach (coll_docs('invoices') as $k => $x) if ((string) $k !== $id && is_array($x) && (string) ($x['number'] ?? '') === $num) deny('This invoice number is already used.');
}
