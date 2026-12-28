<?php
// Plusieurs stations dans un même organisme (Tel Aviv, Liège, Cologne…).
//
// La station PRINCIPALE est celle des paramètres (settings/company.stationCode) : ses documents gardent leur nom de collection.
// Les autres stations sont des fiches stations/<CODE> = { name, icao, timeZone, active } ; leurs documents sont rangés dans
// « collection@CODE » (ex. handovers@LGG). Tout le reste du code travaille avec le nom simple : la traduction est faite ici,
// par get_doc, write_doc, coll_docs, sbx_rows et le flux « changes ».
//
//  - commun à l'organisme : staff, clients, aircraft, products, invoices, forms, notes personnelles…
//  - propre à chaque station : ST_SCOPED, et les réglages ST_SETTINGS de settings/company
//
// Qui ouvre quoi : administrateur, Administrateur système, Headquarters et clé d'API → toutes les stations ;
// les autres → les stations cochées dans leur fiche Personnel (staff.stations) ; rien de coché → la station principale.
// Le navigateur envoie l'en-tête X-Station ; sans lui, la station principale (sinon la première permise).
//
//  GET stations/roster?month=AAAA-MM    journées déjà planifiées dans une autre station, pour le personnel de celle-ci

const ST_SCOPED = ['roster', 'handovers', 'shiftItems', 'chargeLines', 'partMoves', 'inspections', 'stock', 'stockTx', 'stockLocs', 'stockParts', 'needs', 'situations',
    'expiries', 'contacts', 'instructions', 'induction', 'travel', 'hotels', 'vehicles', 'vehEvents', 'faults', 'driverLogs', 'tires', 'tools', 'links'];
/* réglages propres à la station ; les quatre premiers viennent de sa fiche stations/<CODE> */
const ST_SETTINGS = ['stationCode', 'stationName', 'timeZone', 'stationIcao', 'gustKt', 'notamUrl', 'fridayOff', 'stationChecks', 'shiftPlan', 'contractShifts', 'reopenForemen', 'inductionItems', 'usedFleetNos'];
const ST_CODE_RE = '/^[A-Z0-9]{3,4}$/';

$GLOBALS['STATION'] = '';   // '' = station principale

function st_cur() { return (string) ($GLOBALS['STATION'] ?? ''); }
function st_code() { return st_cur() !== '' ? st_cur() : st_main_code(); }
/* nom de la collection telle qu'elle est rangée, pour la station en cours */
function st_coll($coll) { return st_cur() !== '' && in_array($coll, ST_SCOPED, true) ? $coll . '@' . st_cur() : $coll; }
function st_split($phys) { $p = explode('@', (string) $phys, 2); return [$p[0], $p[1] ?? '']; }
/* clé de réglage serveur (ways_kv) propre à la station */
function st_kv($k) { return st_cur() !== '' ? $k . '@' . st_cur() : $k; }

function st_main_settings() { $r = raw_doc('settings', 'company'); return $r && !$r['deleted'] ? (json_decode($r['data'], true) ?: []) : []; }
function st_main_code() { $c = strtoupper(trim((string) (st_main_settings()['stationCode'] ?? ''))); return $c !== '' ? $c : 'TLV'; }
/* toutes les stations, la principale d'abord : [code => {code, name, icao, timeZone, active, main}] */
function st_list() {
    $s = st_main_settings(); $m = st_main_code();
    $out = [$m => ['code' => $m, 'name' => (string) ($s['stationName'] ?? ''), 'icao' => (string) ($s['stationIcao'] ?? ''), 'timeZone' => (string) ($s['timeZone'] ?? ''), 'active' => true, 'main' => true]];
    $l = []; foreach (coll_docs('stations') as $c => $d) if ((string) $c !== $m) $l[(string) $c] = ['code' => (string) $c, 'name' => (string) ($d['name'] ?? ''), 'icao' => (string) ($d['icao'] ?? ''), 'timeZone' => (string) ($d['timeZone'] ?? ''), 'active' => ($d['active'] ?? true) !== false, 'main' => false];
    uasort($l, fn($a, $b) => strcmp($a['name'] ?: $a['code'], $b['name'] ?: $b['code']));
    return $out + $l;
}
/* stations (codes) d'une fiche du personnel : rien de coché = station principale */
function st_of_staff($d) { $l = array_values(array_filter(array_map('strval', is_array($d) ? (array) ($d['stations'] ?? []) : []))); return $l ?: [st_main_code()]; }
/* stations que la personne peut ouvrir */
function st_allowed($role, $person) {
    $act = array_keys(array_filter(st_list(), fn($s) => $s['active']));
    $act = array_map('strval', $act);
    return $role === 'admin' ? $act : array_values(array_intersect($act, st_of_staff($person)));
}
/* ouvre une station (code) ; faux si la personne n'y a pas accès */
function st_open($code, $allowed) {
    $code = strtoupper(trim((string) $code));
    if (!in_array($code, $allowed, true)) return false;
    $GLOBALS['STATION'] = $code === st_main_code() ? '' : $code;
    return true;
}
function st_home($allowed) { $m = st_main_code(); return in_array($m, $allowed, true) ? $m : (string) ($allowed[0] ?? ''); }
/* exécute $fn dans une autre station ('' = principale), puis revient à celle en cours */
function st_with($st, callable $fn) { $prev = st_cur(); $GLOBALS['STATION'] = (string) $st; try { return $fn(); } finally { $GLOBALS['STATION'] = $prev; } }
/* toutes les stations telles qu'elles sont rangées ('' = principale) */
function st_all_keys() { $m = st_main_code(); return array_map(fn($c) => (string) $c === $m ? '' : (string) $c, array_keys(st_list())); }

/* station de la requête : à appeler dès que la personne est connue */
function st_init($route, $role) {
    $al = st_allowed($role, $role === 'admin' ? null : me_staff());
    $GLOBALS['ST_ALLOWED'] = $al;
    $ask = strtoupper(trim((string) ($_SERVER['HTTP_X_STATION'] ?? ($_GET['station'] ?? ''))));
    if (st_open($ask !== '' ? $ask : st_home($al), $al) || $route === 'auth') return;
    out(['error' => $al ? "You do not have access to station $ask." : 'Your station is closed. Contact Headquarters.', 'station' => false], 403);
}
/* pour auth/me : ce que la personne peut ouvrir, et la station en cours */
function st_me() {
    $l = st_list();
    return ['station' => st_code(), 'mainStation' => ['code' => st_main_code(), 'name' => $l[st_main_code()]['name']], 'stations' => array_map(fn($c) => ['code' => $c, 'name' => $l[$c]['name'], 'main' => $l[$c]['main']], $GLOBALS['ST_ALLOWED'] ?? [])];
}

/* ---------- réglages : partie commune + partie de la station ---------- */
/* settings/company vu d'une station secondaire */
function st_settings_row() {
    $b = raw_doc('settings', 'company'); $o = raw_doc('settings@' . st_cur(), 'company'); $s = raw_doc('stations', st_cur());
    $dec = fn($r) => $r && !$r['deleted'] ? (json_decode($r['data'], true) ?: []) : [];
    $sd = $dec($s);
    $d = array_diff_key($dec($b), array_flip(ST_SETTINGS)) + $dec($o) + ['fridayOff' => false];
    $d = ['stationCode' => st_cur(), 'stationName' => (string) ($sd['name'] ?? ''), 'timeZone' => (string) ($sd['timeZone'] ?? ''), 'stationIcao' => (string) ($sd['icao'] ?? '')] + $d;
    $max = fn($k) => max(array_map(fn($r) => (int) ($r[$k] ?? 0), [$b ?: [], $o ?: [], $s ?: []]));
    return ['data' => json_encode($d, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 'rev' => $max('rev'), 'updated_at' => $max('updated_at'), 'deleted' => 0];
}
/* enregistre settings/company depuis une station secondaire : chaque réglage retourne à sa place */
function st_settings_write(array $data, $user) {
    $dec = fn($r) => $r && !$r['deleted'] ? (json_decode($r['data'], true) ?: []) : [];
    $st = st_cur(); $mine = array_flip(ST_SETTINGS); $id = array_flip(array_slice(ST_SETTINGS, 0, 4));
    $base = $dec(raw_doc('settings', 'company')); $rev = current_rev();
    $nb = array_diff_key($data, $mine) + array_intersect_key($base, $mine);
    if ($nb != $base) $rev = store_doc('settings', 'company', $nb, $user);
    $ov = array_diff_key(array_intersect_key($data, $mine), $id);
    if ($ov != $dec(raw_doc("settings@$st", 'company'))) $rev = store_doc("settings@$st", 'company', $ov, $user);
    $sd = $dec(raw_doc('stations', $st));
    $nd = ['name' => (string) ($data['stationName'] ?? ''), 'icao' => (string) ($data['stationIcao'] ?? ''), 'timeZone' => (string) ($data['timeZone'] ?? '')] + $sd;
    if ($nd != $sd) $rev = store_doc('stations', $st, $nd, $user);
    return $rev;
}
/* flux « changes » : lignes telles que rangées → vues de la station (noms simples, réglages réunis) */
function st_changes_colls(array $colls) {
    $p = array_map('st_coll', $colls);
    if (st_cur() !== '' && in_array('settings', $colls, true)) { $p[] = 'settings@' . st_cur(); $p[] = 'stations'; }
    return array_values(array_unique($p));
}
function st_changes_view(array $rows, array $colls) {
    $out = []; $setRev = 0;
    foreach ($rows as $r) {
        [$c, $st] = st_split($r['coll']);
        if (st_cur() !== '' && (($c === 'settings' && $r['id'] === 'company') || ($c === 'stations' && $r['id'] === st_cur()))) $setRev = max($setRev, (int) $r['rev']);
        if ($c === 'settings' && st_cur() !== '') { if ($r['id'] !== 'company' && $st === '') $out[] = $r; continue; }
        if (!in_array($c, $colls, true)) continue;
        $out[] = ['coll' => $c] + $r;
    }
    if ($setRev && in_array('settings', $colls, true)) $out[] = ['coll' => 'settings', 'id' => 'company', 'rev' => $setRev] + st_settings_row();
    return $out;
}

/* ---------- écritures contrôlées (appelé par perm_write) ---------- */
function st_write($role, $op, $old, $new, $id) {
    if ($role !== 'admin') deny('Only Headquarters or a system administrator can manage the stations.');
    $id = (string) $id; $m = st_main_code();
    if ($op !== 'delete' && !preg_match(ST_CODE_RE, $id)) deny('The station code has 3 or 4 letters or digits (IATA code, e.g. LGG).');
    if ($id === $m) deny("$m is the main station: change it in Settings.");
    $only = fn() => array_filter(coll_docs('staff'), fn($p) => is_array($p) && ($p['active'] ?? true) !== false && in_array($id, (array) ($p['stations'] ?? []), true));
    if ($op === 'delete') {
        if ($only()) deny("People are assigned to $id: remove this station from their staff records first.");
        $st = db()->prepare('SELECT COUNT(*) FROM ways_docs WHERE coll LIKE ? AND deleted = 0'); $st->execute(['%@' . $id]);
        if ((int) $st->fetchColumn() > 0) deny("Station $id already holds data: close it instead of deleting it.");
        return $new;
    }
    if (trim((string) ($new['name'] ?? '')) === '') deny('Give the station a name.');
    $tz = trim((string) ($new['timeZone'] ?? '')); if ($tz !== '' && !in_array($tz, DateTimeZone::listIdentifiers(), true)) deny("Unknown time zone: $tz (e.g. Europe/Brussels).");
    if (($new['active'] ?? true) === false && ($old['active'] ?? true) !== false)
        foreach ($only() as $p) if (count((array) $p['stations']) === 1) deny(($p['name'] ?? 'Someone') . " only has station $id: move this person to another station before closing it.");
    return ['name' => trim((string) $new['name']), 'icao' => strtoupper(trim((string) ($new['icao'] ?? ''))), 'timeZone' => $tz, 'active' => ($new['active'] ?? true) !== false] + array_diff_key($new, ['code' => 1, 'main' => 1]);
}
/* stations cochées dans une fiche du personnel : codes existants, sans doublon */
function st_staff_clean($old, array $new) {
    if (!array_key_exists('stations', $new)) return $new;
    $l = array_values(array_unique(array_filter(array_map(fn($c) => strtoupper(trim((string) $c)), (array) $new['stations']))));
    $known = st_list(); $had = (array) (($old ?? [])['stations'] ?? []);
    foreach ($l as $c) if (!isset($known[$c]) || (!$known[$c]['active'] && !in_array($c, $had, true))) deny("Unknown or closed station: $c.");
    if ($l) $new['stations'] = $l; else unset($new['stations']);
    return $new;
}
/* le code de la station principale ne change plus une fois qu'il est utilisé ailleurs */
function st_main_guard($old, $new) {
    if (st_cur() !== '') return;
    $a = strtoupper(trim((string) (($old ?? [])['stationCode'] ?? ''))) ?: 'TLV'; $b = strtoupper(trim((string) (($new ?? [])['stationCode'] ?? ''))) ?: 'TLV';
    if ($a === $b) return;
    $st = coll_docs('stations');
    if (isset($st[$b])) deny("$b is already another station.");
    if ($st || array_filter(coll_docs('staff'), fn($p) => is_array($p) && in_array($a, (array) ($p['stations'] ?? []), true))) deny("Several stations are in use: the code of the main station ($a) can no longer be changed.");
}

/* ---------- personnel mobile : journées planifiées dans une autre station ---------- */
/* [staffId => [jour => [{st, c}]]] pour un mois (AAAA-MM) ; OFF ignoré */
function st_other_roster($month) {
    $here = st_cur(); $code = st_code(); $names = st_list(); $out = [];
    foreach (coll_docs('staff') as $sid => $p) if (in_array($code, $l = st_of_staff($p), true) && count($l) > 1) $out[(string) $sid] = [];
    if (!$out) return [];
    foreach (st_all_keys() as $k) {
        if ($k === $here) continue; $c = $k === '' ? st_main_code() : $k; if (!isset($names[$c])) continue;
        st_with($k, function () use (&$out, $month, $c) {
            foreach ($out as $sid => $x) { $r = get_doc('roster', "{$sid}_$month"); if (!$r || $r['deleted']) continue;
                foreach ((array) ((json_decode($r['data'], true) ?: [])['days'] ?? []) as $d => $cell) { $v = (string) (($cell ?? [])['c'] ?? ''); if ($v !== '' && $v !== 'OFF') $out[$sid][(string) $d][] = ['st' => $c, 'c' => $v]; } }
        });
    }
    return array_filter($out);
}
function station_routes($route, $parts, $method) {
    if ($route !== 'stations') return;
    if ($method === 'GET' && ($parts[1] ?? '') === 'roster') {
        $m = (string) ($_GET['month'] ?? ''); if (!preg_match('/^\d{4}-\d{2}$/', $m)) fail(400, 'Month expected (YYYY-MM)');
        out(['month' => $m, 'staff' => (object) st_other_roster($m)]);
    }
    fail(404, 'Route inconnue');
}
