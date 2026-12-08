<?php
// Organismes (multi-clients). Chaque organisme a SES tables et SON dossier de fichiers :
//   - l'organisme principal (Challenge Technic sur my-145-station.com) garde les tables « ways_* » d'origine
//     et le dossier upload_dir de config.php → aucune migration ;
//   - un autre organisme a les mêmes tables avec son préfixe (ex. « o_beta_docs ») et le dossier « upload_dir-<slug> ».
// L'isolation est structurelle : toute requête SQL passe par TenantPDO, qui remplace « ways_<table> » par les tables
// de l'organisme de la requête. Aucun code métier ne choisit l'organisme lui-même.
//
// Registre (table st_orgs, commune) : slug (sous-domaine), code à 3 lettres (saisi sur le portail commun),
// nom, préfixe, adresses (hosts), statut (active|suspended). L'organisme principal y est inscrit d'office
// (Challenge Technic, slug 'challenge', code CHT ; slug modifiable par config.php 'main_org'), avec le préfixe ways_.
// L'organisme d'une requête vient de l'adresse appelée (Host). Adresse inconnue → organisme principal,
// sauf si config.php met 'main_org' => false (plateforme multi-clients : adresse inconnue refusée).
//
// Portail commun (éteint par défaut, réglé par la plateforme) : on tape le code à 3 lettres de son organisme,
// le portail renvoie vers <slug>.<orgDomain> (ex. challenge.my-145-station.com) où se font la connexion et le 2FA.
// Tant qu'il est éteint, rien ne change : seules les adresses inscrites (hosts) choisissent un organisme.
//
//  POST portal/lookup {code}     public : adresse de l'organisme (404 si le portail est éteint)
//  GET|PATCH platform/settings   {portalEnabled, portalHost, orgDomain}
//  GET  platform/orgs            liste des organismes  (clé d'accès de config.php, ou équipe de la plateforme avec 2FA)
//  POST platform/orgs            crée un organisme {slug, code, name, hosts[], kind?, adminName?, adminEmail?}
//  PATCH platform/orgs/{slug}    modifie {name, code, hosts[], status}

const ORG_MAIN_PREFIX = 'ways_';
// organisme n°1 de my-145-station.com (modifiable ensuite par platform/orgs)
const ORG_MAIN_SLUG = 'challenge';
const ORG_MAIN_CODE = 'CHT';
const ORG_MAIN_NAME = 'Challenge Technic';

class TenantPDO extends PDO {
    public $tprefix = ORG_MAIN_PREFIX;
    public function tq($sql) {
        if ($this->tprefix === ORG_MAIN_PREFIX) return $sql;
        $p = $this->tprefix;
        // tables de l'organisme ; les noms d'index SQLite sont globaux à la base → préfixés aussi
        return preg_replace(['/\bways_([a-z_]+)\b/', '/\bidx_([a-z_]+)\b/'], [$p . '$1', $p . 'idx_$1'], $sql);
    }
    #[\ReturnTypeWillChange]
    public function prepare($query, $options = []) { return parent::prepare($this->tq($query), $options); }
    #[\ReturnTypeWillChange]
    public function exec($statement) { return parent::exec($this->tq($statement)); }
    #[\ReturnTypeWillChange]
    public function query($query, $fetchMode = null, ...$args) {
        return $fetchMode === null ? parent::query($this->tq($query)) : parent::query($this->tq($query), $fetchMode, ...$args);
    }
}

/* réglages de la plateforme (communs à tous les organismes) */
function plat_table() {
    static $done = false; if ($done) return; $done = true;
    db()->exec('CREATE TABLE IF NOT EXISTS st_platform (k VARCHAR(64) NOT NULL PRIMARY KEY, v TEXT NOT NULL)');
}
function plat_get($k, $def = null) {
    plat_table();
    $st = db()->prepare('SELECT v FROM st_platform WHERE k = ?'); $st->execute([$k]);
    $r = $st->fetch(); return $r ? $r['v'] : $def;
}
function plat_set($k, $v) {
    plat_table();
    db()->prepare('DELETE FROM st_platform WHERE k = ?')->execute([$k]);
    db()->prepare('INSERT INTO st_platform (k, v) VALUES (?, ?)')->execute([$k, (string) $v]);
}
function portal_settings() {
    return ['portalEnabled' => plat_get('portal_enabled', '0') === '1', 'portalHost' => (string) plat_get('portal_host', ''), 'orgDomain' => (string) plat_get('org_domain', '')];
}

function org_registry_table() {
    static $done = false; if ($done) return; $done = true;
    db()->exec('CREATE TABLE IF NOT EXISTS st_orgs (slug VARCHAR(40) NOT NULL PRIMARY KEY, code VARCHAR(3) NULL, name VARCHAR(191) NOT NULL, prefix VARCHAR(32) NOT NULL, hosts TEXT NOT NULL, status VARCHAR(16) NOT NULL, created_at BIGINT NOT NULL, kind VARCHAR(16) NOT NULL DEFAULT \'client\')');
    try { db()->query('SELECT kind FROM st_orgs LIMIT 1'); } catch (Throwable $e) { db()->exec("ALTER TABLE st_orgs ADD COLUMN kind VARCHAR(16) NOT NULL DEFAULT 'client'"); }
    $m = cfg('main_org');
    if ($m === false) return;
    $st = db()->prepare('SELECT 1 FROM st_orgs WHERE prefix = ?'); $st->execute([ORG_MAIN_PREFIX]);
    if (!$st->fetch()) db()->prepare('INSERT INTO st_orgs (slug, code, name, prefix, hosts, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        ->execute([is_string($m) && preg_match('/^[a-z][a-z0-9]{1,19}$/', $m) ? $m : ORG_MAIN_SLUG, ORG_MAIN_CODE, ORG_MAIN_NAME, ORG_MAIN_PREFIX, '[]', 'active', now_ms()]);
}
function org_row($r) {
    return ['slug' => $r['slug'], 'code' => $r['code'] ?? null, 'name' => $r['name'], 'prefix' => $r['prefix'], 'hosts' => json_decode($r['hosts'], true) ?: [],
            'status' => $r['status'], 'createdAt' => (int) $r['created_at'], 'main' => $r['prefix'] === ORG_MAIN_PREFIX, 'kind' => ($r['kind'] ?? '') === 'platform' ? 'platform' : 'client'];
}
function org_main() {
    if (cfg('main_org') === false) return null;
    foreach (org_list() as $o) if ($o['main']) return $o;
    return null;
}
function org_list() {
    org_registry_table();
    $out = [];
    foreach (db()->query('SELECT * FROM st_orgs ORDER BY created_at, slug') as $r) $out[] = org_row($r);
    return $out;
}
function req_host() {
    $h = strtolower((string) ($_SERVER['HTTP_HOST'] ?? ''));
    return preg_replace('/:\d+$/', '', $h);
}
/* organisme de la requête (résolu une fois) */
function org_resolve() {
    $host = req_host();
    if ($host !== '') foreach (org_list() as $o) if (in_array($host, $o['hosts'], true)) return $o;
    // portail allumé : <slug>.<orgDomain> désigne l'organisme ; un sous-domaine inconnu est refusé
    $ps = portal_settings();
    if ($ps['portalEnabled'] && $ps['orgDomain'] !== '' && $host !== '' && str_ends_with($host, '.' . $ps['orgDomain'])) {
        $sub = substr($host, 0, -strlen('.' . $ps['orgDomain']));
        foreach (org_list() as $o) if ($o['slug'] === $sub) return $o;
        if ($sub !== 'www') return null;
    }
    return org_main();
}
function org_current() { return $GLOBALS['ORG'] ?? null; }
function org_bind(TenantPDO $pdo) {
    $o = org_resolve();
    if (!$o) fail(404, 'Unknown organisation');
    if ($o['status'] !== 'active') fail(403, 'This organisation is suspended');
    if (!preg_match('/^[a-z][a-z0-9_]{0,30}_$/', $o['prefix'])) fail(500, 'Invalid organisation prefix');
    $pdo->tprefix = $o['prefix'];
    $GLOBALS['ORG'] = $o;
}

/* dossier des fichiers de l'organisme */
function upload_dir() {
    db();   // organisme résolu
    $base = rtrim((string) cfg('upload_dir'), '/');
    $o = org_current();
    return (!$o || $o['prefix'] === ORG_MAIN_PREFIX) ? $base : $base . '-' . $o['slug'];
}

/* tables d'un nouvel organisme (les autres se créent d'elles-mêmes au premier usage) */
function org_provision($prefix) {
    $pdo = db(); $mysql = $pdo->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql';
    $eng = $mysql ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci' : '';
    $p = $prefix;
    $pdo->exec("CREATE TABLE IF NOT EXISTS {$p}docs (coll VARCHAR(64) NOT NULL, id VARCHAR(191) NOT NULL, data LONGTEXT NOT NULL, rev BIGINT NOT NULL, updated_at BIGINT NOT NULL, updated_by VARCHAR(191) NULL, deleted TINYINT(1) NOT NULL DEFAULT 0, PRIMARY KEY (coll, id))$eng");
    try { $pdo->exec("CREATE INDEX {$p}idx_rev ON {$p}docs (rev)"); } catch (Throwable $e) {}
    try { $pdo->exec("CREATE INDEX {$p}idx_coll_rev ON {$p}docs (coll, rev)"); } catch (Throwable $e) {}
    $pdo->exec("CREATE TABLE IF NOT EXISTS {$p}meta (k VARCHAR(64) NOT NULL PRIMARY KEY, v BIGINT NOT NULL)$eng");
    $st = $pdo->prepare("SELECT 1 FROM {$p}meta WHERE k = 'rev'"); $st->execute();
    if (!$st->fetch()) $pdo->exec("INSERT INTO {$p}meta (k, v) VALUES ('rev', 0)");
    $pdo->exec("CREATE TABLE IF NOT EXISTS {$p}files (id VARCHAR(64) NOT NULL PRIMARY KEY, name VARCHAR(255) NOT NULL, mime VARCHAR(127) NOT NULL, size BIGINT NOT NULL, created_at BIGINT NOT NULL, created_by VARCHAR(191) NULL)$eng");
}

function org_hosts_in($v) {
    $out = [];
    foreach ((array) $v as $h) {
        $h = strtolower(trim((string) $h));
        if ($h === '') continue;
        if (!preg_match('/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/', $h) || strlen($h) > 191) fail(400, "Invalid host: $h");
        $out[] = $h;
    }
    return array_values(array_unique($out));
}
/* code à 3 lettres (portail commun) : unique, majuscules ; vide = aucun */
function org_code_in($v, $except) {
    $c = strtoupper(trim((string) $v));
    if ($c === '') return null;
    if (!preg_match('/^[A-Z0-9]{3}$/', $c)) fail(400, 'Code: 3 letters or digits');
    foreach (org_list() as $o) if ($o['slug'] !== $except && $o['code'] === $c) fail(409, "Code already used by {$o['slug']}");
    return $c;
}
function org_host_taken($hosts, $except) {
    foreach (org_list() as $o) if ($o['slug'] !== $except && array_intersect($hosts, $o['hosts'])) return $o['slug'];
    return null;
}

function org_url($o) {
    $ps = portal_settings();
    if (($o['kind'] ?? '') === 'platform' && $o['hosts']) return 'https://' . $o['hosts'][0] . '/';   // console : sa propre adresse (.pro)
    if ($ps['orgDomain'] !== '') return 'https://' . $o['slug'] . '.' . $ps['orgDomain'] . '/';
    return $o['hosts'] ? 'https://' . $o['hosts'][0] . '/' : null;
}
/* portail commun : code à 3 lettres → adresse de l'organisme (public, avant la connexion) */
function portal_public_routes($route, $parts, $method) {
    if ($route !== 'portal') return;
    $ps = portal_settings();
    if (!$ps['portalEnabled']) fail(404, 'Portal not enabled');
    if (($parts[1] ?? '') !== 'lookup' || $method !== 'POST') fail(404, 'Route inconnue');
    $code = strtoupper(trim((string) (body_json()['code'] ?? '')));
    if (!preg_match('/^[A-Z0-9]{3}$/', $code)) fail(400, 'Enter your 3-letter organisation code');
    foreach (org_list() as $o) if ($o['code'] === $code && $o['status'] === 'active' && $o['kind'] === 'client' && ($url = org_url($o))) out(['ok' => true, 'code' => $code, 'name' => $o['name'], 'url' => $url]);
    usleep(300000);   // ralentit qui essaierait tous les codes
    fail(404, 'Unknown organisation code');
}

/* accès à la console : clé d'accès de config.php, ou membre de l'équipe de la plateforme (organisme de type
   « platform », ex. WAYS sur my-145-station.pro) avec la double authentification activée */
function platform_allowed($who) {
    if (($who['kind'] ?? '') === 'key') return true;
    if (($who['kind'] ?? '') !== 'session' || (org_current()['kind'] ?? '') !== 'platform') return false;
    $u = $who['user'] ?? [];
    return (int) ($u['active'] ?? 0) === 1 && function_exists('tfa_on') && tfa_on($u['id']);
}
/* exécute $fn dans les tables d'un autre organisme, puis revient */
function org_with($o, $fn) {
    $pdo = db(); $keepP = $pdo->tprefix; $keepO = $GLOBALS['ORG'] ?? null;
    $pdo->tprefix = $o['prefix']; $GLOBALS['ORG'] = $o;
    try { return $fn(); } finally { $pdo->tprefix = $keepP; $GLOBALS['ORG'] = $keepO; }
}
const ORG_SMTP_KEYS = ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_pass', 'smtp_from_name'];

function platform_routes($route, $parts, $method, $who) {
    if ($route !== 'platform') return;
    if (!platform_allowed($who)) fail(403, 'Platform access only');
    if (($parts[1] ?? '') === 'settings') {
        if ($method === 'GET') out(portal_settings());
        if ($method !== 'PATCH') fail(405, 'Méthode non permise');
        $b = body_json();
        if (array_key_exists('portalEnabled', $b)) plat_set('portal_enabled', $b['portalEnabled'] ? '1' : '0');
        foreach (['portalHost' => 'portal_host', 'orgDomain' => 'org_domain'] as $f => $k) if (array_key_exists($f, $b)) {
            $v = trim((string) $b[$f]);
            if ($v !== '') { $v = org_hosts_in([$v])[0]; }
            plat_set($k, $v);
        }
        out(['ok' => true] + portal_settings());
    }
    if (($parts[1] ?? '') !== 'orgs') fail(404, 'Route inconnue');
    org_registry_table();
    $slug = $parts[2] ?? null;
    if ($method === 'GET' && $slug === null) out(['orgs' => org_list(), 'current' => org_current()['slug'] ?? null]);
    $b = body_json();
    if ($method === 'POST' && $slug === null) {
        $slug = strtolower(trim((string) ($b['slug'] ?? '')));
        if (!preg_match('/^[a-z][a-z0-9]{1,19}$/', $slug)) fail(400, 'Slug: 2 to 20 lowercase letters or digits, starting with a letter');
        foreach (org_list() as $o) if ($o['slug'] === $slug) fail(409, 'Slug already used');
        $name = trim((string) ($b['name'] ?? '')); if ($name === '') fail(400, 'Name required');
        $kind = ($b['kind'] ?? 'client') === 'platform' ? 'platform' : 'client';
        if ($kind === 'platform') foreach (org_list() as $o) if ($o['kind'] === 'platform') fail(409, "Platform team already exists: {$o['slug']}");
        $code = $kind === 'platform' ? null : org_code_in($b['code'] ?? null, '');
        $adm = null;
        if (!empty($b['adminName']) || !empty($b['adminEmail'])) {
            $an = trim(preg_replace('/\s+/u', ' ', (string) ($b['adminName'] ?? ''))); $ae = trim((string) ($b['adminEmail'] ?? ''));
            if ($an === '' || !filter_var($ae, FILTER_VALIDATE_EMAIL)) fail(400, 'First administrator: name and valid e-mail required');
            $adm = ['name' => mb_substr($an, 0, 191), 'email' => mb_substr($ae, 0, 191)];
        }
        $hosts = org_hosts_in($b['hosts'] ?? []);
        if ($t = org_host_taken($hosts, '')) fail(409, "Host already used by $t");
        $prefix = 'o_' . $slug . '_';
        org_provision($prefix);
        db()->prepare('INSERT INTO st_orgs (slug, code, name, prefix, hosts, status, created_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$slug, $code, mb_substr($name, 0, 191), $prefix, json_encode($hosts), 'active', now_ms(), $kind]);
        // mise en route : même boîte d'envoi des codes que l'organisme d'où l'on crée, premier administrateur
        $smtp = []; foreach (ORG_SMTP_KEYS as $k) { $v = kv_get($k); if ($v !== null && $v !== '') $smtp[$k] = $v; }
        $new = ['slug' => $slug, 'code' => $code, 'name' => $name, 'prefix' => $prefix, 'hosts' => $hosts, 'status' => 'active', 'kind' => $kind, 'main' => false];
        org_with($new, function () use ($smtp, $adm) {
            auth_tables();
            foreach ($smtp as $k => $v) kv_set($k, $v);
            if ($adm) db()->prepare('INSERT INTO ways_users (id, name, email, role, active, created_at) VALUES (?, ?, ?, ?, 1, ?)')
                ->execute(['u' . bin2hex(random_bytes(6)), $adm['name'], $adm['email'], 'admin', now_ms()]);
        });
        $dir = rtrim((string) cfg('upload_dir'), '/') . '-' . $slug;
        if (!is_dir($dir)) @mkdir($dir, 0750, true);
        if (is_dir($dir)) @file_put_contents($dir . '/.htaccess', "Require all denied\n");
        out(['ok' => true, 'org' => org_row(['slug' => $slug, 'code' => $code, 'name' => $name, 'prefix' => $prefix, 'hosts' => json_encode($hosts), 'status' => 'active', 'created_at' => now_ms(), 'kind' => $kind]), 'url' => org_url($new), 'admin' => (bool) $adm, 'mail' => (bool) $smtp]);
    }
    if ($method === 'PATCH' && $slug !== null) {
        $cur = null; foreach (org_list() as $o) if ($o['slug'] === $slug) $cur = $o;
        if (!$cur) fail(404, 'Unknown organisation');
        $name = array_key_exists('name', $b) ? trim((string) $b['name']) : $cur['name']; if ($name === '') fail(400, 'Name required');
        $hosts = array_key_exists('hosts', $b) ? org_hosts_in($b['hosts']) : $cur['hosts'];
        if ($t = org_host_taken($hosts, $slug)) fail(409, "Host already used by $t");
        $code = array_key_exists('code', $b) && $cur['kind'] === 'client' ? org_code_in($b['code'], $slug) : $cur['code'];
        $status = array_key_exists('status', $b) ? (string) $b['status'] : $cur['status'];
        if (!in_array($status, ['active', 'suspended'], true)) fail(400, 'Status: active or suspended');
        if ($status === 'suspended' && (org_current()['slug'] ?? '') === $slug && ($who['kind'] ?? '') !== 'key') fail(409, 'You cannot suspend the organisation you are signed in to');
        db()->prepare('UPDATE st_orgs SET name = ?, code = ?, hosts = ?, status = ? WHERE slug = ?')->execute([mb_substr($name, 0, 191), $code, json_encode($hosts), $status, $slug]);
        out(['ok' => true]);
    }
    fail(405, 'Méthode non permise');
}
