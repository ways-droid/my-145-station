<?php
// Fonctions communes de l'API my-145-station
require_once __DIR__ . '/tenant.php';
require_once __DIR__ . '/station.php';   // plusieurs stations par organisme

function cfg($key = null) {
    static $c = null;
    if ($c === null) {
        $file = getenv('WAYS_CONFIG') ?: __DIR__ . '/config.php';
        if (!is_file($file)) fail(500, 'config.php manquant');
        $c = require $file;
    }
    return $key === null ? $c : ($c[$key] ?? null);
}

function db() {
    static $pdo = null;
    if ($pdo === null) {
        $pdo = new TenantPDO(cfg('dsn'), cfg('db_user'), cfg('db_pass'), [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
        org_bind($pdo);   // organisme de la requête : ses tables (api/tenant.php)
    }
    return $pdo;
}

function out($data, $code = 200) {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function fail($code, $msg) { out(['error' => $msg], $code); }

function body_json() {
    $raw = file_get_contents('php://input');
    if ($raw === '' || $raw === false) return [];
    $d = json_decode($raw, true);
    if (!is_array($d)) fail(400, 'JSON invalide');
    return $d;
}

function now_ms() { return (int) round(microtime(true) * 1000); }

// --- Contrôle d'accès : session d'un utilisateur connecté (login par code e-mail, voir auth.php)
//     ou clé d'accès de config.php (installation, tests, migration) ---
function auth_who() {
    $token = bearer_token();
    if ($token !== '') {
        foreach ((array) cfg('api_tokens') as $t) {
            if (strlen($t) >= 32 && hash_equals($t, $token)) return ['kind' => 'key', 'user' => null, 'label' => 'token:' . substr(hash('sha256', $t), 0, 8)];
        }
        if ($u = session_user($token)) return ['kind' => 'session', 'user' => sysadmin_elevate($u), 'label' => 'user:' . $u['name']];
    }
    fail(401, 'Non autorisé');
}
function auth_user() { return auth_who()['label']; }
/* droit « Administrateur système » : s'octroie dans Personnel (staff.sysAdmin), en plus de la fonction de la personne
   (à ne pas confondre avec la fonction « Admin » = assistant administratif). Le compte qui a le même e-mail que la fiche
   reçoit les droits administrateur, à condition d'avoir activé la double authentification. */
function sysadmin_elevate($u) {
    if (($u['role'] ?? '') === 'admin' || !function_exists('coll_docs')) return $u;
    $mail = mb_strtolower(trim((string) ($u['email'] ?? ''))); if ($mail === '') return $u;
    foreach (coll_docs('staff') as $d) {
        if (!is_array($d) || (empty($d['sysAdmin']) && ($d['function'] ?? '') !== 'hq') || ($d['active'] ?? true) === false || mb_strtolower(trim((string) ($d['email'] ?? ''))) !== $mail) continue;
        if (function_exists('tfa_on') && !tfa_on($u['id'])) { $u['sysAdminPending'] = true; return $u; }
        $u['baseRole'] = $u['role']; $u['role'] = 'admin'; $u['sysAdmin'] = true; if (($d['function'] ?? '') === 'hq') $u['hq'] = true; return $u;
    }
    return $u;
}

// Collections de l'outil : la liste de config.php s'ajoute à celle-ci, pour qu'un module
// ajouté plus tard fonctionne sans devoir modifier config.php sur le serveur.
const WAYS_COLLECTIONS = [
    'staff','roster','handovers','shiftItems','chargeLines','invoices','partMoves','inspections','stock','stockTx','stockLocs','stockParts','needs','situations','expiries','forms','contacts','instructions','induction','travel','hotels','aircraft','actypes','clients','products','vehicles','vehEvents','faults','driverLogs','tires','tools','labs',
    'adminDocs','adminFolders','settings','notes','userPrefs','links','stations',
];
function collections() {
    return array_values(array_unique(array_merge(WAYS_COLLECTIONS, (array) cfg('collections'))));
}

/* toutes les lignes (non supprimées) d'une collection telle qu'elle est rangée : [id => row], couche de test comprise */
function raw_rows($pc) {
    if (function_exists('sbx_id') && sbx_id()) return sbx_rows($pc);
    $rows = []; $st = db()->prepare('SELECT id, data, rev, updated_at, deleted FROM ways_docs WHERE coll = ? AND deleted = 0'); $st->execute([$pc]);
    foreach ($st as $r) $rows[$r['id']] = $r;
    return $rows;
}
/* les mêmes, vues de la station en cours (api/station.php) */
function coll_rows($coll) {
    $rows = raw_rows(st_coll($coll));
    if ($coll === 'settings' && st_cur() !== '') $rows['company'] = ['id' => 'company'] + st_settings_row();
    return $rows;
}
/* tous les documents (non supprimés) d'une collection, en tenant compte de la station et de l'environnement de test */
function coll_docs($coll) {
    $out = []; foreach (coll_rows($coll) as $id => $r) $out[$id] = json_decode($r['data'], true) ?: [];
    return $out;
}

function check_coll($c) {
    if (!in_array($c, collections(), true)) fail(404, "Collection inconnue : $c");
    return $c;
}

function check_id($id) {
    if (!preg_match('/^[A-Za-z0-9._:@\-]{1,191}$/', $id)) fail(400, 'Identifiant invalide');
    return $id;
}

// Révision globale suivante (appelée dans une transaction)
function next_rev() {
    $pdo = db();
    $pdo->exec("UPDATE ways_meta SET v = v + 1 WHERE k = 'rev'");
    return (int) $pdo->query("SELECT v FROM ways_meta WHERE k = 'rev'")->fetchColumn();
}

function current_rev() {
    return (int) db()->query("SELECT v FROM ways_meta WHERE k = 'rev'")->fetchColumn();
}

// Fusion profonde (pour PATCH) : les objets sont fusionnés, les listes et valeurs remplacées,
// une valeur null supprime le champ.
function deep_merge(array $base, array $patch) {
    foreach ($patch as $k => $v) {
        if ($v === null) { unset($base[$k]); continue; }
        if (is_array($v) && !array_is_list($v) && isset($base[$k]) && is_array($base[$k]) && !array_is_list($base[$k])) {
            $base[$k] = deep_merge($base[$k], $v);
        } else {
            $base[$k] = $v;
        }
    }
    return $base;
}

/* un document, par le nom de collection tel qu'il est rangé */
function raw_doc($pc, $id) {
    if (function_exists('sbx_id') && sbx_id() && ($r = sbx_get($pc, $id))) return $r;   // environnement de test
    $st = db()->prepare('SELECT data, rev, updated_at, deleted FROM ways_docs WHERE coll = ? AND id = ?');
    $st->execute([$pc, $id]);
    return $st->fetch() ?: null;
}
function get_doc($coll, $id) {
    if ($coll === 'settings' && $id === 'company' && st_cur() !== '') return st_settings_row();
    return raw_doc(st_coll($coll), $id);
}

// Écrit un document de la station en cours (création ou remplacement). Retourne la révision.
function write_doc($coll, $id, $data, $user, $deleted = 0) {
    if ($coll === 'settings' && $id === 'company' && st_cur() !== '' && !$deleted) return st_settings_write((array) $data, $user);
    return store_doc(st_coll($coll), $id, $data, $user, $deleted);
}
/* le même, par le nom de collection tel qu'il est rangé */
function store_doc($pc, $id, $data, $user, $deleted = 0) {
    if (function_exists('sbx_id') && sbx_id()) return sbx_write($pc, $id, $data, $user, $deleted);   // test : couche à part, base principale intacte
    $pdo = db(); $coll = st_split($pc)[0];
    $old = null;
    if (function_exists('log_doc_write') || in_array($coll, ['handovers', 'shiftItems'], true)) {   // historique des actions (api/log.php) ; shifts → roster
        $s = $pdo->prepare('SELECT data, deleted FROM ways_docs WHERE coll = ? AND id = ?'); $s->execute([$pc, $id]);
        if (($r = $s->fetch()) && !$r['deleted']) $old = json_decode($r['data'], true) ?: [];
    }
    $rev = next_rev();
    $json = json_encode((object) $data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $t = now_ms();
    $up = $pdo->prepare('UPDATE ways_docs SET data = ?, rev = ?, updated_at = ?, updated_by = ?, deleted = ? WHERE coll = ? AND id = ?');
    $up->execute([$json, $rev, $t, $user, $deleted, $pc, $id]);
    if ($up->rowCount() === 0) {
        $ins = $pdo->prepare('INSERT INTO ways_docs (coll, id, data, rev, updated_at, updated_by, deleted) VALUES (?, ?, ?, ?, ?, ?, ?)');
        $ins->execute([$pc, $id, $json, $rev, $t, $user, $deleted]);
    }
    if (function_exists('log_doc_write')) log_doc_write($coll, $id, $old, $deleted ? [] : (array) $data, $user, $deleted);
    if (in_array($coll, ['handovers', 'shiftItems'], true) && function_exists('shift_roster_sync')) shift_roster_sync($coll, $id, $old, $deleted ? [] : (array) $data, $user);   // le roster suit les personnes ajoutées aux shifts
    if (!$deleted && function_exists('dbx_on_write')) dbx_on_write($coll, $id, (array) $data);   // documents des véhicules → Dropbox (file d'attente)
    return $rev;
}

function doc_out($coll, $id, $row) {
    $d = json_decode($row['data'], true) ?: [];
    return ['coll' => $coll, 'id' => $id, 'rev' => (int) $row['rev'], 'updatedAt' => (int) $row['updated_at'],
            'deleted' => (bool) $row['deleted'], 'data' => $row['deleted'] ? null : $d];
}
