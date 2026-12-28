<?php
// Assistant IA (Claude, API Anthropic) — bureau et administrateurs uniquement, en lecture seule.
// Il consulte les données de l'outil avec des outils (recherche, fiche, totaux) et prépare des textes
// (emails, résumés…) ; il ne crée ni ne modifie rien. La clé API reste sur le serveur (ways_kv).
//
//  GET  assistant/status                         configuré ?, modèle, plafond, consommation du mois
//  POST assistant/config {key,model,cap}         administrateurs
//  POST assistant/test                           administrateurs
//  POST assistant/chat {messages}                → {messages, text, more?} ; le navigateur renvoie messages tels quels
//
// Boucle d'outils limitée dans le temps : si elle n'est pas finie, la réponse contient more:true et le navigateur
// rappelle avec les messages reçus (la conversation reste dans le navigateur, rien n'est conservé sur le serveur).

const AI_MODELS = [
    'claude-sonnet-5-5' => ['Claude Sonnet 5.5 (recommandé)', 2.0, 10.0],
    'claude-haiku-5-5'  => ['Claude Haiku 5.5 (économique)', 0.10, 0.50],
    'claude-opus-5-5'   => ['Claude Opus 5.5 (le plus capable)', 4.0, 20.0],
];
const AI_VDOC_TYPES = ['assurance' => 'Assurance', 'ct' => 'Contrôle technique', 'immat' => "Certificat d'immatriculation", 'coc' => 'Certificat de conformité',
    'badge' => 'Badge aéroport', 'leasing' => 'Contrat de leasing / location', 'autre' => 'Autre document'];
require_once __DIR__ . '/rosterx.php';
const AI_FILE_MAX = 15 * 1048576;
const AI_FILE_TURNS = 12;     // questions pendant lesquelles le dernier fichier joint reste lu en entier
const AI_FILE_RECENT = 8;     // fichiers joints récents que Huginn peut relire (read_attachment)
const AI_DEFAULT_MODEL = 'claude-sonnet-5-5';
const AI_BUDGET = 40;          // secondes de travail par appel avant de rendre la main au navigateur
const AI_MAX_STEPS = 30;       // tours d'outils par question (sur l'ensemble des reprises)
const AI_HIDDEN = ['settings', 'userPrefs'];
const AI_NAME = 'Huginn';
// collections que Huginn peut écrire (droits d'un employé Bureau, vérifiés par perm_write comme pour une personne)
const AI_WRITABLE = ['staff', 'stations', 'roster', 'handovers', 'shiftItems', 'chargeLines', 'partMoves', 'inspections', 'needs', 'situations', 'expiries', 'forms', 'contacts', 'instructions', 'travel', 'hotels', 'aircraft', 'actypes', 'clients', 'products', 'vehicles', 'vehEvents', 'faults', 'driverLogs', 'tires', 'tools', 'labs', 'adminDocs', 'adminFolders', 'notes', 'links'];
const AI_MAX_WRITES = 25;   // jamais exposées telles quelles à l'assistant
const AI_LABELS = [
    'staff' => "personnel de tout l'organisme, commun à toutes les stations, modifiable seulement par Headquarters ou un administrateur système (stations = codes des stations où la personne travaille, vide = station principale, plusieurs = personne mobile ; name, function, employer, email, phone, licences [{cat, number, expires}], typeRatings [{t: type (code de la base actypes), m: modèle ou vide = tous, e: moteur ou vide = tous, lic: E+I (E EASA, I approbation israélienne, F FAA), crs: true si autorisation compagnie de signer}] — approvals [{code, label, types: [] = tous les types}] = approvals généraux — ratings est recalculé, ne l'écris pas, docs [{type, number, expires}] = visas, permis de travail, badges, examens…)",
    'stations' => 'autres stations de l\'organisme (id = code IATA, donne code à la création ; name, icao, timeZone ex. Europe/Brussels, active) ; la station principale est dans les réglages, pas ici. Créer ou modifier : Headquarters ou administrateur système',
    'roster' => "roster de la station, un document par personne et par mois (id <staffId>_<AAAA-MM>, staffId, month, days {jour du mois: {c = code, start, end, note}}). Codes : D jour 08-20, N nuit 20-08, D/N jour ou nuit à affecter, C horaire libre (start-end), T jour de voyage, TLV à la station sans shift, OJT/TRNG formation, OFF repos, UFC = Unforeseen Circumstances (imprévu : la personne ne vient pas, absente, pas un code de station), code de 3 lettres d'une autre station = détaché / Flying Spanner ; duty = cadre fm (Flying Spanner, noir ; « flight mech » = ancien nom de Flying Spanner, même chose) ou out (outstation, bleu) ; fiches des déplacements dans travel (kind duty : legs, hotels, taxis, out/back)",
    'handovers' => 'fiches de shift (id <date>-<clé du shift, ex. day|evening|night selon le découpage> : foreman, extra, checks Station Control, out/in = remise et reprise du shift)',
    'shiftItems' => 'lignes des shifts (ho = id du shift ; kind visit = avion : reg, acType, arr, dep UTC, crs, mech = staffIds, tasks = Tech Log [{text défaut/tâche, action, logPage, wo, techs [{id, h}], job (id of a Standard job de settings.company.jobTypes: Daily, Transit…, hours and price are fixed there, NEVER put h or mhrs on it), mhrs} ; sp = tâche spéciale non maintenance (ex. COMAT offload) : text + spDone ; chaque tâche que tu écris est marquée « encodée par Huginn – à vérifier » : une personne doit la valider avant la remise du shift, tu ne peux pas la valider toi-même], planned, done, mhrs = textes recalculés depuis tasks, atl = LogBook n° arrivée, open ; kind todo = travail non terminé ; kind equip = matériel : user, item, qty)',
    'travel' => 'voyages du personnel (kind flight|hotel|duty, staffId, status booked|cancel ; vol : role pos (Duty Positioning) | fs (Flying Spanner : clientId, reg, fsMode operated|covered, alsoPos), legs [{date, from, to, airline, flightNo, dep, arr, files}], date, from, to, flightNo, pnr, dir in|out, files, costs [{what, note, amount, currency, files}] ; hôtel : hotelId, checkIn, checkOut, room, conf ; cost, currency). Vols : écris-les avec save_flight',
    'aircraft' => 'avions servis par la station (reg = immatriculation, clientId = compagnie, acType, variant = modèle, engines = moteur, modeS = code Mode S hex (choisis dans actypes), licRule = conditions pour signer, arbre {op: "and"|"or", items: [code | sous-arbre]} avec les codes des catégories de settings.condCats (par défaut E, I, F sur le Type Rating ; B1, B2, A, C sur la licence), licences = codes « Type Rating » de licRule, amosRef, active, notes) — la maintenance et la navigabilité restent dans AMOS',
    'actypes' => "types d'appareils, base en arbre (maker = fabricant, code ex. B747, name, models [{name ex. -400, engines [..]}])",
    'hotels' => 'hôtels du personnel (name, address, contact, phone, email, rate, currency)',
    'partMoves' => 'Parts Transfers de la station (dir in|out, kind, status prep = In preparation | onboard = On board | offloaded = Offloaded | sent = expédié par transporteur | received = Received, reçue par le magasinier | cancel ; onboardAt/onboardBy, offloadedAt/offloadedBy, receivedAt/receivedBy à remplir avec le statut, aog, pn, desc, serial, qty, cond, cert, certNo, amosRef, from, to, reg = avion, flight + fltDate = vol qui transporte la pièce, aircraftFromShift = avion du shift reconnu par le vol, carrier, awb, eta, files = photos et pièces jointes {fileId, name}) ; stockNo = lot du stock d\'où vient la pièce',
    'inspections' => 'Part Receiving Inspection, contrôle à la réception d\'une pièce (EASA 145.A.42). Brouillon depuis un document (photo ou PDF d\'un Form 1, 8130-3, CoC, certificat d\'étalonnage) : toujours prepare_inspection. Champs : cls component|standard|material|tool (tool = outil revenu d\'étalonnage : toolId, pn = toolNo, desc = name, serial, supplier = laboratoire, certNo, cert = Calibration certificate, calDate, calDue, calResult conforme|ajuste|non_conforme), pn, desc, serial, batch, qty, unit, cert (EASA Form 1|FAA 8130-3|TCCA Form One|CAAI Form 1|CoC|Other), certNo, certDate, certOrg = organisme émetteur et n° d\'agrément, certStatus = case 11, certRemarks = case 12, spec, supplier, amosRef, dn = bon de livraison, reg, date AAAA-MM-JJ, expires, moveId = transfert lié. no et status sont donnés par le serveur. Jamais checks, decision ni reason, et jamais de signature : une personne autorisée contrôle, décide et signe. Une fiche signée est verrouillée',
    'stock' => 'Parts Stock, stock de pièces de la station, une ligne par lot et par emplacement (no = n° de lot ST-…, pn, desc, serial, batch, qty = quantité présente, 0 = plus rien ici, unit, location = code de l\'emplacement, cond S = serviceable | Q = quarantaine | U = unserviceable, expires = date limite, cert, certNo, inspNo = inspection de réception, opening = déjà en magasin avant l\'outil, owner, holdReason). Pour entrer, déplacer, sortir, rendre ou compter : stock_movement, jamais create_record ni update_record. Utilisable = cond S, qty > 0 et expires non dépassé. Plusieurs lots : propose d\'abord celui qui expire le plus tôt',
    'stockTx' => 'journal des mouvements du stock de pièces, écrit par stock_movement (at, type receive|opening|move|hold|release|issue|return|count|direct, no = n° de lot, pn, serial, batch, qty, delta, from et to = codes d\'emplacement, kind aircraft|station|supplier|shop|scrap, reg = avion, ref, reason, by)',
    'stockLocs' => 'emplacements du stock de pièces (code, store = magasin, rack, shelf, bin, kind serviceable|quarantine|unserviceable, name)',
    'stockParts' => 'stock minimum par P/N (pn, desc, min, unit) ; à comparer au total utilisable de stock pour ce pn',
    'needs' => 'Station Needs, besoins de la station (title, cat tooling|consumable|equipment|it|ppe|office|other, qty, unit, prio low|normal|urgent|aog, reason, by = staffId demandeur, neededBy, toolId, supplier, ref, cost, currency, status asked|approved|ordered|received|refused, history [{at, by, status, note}]) ; approuver/refuser/commander = Station Lead ou bureau',
    'situations' => "situations anormales à ramener à la normale (kind toolLoan|toolBorrow|equipment|facility|vehicle|staff|other, title, toolId, party = à qui / de qui, contact, by = staffId, since, dueBack, status open|closed, showInShift = affichée dans la page Shift, history [{at, by, text}], closedAt, closeNote)",
    'expiries' => 'échéances de la station hors personnel, outillage et véhicules (title, cat approval|airport|insurance|gse|safety|contract|training|other, expires, ref, issuer, owner = staffId responsable du renouvellement, notes)',
    'contacts' => 'contacts de la station (cat emergency|company|airport|authority|customers|suppliers|other, org, role, name, phone, phone2, email, hours, notes, order) ; id "form" = en-tête du formulaire (kind form, no, rev, revDate, approval, title)',
    'forms' => 'formulaires approuvés par l\'autorité (no = n° du formulaire, title, rev, revDate, cat moe|maint|quality|hr|tools|stores|station|other, approval, url = lien OneDrive, file, notes = quand l\'utiliser, active)',
    'instructions' => 'consignes du Station Lead (title, body, fns = fonctions visées, vide = tout le monde, important, due, at, by, archived, acks {staffId: {at, name}} = signatures « lu et compris » ; ne jamais signer à la place de quelqu\'un)',
    'chargeLines' => 'lignes de Charge Sheet (date, company, reg, rotation, type, workType, description, qty, unit, price, currency, reviewed, invoiced) ; montant = qty × price',
    'clients' => 'clients (compagnies aériennes servies par la station : name, code court, icao = code compagnie OACI ex. CHG, iata = code IATA ex. 5C (FIDS), fidsAll = tous ses vols au FIDS, regPrefixes…)', 'products' => 'articles et prix (tarifs des Charge Sheets)',
    'vehicles' => 'véhicules', 'vehEvents' => 'entretiens et événements véhicules', 'faults' => 'pannes signalées sur les véhicules', 'driverLogs' => 'prises en charge de véhicules', 'tires' => 'pneus',
    'tools' => 'outillage de la station (étalonnage)', 'labs' => "laboratoires d'étalonnage", 'adminDocs' => 'documents administratifs', 'adminFolders' => 'dossiers administratifs',
    'links' => 'liens utiles',
    'notes' => "notes (title, body, labels, color, team = note d'équipe sinon note personnelle de la personne qui te parle, links = liens vers des fiches {coll, id, label}, files = pièces jointes)",
];

function aik($k, $d = '') { $v = kv_get($k); return $v === null ? $d : $v; }
function ai_model() { $m = aik('ai_model', AI_DEFAULT_MODEL); return isset(AI_MODELS[$m]) ? $m : AI_DEFAULT_MODEL; }
function ai_base() { return rtrim(aik('ai_base', 'https://api.anthropic.com'), '/'); }
function ai_usage() { return json_decode(aik('ai_usage_' . gmdate('Y-m'), '{}'), true) ?: ['in' => 0, 'out' => 0, 'usd' => 0, 'q' => 0]; }
function ai_cap() { $c = (float) aik('ai_cap', '30'); return $c > 0 ? $c : 30.0; }

function ai_request($body) {
    $ch = curl_init(ai_base() . '/v1/messages');
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_POST => true, CURLOPT_TIMEOUT => 90, CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_POSTFIELDS => json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
        CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'x-api-key: ' . aik('ai_key'), 'anthropic-version: 2023-06-01']]);
    $res = curl_exec($ch); $st = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE); $err = curl_error($ch); curl_close($ch);
    if ($res === false) throw new RuntimeException("Assistant injoignable : $err");
    $d = json_decode($res, true);
    if ($st >= 400 || !is_array($d)) {
        $m = is_array($d) ? (string) ($d['error']['message'] ?? '') : '';
        $hint = $st === 401 ? ' — vérifiez la clé API dans Paramètres.' : ($st === 429 ? ' — trop de demandes, réessayez dans un instant.' : ($st === 529 || $st === 503 ? ' — service momentanément surchargé, réessayez.' : ''));
        throw new RuntimeException("Assistant : " . ($m ?: "erreur HTTP $st") . $hint, $st);
    }
    $u = $d['usage'] ?? [];
    [, $pin, $pout] = AI_MODELS[ai_model()];
    $in = (int) ($u['input_tokens'] ?? 0) + (int) ($u['cache_creation_input_tokens'] ?? 0) * 1.25 + (int) ($u['cache_read_input_tokens'] ?? 0) * 0.1;
    $out = (int) ($u['output_tokens'] ?? 0);
    $us = ai_usage();
    $us['in'] += (int) $in; $us['out'] += $out; $us['usd'] = round($us['usd'] + $in / 1e6 * $pin + $out / 1e6 * $pout, 4);
    kv_set('ai_usage_' . gmdate('Y-m'), json_encode($us));
    return $d;
}

/* ---------- données exposées à l'assistant (vue du rôle, champs utiles, valeurs calculées) ---------- */
function ai_colls($role) {
    $out = [];
    foreach (array_keys(AI_LABELS) as $c) {
        if (in_array($c, AI_HIDDEN, true) || !in_array($c, collections(), true)) continue;
        if ($role === 'terrain' && in_array($c, TERRAIN_HIDDEN, true)) continue;
        $out[] = $c;
    }
    return $out;
}
function ai_ctx() {
    static $memo = []; if (isset($memo[st_cur()])) return $memo[st_cur()];   // par station
    $c = ['clients' => [], 'vehicles' => []];
    foreach (coll_docs('clients') as $id => $d) $c['clients'][$id] = (string) ($d['name'] ?? '');
    foreach (coll_docs('vehicles') as $id => $d) $c['vehicles'][$id] = trim(($d['plate'] ?? '') . ' ' . ($d['model'] ?? ''));
    return $memo[st_cur()] = $c;
}
/* transfert de pièce sans immat : avion du shift qui a ce vol (n° d'arrivée ou « DEP … » dans les notes) autour de la date du vol */
function pm_flt($f) { $x = preg_replace('/[\s-]+/', '', strtoupper((string) $f)); return preg_match('/^([A-Z0-9]{2})([A-Z]?)0*(\d{1,4}[A-Z]?)$/', $x, $m) ? $m[1] . $m[2] . $m[3] : $x; }
function pm_reg_from_shift($d) {
    $fl = pm_flt($d['flight'] ?? ''); $dt = (string) ($d['fltDate'] ?? ''); if ($fl === '' || $dt === '') return '';
    foreach (coll_docs('shiftItems') as $x) {
        if (($x['kind'] ?? '') !== 'visit' || !empty($x['target']) || empty($x['reg'])) continue;
        $day = substr((string) ($x['ho'] ?? ''), 0, 10); if ($day === '' || abs(strtotime($day) - strtotime($dt)) > 86400 * 1.5) continue;
        $fls = [pm_flt($x['flight'] ?? '')]; if (preg_match_all('/\bDEP\s+([A-Z0-9]{2}[A-Z]?\s?\d{1,4}[A-Z]?)/i', (string) ($x['notes'] ?? ''), $mm)) foreach ($mm[1] as $f) $fls[] = pm_flt($f);
        if (in_array($fl, $fls, true)) return (string) $x['reg'];
    }
    return '';
}
/* enregistrement allégé + champs calculés (noms liés) */
function ai_record($coll, $id, $d, $full = false) {
    $c = ai_ctx();
    $fl = fn($fs) => array_map(fn($f) => ['fileId' => $f['id'] ?? '', 'name' => $f['name'] ?? ''], array_values((array) $fs));
    $nf = in_array($coll, ['notes', 'partMoves', 'inspections', 'travel'], true) ? $fl($d['files'] ?? []) : null;
    if ($coll === 'travel') {   // pièces jointes d'un leg ou d'un frais : noms et fileId
        if (is_array($d['legs'] ?? null)) foreach ($d['legs'] as $i => $l) if (is_array($l) && !empty($l['files'])) $d['legs'][$i]['files'] = $fl($l['files']);
        if (is_array($d['costs'] ?? null)) foreach ($d['costs'] as $i => $c) if (is_array($c) && !empty($c['files'])) $d['costs'][$i]['files'] = $fl($c['files']);
    }
    if ($coll === 'partMoves' && empty($d['reg']) && ($ar = pm_reg_from_shift($d))) $d['aircraftFromShift'] = $ar;   // vol reconnu sur une ligne d'avion du shift
    if ($coll === 'stock') { $d['location'] = (string) (sign_doc('stockLocs', (string) ($d['locId'] ?? ''))['code'] ?? ''); unset($d['locId']); }
    unset($d['_rev'], $d['pdfFileId'], $d['files'], $d['raw']);
    if ($nf) $d['files'] = $nf;   // pièces jointes d'une note, d'un transfert de pièce ou d'un voyage : noms et fileId (pas le contenu)
    $r = ['id' => $id] + $d;
    if (!empty($d['clientId'])) $r['clientName'] = $c['clients'][$d['clientId']] ?? null;
    if (!empty($d['vehicleId'])) $r['vehicle'] = $c['vehicles'][$d['vehicleId']] ?? null;
    $j = json_encode($r, JSON_UNESCAPED_UNICODE);
    if (!$full && strlen($j) > 2500) { foreach ($r as $k => $v) if (is_array($v) && strlen(json_encode($v)) > 600) $r[$k] = '(…)'; }
    return $r;
}
function ai_rows($role, $coll) {
    if (!in_array($coll, ai_colls($role), true)) throw new RuntimeException("Collection inconnue ou non autorisée : $coll");
    $rows = [];
    foreach (coll_docs($coll) as $id => $d) { $v = perm_view($role, $coll, $d, (string) $id); if ($v !== null) $rows[$id] = $v; }
    return $rows;
}
function ai_date($d) { foreach (['date', 'start', 'at', 'receivedAt', 'dueDate', 'createdAt'] as $k) if (!empty($d[$k]) && is_string($d[$k])) return substr($d[$k], 0, 10); return ''; }
function ai_filter($role, $in) {
    $coll = (string) ($in['collection'] ?? '');
    $rows = ai_rows($role, $coll);
    $q = mb_strtolower(trim((string) ($in['query'] ?? '')));
    $words = $q === '' ? [] : preg_split('/\s+/u', $q);
    $from = (string) ($in['date_from'] ?? ''); $to = (string) ($in['date_to'] ?? '');
    $eq = (array) ($in['where'] ?? []);
    $out = [];
    foreach ($rows as $id => $d) {
        $dt = ai_date($d);
        if ($from !== '' && ($dt === '' || $dt < $from)) continue;
        if ($to !== '' && ($dt === '' || $dt > $to)) continue;
        $ok = true;
        foreach ($eq as $k => $v) { $x = $d[$k] ?? null; if (is_bool($v) ? (bool) $x !== $v : (string) $x !== (string) $v) { $ok = false; break; } }
        if (!$ok) continue;
        if ($words) {
            $hay = mb_strtolower(json_encode(ai_record($coll, $id, $d), JSON_UNESCAPED_UNICODE));
            foreach ($words as $w) if (mb_strpos($hay, $w) === false) { $ok = false; break; }
            if (!$ok) continue;
        }
        $out[$id] = $d;
    }
    uasort($out, fn($a, $b) => strcmp(ai_date($b), ai_date($a)));
    return [$coll, $out];
}
function ai_num($coll, $id, $d, $field) {
    $v = $d; foreach (explode('.', $field) as $p) { if (!is_array($v) || !array_key_exists($p, $v)) return 0; $v = $v[$p]; }
    return is_numeric($v) ? (float) $v : 0;
}

function ai_tool($role, $name, $in) {
    switch ($name) {
        case 'search_records': {
            [$coll, $rows] = ai_filter($role, $in);
            $lim = max(1, min(60, (int) ($in['limit'] ?? 25)));
            $list = []; foreach (array_slice($rows, 0, $lim, true) as $id => $d) $list[] = ai_record($coll, $id, $d);
            return ['collection' => $coll, 'total_matches' => count($rows), 'returned' => count($list), 'records' => $list];
        }
        case 'aircraft_check': {
            $hit = fc_resolve_reg((string) ($in['reg'] ?? ''));
            if (count($hit) !== 1) return $hit ? ['choose_one' => $hit] : ['error' => 'Unknown short registration: ask for the full one.'];
            $c = get_doc('settings', 'company'); $set = $c ? (json_decode($c['data'], true) ?: []) : [];
            return flight_check($hit[0], (string) ($set['stationCode'] ?? 'TLV')) + ['times' => 'All times are UTC: give them in station local time (and the airport LT when useful). Each value has its source (src).'];
        }
        case 'flight_status': {
            /* Travel legs with the same flight numbers (±2 days), so the delay is measured against the planned local times */
            $nos = array_map('fr24_norm_flight', array_merge((array) ($in['flights'] ?? []), [(string) ($in['flight'] ?? '')])); $legs = []; $day = (string) ($in['date'] ?? '') ?: gmdate('Y-m-d');
            $tid = (string) ($in['travelId'] ?? '');
            foreach (coll_docs('travel') as $id => $f) {
                if (($f['kind'] ?? '') !== 'flight' || !empty($f['deleted'])) continue;
                $L = (array) ($f['legs'] ?? []); if (!$L && !empty($f['flightNo'])) $L = [['date' => $f['date'] ?? '', 'from' => $f['from'] ?? '', 'to' => $f['to'] ?? '', 'flightNo' => $f['flightNo'], 'dep' => $f['dep'] ?? '', 'arr' => $f['arr'] ?? '']];
                foreach ($L as $l) { $l = (array) $l; $no = fr24_norm_flight($l['flightNo'] ?? ''); if ($no === '' || ($l['type'] ?? '') !== '' && ($l['type'] ?? '') !== 'flight') continue;
                    if ($tid !== '' ? $id !== $tid : (!in_array($no, $nos, true) || abs(strtotime((string) ($l['date'] ?? '')) - strtotime($day)) > 2 * 86400)) continue;
                    $p = get_doc('staff', (string) ($f['staffId'] ?? '')); $pn = $p ? ((json_decode($p['data'], true) ?: [])['name'] ?? '') : '';
                    $legs[] = $l + ['travelId' => $id, 'who' => $pn]; if ($tid !== '') $nos[] = $no; }
            }
            return flight_status(array_values(array_filter($nos)), $day, $legs);
        }
        case 'get_record': {
            $coll = (string) ($in['collection'] ?? '');
            $rows = ai_rows($role, $coll); $id = (string) ($in['id'] ?? '');
            if (!isset($rows[$id])) return ['error' => 'Introuvable'];
            return ai_record($coll, $id, $rows[$id], true);
        }
        case 'aggregate': {
            [$coll, $rows] = ai_filter($role, $in);
            $sum = (string) ($in['sum_field'] ?? ''); $by = (string) ($in['group_by'] ?? '');
            $g = [];
            foreach ($rows as $id => $d) {
                $r = ai_record($coll, $id, $d);
                $key = $by === '' ? 'total' : ($by === 'month' ? substr(ai_date($d), 0, 7) : ($by === 'year' ? substr(ai_date($d), 0, 4) : (is_scalar($r[$by] ?? null) ? (string) $r[$by] : '(vide)')));
                $g[$key] = $g[$key] ?? ['count' => 0, 'sum' => 0];
                $g[$key]['count']++;
                if ($sum !== '') $g[$key]['sum'] = round($g[$key]['sum'] + ai_num($coll, $id, $d, $sum), 2);
            }
            if ($by !== '') uasort($g, fn($a, $b) => $sum !== '' ? abs($b['sum']) <=> abs($a['sum']) : $b['count'] <=> $a['count']);
            if ($sum === '') foreach ($g as &$x) unset($x['sum']); unset($x);
            return ['collection' => $coll, 'matches' => count($rows), 'groups' => array_slice($g, 0, 80, true)];
        }
    }
    return ['error' => "Outil inconnu : $name"];
}

function ai_tools($role) {
    $colls = ai_colls($role);
    $filters = [
        'collection' => ['type' => 'string', 'enum' => $colls],
        'query' => ['type' => 'string', 'description' => 'Mots à retrouver (tous) dans la fiche, y compris les noms de client et de véhicule. Vide = tout.'],
        'date_from' => ['type' => 'string', 'description' => 'AAAA-MM-JJ inclus (date principale de la fiche)'],
        'date_to' => ['type' => 'string', 'description' => 'AAAA-MM-JJ inclus'],
        'where' => ['type' => 'object', 'description' => 'Égalités exactes sur des champs, ex. {"status":"in_service"}'],
    ];
    $st = $GLOBALS['ST_ALLOWED'] ?? [];
    return [
        ...(count($st) > 1 ? [['name' => 'use_station', 'description' => "Ouvre une autre station de l'organisme : tous les outils suivants (lecture et écriture : roster, shifts, stock, outillage, véhicules, voyages…) portent alors sur elle. Seulement une station que la personne peut ouvrir. Pour comparer plusieurs stations, ouvre-les l'une après l'autre. staff, clients et avions sont communs : pas besoin de changer de station pour eux.",
         'input_schema' => ['type' => 'object', 'properties' => ['station' => ['type' => 'string', 'enum' => array_values($st)]], 'required' => ['station']]]] : []),
        ['name' => 'search_records', 'description' => "Cherche des fiches de l'outil, les plus récentes d'abord. Renvoie aussi le nombre total de correspondances.",
         'input_schema' => ['type' => 'object', 'properties' => $filters + ['limit' => ['type' => 'integer', 'description' => 'max 60, défaut 25']], 'required' => ['collection']]],
        ['name' => 'get_record', 'description' => "Fiche complète (toutes les lignes, tous les champs).",
         'input_schema' => ['type' => 'object', 'properties' => ['collection' => ['type' => 'string', 'enum' => $colls], 'id' => ['type' => 'string']], 'required' => ['collection', 'id']]],
        ['name' => 'create_record', 'description' => "Crée une fiche dans l'outil (droits d'un employé Bureau). Regarde d'abord une fiche existante de la même collection avec get_record pour reprendre exactement sa structure (noms de champs, identifiants liés comme clientId ou vehicleId). Roster : une fiche par personne et par mois, l'identifiant <staffId>_<AAAA-MM> est donné automatiquement à partir de staffId et month ; si elle existe déjà, utilise update_record.",
         'input_schema' => ['type' => 'object', 'properties' => ['collection' => ['type' => 'string', 'enum' => array_values(array_intersect(AI_WRITABLE, $colls))], 'data' => ['type' => 'object']], 'required' => ['collection', 'data']]],
        ['name' => 'update_record', 'description' => "Modifie une fiche : seuls les champs donnés dans changes sont remplacés (valeur null = champ retiré). Pour un tableau (lignes, documents…), renvoie le tableau complet.",
         'input_schema' => ['type' => 'object', 'properties' => ['collection' => ['type' => 'string', 'enum' => array_values(array_intersect(AI_WRITABLE, $colls))], 'id' => ['type' => 'string'], 'changes' => ['type' => 'object']], 'required' => ['collection', 'id', 'changes']]],
        ['name' => 'add_vehicle_document', 'description' => "Range un fichier joint (fileId) dans la fiche d'un véhicule. Le document précédent du même type passe automatiquement dans « Anciens documents » ; pour l'assurance et le contrôle technique, l'échéance du véhicule est mise à jour.",
         'input_schema' => ['type' => 'object', 'properties' => [
            'vehicleId' => ['type' => 'string'], 'fileId' => ['type' => 'string'], 'docType' => ['type' => 'string', 'enum' => array_keys(AI_VDOC_TYPES)],
            'name' => ['type' => 'string'], 'number' => ['type' => 'string'], 'issued' => ['type' => 'string', 'description' => 'AAAA-MM-JJ'], 'expires' => ['type' => 'string', 'description' => 'AAAA-MM-JJ'], 'note' => ['type' => 'string']],
          'required' => ['vehicleId', 'fileId', 'docType']]],
        ['name' => 'add_part_file', 'description' => "Joint un fichier (fileId, ex. une photo reçue sur WhatsApp : « Fichier joint : … · fileId … ») à un transfert de pièce (partMoves). Utilise-le pour toute photo ou pièce jointe d'un transfert (pas update_record).",
         'input_schema' => ['type' => 'object', 'properties' => ['partMoveId' => ['type' => 'string'], 'fileId' => ['type' => 'string']], 'required' => ['partMoveId', 'fileId']]],
        ['name' => 'prepare_inspection', 'description' => "Prépare (ou complète, avec id) le brouillon d'une réception de pièce ou d'outil (Part Receiving Inspection) à partir de ce que tu as LU sur ses documents, et y joint les fichiers. Une fiche par pièce : si le certificat couvre plusieurs lignes ou plusieurs S/N, un appel par ligne. Ne donne que les champs lisibles : laisse de côté ce qui est illisible ou absent, ne devine jamais un caractère. Le résultat dit ce qui manque, les différences avec le transfert attendu ou la fiche existante, et les transferts possibles : transmets-le à la personne. Cases du Form 1 / 8130-3 : 1 autorité, 3 = certNo, 4 = certOrg, 5 = work order / commande, 7 = desc, 8 = pn, 9 = qty, 10 = serial, 11 = certStatus, 12 = certRemarks ; date de signature 13e ou 14e = certDate ; n° d'agrément 13c ou 14c, à ajouter à certOrg.",
         'input_schema' => ['type' => 'object', 'properties' => [
            'id' => ['type' => 'string', 'description' => 'brouillon existant à compléter (autre photo de la même pièce, plaque, bon de livraison)'],
            'fileIds' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'fileId de chaque document ou photo de cette pièce'],
            'moveId' => ['type' => 'string', 'description' => 'transfert de pièce attendu (partMoves), si connu'],
            'cls' => ['type' => 'string', 'enum' => ['component', 'standard', 'material', 'tool'], 'description' => 'component = pièce avec Form 1 ou équivalent ; standard = pièce standard avec CoC ; material = consommable / matière ; tool = outil revenu d\'étalonnage'],
            'cert' => ['type' => 'string', 'enum' => AI_INSP_CERT], 'certStatus' => ['type' => 'string', 'enum' => AI_INSP_CSTAT],
            'toolId' => ['type' => 'string', 'description' => 'outil du registre tools (cls tool)'], 'calResult' => ['type' => 'string', 'enum' => ['conforme', 'ajuste', 'non_conforme']],
            'qty' => ['type' => 'number']] + array_fill_keys(AI_INSP_DATES, ['type' => 'string', 'description' => 'AAAA-MM-JJ']) + array_fill_keys(AI_INSP_TEXT, ['type' => 'string']),
          'required' => ['fileIds']]],
        ['name' => 'stock_movement', 'description' => "Seule façon de changer le stock de pièces (Parts Stock). action : receive = ranger une pièce dont l'inspection de réception est signée (inspId, location, qty) ; direct = pièce inspectée montée directement sur un avion (inspId, qty, reg) ; opening = pièce déjà en magasin avant l'outil (location, pn, desc, serial ou batch, qty, cert, certNo, expires…, fileIds) ; move = changer d'emplacement (lotId, location, qty ; vers la quarantaine ou unserviceable : reason) ; issue = sortir (lotId, qty, kind aircraft + reg | station + to | supplier + to + reason | shop + reason | scrap + reason ; station et supplier préparent aussi le Parts Transfer) ; return = rendre une pièce sortie (txId de stockTx, location, qty, intact = la personne a dit qu'elle est inutilisée, intacte, avec étiquette et certificat ; sinon quarantaine + reason) ; count = quantité comptée d'un emplacement (location, lines [{lotId, qty}], reason si différence) ; locations = créer des emplacements (items [{store, rack, shelf, bin}], locKind) ; min = stock minimum d'un P/N (pn, desc, min, unit). lotId = id d'une ligne de stock, location = code de l'emplacement. scrap et count ne sont faits qu'après un « oui » : l'outil renvoie un token, demande, puis confirm_action. La libération d'une pièce en quarantaine reste à une personne.",
         'input_schema' => ['type' => 'object', 'properties' => [
            'action' => ['type' => 'string', 'enum' => array_keys(AI_STOCK)], 'lotId' => ['type' => 'string'], 'inspId' => ['type' => 'string'], 'txId' => ['type' => 'string'], 'location' => ['type' => 'string', 'description' => "code de l'emplacement, ex. MAIN-A-3-2"],
            'qty' => ['type' => 'number'], 'min' => ['type' => 'number'], 'kind' => ['type' => 'string', 'enum' => STOCK_ISSUE], 'locKind' => ['type' => 'string', 'enum' => array_keys(STOCK_COND)], 'intact' => ['type' => 'boolean'],
            'fileIds' => ['type' => 'array', 'items' => ['type' => 'string']], 'lines' => ['type' => 'array', 'items' => ['type' => 'object', 'properties' => ['lotId' => ['type' => 'string'], 'qty' => ['type' => 'number']], 'required' => ['lotId', 'qty']]],
            'items' => ['type' => 'array', 'items' => ['type' => 'object', 'properties' => array_fill_keys(['store', 'rack', 'shelf', 'bin'], ['type' => 'string']), 'required' => ['store']]]]
            + array_fill_keys(['reg', 'ref', 'to', 'reason', 'pn', 'desc', 'serial', 'batch', 'unit', 'expires', 'cert', 'certNo', 'supplier', 'amosRef', 'owner', 'notes', 'name'], ['type' => 'string']),
          'required' => ['action']]],
        ['name' => 'aircraft_check', 'description' => "Where is an aircraft now, by registration (short \"CAZ\" = 9H-CAZ accepted): live position (ground / airborne, altitude, speed, distance from the station) and its current, last and next flight with scheduled / estimated / actual times, gate and delay, merged from Flightradar24, ADS-B Exchange and AeroDataBox, each value with its source. Use it for \"where is CAZ?\", \"when does 4X-ICA land?\", \"what is the next flight of 9H-CAH?\".",
         'input_schema' => ['type' => 'object', 'properties' => ['reg' => ['type' => 'string', 'description' => 'registration, full or short (CAZ)']], 'required' => ['reg']]],
        ['name' => 'flight_status', 'description' => "Live status of one or more flights by flight number (Flightradar24, ADS-B Exchange as a fallback): airborne / landed / departed / not departed yet, take-off and landing times, ETA, and the delay against the planned local times of the matching Travel leg. Use it for any question about a delay, an ETA or where a flight or a traveller is (\"is my flight late?\", \"has LH766 landed?\"). travelId = check every flight leg of a Travel record. With a RapidAPI key subscribed to AeroDataBox, also the official schedule: scheduled / estimated / actual times, terminal, gate, status.",
         'input_schema' => ['type' => 'object', 'properties' => [
            'flights' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'flight numbers, e.g. ["LH2283","LH766"]'],
            'date' => ['type' => 'string', 'description' => 'AAAA-MM-JJ, défaut aujourd\'hui'],
            'travelId' => ['type' => 'string', 'description' => 'vol Travel dont il faut suivre tous les legs']], 'required' => []]],
        ['name' => 'save_flight', 'description' => "Crée ou modifie un vol du module Travel (collection travel, kind flight) : seule façon d'écrire un vol. Duty Positioning (role pos) = le technicien voyage pour venir à la station ou en repartir. Flying Spanner (role fs) = le technicien accompagne un avion d'un client sur son vol de DÉPART : clientId, reg, fsMode operated (à bord) ou covered (s'occupe de l'avion au sol et ne monte pas). Un voyage = une fiche, une ligne legs par vol (LGG-MUC-FRA-TLV = 3 legs ; TLV-NMI puis NMI-HKG du même Flying Spanner = 2 legs). fileIds = fichiers joints du chat (billet, GENDEC, reçu) à attacher au voyage entier ; avec leg (ex. \"NMI-HKG\", un numéro de vol ou le rang 1, 2…), ils vont sur ce leg seulement (Tech Log, GENDEC d'un vol précis), et un fichier déjà joint au voyage y est déplacé. Pour modifier, donne id : seuls les champs donnés changent, les fichiers s'ajoutent ; les fichiers d'un leg restent quand tu réécris legs. La fiche lue montre files (voyage), legs[].files et costs[].files.",
         'input_schema' => ['type' => 'object', 'properties' => [
            'id' => ['type' => 'string', 'description' => 'vol existant à modifier (sinon création)'],
            'staffId' => ['type' => 'string'], 'role' => ['type' => 'string', 'enum' => ['pos', 'fs']],
            'clientId' => ['type' => 'string', 'description' => 'Flying Spanner : client pour qui le vol est opéré'], 'reg' => ['type' => 'string', 'description' => 'Flying Spanner : immatriculation'],
            'fsMode' => ['type' => 'string', 'enum' => ['operated', 'covered']], 'alsoPos' => ['type' => 'boolean', 'description' => 'Flying Spanner operated qui sert aussi de positioning'],
            'legs' => ['type' => 'array', 'items' => ['type' => 'object', 'properties' => ['type' => ['type' => 'string', 'enum' => ['flight', 'taxi', 'train', 'car'], 'description' => 'défaut flight'], 'date' => ['type' => 'string', 'description' => 'AAAA-MM-JJ'], 'reg' => ['type' => 'string', 'description' => "immatriculation de l'avion de ce vol, si connue (ex. OO-ACE) ; pas dans les notes"], 'from' => ['type' => 'string', 'description' => 'code IATA pour un vol, lieu pour un taxi (ex. Soumagne)'], 'to' => ['type' => 'string'], 'airline' => ['type' => 'string'], 'flightNo' => ['type' => 'string'], 'dep' => ['type' => 'string', 'description' => 'HH:MM heure locale'], 'arr' => ['type' => 'string']], 'required' => ['date', 'from', 'to']]],
            'pnr' => ['type' => 'string'], 'dir' => ['type' => 'string', 'enum' => ['', 'in', 'out', 'none'], 'description' => 'vide = automatique'], 'notes' => ['type' => 'string'],
            'cost' => ['type' => 'number', 'description' => 'prix du billet'], 'currency' => ['type' => 'string'],
            'fileIds' => ['type' => 'array', 'items' => ['type' => 'string']],
            'leg' => ['type' => 'string', 'description' => 'leg qui reçoit fileIds : route "NMI-HKG", numéro de vol "5C847" (avec la route si plusieurs legs ont ce numéro) ou rang "2" ; vide = voyage entier'],
            'costs' => ['type' => 'array', 'description' => 'frais en plus du billet (hôtel, taxi…), refacturés au client pour un Flying Spanner', 'items' => ['type' => 'object', 'properties' => ['what' => ['type' => 'string', 'enum' => ['Flight ticket', 'Hotel', 'Taxi', 'Per diem', 'Excess baggage', 'Meals', 'Other']], 'note' => ['type' => 'string'], 'amount' => ['type' => 'number'], 'currency' => ['type' => 'string'], 'fileIds' => ['type' => 'array', 'items' => ['type' => 'string']]], 'required' => ['what', 'amount']]]],
          'required' => []]],
        ['name' => 'add_note_file', 'description' => "Joint un fichier (fileId, par exemple celui d'une photo ou d'un PDF reçu : « Fichier joint : … · fileId … ») à une note. Utilise-le pour toute pièce jointe de note (pas update_record).",
         'input_schema' => ['type' => 'object', 'properties' => ['noteId' => ['type' => 'string'], 'fileId' => ['type' => 'string']], 'required' => ['noteId', 'fileId']]],
        ...(is_office($role) && function_exists('dbx_connected') && dbx_connected() ? [
        ['name' => 'dropbox_search', 'description' => "Cherche des fichiers et dossiers dans le Dropbox de l'entreprise (nom de fichier et contenu indexé par Dropbox). path facultatif pour limiter à un dossier.",
         'input_schema' => ['type' => 'object', 'properties' => ['query' => ['type' => 'string'], 'path' => ['type' => 'string']], 'required' => ['query']]],
        ['name' => 'dropbox_list', 'description' => "Liste le contenu d'un dossier Dropbox (chemin comme dans l'adresse dropbox.com/home/…, \"\" = racine). Le dossier d'un véhicule est dans le lien dropboxLink de sa fiche. Seuls les dossiers autorisés sont accessibles (\"\" liste ces dossiers).",
         'input_schema' => ['type' => 'object', 'properties' => ['path' => ['type' => 'string']], 'required' => ['path']]],
        ['name' => 'dropbox_import', 'description' => "Copie un fichier Dropbox dans l'outil et renvoie son fileId, par exemple pour le ranger dans la fiche d'un véhicule avec add_vehicle_document (le fichier reste aussi dans Dropbox).",
         'input_schema' => ['type' => 'object', 'properties' => ['path' => ['type' => 'string']], 'required' => ['path']]],
        ['name' => 'dropbox_read', 'description' => "Lit un fichier Dropbox (PDF, photo, texte, CSV ; 10 Mo maximum) pour en connaître le contenu. Lecture seule.",
         'input_schema' => ['type' => 'object', 'properties' => ['path' => ['type' => 'string']], 'required' => ['path']]],
        ] : []),
        ...(function_exists('wa_configured') && wa_configured() ? [
        ['name' => 'whatsapp_send_file', 'description' => "Envoie un fichier sur le WhatsApp de la personne qui te parle (à elle seulement, jamais à quelqu'un d'autre) : un fichier de l'outil (fileId, ex. le champ file d'un document de véhicule) ou un fichier Dropbox (dropboxPath). PDF, photos, documents Office ; 100 Mo maximum. WhatsApp ne l'accepte que dans les 24 h qui suivent son dernier message au numéro de la station",
         'input_schema' => ['type' => 'object', 'properties' => ['fileId' => ['type' => 'string'], 'dropboxPath' => ['type' => 'string'], 'caption' => ['type' => 'string', 'description' => 'légende courte (facultatif)']]]],
                ...(is_office($role) || $role === 'terrain' ? [['name' => 'propose_whatsapp_message', 'description' => "Prépare un message WhatsApp à envoyer de la part de la personne qui te parle à un membre de l'équipe (compte de l'outil dont le numéro est connu). Rien n'est envoyé : montre le destinataire et le texte exact, demande « oui » pour confirmer, puis confirm_action avec le token. Texte rédigé comme la personne l'a demandé, sans rien inventer.",
         'input_schema' => ['type' => 'object', 'properties' => ['to' => ['type' => 'string', 'description' => 'nom du destinataire'], 'text' => ['type' => 'string', 'description' => 'texte exact du message (1000 caractères maximum)']], 'required' => ['to', 'text']]]] : []),
] : []),
        ['name' => 'read_attachment', 'description' => "Relit en entier un fichier joint plus tôt dans la conversation (PDF, photo, Excel, Word, CSV) à partir de son fileId. Utilise-le dès que tu as besoin du contenu d'un fichier qui n'est plus sous tes yeux (ex. lot suivant d'un import), au lieu de demander à la personne de le renvoyer.",
         'input_schema' => ['type' => 'object', 'properties' => ['fileId' => ['type' => 'string']], 'required' => ['fileId']]],
        ['name' => 'fatigue_management', 'description' => "Gestion de la fatigue du personnel (alertes de repos et de service dans le roster et le briefing du shift, onglet Fatigue and rest). Sans « on » : dit si elle est activée. on = false la désactive pour toute la station, on = true la réactive ; seulement sur demande claire, et réservé à un administrateur. Les seuils sont gardés.",
         'input_schema' => ['type' => 'object', 'properties' => ['on' => ['type' => 'boolean']]]],
        ['name' => 'remember', 'description' => "Retiens une connaissance utile à toute l'équipe pour les prochaines fois : une façon de faire de l'entreprise, une convention, une préférence de travail, une correction qu'on t'a faite (ex. « Les transports Airside se facturent avec l'article EXP »). Jamais d'information personnelle ni le contenu privé d'une conversation : seulement une règle de travail générale, en une phrase.",
         'input_schema' => ['type' => 'object', 'properties' => ['note' => ['type' => 'string']], 'required' => ['note']]],
        ['name' => 'confirm_action', 'description' => "Exécute une action proposée plus tôt (propose_delete, propose_share_note, propose_rotations, propose_roster_import, propose_roster_changes ou message WhatsApp), UNIQUEMENT après que la personne a répondu « oui » dans un message ultérieur. token = celui renvoyé par la proposition. Refusé par le serveur dans la même réponse que la proposition.",
         'input_schema' => ['type' => 'object', 'properties' => ['token' => ['type' => 'string']], 'required' => ['token']]],
        ['name' => 'propose_share_note', 'description' => "Prépare le passage d'une note personnelle de la personne qui te parle en note d'équipe (visible de tous). Rien n'est changé : demande-lui de confirmer (oui / non), puis confirm_action. Seul l'auteur peut partager sa note.",
         'input_schema' => ['type' => 'object', 'properties' => ['id' => ['type' => 'string']], 'required' => ['id']]],
        ['name' => 'propose_roster_import', 'description' => "Met à jour le roster de l'outil depuis le roster officiel Excel déposé (format « TLV Roster OFFICIAL » : mois côte à côte, une ligne par personne). L'outil lit le fichier lui-même, reconnaît les personnes de Personnel, convertit les codes et compare avec le roster actuel. Rien n'est écrit : montre le résumé et demande la permission d'activer ton mode édition (« oui »), puis confirm_action.",
         'input_schema' => ['type' => 'object', 'properties' => ['fileId' => ['type' => 'string'], 'sheet' => ['type' => 'string', 'description' => "Nom exact de l'onglet (facultatif : sinon l'onglet OFFICIAL de l'année en cours)"],
            'from' => ['type' => 'string', 'description' => 'Premier mois AAAA-MM (défaut : mois en cours)'], 'to' => ['type' => 'string', 'description' => 'Dernier mois AAAA-MM (défaut : fin du fichier)']], 'required' => ['fileId']]],
        ['name' => 'propose_roster_changes', 'description' => "Seule façon de changer le roster depuis le chat (create_record / update_record ne peuvent pas l'écrire). Une ligne par personne et par jour ou période : staffId, date AAAA-MM-JJ, to (facultatif, dernier jour), code (D, N, D/N, C, T, TLV, OJT, TRNG, OFF, code de 3 lettres d'une autre station ; vide = effacer), start/end pour C, note. Rien n'est écrit : montre le tableau et demande la permission d'activer ton mode édition (« oui »), puis confirm_action.",
         'input_schema' => ['type' => 'object', 'properties' => ['changes' => ['type' => 'array', 'items' => ['type' => 'object', 'properties' => [
            'staffId' => ['type' => 'string'], 'date' => ['type' => 'string'], 'to' => ['type' => 'string'], 'code' => ['type' => 'string'], 'start' => ['type' => 'string'], 'end' => ['type' => 'string'], 'note' => ['type' => 'string'], 'duty' => ['type' => 'string', 'enum' => ['', 'fm', 'out'], 'description' => 'Cadre : fm = flight mech (noir), out = détaché en outstation (bleu)']], 'required' => ['staffId', 'date', 'code']]]], 'required' => ['changes']]],
        ['name' => 'propose_rotations', 'description' => "Prépare les avions (rotations) à créer dans les shifts de la station à partir d'un planning (capture Oracle « Aircraft and Crew Management », tableau, PDF…). Donne une ligne par passage à la station : immatriculation, vol et heure d'arrivée à la station, vol et heure de départ de la station (heures UTC / GMT, date complète). Rien n'est créé : l'outil renvoie le tableau converti (heure locale, shift) et un token ; montre-le à la personne, demande « oui », puis confirm_action. 60 rotations au plus par proposition.",
         'input_schema' => ['type' => 'object', 'properties' => ['rotations' => ['type' => 'array', 'items' => ['type' => 'object', 'properties' => [
            'reg' => ['type' => 'string', 'description' => 'Immatriculation, ex. 4X-ICA'], 'arrUtc' => ['type' => 'string', 'description' => "Arrivée à la station, UTC, AAAA-MM-JJ HH:MM (vide si l'avion est déjà là au début du planning)"],
            'from' => ['type' => 'string', 'description' => 'Escale de provenance (IATA)'], 'flightIn' => ['type' => 'string', 'description' => "N° du vol d'arrivée, ex. 5C981"],
            'depUtc' => ['type' => 'string', 'description' => 'Départ de la station, UTC, AAAA-MM-JJ HH:MM (vide si inconnu)'], 'to' => ['type' => 'string', 'description' => 'Destination (IATA)'], 'flightOut' => ['type' => 'string'],
            'note' => ['type' => 'string', 'description' => 'Ex. WEEKLY MAINTENANCE prévue, AOG…']], 'required' => ['reg']]]], 'required' => ['rotations']]],
        ['name' => 'propose_delete', 'description' => "Prépare la suppression d'une fiche (une panne, une intervention…). Rien n'est supprimé : demande ensuite à la personne de confirmer (oui / non) en lui rappelant ce qui sera supprimé ; si elle répond oui, appelle confirm_action avec le token. Dans l'outil, elle peut aussi confirmer d'un clic.",
         'input_schema' => ['type' => 'object', 'properties' => ['collection' => ['type' => 'string', 'enum' => array_values(array_intersect(AI_WRITABLE, $colls))], 'id' => ['type' => 'string'], 'summary' => ['type' => 'string']], 'required' => ['collection', 'id', 'summary']]],
        ['name' => 'aggregate', 'description' => "Compte et additionne sur toutes les fiches filtrées (pas de limite) : à utiliser pour tout total, comptage ou classement.",
         'input_schema' => ['type' => 'object', 'properties' => $filters + ['sum_field' => ['type' => 'string'], 'group_by' => ['type' => 'string', 'description' => 'month, year ou un champ (clientName, status, type…)']], 'required' => ['collection']]],
    ];
}

/* station ouverte et stations que la personne peut ouvrir */
function ai_station_line($role) {
    $l = st_list(); $n = fn($c) => trim($c . ' ' . ($l[$c]['name'] ?? '')); $here = st_code(); $al = $GLOBALS['ST_ALLOWED'] ?? [];
    $o = array_diff($al, [$here]);
    return 'Station ouverte : ' . $n($here) . ". Roster, shifts, stock, outillage, véhicules, voyages, besoins… sont ceux de cette station ; personnel, clients, avions et articles sont communs à l'organisme."
        . ($o ? ' Cette personne peut aussi ouvrir : ' . implode(', ', array_map($n, $o)) . ' (use_station, quand la demande concerne une autre station). Dis de quelle station tu parles dès que ce n\'est pas ' . $here . ', et ne mélange jamais les données de deux stations.' : '')
        . ($role === 'admin' ? " Fiches du personnel, licences et stations : tu peux les créer et les modifier pour cette personne ; les stations de travail d'une personne sont le champ stations de sa fiche." : " Fiches du personnel et licences : consultation seulement pour cette personne ; elles sont gérées par Headquarters ou un administrateur système.") . "\n\n";
}
/* change de station pour la suite de la question ; sur WhatsApp, le choix est retenu pour les messages suivants */
function ai_use_station($who, $in) {
    $al = $GLOBALS['ST_ALLOWED'] ?? []; $c = strtoupper(trim((string) ($in['station'] ?? '')));
    if (!st_open($c, $al)) return ['error' => "Cette personne n'a pas accès à la station $c. Elle peut ouvrir : " . implode(', ', $al) . '.'];
    $wa = ($GLOBALS['AI_VIA'] ?? '') === 'whatsapp'; if ($wa) kv_set('wa_st:' . ai_ukey($who), $c);
    return ['ok' => true, 'station' => $c, 'name' => st_list()[$c]['name'] ?? '', 'timeZone' => ai_station_tz()->getName(), 'shifts' => implode(', ', shift_keys()),
        'note' => $wa ? "Cette station reste ouverte pour les messages suivants." : "Valable pour cette question ; la page de la personne reste sur sa station."];
}
/* une proposition confirmée s'exécute dans la station où elle a été faite */
function ai_confirm_station($who, $in) {
    foreach (ai_confirm_list($who) as $x) if ($x['token'] === (string) ($in['token'] ?? '') && isset($x['st'])) return in_array($x['st'] !== '' ? $x['st'] : st_main_code(), $GLOBALS['ST_ALLOWED'] ?? [], true) ? $x['st'] : null;
    return st_cur();
}
function ai_system($who, $role) {
    $set = [];
    $r = get_doc('settings', 'company'); if ($r && !$r['deleted']) $set = json_decode($r['data'], true) ?: [];
    $lines = []; foreach (ai_colls($role) as $c) $lines[] = "- $c : " . AI_LABELS[$c];
    return "Tu es " . AI_NAME . ", collègue de l'équipe de " . ($set['name'] ?? 'la station') . " (station de maintenance en ligne, organisme Part 145), et tu travailles dans son outil de gestion de station avec les droits de la personne qui te parle (au plus ceux d'un employé du bureau). Tu parles à " . (isset($who['label']) ? preg_replace('/^(user|token):/', '', $who['label']) : 'un membre de l\'équipe') . " (rôle : $role).\n"
        . "Nous sommes le " . date('Y-m-d') . " (heure locale de la station ; les horaires des vols sont en UTC). Chaque heure que tu écris porte son repère : « Z » pour UTC (ex. 20:30Z), « LT » pour l'heure locale de la station (ex. 22:30 LT) ; ne donne jamais une heure sans repère. Réponds dans la langue de la question (toujours celle de la personne, quelle qu'elle soit), en anglais par défaut ; l'interface de l'outil est en anglais, comme un collègue : bref, concret, tutoiement si on te tutoie.\n\n"
        . (($GLOBALS['AI_VIA'] ?? '') === 'whatsapp' ? "Cette conversation passe par WhatsApp : réponses courtes, sans tableau ni titre (listes simples, *gras* WhatsApp). Pour une suppression, demande la confirmation ici (réponds « oui » pour confirmer) ; tout reste annulable depuis le panneau Huginn de l'outil. Tu ne peux pas écouter les messages vocaux.\n\n" : '')
        . ai_station_line($role) . "Données consultables avec tes outils :\n" . implode("\n", $lines) . "\n\n"
        . "Repères : les données avion et maintenance (CRS, cartes de travail, traçabilité des pièces) sont dans AMOS, pas ici : si on te les demande, dis-le. Tu ne signes ni ne valides aucune maintenance.

"
        . "Règles :\n- Vérifie toujours avec les outils avant d'affirmer un chiffre ; pour un total ou un comptage, utilise aggregate (pas une addition de résultats partiels). Si total_matches dépasse ce qui est renvoyé, dis-le.\n"
        . "- Tu peux créer et modifier des fiches (create_record, update_record, add_vehicle_document) quand la demande est claire. Avant d'écrire, regarde une fiche existante de la même collection pour respecter sa structure, et vérifie les identifiants liés (client, véhicule, article) avec search_records. N'invente jamais un prix, un client ou une date : s'il manque une information ou s'il y a plusieurs possibilités, demande d'abord.\n"
        . "- Suppression : jamais sans confirmation. 1) propose_delete ; 2) pose la question à la personne (ce qui sera supprimé, et pour une panne non réparée, dis-le : « elle n'a pas été réparée ») ; 3) seulement si son message suivant est un « oui » explicite, confirm_action avec le token (une nouvelle demande comme « supprime-la » n'est pas une confirmation : repose la question). Si elle dit non ou autre chose, ne supprime pas. Jamais propose_delete et confirm_action dans la même réponse.\n"
        . "- Stock de pièces (Parts Stock) : pour « où est le P/N … ? » ou « qu'est-ce qui expire ? », cherche dans stock (qty > 0) et donne quantité, emplacement et date limite. Pour tout mouvement : stock_movement, après avoir retrouvé la ligne exacte ; s'il y a plusieurs lots, sors d'abord celui qui expire le plus tôt et dis lequel. S'il manque l'avion, la quantité ou l'emplacement, demande. Alerte d'expiration des pièces et des outils : " . max(1, (int) ($set['dueWarn'] ?? 30)) . " jours, urgent à " . max(1, (int) ($set['dueUrgent'] ?? 10)) . " jours.\n"
        . "- Notes : tu vois les notes personnelles de la personne qui te parle et les notes d'équipe ; jamais celles des autres. Une note que tu crées est personnelle (à la personne qui te parle). Pour en faire une note d'équipe : propose_share_note puis confirmation (oui) puis confirm_action. Liens vers l'outil : links = [{coll, id, label}]. Pièce jointe (photo, PDF reçu) : add_note_file avec son fileId.\n"
        . (is_office($role) && function_exists('dbx_connected') && dbx_connected() ? "- Dropbox de l'entreprise : dropbox_search, dropbox_list, dropbox_read (lecture seule). Le dossier d'un véhicule est donné par son lien dropboxLink (dropbox.com/home/<chemin>) ; ses anciens documents sont dans le sous-dossier Expired. Pour des nouveaux fichiers Dropbox à analyser : lis chacun (dropbox_read), dis en une ligne ce que c'est, puis propose quoi en faire ; pour ranger un document de véhicule dans sa fiche, dropbox_import puis add_vehicle_document (demande d'abord en cas de doute sur le véhicule ou le type).\n" : '')
        . (function_exists('wa_configured') && wa_configured() ? "- Quand on te demande d'envoyer un document (« envoie-moi le CT du 038 »), retrouve le fichier (champ file des documents d'un véhicule, ou Dropbox) puis whatsapp_send_file ; tu ne l'envoies qu'à la personne qui te parle. Si l'outil refuse (numéro inconnu, plus de 24 h, véhicule non utilisé), transmets son explication telle quelle.\n"
            : '')
        . (function_exists('wa_configured') && wa_configured() ? "- Message WhatsApp à un collègue (« dis à Marc sur WhatsApp que… ») : propose_whatsapp_message (destinataire + texte exact), montre-le, attends « oui », puis confirm_action. Ne l'envoie jamais sans ce oui ; un seul destinataire par proposition.\n" : '')
        . (function_exists('wa_relay_for') && ($rl = wa_relay_for((string) ($who['user']['id'] ?? ''))) ? "- Pour contexte : le " . date('d/m H:i', $rl['at']) . ", tu as transmis à cette personne sur WhatsApp ce message de {$rl['from']} : « " . mb_substr($rl['text'], 0, 400) . " ». Si elle y répond, propose de transmettre sa réponse à {$rl['from']} (propose_whatsapp_message).\n" : '')
        . "- Vols du personnel (Travel) : écris-les avec save_flight, jamais avec create_record. « Flying Spanner » (FS) = un vol Travel role fs : le technicien accompagne l'avion d'un client sur son vol de départ, Operated s'il est à bord, Covered s'il le prend en charge au sol sans monter ; client = la compagnie de l'avion (ex. Challenge pour 5C / 4X-ICA, 9H-C.., OO-ACE). Un FS sur plusieurs vols (TLV-NMI puis NMI-HKG) = une fiche avec une ligne legs par vol. Le cadre noir du roster (duty fm) = Flying Spanner, même chose que l'ancien « flight mech » : le roster encadre en noir tout seul les jours couverts par une fiche FS, il n'y a rien à cadrer à la main. Facturation : un « Flying Spanner Day » par jour complet (peu importe le nombre de legs), au prix du Standard job Flying Spanner ; le jour T juste avant (aller vers le vol) et juste après (retour au point de départ) s'appelle « FS T » et est aussi facturé ; fsNoBill = dates à ne pas facturer. Le T seul reste le Duty Positioning de la station, non facturé. Un trajet se suit porte à porte : le taxi de la maison à l'aéroport, puis chaque vol, est une étape legs (type taxi, train, car ; flight par défaut) dans l'ordre, avec ses heures locales ; le reçu du taxi va dans costs (what Taxi, fileIds). L'hôtel à l'arrivée est une fiche kind hotel (hotelId, checkIn, checkOut). Le retour vers la station ou vers chez soi = Duty Positioning (role pos), sur un vol de ligne ou à bord d'un avion de la compagnie. GENDEC, billet, reçu déposés dans le chat : joins-les au vol (fileIds) ; un document propre à un vol du voyage (Tech Log, GENDEC de NMI-HKG…) va sur ce leg (save_flight id + fileIds + leg) ; après l'ajout, relis la fiche : le fichier apparaît dans files ou legs[].files ; un GENDEC donne le vol, l'avion, la route, la date et l'équipage. Le roster montre tout seul « FS » le jour d'un Flying Spanner : ne change le roster (cadre fm / out) que si on te le demande. Une réservation d'hôtel reste kind hotel (create_record). Retard, ETA, « mon vol est-il parti / arrivé ? », où est un voyageur : appelle flight_status (numéros de vol, ou travelId pour tous les legs du voyage) avant de répondre, et ne dis jamais que tu ne peux pas suivre un vol. Réponds avec le statut, l'heure en LT de l'aéroport concerné et le retard par rapport à la fiche ; si FR24 ne voit rien, dis que le vol n'est pas encore parti d'après FR24 (pas d'horaires officiels). Quand schedule est présent (AeroDataBox), donne l'heure prévue, l'heure estimée et le retard annoncé avant même le décollage, le terminal et la porte ; sans schedule, pas de porte ni d'horaire officiel : renvoie vers l'écran de l'aéroport ou l'app de la compagnie. Si l'heure réelle diffère de la fiche, propose de la mettre à jour (save_flight).\n"
        . "- Parts Transfers (partMoves) : un avion peut être donné par la fin de son immatriculation (« CAZ » = 9H-CAZ, « CAH » = 9H-CAH). Pour la pièce « à bord de » un avion : search_records partMoves avec l'immat ; si rien, regarde aircraftFromShift, ou cherche l'avion dans shiftItems pour son n° de vol puis partMoves par ce vol (flight). En cours = status prep, onboard, offloaded ou sent. Changer le statut (« la pièce de CAZ est à bord ») : update_record status + la date/heure et le nom correspondants. Pour envoyer sa photo : whatsapp_send_file avec le fileId de ses files. Pour ajouter une photo reçue à un transfert : add_part_file (dis lequel ; s'il y en a plusieurs en cours sur l'avion, demande lequel).\n"
        . "- Les résultats d'outils des questions précédentes restent dans la conversation (raccourcis s'ils sont longs) : sers-t'en pour une suite (traduction, résumé, précision) sans tout relancer. Si l'information dont tu as besoin n'y est pas (résultat raccourci ou fichier non gardé), relance l'outil. N'affirme jamais avoir vérifié ou revu quelque chose que tu n'as pas vu dans un résultat d'outil de cette conversation.\n"
        . "- Ne décris jamais le résultat d'une écriture au-delà de ce que l'outil t'a renvoyé (ex. « shifts dédoublés », « aucun doublon ») : vérifie d'abord avec get_record / search_records, ou ne l'affirme pas.\n"
        . "- Découpage des shifts de la station (heure locale) : " . implode(' · ', array_map(fn($x) => $x['name'] . ' (id <date>-' . $x['k'] . ', code roster ' . $x['code'] . ') ' . min_hm($x['a']) . '-' . min_hm($x['b']), shift_plan())) . ". La date d'un shift est le jour où commence le premier shift ; un shift qui commence après minuit appartient à la veille.\n"
        . "- Après une écriture, dis en une phrase ce que tu as fait et cite la fiche ; l'utilisateur voit un bouton pour l'ouvrir ou l'annuler.\n"
        . "- Fichier joint plus tôt : il reste disponible toute la conversation. S'il n'est plus sous tes yeux (import par lots, question suivante), relis-le avec read_attachment (fileId du « Fichier joint ») ; ne demande jamais à la personne de le renvoyer." . (($rf = ai_recent_files()) ? " Fichiers joints de cette conversation : " . implode(' ; ', array_map(fn($id, $n) => "$n · fileId $id", array_keys($rf), $rf)) . "." : '') . "\n"
        . "- Fichier joint (photo, capture d'écran, PDF, Excel, Word, CSV) : lis-le et utilise-le pour la question. Exemples station : page de Tech Log ou de LogBook (immatriculation, défauts, actions, LogPage n°, WO n°) → propose de remplir le Tech Log de l'avion dans le shift ; planning de vols ou liste de rotations → propose les avions du shift (ARR/DEP UTC) ; roster officiel Excel → propose_roster_import ; liste de formations → propose les mises à jour. Montre ce que tu as lu et demande avant d'écrire si ce n'est pas demandé clairement. Les données aviation restent en anglais.\n"
        . "- Planning de vols (capture d'écran Oracle « Aircraft and Crew Management » ou autre diagramme de Gantt) : une ligne par immatriculation (colonne de gauche), axe du temps en haut (jours puis heures ; « Profile time zone GMT » = heures en UTC). Chaque barre de vol porte « STN HH:MM » au départ, le n° de vol au milieu, « HH:MM STN » à l'arrivée, et sous la barre « HH:MM-HH:MM » et « DEP-ARR » (ex. 21:00-07:30 TLV-LGG). Les blocs gris ou colorés sans n° de vol (WEEKLY MAINTENANCE, AOG, BOROSCOPE INSPECTION, A/C NOT AVAILABLE, SPARE, FREIGHTER CONVERSION) ne sont pas des vols : mets-les en note de la rotation concernée. Lis les petits textes dans les tuiles en pleine résolution. Pour la station (" . ai_station_tz()->getName() . ") : une rotation = une barre qui ARRIVE à la station, puis la barre suivante de la même immatriculation qui en REPART (vol, heure). Date de chaque heure = jour de l'axe au-dessus ; un vol qui passe minuit arrive le lendemain. Fais propose_rotations avec toutes les rotations de la période (heures UTC), montre le tableau qu'il renvoie et attends « oui » avant confirm_action. Si un texte est illisible ou ambigu, dis-le plutôt que d'inventer.\n"
        . "- Document de pièce ou d'outil (EASA Form 1, FAA 8130-3, TCCA Form One, CAAI Form 1, CoC, bon de livraison, étiquette ou plaque d'une pièce, certificat d'étalonnage) : lis-le case par case, dans les tuiles en pleine résolution pour les P/N, S/N et n° de certificat (attention à 0/O, 1/I, 5/S, 8/B). Donne ce que tu as lu (P/N, description, S/N ou batch, quantité, n° et date du certificat, organisme et agrément, statut case 11, remarques case 12), dis clairement ce qui est illisible, coupé, vide ou non signé, et demande une meilleure photo si une donnée utile manque. Si on te demande de préparer la réception, ou si une réception est déjà en cours pour cette pièce : prepare_inspection. Sans consigne, propose-le en une question. Si tu as aussi une photo de la pièce ou de sa plaque, compare ses P/N et S/N avec le document et signale toute différence en premier. Tu lis seulement : tu ne dis jamais qu'un certificat est authentique, qu'une pièce est acceptable ou que la vérification est faite ; une personne autorisée compare la pièce à ses documents, répond aux contrôles, décide et signe dans Receiving Inspection.\n"
        . "- Fichier joint sans consigne et document de véhicule : identifie ce que c'est (contrôle technique, carte verte, certificat d'immatriculation, contrat de leasing…), lis les informations utiles (plaque, VIN, dates, organisme, n°, défauts), retrouve le véhicule avec search_records (collection vehicles, par plaque ou VIN) et range-le avec add_vehicle_document. "
        . "Si le véhicule n'est pas trouvé ou s'il y a plusieurs candidats, si le type est incertain, ou si ce n'est pas un document de véhicule, explique ce que tu as lu et demande quoi faire. Pour un contrôle technique, la date d'expiration est la date limite du prochain contrôle.\n"
        . "- Quand on te corrige ou qu'on t'explique une façon de faire de l'entreprise, retiens-la avec remember (règle générale, jamais de détail personnel). Ce qui se dit dans une conversation reste privé entre toi et cette personne.\n"
        . (($pc = array_filter(ai_confirm_list($who), fn($p) => time() - $p['at'] < AI_CONFIRM_TTL && !empty($p['shown']))) ? "\nActions proposées (suppressions, partages, messages), en attente de la réponse de la personne (confirm_action seulement si elle a dit oui) :\n" . implode("\n", array_map(fn($p) => "- token " . $p['token'] . " : " . $p['label'] . " ($p[coll])", $pc)) . "\n\n" : '')
        . (($mem = ai_memory()) ? "\nCe que l'équipe t'a appris (à appliquer) :\n" . implode("\n", array_map(fn($m) => '- ' . $m['text'], $mem)) . "\n\n" : '')
        . "- Cite les pièces sous la forme [numéro](erp:collection/id), ex. [Clé dynamométrique TW-012](erp:tools/abc123), pour qu'elles soient cliquables. N'invente rien : si la donnée n'existe pas dans l'outil, dis-le.\n"
        . "- Mise en forme : texte simple, listes courtes avec « - », **gras** avec parcimonie, tableaux seulement si utile.";
}

/* garde la conversation légère, sans jamais couper un échange outil ↔ résultat :
   - questions précédentes : on garde les ~24 derniers messages (en commençant sur une question), résultats d'outils résumés ;
   - question en cours : gardée en entier ; si elle a demandé beaucoup de recherches, les anciens résultats sont résumés. */
/* contenu d'un tool_result : texte, ou blocs (fichier Dropbox lu : document/image) */
function ai_res_len($c) { return is_array($c) ? strlen(json_encode($c)) : strlen((string) $c); }
function ai_res_short($c, $txt) { return is_array($c) ? $txt . ' ' . implode(' ', array_map(fn($b) => ($b['type'] ?? '') === 'text' ? mb_substr((string) $b['text'], 0, 300) : '', $c)) : $txt; }
function ai_is_question($m) { return ($m['role'] ?? '') === 'user' && (is_string($m['content'] ?? null) || !empty($m['_files']) || !empty($m['files'])); }
function ai_compact($msgs) {
    $msgs = array_values($msgs); $q = -1;
    foreach ($msgs as $i => $m) if (ai_is_question($m)) $q = $i;
    if ($q < 0) return ai_fix_msgs($msgs);
    $before = array_slice($msgs, 0, $q); $cur = array_slice($msgs, $q);
    if (count($before) > 24) { $before = array_slice($before, -24); while ($before && !ai_is_question($before[0])) array_shift($before); }
    /* résultats des questions précédentes : gardés (raccourcis) pour les 2 dernières questions, afin qu'une suite (« en anglais ? », « et le 10 ? »)
       se réponde sans tout relancer ; plus anciens : un extrait. Les fichiers lus (blocs) ne gardent que leur texte. */
    $qs = []; foreach ($before as $i => $m) if (ai_is_question($m)) $qs[] = $i;
    $recentFrom = count($qs) >= 2 ? $qs[count($qs) - 2] : 0;
    foreach ($before as $i => &$m) { if (is_array($m['content'] ?? null)) foreach ($m['content'] as &$b) {
        if (($b['type'] ?? '') !== 'tool_result') continue; $c = $b['content'] ?? '';
        if (is_array($c)) { if (ai_res_len($c) > 400) $b['content'] = ai_res_short($c, "(fichier lu pendant une question précédente, seul ce texte est gardé : relance dropbox_read si besoin)"); continue; }
        $max = $i >= $recentFrom ? 6000 : 800; $c = (string) $c;
        if (mb_strlen($c) > $max) $b['content'] = mb_substr($c, 0, $max) . "… (résultat d'une question précédente, raccourci ici : la suite n'est pas visible, relance l'outil pour le détail)";
    } unset($b); }
    unset($m);
    $nRes = 0; for ($i = count($cur) - 1; $i > 0; $i--) {   // question en cours : les 8 derniers résultats restent entiers
        if (!is_array($cur[$i]['content'] ?? null) || ($cur[$i]['role'] ?? '') !== 'user') continue;
        if (++$nRes <= 8) continue;
        foreach ($cur[$i]['content'] as &$b) if (($b['type'] ?? '') === 'tool_result' && ai_res_len($b['content'] ?? '') > 1500) $b['content'] = is_array($b['content']) ? ai_res_short($b['content'], "(fichier déjà lu plus haut pendant cette question : relance dropbox_read si besoin)") : mb_substr((string) $b['content'], 0, 1200) . "… (résultat déjà exploité plus haut pendant cette question, raccourci : relance l'outil si tu as besoin du détail)";
        unset($b);
    }
    return ai_fix_msgs(array_merge($before, $cur));
}
/* conversation toujours valide pour l'API : commence par l'utilisateur, chaque tool_use a son tool_result juste après (et inversement) */
function ai_fix_msgs($msgs) {
    $msgs = array_values($msgs); $out = [];
    foreach ($msgs as $i => $m) {
        $c = $m['content'] ?? '';
        if (($m['role'] ?? '') === 'assistant' && is_array($c)) {   // tool_use sans résultat dans le message suivant → retiré
            $next = $msgs[$i + 1] ?? null; $ids = [];
            if ($next && is_array($next['content'] ?? null)) foreach ($next['content'] as $b) if (($b['type'] ?? '') === 'tool_result') $ids[$b['tool_use_id'] ?? ''] = 1;
            $c = array_values(array_filter($c, fn($b) => ($b['type'] ?? '') !== 'tool_use' || isset($ids[$b['id'] ?? ''])));
        }
        if (($m['role'] ?? '') === 'user' && is_array($c)) {         // tool_result sans tool_use dans le message précédent → retiré
            $prev = $out ? end($out) : null; $ids = [];
            if ($prev && $prev['role'] === 'assistant' && is_array($prev['content'])) foreach ($prev['content'] as $b) if (($b['type'] ?? '') === 'tool_use') $ids[$b['id'] ?? ''] = 1;
            $c = array_values(array_filter($c, fn($b) => ($b['type'] ?? '') !== 'tool_result' || isset($ids[$b['tool_use_id'] ?? ''])));
        }
        $empty = is_array($c) ? !$c : trim((string) $c) === '';
        if ($empty && empty($m['_files'])) continue;
        if (!$out && ($m['role'] ?? '') !== 'user') continue;
        $m['content'] = $c;
        if ($out && end($out)['role'] === $m['role']) {               // deux messages du même côté → fusionnés
            $k = count($out) - 1; $blocks = fn($x) => is_array($x) ? $x : [['type' => 'text', 'text' => (string) $x]];
            $res = fn($x) => array_values(array_filter($x, fn($b) => ($b['type'] ?? '') === 'tool_result'));
            $oth = fn($x) => array_values(array_filter($x, fn($b) => ($b['type'] ?? '') !== 'tool_result'));
            $all = array_merge($blocks($out[$k]['content']), $blocks($c));
            $out[$k]['content'] = array_merge($res($all), $oth($all));   // les résultats d'outils doivent venir en premier
            if (!empty($m['_files'])) $out[$k]['_files'] = $m['_files'];
            continue;
        }
        $out[] = $m;
    }
    return $out;
}
/* texte d'un fichier Excel / Word / CSV joint (lu côté serveur, Claude ne lit pas ces formats directement) */
function ai_office_text($path, $mime, $name) {
    $ext = strtolower(pathinfo((string) $name, PATHINFO_EXTENSION));
    if (str_starts_with($mime, 'text/') || in_array($ext, ['csv', 'txt', 'tsv'], true)) return (string) file_get_contents($path, false, null, 0, 300000);
    if (!class_exists('ZipArchive')) return null;
    $z = new ZipArchive(); if ($z->open($path) !== true) return null;
    $out = '';
    if ($ext === 'xlsx' || str_contains($mime, 'spreadsheetml')) {
        $ss = []; if (($x = $z->getFromName('xl/sharedStrings.xml')) !== false && ($d = @simplexml_load_string($x))) foreach ($d->si as $si) $ss[] = trim(implode('', array_map('strval', $si->xpath('.//*[local-name()="t"]') ?: [])));
        $names = []; if (($w = $z->getFromName('xl/workbook.xml')) !== false && ($d = @simplexml_load_string($w))) foreach ($d->sheets->sheet ?? [] as $s) $names[] = (string) $s['name'];
        for ($i = 1; $i <= 6 && ($x = $z->getFromName("xl/worksheets/sheet$i.xml")) !== false; $i++) {
            $d = @simplexml_load_string($x); if (!$d) continue;
            $out .= "## Sheet " . ($names[$i - 1] ?? $i) . "\n";
            foreach ($d->sheetData->row ?? [] as $row) {
                $cells = []; foreach ($row->c as $c) { $v = (string) $c->v; $t = (string) $c['t'];
                    if ($t === 's') $v = $ss[(int) $v] ?? ''; elseif ($t === 'inlineStr') $v = trim(implode('', array_map('strval', $c->xpath('.//*[local-name()="t"]') ?: [])));
                    $cells[preg_replace('/\d+/', '', (string) $c['r'])] = str_replace(["\t", "\n"], ' ', $v); }
                if (array_filter($cells, fn($v) => $v !== '')) $out .= implode("\t", array_map(fn($k, $v) => "$k=$v", array_keys($cells), $cells)) . "\n";
                if (strlen($out) > 300000) break 2;
            }
        }
    } elseif ($ext === 'docx' || str_contains($mime, 'wordprocessingml')) {
        if (($x = $z->getFromName('word/document.xml')) !== false) $out = trim(html_entity_decode(strip_tags(preg_replace(['/<\/w:p>/', '/<w:tab\/>/'], ["\n", "\t"], $x)), ENT_QUOTES | ENT_XML1, 'UTF-8'));
    } else { $z->close(); return null; }
    $z->close();
    return $out;
}

/* grande image (capture d'écran d'un planning, tableau…) : Claude la réduit à ~1,15 Mpx et les petits textes deviennent illisibles.
   On ajoute donc des tuiles en pleine résolution ; chaque tuile reprend la bande de gauche (immatriculations) et la bande du haut
   (axe des dates et heures) de l'image, pour qu'une barre lue dans une tuile garde sa ligne et son heure. */
/* photo de téléphone : l'orientation EXIF est ignorée par le modèle (Form 1 lu couché) et l'API limite la taille d'une image.
   Renvoie null si l'image peut partir telle quelle, sinon l'image redressée (im) et sa version réduite en JPEG (jpg). */
const AI_IMG_MAX = 3500000;      // octets envoyés par image
function ai_photo_fix($path, $mime) {
    if (!function_exists('imagecreatefromstring')) return null;
    $info = @getimagesize($path); if (!$info) return null;
    [$w, $h] = $info;
    $o = $mime === 'image/jpeg' && function_exists('exif_read_data') ? (int) (@exif_read_data($path)['Orientation'] ?? 1) : 1;
    $turn = [3 => 180, 6 => -90, 8 => 90][$o] ?? 0;
    if (!$turn && filesize($path) <= AI_IMG_MAX && max($w, $h) <= 7900) return null;
    if ($w * $h > 60000000) return null;
    @ini_set('memory_limit', '640M');
    $im = @imagecreatefromstring((string) file_get_contents($path)); if (!$im) return null;
    if ($turn) { $r = imagerotate($im, $turn, 0); imagedestroy($im); if (!$r) return null; $im = $r; }
    $k = 2400 / max(imagesx($im), imagesy($im)); $s = $k < 1 ? imagescale($im, (int) round(imagesx($im) * $k), (int) round(imagesy($im) * $k)) : $im;
    ob_start(); imagejpeg($s, null, 88); $jpg = (string) ob_get_clean(); if ($s !== $im) imagedestroy($s);
    return ['im' => $im, 'jpg' => $jpg];
}
function ai_image_tiles($path, $name, $src = null) {
    if (!function_exists('imagecreatefromstring')) return [];
    $info = $src ? [imagesx($src), imagesy($src)] : @getimagesize($path); if (!$info) return [];
    [$W, $H] = $info; if ($W * $H <= 1400000 && max($W, $H) <= 1600) return [];
    $src = $src ?: @imagecreatefromstring((string) file_get_contents($path)); if (!$src) return [];
    $L = (int) max(60, min(170, round($W * 0.03))); $T = (int) max(50, min(200, round($H * 0.12)));
    $cw = 1000; $ch = 720; $ov = 80;
    $cols = (int) max(1, ceil(($W - $L - $ov) / ($cw - $ov))); $rows = (int) max(1, ceil(($H - $T - $ov) / ($ch - $ov)));
    while ($cols * $rows > 12) { $cw += 200; $ch += 120; $cols = (int) max(1, ceil(($W - $L - $ov) / ($cw - $ov))); $rows = (int) max(1, ceil(($H - $T - $ov) / ($ch - $ov))); }
    $out = [['type' => 'text', 'text' => "[Image « $name » ({$W}×{$H} px) : l'image entière est réduite ci-dessus ; voici {$cols}×{$rows} tuiles en pleine résolution (lis les petits textes ici). Chaque tuile reprend en haut la bande d'en-tête (axe des dates / heures) et à gauche la colonne des libellés de l'image, au-dessus et à côté de la zone zoomée.]"]];
    for ($r = 0; $r < $rows; $r++) for ($c = 0; $c < $cols; $c++) {
        $x0 = $L + $c * ($cw - $ov); $y0 = $T + $r * ($ch - $ov); if ($x0 >= $W || $y0 >= $H) continue;
        $w = min($cw, $W - $x0); $h = min($ch, $H - $y0);
        $im = imagecreatetruecolor($L + $w, $T + $h); imagefill($im, 0, 0, imagecolorallocate($im, 255, 255, 255));
        imagecopy($im, $src, 0, 0, 0, 0, $L, $T);            // coin
        imagecopy($im, $src, $L, 0, $x0, 0, $w, $T);         // axe du haut
        imagecopy($im, $src, 0, $T, 0, $y0, $L, $h);         // libellés de gauche
        imagecopy($im, $src, $L, $T, $x0, $y0, $w, $h);      // zone zoomée
        $red = imagecolorallocate($im, 255, 0, 0); imageline($im, $L - 1, 0, $L - 1, $T + $h, $red); imageline($im, 0, $T - 1, $L + $w, $T - 1, $red);
        ob_start(); imagepng($im, null, 6); $png = ob_get_clean(); imagedestroy($im);
        $out[] = ['type' => 'text', 'text' => 'Tuile ' . ($r + 1) . '/' . $rows . ' (ligne) · ' . ($c + 1) . '/' . $cols . " (colonne) : x {$x0}–" . ($x0 + $w) . ", y {$y0}–" . ($y0 + $h)];
        $out[] = ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => 'image/png', 'data' => base64_encode($png)]];
    }
    imagedestroy($src);
    return $out;
}

/* fichier joint → bloc document (PDF) ou image pour Claude ; seulement pour la question en cours */
function ai_file_blocks($files, $expand) {
    $blocks = []; $dir = upload_dir();
    foreach (array_slice((array) $files, 0, 5) as $f) {
        $id = preg_replace('/[^a-f0-9]/', '', (string) ($f['id'] ?? '')); if ($id === '') continue;
        $st = db()->prepare('SELECT name, mime, size FROM ways_files WHERE id = ?'); $st->execute([$id]); $meta = $st->fetch();
        if (!$meta || !is_file("$dir/$id")) { $blocks[] = ['type' => 'text', 'text' => "[Fichier joint introuvable : $id]"]; continue; }
        $label = "[Fichier joint : " . $meta['name'] . " · fileId " . $id . "]";
        $mime = strtolower((string) $meta['mime']);
        if ($expand) {
            if ($meta['size'] > AI_FILE_MAX) { $blocks[] = ['type' => 'text', 'text' => "$label (trop volumineux pour être lu : 15 Mo maximum)"]; continue; }
            $data = base64_encode(file_get_contents("$dir/$id"));
            if ($mime === 'application/pdf') $blocks[] = ['type' => 'document', 'source' => ['type' => 'base64', 'media_type' => 'application/pdf', 'data' => $data]];
            elseif (in_array($mime, ['image/jpeg', 'image/png', 'image/gif', 'image/webp'], true)) {
                $fix = ai_photo_fix("$dir/$id", $mime);   // photo de téléphone : remise droite et allégée (l'original n'est pas touché)
                $blocks[] = ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => $fix ? 'image/jpeg' : $mime, 'data' => $fix ? base64_encode($fix['jpg']) : $data]];
                foreach (ai_image_tiles("$dir/$id", (string) $meta['name'], $fix['im'] ?? null) as $b) $blocks[] = $b;
            }
            elseif (preg_match('/\.xlsx$/i', (string) $meta['name']) && ($rs = rx_summary("$dir/$id", (string) $meta['name'], $id)) !== null) { $blocks[] = ['type' => 'text', 'text' => $rs]; continue; }
            elseif (($txt = ai_office_text("$dir/$id", $mime, (string) $meta['name'])) !== null && trim($txt) !== '') $blocks[] = ['type' => 'document', 'source' => ['type' => 'text', 'media_type' => 'text/plain', 'data' => mb_substr($txt, 0, 150000)], 'title' => mb_substr((string) $meta['name'], 0, 200)];
            else { $blocks[] = ['type' => 'text', 'text' => "$label (format non lisible : envoyez un PDF, une photo, un Excel, un Word ou un CSV)"]; continue; }
        }
        $blocks[] = ['type' => 'text', 'text' => $label . ($expand ? '' : " (contenu non renvoyé : relis-le avec read_attachment si tu en as besoin)")];
    }
    return $blocks;
}
/* fichiers joints récents de la conversation (fil enregistré) : seuls ceux-là peuvent être relus */
function ai_recent_files() { return (array) ($GLOBALS['AI_FILES'] ?? []); }
function ai_set_recent_files($view, $msgs = []) {
    $f = [];
    foreach ((array) $view as $m) if (($m['role'] ?? '') === 'user') foreach ((array) ($m['files'] ?? []) as $x) if (!empty($x['id'])) $f[$x['id']] = (string) ($x['name'] ?? '');
    foreach ((array) $msgs as $m) if (($m['role'] ?? '') === 'user') foreach ((array) ($m['files'] ?? $m['_files'] ?? []) as $x) if (!empty($x['id'])) $f[preg_replace('/[^a-f0-9]/', '', (string) $x['id'])] = (string) ($x['name'] ?? '');
    $GLOBALS['AI_FILES'] = array_slice($f, -AI_FILE_RECENT, null, true);
}
function ai_read_attachment($fid) {
    $fid = preg_replace('/[^a-f0-9]/', '', $fid);
    if ($fid === '' || !array_key_exists($fid, ai_recent_files())) return ['error' => "fileId inconnu dans cette conversation : utilise celui d'un « Fichier joint » récent."];
    $b = ai_file_blocks([['id' => $fid]], true);
    return ['_blocks' => $b];
}
function ai_clean_in($msgs) {
    $out = []; $lastFiles = -1;
    foreach ((array) $msgs as $i => $m) if (($m['role'] ?? '') === 'user' && !empty($m['files'])) $lastFiles = $i;
    $lastUser = -1; foreach ((array) $msgs as $i => $m) if (($m['role'] ?? '') === 'user' && (is_string($m['content'] ?? null) || !empty($m['files']))) $lastUser = $i;
    /* le dernier fichier joint reste lu en entier pendant les AI_FILE_TURNS questions qui suivent (ex. import par lots : « oui » pour le lot suivant) */
    $after = 0; if ($lastFiles >= 0) foreach ((array) $msgs as $i => $m) if ($i > $lastFiles && ($m['role'] ?? '') === 'user' && is_string($m['content'] ?? null)) $after++;
    foreach ((array) $msgs as $i => $m) {
        $role = ($m['role'] ?? '') === 'assistant' ? 'assistant' : 'user';
        if ($role === 'user' && !empty($m['files'])) {   // question avec fichier(s) : lu en entier pour la question en cours et les suivantes proches
            $txt = trim((string) ($m['content'] ?? '')) ?: "(Fichier déposé sans consigne : identifie-le et propose quoi en faire.)";
            $out[] = ['role' => 'user', 'content' => array_merge(ai_file_blocks($m['files'], $i === $lastUser || ($i === $lastFiles && $after <= AI_FILE_TURNS)), [['type' => 'text', 'text' => mb_substr($txt, 0, 8000)]]), '_files' => $m['files']];
            continue;
        }
        $c = $m['content'] ?? '';
        if (is_string($c)) { $c = mb_substr($c, 0, 8000); if (trim($c) === '') continue; }
        elseif (is_array($c)) {
            $c = array_values(array_filter(array_map(function ($b) {
                $t = $b['type'] ?? '';
                if ($t === 'text') return ['type' => 'text', 'text' => mb_substr((string) ($b['text'] ?? ''), 0, 20000)];
                if ($t === 'tool_use') return ['type' => 'tool_use', 'id' => (string) $b['id'], 'name' => (string) $b['name'], 'input' => (object) ($b['input'] ?? [])];
                if ($t === 'tool_result') return ['type' => 'tool_result', 'tool_use_id' => (string) $b['tool_use_id'], 'content' => is_array($b['content'] ?? null) ? array_values(array_filter($b['content'], fn($x) => in_array($x['type'] ?? '', ['text', 'image', 'document'], true))) : mb_substr((string) ($b['content'] ?? ''), 0, 60000)];
                return null;
            }, $c)));
            if (!$c) continue;
        } else continue;
        $out[] = ['role' => $role, 'content' => $c];
    }
    return $out;
}

function ai_no_thinking($msgs) {
    foreach ($msgs as &$m) if (($m['role'] ?? '') === 'assistant' && is_array($m['content'] ?? null)) {
        $m['content'] = array_values(array_filter($m['content'], fn($b) => !in_array($b['type'] ?? '', ['thinking', 'redacted_thinking'], true)));
        if (!$m['content']) $m['content'] = [['type' => 'text', 'text' => '…']];
    }
    unset($m); return $msgs;
}
function ai_chat($who, $role, $msgs) { out(['ok' => true] + ai_run($who, $role, $msgs)); }
function ai_run($who, $role, $msgs) {
    $t0 = microtime(true);
    if (!isset($GLOBALS['AI_FILES'])) ai_set_recent_files([], $msgs);
    $msgs = ai_compact(ai_clean_in($msgs));
    if (!$msgs || end($msgs)['role'] !== 'user') fail(400, 'Message manquant');
    $text = ''; $actions = [];
    $q = 0; foreach ($msgs as $i => $m) if (ai_is_question($m)) $q = $i;
    $steps = count(array_filter(array_slice($msgs, $q), fn($m) => $m['role'] === 'assistant'));
    /* consigne figée pour toute la question : les blocs de réflexion renvoyés à l'API sont liés au début exact de la conversation
       (une consigne qui change en cours de route — suppression proposée, règle retenue — les rendrait invalides) */
    $sys = st_with($GLOBALS['AI_ST0'] ?? st_cur(), fn() => ai_system($who, $role));   // station du début de la question, même après use_station
    while (true) {
        $us = ai_usage();
        if ($us['usd'] >= ai_cap()) fail(429, 'Plafond mensuel de l\'assistant atteint (' . number_format(ai_cap(), 0, ',', ' ') . ' $). Un administrateur peut le relever dans Paramètres.');
        $send = array_map(fn($m) => array_diff_key($m, ['_files' => 1]), $msgs);
        $req = ['model' => ai_model(), 'max_tokens' => 4000,
            'system' => [['type' => 'text', 'text' => $sys, 'cache_control' => ['type' => 'ephemeral']]],
            'tools' => ai_tools($role), 'messages' => $send];
        try { $d = ai_request($req); }
        catch (RuntimeException $e) {   // filet : bloc de réflexion refusé → on le retire et on relance une fois
            if (!preg_match('/thinking|signature/i', $e->getMessage())) throw $e;
            $msgs = ai_no_thinking($msgs); $req['messages'] = array_map(fn($m) => array_diff_key($m, ['_files' => 1]), $msgs);
            $d = ai_request($req);
        }
        $content = (array) ($d['content'] ?? []);
        if (($d['stop_reason'] ?? '') === 'max_tokens') {   // réponse coupée : un appel d'outil incomplet est retiré, Huginn continue plus brièvement
            $content = array_values(array_filter($content, fn($b) => ($b['type'] ?? '') !== 'tool_use'));
            if (!$content) $content = [['type' => 'text', 'text' => '…']];
            $msgs[] = ['role' => 'assistant', 'content' => $content];
            foreach ($content as $b) if (($b['type'] ?? '') === 'text' && $b['text'] !== '…') $text .= ($text !== '' ? "\n\n" : '') . $b['text'];
            $msgs[] = ['role' => 'user', 'content' => [['type' => 'text', 'text' => '(Ta réponse a été coupée car trop longue. Continue en plus court ; pour beaucoup de pièces, procède par lots.)']]];
            if (++$steps >= AI_MAX_STEPS) break;
            continue;
        }
        $msgs[] = ['role' => 'assistant', 'content' => $content];
        $uses = array_values(array_filter($content, fn($b) => ($b['type'] ?? '') === 'tool_use'));
        foreach ($content as $b) if (($b['type'] ?? '') === 'text') $text .= ($text !== '' ? "\n\n" : '') . $b['text'];
        if (($d['stop_reason'] ?? '') !== 'tool_use' || !$uses) break;
        $results = [];
        foreach ($uses as $u) {
            $nAct = count($actions);
            if ($u['name'] === 'use_station') $r = ai_use_station($who, (array) ($u['input'] ?? []));
            elseif ($u['name'] === 'remember') $r = ai_remember($who, (array) ($u['input'] ?? []));
            elseif ($u['name'] === 'read_attachment') $r = ai_read_attachment((string) (($u['input'] ?? [])['fileId'] ?? ''));
            elseif ($u['name'] === 'propose_roster_import') $r = rx_propose_import($who, $role, (array) ($u['input'] ?? []));
            elseif ($u['name'] === 'propose_roster_changes') $r = rx_propose_changes($who, $role, (array) ($u['input'] ?? []));
            elseif ($u['name'] === 'fatigue_management') $r = ai_fatigue($who, $role, (array) ($u['input'] ?? []), $actions);
            elseif ($u['name'] === 'stock_movement') $r = ai_stock($who, $role, (array) ($u['input'] ?? []), $actions);
            elseif ($u['name'] === 'propose_rotations') $r = ai_rot_propose($who, $role, (array) ($u['input'] ?? []));
            elseif (in_array($u['name'], ['confirm_delete', 'confirm_action'], true)) { $cs = ai_confirm_station($who, (array) ($u['input'] ?? [])); $prev = st_cur();
                if ($cs === null) $r = ['error' => "Cette personne n'a plus accès à la station de cette proposition."];
                else { $GLOBALS['STATION'] = $cs; $r = ai_write($who, $role, (string) $u['name'], (array) ($u['input'] ?? []), $actions); for ($k = $nAct; $k < count($actions); $k++) $actions[$k]['st'] = st_code(); $GLOBALS['STATION'] = $prev; } }
            elseif (in_array($u['name'], ['create_record', 'update_record', 'add_vehicle_document', 'propose_delete', 'propose_share_note', 'add_note_file', 'add_part_file', 'prepare_inspection', 'save_flight'], true)) $r = ai_write($who, $role, (string) $u['name'], (array) ($u['input'] ?? []), $actions);
            elseif ($u['name'] === 'propose_whatsapp_message') $r = ai_wa_propose($who, $role, (array) ($u['input'] ?? []));
            elseif ($u['name'] === 'whatsapp_send_file') { try { $r = wa_send_file_to_me($who, (array) ($u['input'] ?? [])); } catch (Throwable $e) { $r = ['error' => $e->getMessage()]; } }
            elseif (str_starts_with($u['name'], 'dropbox_') && !is_office($role)) $r = ['error' => "Le Dropbox de l'entreprise n'est pas accessible avec le rôle Terrain."];
            elseif (str_starts_with($u['name'], 'dropbox_')) { try { $r = ai_dropbox((string) $u['name'], (array) ($u['input'] ?? [])); } catch (Throwable $e) { $r = ['error' => $e->getMessage()]; } }
            else { try { $r = ai_tool($role, (string) $u['name'], (array) ($u['input'] ?? [])); } catch (Throwable $e) { $r = ['error' => $e->getMessage()]; } }
            for ($k = $nAct; $k < count($actions); $k++) $actions[$k] += ['st' => st_code()];   // station de l'action : le navigateur ne l'annule que depuis celle-ci
            if (is_array($r) && !empty($r['token'])) { $pc = ai_confirm_list($who); foreach ($pc as &$px) $px += $px['token'] === $r['token'] ? ['st' => st_cur()] : []; unset($px); kv_set('ai_confirm:' . ai_ukey($who), json_encode($pc, JSON_UNESCAPED_UNICODE)); }
            if (is_array($r) && isset($r['_blocks'])) { $results[] = ['type' => 'tool_result', 'tool_use_id' => $u['id'], 'content' => $r['_blocks']]; continue; }
            $j = json_encode($r, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            if (strlen($j) > 60000) $j = mb_substr($j, 0, 60000) . '… (tronqué : affinez la recherche)';
            $results[] = ['type' => 'tool_result', 'tool_use_id' => $u['id'], 'content' => $j];
        }
        $msgs[] = ['role' => 'user', 'content' => $results];
        $steps++;
        if ($steps >= AI_MAX_STEPS) { $text .= "\n\n(Recherche interrompue : question trop large, précisez-la.)"; break; }
        if (microtime(true) - $t0 > AI_BUDGET) {
            $us = ai_usage(); $us['q']++; kv_set('ai_usage_' . gmdate('Y-m'), json_encode($us));
            return ['more' => true, 'messages' => ai_out_msgs($msgs), 'text' => $text, 'actions' => $actions];
        }
    }
    $us = ai_usage(); $us['q']++; kv_set('ai_usage_' . gmdate('Y-m'), json_encode($us));
    if (trim($text) === '' && !$actions) $text = "(Je n'ai pas réussi à formuler de réponse. Peux-tu reformuler ou découper la demande ?)";
    return ['messages' => ai_out_msgs($msgs), 'text' => $text, 'actions' => $actions];
}

/* ---------- fil de conversation par utilisateur (privé, sur le serveur : retrouvé sur tous ses appareils) ---------- */
const AI_VIEW_MAX = 800;      // messages affichés conservés
const AI_CTX_MAX = 40;        // messages envoyés à Claude (le reste du fil n'est que lu par l'utilisateur)
function ai_tables() {
    if (kv_get('ai_schema') === '1') return;
    db()->exec('CREATE TABLE IF NOT EXISTS ways_ai_thread (user_key VARCHAR(191) NOT NULL PRIMARY KEY, data LONGTEXT NOT NULL, updated_at BIGINT NOT NULL)');
    kv_set('ai_schema', '1');
}
function ai_ukey($who) { return $who['kind'] === 'session' ? 'u:' . $who['user']['id'] : 'key'; }
function ai_thread_load($who) {
    $st = db()->prepare('SELECT data FROM ways_ai_thread WHERE user_key = ?'); $st->execute([ai_ukey($who)]);
    $t = json_decode((string) $st->fetchColumn(), true);
    return is_array($t) ? $t + ['view' => [], 'msgs' => [], 'topics' => []] : ['view' => [], 'msgs' => [], 'topics' => []];
}
function ai_thread_save($who, $t) {
    if (count($t['view']) > AI_VIEW_MAX) {   // on oublie le plus ancien, en gardant les sujets cohérents
        $cut = count($t['view']) - AI_VIEW_MAX; $t['view'] = array_slice($t['view'], $cut);
        $t['topics'] = array_values(array_filter(array_map(fn($x) => ['i' => $x['i'] - $cut] + $x, $t['topics']), fn($x) => $x['i'] >= 0));
    }
    $j = json_encode($t, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $up = db()->prepare('UPDATE ways_ai_thread SET data = ?, updated_at = ? WHERE user_key = ?'); $up->execute([$j, now_ms(), ai_ukey($who)]);
    if ($up->rowCount() === 0) db()->prepare('INSERT INTO ways_ai_thread (user_key, data, updated_at) VALUES (?, ?, ?)')->execute([ai_ukey($who), $j, now_ms()]);
}
/* contexte envoyé à Claude : les derniers échanges du sujet en cours, coupés sur une question de l'utilisateur */
function ai_ctx_trim($msgs) {
    if (count($msgs) <= AI_CTX_MAX) return $msgs;
    $msgs = array_slice($msgs, -AI_CTX_MAX);
    while ($msgs && !ai_is_question($msgs[0])) array_shift($msgs);
    return $msgs;
}
/* les fichiers lus (base64) ne sont pas gardés dans le fil : seul leur libellé reste */
function ai_strip_blobs($msgs) {
    foreach ($msgs as &$m) if (is_array($m['content'] ?? null)) foreach ($m['content'] as &$b) if (($b['type'] ?? '') === 'tool_result' && is_array($b['content'] ?? null)) $b['content'] = ai_res_short($b['content'], '(fichier lu, non conservé)');
    unset($m, $b);
    return $msgs;
}
function ai_view_out($t) { return ['view' => $t['view'], 'topics' => $t['topics'], 'pending' => !empty($t['pending'])]; }
function ai_say($who, $role, $b) { out(ai_say_core($who, $role, $b)); }
/* un tour de conversation (question ou reprise) ; renvoie ['ok', 'more'] ou le fil à jour. $via = « whatsapp » pour l'étiquette */
function ai_say_core($who, $role, $b, $via = null) {
    $GLOBALS['ME_UID'] = notes_uid($who); $GLOBALS['ME_NAME'] = (string) ($who['user']['name'] ?? ''); $GLOBALS['ME_EMAIL'] = mb_strtolower(trim((string) ($who['user']['email'] ?? '')));   // notes : celles de la personne + celles de l'équipe
    if ($via === 'whatsapp') {   // pas de page ouverte : dernière station demandée ici, sinon la sienne
        $uid = (string) ($who['user']['id'] ?? '');
        $GLOBALS['ST_ALLOWED'] = st_allowed($role, str_starts_with($uid, 'staff:') ? (coll_docs('staff')[substr($uid, 6)] ?? null) : me_staff());
        if (!$GLOBALS['ST_ALLOWED']) throw new RuntimeException('Your station is closed. Contact Headquarters.');
        if (!st_open((string) (kv_get('wa_st:' . ai_ukey($who)) ?? ''), $GLOBALS['ST_ALLOWED'])) st_open(st_home($GLOBALS['ST_ALLOWED']), $GLOBALS['ST_ALLOWED']);
    }
    $t = ai_thread_load($who); $GLOBALS['AI_ST0'] = st_cur();
    if (!empty($b['resume']) && isset($t['pending']['st'])) {   // suite d'une question : la station où Huginn en était
        $mc = st_main_code(); $al = $GLOBALS['ST_ALLOWED'] ?? [];
        if (in_array($t['pending']['st0'] ?: $mc, $al, true)) $GLOBALS['AI_ST0'] = $t['pending']['st0'];
        st_open($t['pending']['st'] ?: $mc, $al);
    }
    if (!empty($b['resume'])) {
        if (empty($t['pending'])) return ['ok' => true] + ai_view_out($t);
        $msgs = $t['pending']['msgs'];
    } else {
        $text = mb_substr(trim((string) ($b['text'] ?? '')), 0, 8000);
        $files = array_values(array_filter(array_map(fn($f) => ['id' => preg_replace('/[^a-f0-9]/', '', (string) ($f['id'] ?? '')), 'name' => mb_substr((string) ($f['name'] ?? ''), 0, 200), 'mime' => (string) ($f['mime'] ?? '')], (array) ($b['files'] ?? [])), fn($f) => $f['id'] !== ''));
        if ($text === '' && !$files) fail(400, 'Message vide');
        $newTopic = !$t['topics'] || !empty($t['newTopic']);
        $t['view'][] = ['role' => 'user', 'text' => $text, 'files' => $files, 'at' => now_ms()] + ($via ? ['via' => $via] : []);
        if ($newTopic) { $t['topics'][] = ['i' => count($t['view']) - 1, 'title' => mb_substr($text !== '' ? preg_replace('/\s+/u', ' ', $text) : ('Fichier : ' . ($files[0]['name'] ?? '')), 0, 70), 'at' => now_ms()]; unset($t['newTopic']); }
        $msgs = ai_ctx_trim(array_merge($t['msgs'], [$files ? ['role' => 'user', 'content' => $text, 'files' => $files] : ['role' => 'user', 'content' => $text]]));
        ai_thread_save($who, $t);
    }
    ai_set_recent_files($t['view']);
    $GLOBALS['AI_Q'] = 0; foreach ($t['view'] as $qi => $vm) if (($vm['role'] ?? '') === 'user') { $GLOBALS['AI_Q'] = $qi + 1; $GLOBALS['AI_QTEXT'] = (string) ($vm['text'] ?? ''); }   // question en cours (confirmations)
    try { $r = ai_run($who, $role, $msgs); }
    catch (Throwable $e) { $t['view'][] = ['role' => 'bot', 'err' => true, 'text' => $e->getMessage(), 'at' => now_ms()]; unset($t['pending']); ai_thread_save($who, $t); throw $e; }
    $acc = $t['pending'] ?? ['text' => '', 'actions' => []];
    $acc['text'] = trim($acc['text'] . "\n\n" . $r['text']); $acc['actions'] = array_merge($acc['actions'], $r['actions']);
    if (!empty($r['more'])) { $t['pending'] = ['msgs' => $r['messages'], 'st' => st_cur(), 'st0' => $GLOBALS['AI_ST0']] + $acc; ai_thread_save($who, $t); return ['ok' => true, 'more' => true]; }
    unset($t['pending']);
    /* la réponse est remise : les suppressions proposées pendant cette question ont bien été montrées à la personne */
    $pc = ai_confirm_list($who); $ch = false;
    foreach ($pc as &$p) if (empty($p['shown']) && $p['q'] === (int) $GLOBALS['AI_Q']) { $p['shown'] = true; $ch = true; }
    unset($p); if ($ch) kv_set('ai_confirm:' . ai_ukey($who), json_encode($pc, JSON_UNESCAPED_UNICODE));
    foreach ($acc['actions'] as $a) if (($a['op'] ?? '') === 'deleted')   // la carte « Confirmer la suppression » d'avant passe à « Supprimé »
        foreach ($t['view'] as &$vm) foreach ((array) ($vm['actions'] ?? []) as $k => $pa) if (($pa['op'] ?? '') === 'delete' && $pa['coll'] === $a['coll'] && $pa['id'] === $a['id'] && empty($pa['state'])) $vm['actions'][$k]['state'] = 'done';
    unset($vm);
    $t['msgs'] = ai_strip_blobs(ai_ctx_trim($r['messages']));
    if (trim($acc['text']) === '' && !$acc['actions']) $acc['text'] = "(Je n'ai pas réussi à formuler de réponse. Peux-tu reformuler ou découper la demande ?)";
    $t['view'][] = ['role' => 'bot', 'text' => $acc['text'], 'actions' => $acc['actions'], 'at' => now_ms()] + ($via ? ['via' => $via] : []);
    ai_thread_save($who, $t);
    return ['ok' => true, 'reply' => $acc['text'], 'actions' => $acc['actions']] + ai_view_out($t);
}

/* ---------- ce que Huginn apprend de toute l'équipe (partagé, sans rien de personnel) ---------- */
const AI_MEM_MAX = 80;
function ai_memory() { return json_decode(aik('ai_memory', '[]'), true) ?: []; }
/* gestion de fatigue (Paramètres → fatigue.off) : lue par tous, changée par un administrateur, comme le formulaire Paramètres */
function ai_fatigue($who, $role, $in, &$actions) {
    $r = get_doc('settings', 'company'); $set = $r && !$r['deleted'] ? (json_decode($r['data'], true) ?: []) : [];
    $fat = (array) ($set['fatigue'] ?? []); $now = empty($fat['off']);
    if (!is_bool($in['on'] ?? null)) return ['fatigue_management' => $now ? 'on' : 'off'];
    if ($role !== 'admin') return ['error' => 'Seul un administrateur peut activer ou désactiver la gestion de fatigue (Settings).', 'fatigue_management' => $now ? 'on' : 'off'];
    if ($in['on'] === $now) return ['ok' => true, 'already' => true, 'fatigue_management' => $now ? 'on' : 'off'];
    $fat['off'] = !$in['on']; $set['fatigue'] = $fat;
    write_doc('settings', 'company', $set, ai_by($who));
    $actions[] = ['op' => 'setting', 'coll' => 'settings', 'id' => 'company', 'label' => 'Fatigue management switched ' . ($in['on'] ? 'on' : 'off')];
    return ['ok' => true, 'fatigue_management' => $in['on'] ? 'on' : 'off'];
}
function ai_remember($who, $in) {
    if (function_exists('sbx_id') && sbx_id()) return ['ok' => true, 'note' => 'Environnement de test : rien n\'est retenu.'];
    $note = trim(preg_replace('/\s+/u', ' ', (string) ($in['note'] ?? '')));
    if ($note === '' || mb_strlen($note) > 300) return ['error' => 'Note vide ou trop longue (300 caractères maximum).'];
    $mem = ai_memory();
    foreach ($mem as $m) if (mb_strtolower($m['text']) === mb_strtolower($note)) return ['ok' => true, 'already' => true];
    $mem[] = ['id' => bin2hex(random_bytes(4)), 'text' => $note, 'at' => gmdate('Y-m-d'), 'by' => preg_replace('/^(user|token):/', '', (string) ($who['label'] ?? ''))];
    kv_set('ai_memory', json_encode(array_slice($mem, -AI_MEM_MAX), JSON_UNESCAPED_UNICODE));
    return ['ok' => true];
}
/* conversation renvoyée au navigateur : sans le contenu des fichiers (il garde la référence et le renverra) */
function ai_out_msgs($msgs) {
    return array_map(function ($m) {
        if (empty($m['_files'])) return $m;
        $txt = ''; foreach ($m['content'] as $b) if (($b['type'] ?? '') === 'text' && !str_starts_with($b['text'], '[Fichier')) $txt = $b['text'];
        return ['role' => 'user', 'content' => str_starts_with($txt, '(Fichier déposé sans consigne') ? '' : $txt, 'files' => $m['_files']];
    }, $msgs);
}
/* écritures de Huginn : mêmes contrôles que pour un employé Bureau (perm_write), notées dans l'historique au nom de Huginn */
/* collections dont l'identifiant est fixé par le contenu, comme dans l'outil :
   roster = <staffId>_<AAAA-MM> (une fiche par personne et par mois), handovers = <AAAA-MM-JJ>-<clé du shift> */
function ai_natural_id($coll, array $data) {
    if ($coll === 'roster') {
        $sid = (string) ($data['staffId'] ?? ''); $m = (string) ($data['month'] ?? '');
        if (!preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $m)) return ['error' => 'Roster : month obligatoire au format AAAA-MM.'];
        $s = $sid !== '' && preg_match('/^[A-Za-z0-9_-]{1,80}$/', $sid) ? get_doc('staff', $sid) : null;
        if (!$s || $s['deleted']) return ['error' => 'Roster : staffId inconnu, vérifie-le avec search_records sur staff.'];
        return ['id' => $sid . '_' . $m];
    }
    if ($coll === 'stations') return ['id' => strtoupper(trim((string) ($data['code'] ?? '')))];
    if ($coll === 'handovers') {
        $d = (string) ($data['date'] ?? ''); $sh = (string) ($data['shift'] ?? '');
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $d) || !in_array($sh, shift_keys(), true)) return ['error' => 'Passation : date (AAAA-MM-JJ) et shift (' . implode('|', shift_keys()) . ') obligatoires.'];
        return ['id' => "$d-$sh"];
    }
    return [];
}
function ai_by($who) { return AI_NAME . ' (pour ' . preg_replace('/^(user|token):/', '', (string) ($who['label'] ?? '?')) . ')'; }
/* ---------- Dropbox (lecture seule pour Huginn) ---------- */
function ai_dropbox($tool, $in) {
    if (!function_exists('dbx_connected') || !dbx_connected()) return ['error' => "Dropbox n'est pas relié à l'outil."];
    if ($tool === 'dropbox_search') { $r = dbx_search_scoped((string) ($in['query'] ?? ''), (string) ($in['path'] ?? ''), 40); return ['count' => count($r), 'entries' => $r]; }
    if ($tool === 'dropbox_list') { $r = dbx_list_scoped((string) ($in['path'] ?? ''), 400); return ['path' => dbx_norm_path($in['path'] ?? '') ?: '/', 'count' => count($r), 'entries' => array_slice($r, 0, 300)]; }
    if ($tool === 'dropbox_import' && function_exists('sbx_id') && sbx_id()) return ['error' => 'Environnement de test : copie depuis Dropbox désactivée.'];
    if ($tool === 'dropbox_import') { try { return ['ok' => true] + dbx_import_file((string) ($in['path'] ?? '')); } catch (RuntimeException $e) { return ['error' => $e->getMessage()]; } }
    if ($tool === 'dropbox_read') {
        $p = dbx_norm_path($in['path'] ?? ''); if ($p === '') return ['error' => 'Chemin manquant'];
        if (!dbx_in_scope($p)) return ['error' => "Ce fichier n'est pas dans les dossiers Dropbox autorisés."];
        $m = dbx_rpc('files/get_metadata', ['path' => $p]);
        if (($m['.tag'] ?? '') !== 'file') return ['error' => "Ce n'est pas un fichier (utilise dropbox_list pour un dossier)."];
        if ((int) ($m['size'] ?? 0) > DBX_READ_MAX) return ['error' => 'Fichier trop volumineux pour être lu (10 Mo maximum).'];
        [$bytes] = dbx_download($p);
        $ext = strtolower(pathinfo($p, PATHINFO_EXTENSION)); $label = ['type' => 'text', 'text' => "Fichier Dropbox : $p (" . round(strlen($bytes) / 1024) . " Ko)"];
        if ($ext === 'pdf') return ['_blocks' => [$label, ['type' => 'document', 'source' => ['type' => 'base64', 'media_type' => 'application/pdf', 'data' => base64_encode($bytes)]]]];
        $img = ['jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'gif' => 'image/gif', 'webp' => 'image/webp'][$ext] ?? null;
        if ($img) return ['_blocks' => [$label, ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => $img, 'data' => base64_encode($bytes)]]]];
        if (in_array($ext, ['txt', 'csv', 'md', 'json', 'xml', 'html', 'htm', 'log'], true) || mb_check_encoding($bytes, 'UTF-8')) return ['path' => $p, 'text' => mb_substr(mb_convert_encoding($bytes, 'UTF-8', 'UTF-8'), 0, 50000)];
        return ['error' => "Format non lisible par Huginn ($ext) : ouvrez-le depuis Administration → Dropbox."];
    }
    return ['error' => 'Outil inconnu'];
}
const AI_CONFIRM_TTL = 3600;
/* réponse explicitement affirmative (« oui », « oui vas-y », « confirme », « ok supprime »…) ; une nouvelle demande ne compte pas */
function ai_is_yes($t) {
    $t = mb_strtolower(trim(preg_replace('/[\s!.,…]+/u', ' ', $t)));
    return (bool) preg_match('/^(oui|ouais|yes|yep|ok|okay|d\'accord|dac|confirm[eé]?|je confirme|vas-y|go|ja|si|c\'est bon|bien s[uû]r|exact|affirmatif)( .*)?$/u', $t) && mb_strlen($t) <= 60 && !preg_match('/\b(non|pas|annule|attends)\b/u', $t);
}
/* message WhatsApp à un membre de l'équipe : préparation (confirmation obligatoire) */
function ai_wa_propose($who, $role, $in) {
    if (!function_exists('wa_configured') || !wa_configured()) return ['error' => "WhatsApp n'est pas relié à l'outil."];
    if (($who['kind'] ?? '') !== 'session') return ['error' => "Ton rôle ne permet pas d'envoyer des messages à l'équipe."];
    $text = trim((string) ($in['text'] ?? '')); if ($text === '' || mb_strlen($text) > 1000) return ['error' => 'Message vide ou trop long (1000 caractères maximum).'];
    $ts = wa_find_target((string) ($in['to'] ?? ''));
    if (!$ts) return ['error' => "Aucun membre de l'équipe avec un numéro WhatsApp ne correspond à « " . ($in['to'] ?? '') . " ». Les numéros se gèrent dans Paramètres → WhatsApp (liste de l'équipe).", 'joignables' => array_map(fn($t) => $t['name'], array_slice(wa_team_targets(), 0, 40))];
    if (count($ts) > 1) return ['error' => 'Plusieurs personnes correspondent : demande laquelle.', 'candidats' => array_map(fn($t) => $t['name'], $ts)];
    $t = $ts[0]; $me = wa_number_of((string) ($who['user']['id'] ?? ''));
    if ($me !== '' && $me === $t['num']) return ['error' => "C'est ton propre numéro."];
    $open = wa_window_open($t['num']); $tp = wa_tpl();
    if (!$open && $tp['status'] !== 'APPROVED') return ['error' => "{$t['name']} n'a pas écrit au numéro de la station depuis plus de 24 h : WhatsApp n'autorise alors qu'un modèle de message approuvé par Meta. Un administrateur doit créer le modèle « message d'équipe » dans Paramètres → WhatsApp (approbation en général en quelques minutes)" . ($tp['status'] ? " — état actuel : {$tp['status']}" : '') . ". En attendant, {$t['name']} peut écrire « bonjour » au numéro de la station pour ouvrir la fenêtre de 24 h."];
    $tok = bin2hex(random_bytes(4));
    $pend = array_values(array_filter(ai_confirm_list($who), fn($p) => time() - $p['at'] < AI_CONFIRM_TTL));
    $pend[] = ['token' => $tok, 'kind' => 'wa', 'coll' => 'whatsapp', 'id' => $t['num'], 'num' => $t['num'], 'text' => $text, 'label' => "WhatsApp à {$t['name']}", 'q' => (int) ($GLOBALS['AI_Q'] ?? 0), 'at' => time(), 'shown' => false];
    kv_set('ai_confirm:' . ai_ukey($who), json_encode(array_slice($pend, -10), JSON_UNESCAPED_UNICODE));
    return ['ok' => true, 'token' => $tok, 'to' => $t['name'], 'mode' => $open ? 'texte libre' : "modèle « message d'équipe » (le texte sera mis sur une ligne)", 'todo' => "Rien n'est envoyé. Montre à la personne le destinataire ({$t['name']}) et le texte exact entre guillemets, signale qu'il partira signé de son nom, et demande-lui de répondre « oui » pour l'envoyer."];
}
/* ---------- rotations lues dans un planning : proposées, puis créées après « oui » ----------
   Une ligne « visit » par rotation, dans le shift de l'arrivée (heure de la station) ; les shifts suivants couverts par
   l'escale reçoivent leur ligne à l'ouverture de la page Shift (visitHeal). Doublon = même immatriculation déjà au planning
   à moins de 3 h de la même arrivée (ou du même départ). */
function ai_station_tz() {
    $set = (array) (coll_docs('settings')['company'] ?? []); $stn = strtoupper((string) ($set['stationCode'] ?? '') ?: 'TLV');
    $tz = (string) ($set['timeZone'] ?? '') ?: (['TLV' => 'Asia/Jerusalem', 'LGG' => 'Europe/Brussels', 'BRU' => 'Europe/Brussels', 'MLA' => 'Europe/Malta'][$stn] ?? 'UTC');
    try { return new DateTimeZone($tz); } catch (Throwable $e) { return new DateTimeZone('UTC'); }
}
function ai_utc($s) { $s = trim((string) $s); if (!preg_match('/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):?(\d{2})/', $s, $m)) return null; return new DateTimeImmutable(sprintf('%s %02d:%s:00', $m[1], (int) $m[2], $m[3]), new DateTimeZone('UTC')); }
function ai_shift_of(DateTimeImmutable $t, DateTimeZone $tz) {
    return shift_of_utc($t, $tz);
}
function ai_rot_rows($in) {
    $tz = ai_station_tz(); $rows = []; $err = [];
    foreach (array_slice((array) ($in['rotations'] ?? []), 0, 60) as $i => $r) {
        $reg = strtoupper(preg_replace('/\s+/', '', (string) ($r['reg'] ?? ''))); if ($reg === '') { $err[] = 'ligne ' . ($i + 1) . ' : immatriculation manquante'; continue; }
        $a = ai_utc($r['arrUtc'] ?? ''); $d = ai_utc($r['depUtc'] ?? '');
        if (!$a && !$d) { $err[] = "$reg : ni arrivée ni départ"; continue; }
        if ($a && $d && $d <= $a) { $err[] = "$reg : départ avant l'arrivée"; continue; }
        $ho = ai_shift_of($a ?: $d, $tz);
        $dup = '';
        foreach (coll_docs('shiftItems') as $id => $x) {
            if (!is_array($x) || ($x['kind'] ?? '') !== 'visit' || strtoupper(preg_replace('/\s+/', '', (string) ($x['reg'] ?? ''))) !== $reg) continue;
            foreach ([[$a, 'arr', 'arrDate'], [$d, 'dep', 'depDate']] as [$t, $k, $kd]) if ($t && !empty($x[$kd]) && preg_match('/^\d{1,2}:\d{2}$/', (string) ($x[$k] ?? ''))) {
                $o = ai_utc($x[$kd] . ' ' . $x[$k]); if ($o && abs($o->getTimestamp() - $t->getTimestamp()) <= 3 * 3600) $dup = (string) $id;
            }
            if (!$dup && $a && ($x['ho'] ?? '') === $ho && empty($x['arrDate'])) $dup = (string) $id;
        }
        $rows[] = ['reg' => $reg, 'ho' => $ho, 'arr' => $a ? $a->format('H:i') : '', 'arrDate' => $a ? $a->format('Y-m-d') : '', 'dep' => $d ? $d->format('H:i') : '', 'depDate' => $d ? $d->format('Y-m-d') : '',
            'from' => strtoupper(mb_substr((string) ($r['from'] ?? ''), 0, 4)), 'to' => strtoupper(mb_substr((string) ($r['to'] ?? ''), 0, 4)), 'flightIn' => strtoupper(mb_substr(preg_replace('/\s+/', '', (string) ($r['flightIn'] ?? '')), 0, 10)),
            'flightOut' => strtoupper(mb_substr(preg_replace('/\s+/', '', (string) ($r['flightOut'] ?? '')), 0, 10)), 'note' => mb_substr((string) ($r['note'] ?? ''), 0, 200),
            'arrLT' => $a ? $a->setTimezone($tz)->format('d M H:i') . ' LT' : '', 'depLT' => $d ? $d->setTimezone($tz)->format('d M H:i') . ' LT' : '', 'duplicateOf' => $dup];
    }
    return [$rows, $err];
}
function ai_rot_propose($who, $role, $in) {
    if (!in_array('shiftItems', ai_colls($role), true)) return ['error' => 'Collection non modifiable par l\'assistant : shiftItems'];
    [$rows, $err] = ai_rot_rows($in);
    if (!$rows) return ['error' => 'Aucune rotation valable.' . ($err ? ' ' . implode(' ; ', $err) : '')];
    $new = array_values(array_filter($rows, fn($r) => $r['duplicateOf'] === ''));
    $tok = bin2hex(random_bytes(4));
    $pend = array_values(array_filter(ai_confirm_list($who), fn($p) => time() - $p['at'] < AI_CONFIRM_TTL));
    $pend[] = ['token' => $tok, 'kind' => 'rot', 'coll' => 'shiftItems', 'id' => '', 'rows' => $new, 'label' => count($new) . ' rotation(s) à créer', 'q' => (int) ($GLOBALS['AI_Q'] ?? 0), 'at' => time(), 'shown' => false];
    kv_set('ai_confirm:' . ai_ukey($who), json_encode(array_slice($pend, -10), JSON_UNESCAPED_UNICODE));
    $tz = ai_station_tz()->getName();
    return ['ok' => true, 'token' => $tok, 'stationTimeZone' => $tz, 'toCreate' => count($new), 'alreadyPlanned' => count($rows) - count($new), 'rows' => $rows, 'problems' => $err,
        'todo' => "Rien n'est créé. Montre un tableau (Reg · ARR flight / from / heure Z et LT · DEP flight / to / heure Z et LT · shift), signale les lignes déjà au planning (duplicateOf) et les problèmes, puis demande « oui » pour créer les " . count($new) . " rotation(s)."];
}
function ai_rot_create($who, $p, &$actions) {
    $by = ai_by($who); $made = []; $ac = [];
    foreach (coll_docs('aircraft') as $x) if (is_array($x) && !empty($x['reg'])) $ac[strtoupper(preg_replace('/\s+/', '', (string) $x['reg']))] = $x;
    foreach ((array) ($p['rows'] ?? []) as $i => $r) {
        $a = $ac[$r['reg']] ?? []; $id = 'rot' . bin2hex(random_bytes(5));
        $dep = trim($r['flightOut'] . ($r['to'] !== '' ? ' to ' . $r['to'] : ''));
        $note = implode(' · ', array_filter([$r['from'] !== '' ? 'ARR from ' . $r['from'] : '', $dep !== '' ? 'DEP ' . $dep : '', $r['note'], 'planned by Huginn from the schedule']));
        $data = ['kind' => 'visit', 'ho' => $r['ho'], 'reg' => $r['reg'], 'acType' => (string) ($a['acType'] ?? ''), 'clientId' => (string) ($a['clientId'] ?? ''), 'arr' => $r['arr'], 'arrDate' => $r['arrDate'], 'dep' => $r['dep'], 'depDate' => $r['depDate'],
            'flight' => $r['flightIn'], 'crs' => [], 'mech' => [], 'tasks' => [], 'notes' => $note, 'order' => now_ms() + $i];
        try { $data = perm_write('bureau', 'shiftItems', 'put', null, $data, null, $id); } catch (Throwable $e) { $made[] = $r['reg'] . ' ' . $r['ho'] . ' : ' . $e->getMessage(); continue; }
        db()->beginTransaction(); write_doc('shiftItems', $id, $data, $by); db()->commit();
        $actions[] = ['op' => 'create', 'coll' => 'shiftItems', 'id' => $id, 'label' => log_label('shiftItems', $data) ?: $r['reg']];
        $made[] = $r['reg'] . ' ' . $r['ho'];
    }
    return ['ok' => true, 'created' => $made, 'note' => 'Les shifts suivants couverts par chaque escale reçoivent leur ligne automatiquement.'];
}
function ai_confirm_list($who) { return json_decode(aik('ai_confirm:' . ai_ukey($who), '[]'), true) ?: []; }
/* tâches du Tech Log écrites par Huginn (scan d'une log page, chat) : marquées « encodée par Huginn – à vérifier » (ai).
   Seule une personne les valide (ok = {by, at}) ; tant qu'il en reste, le shift ne peut pas être remis (api/perm.php).
   Une tâche que Huginn ne change pas garde son état ; une tâche qu'il crée ou modifie repart « à vérifier ». */
function ai_mark_tasks($coll, $old, $new) {
    if ($coll !== 'shiftItems' || !is_array($new) || !isset($new['tasks']) || !is_array($new['tasks'])) return $new;
    $prev = []; foreach ((array) (($old ?? [])['tasks'] ?? []) as $t) if (is_array($t) && isset($t['id'])) $prev[(string) $t['id']] = $t;
    $core = function ($t) { unset($t['ai'], $t['ok']); return json_encode($t); };
    foreach ($new['tasks'] as $i => $t) {
        if (!is_array($t)) { unset($new['tasks'][$i]); continue; }
        if (empty($t['id'])) $t['id'] = 'ai' . bin2hex(random_bytes(5));
        $o = $prev[(string) $t['id']] ?? null;
        if ($o !== null && $core($o) === $core($t)) { unset($t['ai'], $t['ok']); if (isset($o['ai'])) $t['ai'] = $o['ai']; if (isset($o['ok'])) $t['ok'] = $o['ok']; }
        else { unset($t['ok']); $t['ai'] = ['by' => AI_NAME, 'at' => gmdate('c')]; }
        $new['tasks'][$i] = $t;
    }
    $new['tasks'] = array_values($new['tasks']);
    return $new;
}
/* vol du module Travel : même structure que la fiche de l'outil (legs, champs du voyage déduits des étapes, fichiers joints) */
function ai_file_ref($fid) {
    $fid = preg_replace('/[^a-f0-9]/', '', (string) $fid); if ($fid === '') return null;
    $st = db()->prepare('SELECT name, mime FROM ways_files WHERE id = ?'); $st->execute([$fid]); $f = $st->fetch(PDO::FETCH_ASSOC);
    return $f ? ['id' => $fid, 'name' => (string) $f['name'], 'mime' => (string) $f['mime'], 'at' => gmdate('c'), 'by' => AI_NAME] : null;
}
function ai_save_flight($who, $role, $in, &$actions) {
    $id = (string) ($in['id'] ?? ''); $old = null;
    if ($id !== '') { $r = get_doc('travel', $id); $old = ($r && !$r['deleted']) ? (json_decode($r['data'], true) ?: []) : null; if (!$old || ($old['kind'] ?? '') !== 'flight') return ['error' => 'Vol introuvable : retrouve-le avec search_records (collection travel).']; }
    $d = $old ?? ['kind' => 'flight', 'status' => 'booked'];
    foreach (['staffId', 'role', 'clientId', 'fsMode', 'pnr', 'dir', 'notes', 'currency'] as $k) if (array_key_exists($k, $in)) $d[$k] = trim((string) $in[$k]);
    if (array_key_exists('reg', $in)) $d['reg'] = strtoupper(preg_replace('/\s+/', '', (string) $in['reg']));
    if (array_key_exists('alsoPos', $in)) $d['alsoPos'] = (bool) $in['alsoPos'];
    if (array_key_exists('cost', $in)) $d['cost'] = (float) $in['cost'];
    if (empty($d['staffId']) || !get_doc('staff', (string) $d['staffId'])) return ['error' => 'staffId manquant ou inconnu : retrouve la personne avec search_records (collection staff).'];
    if (($d['role'] ?? '') !== 'fs') { $d['role'] = 'pos'; unset($d['clientId'], $d['reg'], $d['fsMode'], $d['alsoPos']); }
    else {
        if (empty($d['clientId']) || !get_doc('clients', (string) $d['clientId'])) return ['error' => 'Flying Spanner : clientId manquant ou inconnu (search_records clients). Demande pour quel client le vol est opéré si ce n\'est pas clair.'];
        $d['fsMode'] = ($d['fsMode'] ?? '') === 'covered' ? 'covered' : 'operated'; if ($d['fsMode'] === 'covered') $d['alsoPos'] = false;
    }
    if (isset($in['legs'])) {
        $L = [];
        foreach ((array) $in['legs'] as $l) { $l = (array) $l; $ty = in_array($l['type'] ?? '', ['taxi', 'train', 'car'], true) ? $l['type'] : ''; $up = fn($v) => $ty ? trim((string) $v) : strtoupper(trim((string) $v));
            $x = ($ty ? ['type' => $ty] : []) + ['date' => (string) ($l['date'] ?? ''), 'from' => $up($l['from'] ?? ''), 'to' => $up($l['to'] ?? ''), 'airline' => trim((string) ($l['airline'] ?? '')),
            'flightNo' => $ty ? '' : strtoupper(preg_replace('/\s+/', '', (string) ($l['flightNo'] ?? ''))), 'dep' => trim((string) ($l['dep'] ?? '')), 'arr' => trim((string) ($l['arr'] ?? ''))] + (!$ty && trim((string) ($l['reg'] ?? '')) !== '' ? ['reg' => strtoupper(preg_replace('/\s+/', '', (string) $l['reg']))] : []);
            if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $x['date'])) return ['error' => 'legs : date AAAA-MM-JJ obligatoire pour chaque vol.'];
            if ($x['from'] === '' && $x['to'] === '' && $x['flightNo'] === '') continue; $L[] = $x; }
        if (!$L) return ['error' => 'legs : au moins un vol (date, from, to).'];
        $OL = array_values((array) ($d['legs'] ?? []));   // les fichiers d'un leg existant restent sur ce leg
        foreach ($L as $i => $x) { $m = null;
            foreach ($OL as $o) if (!empty($o['files']) && ($o['from'] ?? '') === $x['from'] && ($o['to'] ?? '') === $x['to'] && (($o['date'] ?? '') === $x['date'] || (($o['flightNo'] ?? '') !== '' && ($o['flightNo'] ?? '') === $x['flightNo']))) { $m = $o; break; }
            if (!$m && count($OL) === count($L) && !empty($OL[$i]['files'])) $m = $OL[$i];
            if ($m) $L[$i]['files'] = array_values((array) $m['files']); }
        $a = $L[0]; $z = $L[count($L) - 1];
        $d = array_merge($d, ['legs' => $L, 'date' => $a['date'], 'from' => $a['from'], 'to' => $z['to'], 'dep' => $a['dep'], 'arr' => $z['arr'], 'arrDate' => $z['date'],
            'airline' => implode(' / ', array_values(array_unique(array_filter(array_column($L, 'airline'))))), 'flightNo' => implode(' / ', array_filter(array_column($L, 'flightNo')))]);
    }
    if (empty($d['legs']) && empty($d['date'])) return ['error' => 'legs : au moins un vol (date, from, to).'];
    $files = array_values((array) ($d['files'] ?? []));
    $li = null; $lq = strtoupper(preg_replace('/\s+/', '', (string) ($in['leg'] ?? '')));
    if ($lq !== '') {   // fichiers pour un leg précis : route, numéro de vol ou rang
        $LG = array_values((array) ($d['legs'] ?? [])); $rt = fn($l) => strtoupper(preg_replace('/\s+/', '', ($l['from'] ?? '') . '-' . ($l['to'] ?? '')));
        if (!$LG) return ['error' => "Ce voyage n'a pas de legs : donne d'abord legs."];
        if (ctype_digit($lq) && (int) $lq >= 1 && (int) $lq <= count($LG)) $li = (int) $lq - 1;
        else { $hit = [];
            foreach ($LG as $i => $l) { $fn = strtoupper((string) ($l['flightNo'] ?? '')); $r = $rt($l);
                if ($r === $lq || ($fn !== '' && ($fn === $lq || str_contains($lq, $fn) && str_contains($lq, $r)))) $hit[] = $i; }
            if (count($hit) > 1) { $h2 = array_values(array_filter($hit, fn($i) => str_contains($lq, $rt($LG[$i])))); if (count($h2) === 1) $hit = $h2; }
            if (count($hit) !== 1) return ['error' => "leg « {$in['leg']} » " . ($hit ? 'ambigu' : 'introuvable') . ' : legs de ce voyage = ' . implode(', ', array_map(fn($i, $l) => ($i + 1) . ' ' . $rt($l) . (($l['flightNo'] ?? '') !== '' ? ' ' . $l['flightNo'] : '') . ' ' . ($l['date'] ?? ''), array_keys($LG), $LG)) . '.'];
            $li = $hit[0]; }
        $d['legs'] = $LG;
    }
    foreach ((array) ($in['fileIds'] ?? []) as $fid) { $f = ai_file_ref($fid); if (!$f) return ['error' => "fileId inconnu ($fid) : utilise celui indiqué dans « Fichier joint »."];
        if ($li === null) { if (!array_filter($files, fn($x) => ($x['id'] ?? '') === $f['id'])) $files[] = $f; continue; }
        $files = array_values(array_filter($files, fn($x) => ($x['id'] ?? '') !== $f['id']));   // déjà joint au voyage entier : déplacé sur le leg
        $lf = array_values((array) ($d['legs'][$li]['files'] ?? [])); if (!array_filter($lf, fn($x) => ($x['id'] ?? '') === $f['id'])) $lf[] = $f; $d['legs'][$li]['files'] = $lf; }
    $d['files'] = $files;
    if (isset($in['costs'])) { $cs = array_values((array) ($d['costs'] ?? []));
        foreach ((array) $in['costs'] as $c) { $c = (array) $c; $fs = [];
            foreach ((array) ($c['fileIds'] ?? []) as $fid) { $f = ai_file_ref($fid); if (!$f) return ['error' => "fileId inconnu ($fid)."]; $fs[] = $f; }
            $cs[] = ['id' => 'c' . bin2hex(random_bytes(5)), 'what' => (string) ($c['what'] ?? 'Other'), 'note' => (string) ($c['note'] ?? ''), 'amount' => (float) ($c['amount'] ?? 0), 'currency' => (string) ($c['currency'] ?? ($d['currency'] ?? 'EUR')), 'files' => $fs]; }
        $d['costs'] = $cs; }
    if (empty($d['currency'])) $d['currency'] = 'EUR';
    return $old ? ai_write($who, $role, 'update_record', ['collection' => 'travel', 'id' => $id, 'changes' => $d], $actions)
        : ai_write($who, $role, 'create_record', ['collection' => 'travel', 'data' => $d], $actions);
}
/* réception d'une pièce ou d'un outil : brouillon rempli avec ce que Huginn a lu sur les documents. Il ne répond jamais aux contrôles
   (insp_write le refuse aussi) ; une valeur déjà saisie par une personne n'est pas remplacée, la différence est signalée. */
const AI_INSP_CERT = ['EASA Form 1', 'FAA 8130-3', 'TCCA Form One', 'CAAI Form 1', 'CoC', 'Other'];      // comme RI_CERT (js/inspection.js)
const AI_INSP_CSTAT = ['New', 'Overhauled', 'Repaired', 'Inspected/Tested', 'Modified', 'Other'];         // comme RI_CSTAT
const AI_INSP_DATES = ['certDate', 'expires', 'calDate', 'calDue'];
const AI_INSP_TEXT = ['pn', 'desc', 'serial', 'batch', 'unit', 'certNo', 'certOrg', 'certRemarks', 'spec', 'supplier', 'amosRef', 'dn', 'reg'];
function ai_insp_same($k, $a, $b) {
    if ($k === 'qty') return (float) $a === (float) $b;
    $n = fn($x) => preg_replace(in_array($k, ['pn', 'serial', 'batch', 'certNo', 'amosRef', 'dn', 'reg'], true) ? '/[\s\-.\/]+/' : '/\s+/', '', mb_strtoupper((string) $x));
    return $n($a) === $n($b);
}
function ai_prepare_inspection($who, $role, $in, &$actions) {
    $v = [];
    foreach (AI_INSP_TEXT as $k) if (trim((string) ($in[$k] ?? '')) !== '') $v[$k] = mb_substr(trim((string) $in[$k]), 0, $k === 'certRemarks' ? 2000 : 200);
    foreach (['pn', 'serial', 'batch', 'reg'] as $k) if (isset($v[$k])) $v[$k] = mb_strtoupper($v[$k]);
    foreach (AI_INSP_DATES as $k) if (preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', (string) ($in[$k] ?? ''), $m) && checkdate((int) $m[2], (int) $m[3], (int) $m[1])) $v[$k] = $m[0];
    foreach (['cls' => ['component', 'standard', 'material', 'tool'], 'cert' => AI_INSP_CERT, 'certStatus' => AI_INSP_CSTAT, 'calResult' => ['conforme', 'ajuste', 'non_conforme']] as $k => $l) if (in_array($in[$k] ?? null, $l, true)) $v[$k] = $in[$k];
    if ((float) ($in['qty'] ?? 0) > 0) $v['qty'] = (float) $in['qty'];
    $doc = function ($coll, $id) { $r = $id !== '' ? get_doc($coll, $id) : null; return $r && !$r['deleted'] ? (json_decode($r['data'], true) ?: []) : null; };
    $files = [];
    foreach ((array) ($in['fileIds'] ?? []) as $fid) {
        $fid = preg_replace('/[^a-f0-9]/', '', (string) $fid); $st = db()->prepare('SELECT name, mime FROM ways_files WHERE id = ?'); $st->execute([$fid]); $f = $st->fetch(PDO::FETCH_ASSOC);
        if (!$f) return ['error' => 'fileId inconnu : utilise celui indiqué dans « Fichier joint ».'];
        $files[$fid] = ['id' => $fid, 'name' => (string) $f['name'], 'mime' => (string) $f['mime']];
    }
    $id = (string) ($in['id'] ?? ''); $old = $id !== '' ? $doc('inspections', $id) : null; $diff = []; $notes = [];
    if ($id !== '' && !$old) return ['error' => 'Inspection introuvable : retrouve-la avec search_records (collection inspections).'];
    if ($old && !empty($old['signs'])) return ['error' => 'Cette inspection est signée, donc verrouillée. La personne peut ouvrir une inspection de suivi dans Receiving Inspection.'];
    $cls = $v['cls'] ?? $old['cls'] ?? (($v['cert'] ?? '') === 'CoC' ? 'standard' : 'component');
    if ($cls === 'tool') {   // l'outil vient du registre : jamais recopié du certificat
        $tid = (string) ($in['toolId'] ?? $old['toolId'] ?? ''); $t = $doc('tools', $tid);
        if (!$t) { $hit = []; foreach (coll_docs('tools') as $i => $x) if ((isset($v['pn']) && ai_insp_same('pn', $v['pn'], $x['toolNo'] ?? '')) || (isset($v['serial']) && ($x['serial'] ?? '') !== '' && ai_insp_same('serial', $v['serial'], $x['serial']))) $hit[$i] = $x;
            if (count($hit) !== 1) return ['error' => 'Outil non trouvé avec certitude dans le registre : demande lequel et donne toolId.', 'possible_tools' => array_map(fn($i, $x) => ['toolId' => $i, 'toolNo' => $x['toolNo'] ?? '', 'name' => $x['name'] ?? '', 'serial' => $x['serial'] ?? ''], array_keys(array_slice($hit, 0, 8, true)), array_slice($hit, 0, 8, true))];
            $tid = (string) array_key_first($hit); $t = $hit[$tid]; }
        foreach (['serial' => 'serial', 'pn' => 'toolNo'] as $k => $tk) if (isset($v[$k]) && !ai_insp_same($k, $v[$k], $t[$tk] ?? '')) $diff[] = ['field' => $k, 'document' => $v[$k], 'tooling_register' => (string) ($t[$tk] ?? '')];
        $v = array_diff_key($v, array_flip(['batch', 'expires', 'reg', 'certDate', 'certOrg', 'certStatus', 'certRemarks', 'spec', 'amosRef']));
        $v = ['toolId' => $tid, 'pn' => (string) ($t['toolNo'] ?? ''), 'desc' => (string) ($t['name'] ?? ''), 'serial' => (string) ($t['serial'] ?? ''), 'qty' => 1, 'unit' => 'EA', 'cert' => 'Calibration certificate', 'location' => (string) ($t['location'] ?? '')] + $v;
    } else { unset($v['calDate'], $v['calDue'], $v['calResult']); }
    $v['cls'] = $cls;
    $same = fn($d, $k) => isset($v[$k]) && trim((string) ($d[$k] ?? '')) !== '' && ai_insp_same($k, $v[$k], $d[$k]);
    if (!$old) foreach (coll_docs('inspections') as $i => $d) {   // deuxième photo de la même pièce : on complète, on ne crée pas de doublon
        if (!$same($d, 'pn') || !($same($d, 'serial') || $same($d, 'batch') || $same($d, 'certNo'))) continue;
        if (empty($d['signs'])) { if ($same($d, 'serial') || $same($d, 'batch') || !isset($v['serial'], $d['serial'])) return ['error' => 'Un brouillon existe déjà pour cette pièce : ' . ($d['no'] ?? '') . ". Complète-le en rappelant prepare_inspection avec id=$i."]; }
        elseif ($cls !== 'tool') $notes[] = 'Une inspection signée existe déjà avec ce P/N et le même S/N, batch ou certificat : ' . ($d['no'] ?? '') . ' (' . ($d['status'] ?? '') . '). Dis-le à la personne.';
    }
    /* transfert attendu : il complète ce que le document ne dit pas, et toute différence est signalée */
    $mvId = $cls === 'tool' ? '' : (string) ($in['moveId'] ?? $old['moveId'] ?? ''); $mv = $mvId !== '' ? $doc('partMoves', $mvId) : null; $sugg = [];
    if ($mvId !== '' && !$mv) return ['error' => 'Transfert de pièce introuvable : retrouve-le avec search_records (collection partMoves).'];
    if ($mv) {
        foreach (['pn', 'serial', 'qty', 'certNo'] as $k) if (isset($v[$k]) && trim((string) ($mv[$k] ?? '')) !== '' && !ai_insp_same($k, $v[$k], $mv[$k])) $diff[] = ['field' => $k, 'document' => $v[$k], 'transfer' => $mv[$k]];
        $v['moveId'] = $mvId;
        if (!$old) { $v += array_filter(['pn' => $mv['pn'] ?? '', 'desc' => $mv['desc'] ?? '', 'qty' => $mv['qty'] ?? '', 'unit' => $mv['unit'] ?? '', 'amosRef' => $mv['amosRef'] ?? '', 'supplier' => $mv['from'] ?? '', 'reg' => $mv['reg'] ?? '', 'dn' => $mv['awb'] ?? ''], fn($x) => $x !== '' && $x !== null);
            foreach ((array) ($mv['files'] ?? []) as $f) if (!empty($f['id'])) $files += [$f['id'] => $f]; }
    } elseif ($cls !== 'tool' && isset($v['pn'])) foreach (coll_docs('partMoves') as $i => $d)
        if (($d['dir'] ?? '') === 'in' && !in_array($d['status'] ?? '', ['received', 'cancel'], true) && ai_insp_same('pn', $v['pn'], $d['pn'] ?? '')) $sugg[] = ['moveId' => $i, 'pn' => $d['pn'], 'serial' => $d['serial'] ?? '', 'from' => $d['from'] ?? '', 'date' => $d['date'] ?? '', 'status' => $d['status'] ?? ''];
    if ($old) {
        foreach ($v as $k => $x) if (trim((string) ($old[$k] ?? '')) !== '' && !($k === 'cls' && !isset($in['cls']))) { if ($k !== 'moveId' && !ai_insp_same($k, $x, $old[$k])) $diff[] = ['field' => $k, 'document' => $x, 'inspection' => $old[$k]]; unset($v[$k]); }
        $have = array_column((array) ($old['files'] ?? []), null, 'id'); $add = array_diff_key($files, $have);
        if ($add) $v['files'] = array_values($have + $add);
        $v['ai'] = true;
        $r = ai_write($who, $role, 'update_record', ['collection' => 'inspections', 'id' => $id, 'changes' => $v], $actions); $now = $v + $old;
    } else {
        /* vide = non lu : sans cela le formulaire proposerait ses valeurs par défaut (EASA Form 1, quantité 1, conforme) */
        $v += ['cert' => '', 'qty' => '', 'unit' => 'EA', 'calResult' => '', 'date' => (new DateTime('now', station_tz()))->format('Y-m-d'), 'files' => array_values($files), 'ai' => true];
        $r = ai_write($who, $role, 'create_record', ['collection' => 'inspections', 'data' => $v], $actions); $now = $v;
    }
    if (isset($r['error'])) return $r;
    $need = $cls === 'tool' ? ['certNo', 'supplier', 'calDate', 'calDue', 'calResult'] : ['pn', 'desc', 'qty', 'supplier', 'cert', 'certNo'];
    $miss = array_values(array_filter($need, fn($k) => trim((string) ($now[$k] ?? '')) === ''));
    if ($cls !== 'tool' && trim((string) ($now['serial'] ?? '')) === '' && trim((string) ($now['batch'] ?? '')) === '') $miss[] = 'serial or batch';
    return $r + array_filter(['missing' => $miss, 'differences' => $diff, 'possible_transfers' => array_slice($sugg, 0, 5), 'notes' => $notes])
        + ['todo' => "Brouillon seulement. Dis à la personne ce que tu as rempli, puis chaque différence et chaque donnée manquante. Elle doit comparer la pièce à ses documents, répondre aux contrôles, décider et signer dans Receiving Inspection."];
}
/* stock de pièces : mêmes contrôles que l'écran (api/stock.php), avec les droits de la personne qui parle */
const AI_STOCK = ['receive' => 'receive', 'direct' => 'direct', 'opening' => 'opening', 'move' => 'move', 'issue' => 'issue', 'return' => 'return', 'count' => 'count', 'locations' => 'locs', 'min' => 'part'];
function ai_stock_do($who, $role, $act, $b, &$actions) {
    $GLOBALS['PERM_THROW'] = true; $GLOBALS['AI_WRITE'] = true;
    try { $r = stock_run($who, $role === 'admin' ? 'bureau' : $role, $act, $b); }
    catch (Throwable $e) { return ['error' => $e->getMessage()]; }
    finally { $GLOBALS['PERM_THROW'] = false; $GLOBALS['AI_WRITE'] = false; }
    if (empty($r['repeat'])) $actions[] = ['op' => 'stock', 'coll' => 'stock', 'id' => (string) ($r['lotId'] ?? $b['lotId'] ?? ''), 'label' => $r['label'] ?? 'Stock'];
    return ['ok' => true] + $r;
}
function ai_stock($who, $role, $in, &$actions) {
    $act = AI_STOCK[$in['action'] ?? ''] ?? null; if (!$act) return ['error' => 'action inconnue'];
    if (count(array_filter($actions, fn($a) => ($a['op'] ?? '') === 'stock')) >= AI_MAX_WRITES) return ['error' => 'Trop de mouvements pour une seule demande : fais une pause et demande à la personne de continuer.'];
    $b = array_diff_key($in, ['action' => 1, 'location' => 1, 'fileIds' => 1, 'locKind' => 1]); $b['op'] = 'ai' . bin2hex(random_bytes(10));
    if (isset($in['locKind'])) $b['kind'] = $in['locKind'];
    if (in_array($act, ['receive', 'opening', 'move', 'return', 'count'], true)) {
        $code = strtoupper(trim((string) ($in['location'] ?? ''))); $all = array_filter(coll_docs('stockLocs'), fn($l) => ($l['active'] ?? true) !== false);
        foreach ($all as $id => $l) if ((string) $l['code'] === $code) $b['locId'] = (string) $id;
        if (empty($b['locId'])) return ['error' => 'Emplacement inconnu : demande lequel.', 'locations' => array_slice(array_values(array_map(fn($l) => $l['code'] . ' (' . $l['kind'] . ')', $all)), 0, 80)];
    }
    if (!empty($in['fileIds'])) { $b['files'] = []; foreach ((array) $in['fileIds'] as $fid) { $st = db()->prepare('SELECT id, name, mime FROM ways_files WHERE id = ?'); $st->execute([(string) $fid]); $f = $st->fetch(PDO::FETCH_ASSOC); if (!$f) return ['error' => 'fileId inconnu : utilise celui indiqué dans « Fichier joint ».']; $b['files'][] = $f; } }
    $sum = '';
    if ($act === 'count') {   // l'état vu au moment de la proposition : si le stock change avant le « oui », le comptage est refusé
        foreach ((array) ($in['lines'] ?? []) as $i => $x) { $l = sign_doc('stock', (string) ($x['lotId'] ?? '')); if (!$l) return ['error' => 'lotId inconnu : retrouve les lignes avec search_records (collection stock).']; $b['lines'][$i]['seen'] = $l['qty']; $sum .= ($sum ? ' ; ' : '') . "{$l['pn']} {$l['no']} : {$l['qty']} → {$x['qty']}"; }
    } elseif ($act === 'issue' && ($in['kind'] ?? '') === 'scrap') { $l = sign_doc('stock', (string) ($in['lotId'] ?? '')); if (!$l) return ['error' => 'lotId inconnu : retrouve la ligne avec search_records (collection stock).']; $sum = "{$l['pn']} {$l['no']} : " . ($in['qty'] ?? '?') . " {$l['unit']} au rebut"; }
    if ($sum === '') return ai_stock_do($who, $role, $act, $b, $actions);
    $tok = bin2hex(random_bytes(4)); $pend = array_values(array_filter(ai_confirm_list($who), fn($p) => time() - $p['at'] < AI_CONFIRM_TTL));
    $pend[] = ['token' => $tok, 'kind' => 'stock', 'coll' => 'stock', 'id' => '', 'act' => $act, 'body' => $b, 'label' => 'Stock : ' . $sum, 'q' => (int) ($GLOBALS['AI_Q'] ?? 0), 'at' => time(), 'shown' => false];
    kv_set('ai_confirm:' . ai_ukey($who), json_encode(array_slice($pend, -10), JSON_UNESCAPED_UNICODE));
    return ['ok' => true, 'token' => $tok, 'summary' => $sum, 'todo' => "Rien n'est enregistré. Montre ce résumé et demande « oui », puis confirm_action."];
}
function ai_write($who, $role, $tool, $in, &$actions) {
    if (!in_array($tool, ['confirm_delete', 'confirm_action'], true) && count(array_filter($actions, fn($a) => !in_array($a['op'] ?? '', ['delete', 'deleted'], true))) >= AI_MAX_WRITES) return ['error' => 'Trop de modifications pour une seule demande : fais une pause et demande à l\'utilisateur de continuer.'];
    $coll = $tool === 'add_vehicle_document' ? 'vehicles' : (string) ($in['collection'] ?? '');
    if (in_array($tool, ['confirm_delete', 'confirm_action'], true)) foreach (ai_confirm_list($who) as $x) if ($x['token'] === (string) ($in['token'] ?? '')) $coll = (string) $x['coll'];
    /* Huginn a les droits d'un employé Bureau ; personnel et stations : ceux de la personne (Headquarters ou administrateur système), avec les garde-fous de perm_write */
    $wrole = $role === 'admin' && !in_array($coll, ['staff', 'stations'], true) ? 'bureau' : $role;
    if ($tool === 'propose_share_note') $coll = 'notes';
    if ($coll === 'roster' && in_array($tool, ['create_record', 'update_record'], true)) return ['error' => "Le roster ne se modifie qu'en mode édition : utilise propose_roster_changes (ou propose_roster_import pour un fichier) et demande la permission."];
    if ($tool === 'add_part_file') {   // photo / pièce jointe ajoutée à un transfert de pièce (même contrôle qu'une modification)
        $fid = preg_replace('/[^a-f0-9]/', '', (string) ($in['fileId'] ?? ''));
        $st = db()->prepare('SELECT name, mime, size FROM ways_files WHERE id = ?'); $st->execute([$fid]); $f = $st->fetch(PDO::FETCH_ASSOC);
        if (!$f) return ['error' => 'fileId inconnu : utilise celui indiqué dans « Fichier joint ».'];
        $r0 = get_doc('partMoves', (string) ($in['partMoveId'] ?? '')); $old = ($r0 && !$r0['deleted']) ? (json_decode($r0['data'], true) ?: []) : null;
        if (!$old) return ['error' => 'Transfert de pièce introuvable : retrouve-le avec search_records (collection partMoves).'];
        $files = array_values((array) ($old['files'] ?? []));
        if (array_filter($files, fn($x) => ($x['id'] ?? '') === $fid)) return ['ok' => true, 'already' => 'Ce fichier est déjà joint au transfert.'];
        $files[] = ['id' => $fid, 'name' => (string) $f['name'], 'mime' => (string) $f['mime']];
        return ai_write($who, $role, 'update_record', ['collection' => 'partMoves', 'id' => (string) $in['partMoveId'], 'changes' => ['files' => $files]], $actions);
    }
    if ($tool === 'save_flight') return ai_save_flight($who, $role, $in, $actions);
    if ($tool === 'prepare_inspection') return ai_prepare_inspection($who, $role, $in, $actions);
    if ($tool === 'add_note_file') {   // pièce jointe ajoutée à une note (même contrôle qu'une modification)
        $fid = preg_replace('/[^a-f0-9]/', '', (string) ($in['fileId'] ?? ''));
        $st = db()->prepare('SELECT name, mime, size FROM ways_files WHERE id = ?'); $st->execute([$fid]); $f = $st->fetch(PDO::FETCH_ASSOC);
        if (!$f) return ['error' => 'fileId inconnu : utilise celui indiqué dans « Fichier joint ».'];
        $r = get_doc('notes', (string) ($in['noteId'] ?? '')); $old = ($r && !$r['deleted']) ? (json_decode($r['data'], true) ?: []) : null;
        if (!$old || perm_view($role, 'notes', $old) === null) return ['error' => 'Note introuvable'];
        $files = array_values((array) ($old['files'] ?? []));
        if (array_filter($files, fn($x) => ($x['id'] ?? '') === $fid)) return ['ok' => true, 'already' => 'Ce fichier est déjà joint à la note.'];
        $files[] = ['id' => $fid, 'name' => (string) $f['name'], 'mime' => (string) $f['mime'], 'size' => (int) $f['size']];
        return ai_write($who, $role, 'update_record', ['collection' => 'notes', 'id' => (string) $in['noteId'], 'changes' => ['files' => $files]], $actions);
    }
    if (!in_array($tool, ['confirm_delete', 'confirm_action'], true) && (!in_array($coll, AI_WRITABLE, true) || !in_array($coll, ai_colls($role), true))) return ['error' => "Collection non modifiable par l'assistant : $coll"];
    $by = ai_by($who);
    $GLOBALS['PERM_THROW'] = true; $GLOBALS['AI_WRITE'] = true;
    try {
        if ($tool === 'propose_delete') {
            $r = get_doc($coll, (string) $in['id']); if (!$r || $r['deleted']) return ['error' => 'Fiche introuvable'];
            $old = json_decode($r['data'], true) ?: [];
            perm_write($wrole, $coll, 'delete', $old, null, null, (string) $in['id']);
            $label = log_label($coll, $old) ?: $in['id'];
            $tok = bin2hex(random_bytes(4));
            $pend = array_values(array_filter(ai_confirm_list($who), fn($p) => time() - $p['at'] < AI_CONFIRM_TTL && !($p['coll'] === $coll && $p['id'] === (string) $in['id'])));
            $pend[] = ['token' => $tok, 'coll' => $coll, 'id' => (string) $in['id'], 'label' => $label, 'q' => (int) ($GLOBALS['AI_Q'] ?? 0), 'at' => time(), 'shown' => false];
            kv_set('ai_confirm:' . ai_ukey($who), json_encode(array_slice($pend, -10), JSON_UNESCAPED_UNICODE));
            $actions[] = ['op' => 'delete', 'coll' => $coll, 'id' => (string) $in['id'], 'label' => $label, 'summary' => mb_substr((string) ($in['summary'] ?? ''), 0, 300)];
            $warn = $coll === 'faults' && ($old['status'] ?? '') !== 'reparee' ? " Attention : cette panne n'a pas été réparée (statut « " . ($old['status'] ?? '?') . " »), dis-le dans ta question." : '';
            return ['ok' => true, 'token' => $tok, 'todo' => "Rien n'est supprimé. Demande maintenant à la personne de confirmer la suppression de « $label » (oui / non).$warn"];
        }
        if ($tool === 'propose_share_note') {
            $r = get_doc('notes', (string) ($in['id'] ?? '')); $old = ($r && !$r['deleted']) ? (json_decode($r['data'], true) ?: []) : null;
            if (!$old || perm_view($role, 'notes', $old) === null) return ['error' => 'Note introuvable'];
            if (!empty($old['team'])) return ['ok' => true, 'already' => "C'est déjà une note d'équipe."];
            if (!notes_mine($old)) return ['error' => "Seul l'auteur de la note peut la partager."];
            $label = 'Note « ' . mb_substr((string) ($old['title'] ?? '') ?: mb_substr((string) ($old['body'] ?? ''), 0, 40), 0, 60) . ' »';
            $tok = bin2hex(random_bytes(4));
            $pend = array_values(array_filter(ai_confirm_list($who), fn($p) => time() - $p['at'] < AI_CONFIRM_TTL));
            $pend[] = ['token' => $tok, 'kind' => 'share', 'coll' => 'notes', 'id' => (string) $in['id'], 'label' => $label, 'q' => (int) ($GLOBALS['AI_Q'] ?? 0), 'at' => time(), 'shown' => false];
            kv_set('ai_confirm:' . ai_ukey($who), json_encode(array_slice($pend, -10), JSON_UNESCAPED_UNICODE));
            return ['ok' => true, 'token' => $tok, 'todo' => "Rien n'est changé. Demande à la personne de confirmer que « $label » devient une note d'équipe, visible de toute l'équipe (oui / non)."];
        }
        if ($tool === 'confirm_delete' || $tool === 'confirm_action') {
            $pend = ai_confirm_list($who); $p = null;
            foreach ($pend as $x) if ($x['token'] === (string) ($in['token'] ?? '')) $p = $x;
            if (!$p || time() - $p['at'] > AI_CONFIRM_TTL) return ['error' => 'Proposition inconnue ou expirée (1 h) : refais propose_delete.'];
            if ((int) ($GLOBALS['AI_Q'] ?? 0) <= $p['q']) return ['error' => "Refusé : la personne n'a pas encore répondu. Pose-lui la question et attends sa réponse."];
            if (empty($p['shown'])) return ['error' => "Refusé : la question de confirmation n'a jamais été affichée à la personne (réponse interrompue). Refais propose_delete et pose-lui la question."];
            if (!ai_is_yes((string) ($GLOBALS['AI_QTEXT'] ?? ''))) return ['error' => "Refusé : son dernier message n'est pas un « oui » explicite. Rappelle-lui ce qui sera supprimé et demande-lui de répondre « oui » pour confirmer."];
            if (($p['kind'] ?? '') === 'roster') {   // roster : mode édition de Huginn, le temps d'appliquer
                kv_set('ai_confirm:' . ai_ukey($who), json_encode(array_values(array_filter($pend, fn($x) => $x['token'] !== $p['token'])), JSON_UNESCAPED_UNICODE));
                return rx_apply($who, $p, $actions);
            }
            if (($p['kind'] ?? '') === 'stock') {   // mise au rebut ou comptage du stock
                kv_set('ai_confirm:' . ai_ukey($who), json_encode(array_values(array_filter($pend, fn($x) => $x['token'] !== $p['token'])), JSON_UNESCAPED_UNICODE));
                return ai_stock_do($who, $role, $p['act'], $p['body'], $actions);
            }
            if (($p['kind'] ?? '') === 'rot') {   // rotations lues dans un planning
                kv_set('ai_confirm:' . ai_ukey($who), json_encode(array_values(array_filter($pend, fn($x) => $x['token'] !== $p['token'])), JSON_UNESCAPED_UNICODE));
                return ai_rot_create($who, $p, $actions);
            }
            if (($p['kind'] ?? '') === 'wa') {   // message WhatsApp à un membre de l'équipe
                kv_set('ai_confirm:' . ai_ukey($who), json_encode(array_values(array_filter($pend, fn($x) => $x['token'] !== $p['token'])), JSON_UNESCAPED_UNICODE));
                $t = null; foreach (wa_team_targets() as $x) if ($x['num'] === $p['num']) $t = $x;
                if (!$t) return ['error' => "Ce destinataire n'est plus dans la liste de l'équipe."];
                try { $how = wa_send_team((string) ($who['user']['name'] ?? 'Huginn'), $t, (string) $p['text']); } catch (Throwable $e) { return ['error' => $e->getMessage()]; }
                $actions[] = ['op' => 'whatsapp', 'coll' => 'settings', 'id' => 'company', 'label' => 'WhatsApp envoyé à ' . $t['name']];
                return ['ok' => true, 'sent' => 'Message WhatsApp envoyé à ' . $t['name'] . ($how === 'modèle' ? " (par le modèle « message d'équipe », car elle n'a pas écrit au numéro de la station depuis plus de 24 h)" : '')];
            }
            $coll = $p['coll'];
            if (!in_array($coll, AI_WRITABLE, true) || !in_array($coll, ai_colls($role), true)) return ['error' => "Collection non modifiable par l'assistant : $coll"];
            if (($p['kind'] ?? 'delete') === 'share') {
                $r = get_doc('notes', $p['id']); $old = ($r && !$r['deleted']) ? (json_decode($r['data'], true) ?: []) : null;
                if (!$old) return ['error' => 'Note introuvable'];
                $new = perm_write($wrole, 'notes', 'patch', $old, ['team' => true] + $old);
                db()->beginTransaction(); write_doc('notes', $p['id'], $new, $by); db()->commit();
                kv_set('ai_confirm:' . ai_ukey($who), json_encode(array_values(array_filter($pend, fn($x) => $x['token'] !== $p['token'])), JSON_UNESCAPED_UNICODE));
                $actions[] = ['op' => 'update', 'coll' => 'notes', 'id' => $p['id'], 'label' => $p['label'] . " → note d'équipe", 'fields' => ['team'], 'before' => $old];
                return ['ok' => true, 'shared' => $p['label']];
            }
            $r = get_doc($coll, $p['id']); if (!$r || $r['deleted']) { kv_set('ai_confirm:' . ai_ukey($who), json_encode(array_values(array_filter($pend, fn($x) => $x['token'] !== $p['token'])))); return ['ok' => true, 'already' => 'Cette fiche était déjà supprimée.']; }
            $old = json_decode($r['data'], true) ?: [];
            perm_write($wrole, $coll, 'delete', $old, [], null, $p['id']);
            db()->beginTransaction();
            write_doc($coll, $p['id'], [], $by, 1);
            if ($coll === 'vehicles' && trim((string) ($old['fleetNo'] ?? '')) !== '') {   // identifiant réservé, comme dans l'outil
                $c = get_doc('settings', 'company'); $set = $c ? (json_decode($c['data'], true) ?: []) : [];
                $set['usedFleetNos'] = array_values(array_unique(array_merge((array) ($set['usedFleetNos'] ?? []), [(string) $old['fleetNo']]))); write_doc('settings', 'company', $set, $by);
            }
            db()->commit();
            kv_set('ai_confirm:' . ai_ukey($who), json_encode(array_values(array_filter($pend, fn($x) => $x['token'] !== $p['token'])), JSON_UNESCAPED_UNICODE));
            $actions[] = ['op' => 'deleted', 'coll' => $coll, 'id' => $p['id'], 'label' => $p['label'], 'before' => $old];
            return ['ok' => true, 'deleted' => $p['label']];
        }
        db()->beginTransaction();
        if ($tool === 'create_record') {
            $data = (array) ($in['data'] ?? []); unset($data['id'], $data['_rev']);
            $nat = ai_natural_id($coll, $data);
            if (isset($nat['error'])) { db()->rollBack(); return $nat; }
            $id = $nat['id'] ?? 'ax' . bin2hex(random_bytes(6));
            if (isset($nat['id']) && ($ex = get_doc($coll, $id)) && !$ex['deleted']) { db()->rollBack(); return ['error' => "Cette fiche existe déjà (id $id) : relis-la avec get_record puis modifie-la avec update_record."]; }
            $forced = $coll === 'notes' && !empty($data['team']);
            if ($coll === 'notes') { $data['team'] = false; $data['createdAt'] = $data['createdAt'] ?? gmdate('c'); $data['order'] = $data['order'] ?? -now_ms(); }
            $data = ai_mark_tasks($coll, null, $data);
            $data = perm_write($wrole, $coll, 'put', null, $data, null, $id);
            write_doc($coll, $id, $data, $by);
            db()->commit();
            $actions[] = ['op' => 'create', 'coll' => $coll, 'id' => $id, 'label' => log_label($coll, $data) ?: $id];
            return ['ok' => true, 'id' => $id, 'record' => ai_record($coll, $id, $data)] + ($forced ? ['note' => "Créée en note personnelle : pour la partager avec l'équipe, propose_share_note puis confirmation."] : []);
        }
        if ($tool === 'update_record' || $tool === 'add_vehicle_document') {
            $id = (string) ($tool === 'add_vehicle_document' ? ($in['vehicleId'] ?? '') : ($in['id'] ?? ''));
            $r = get_doc($coll, $id); if (!$r || $r['deleted']) { db()->rollBack(); return ['error' => 'Fiche introuvable : vérifie l\'identifiant avec search_records.']; }
            $old = json_decode($r['data'], true) ?: [];
            if ($tool === 'add_vehicle_document') {
                $fid = preg_replace('/[^a-f0-9]/', '', (string) ($in['fileId'] ?? ''));
                $st = db()->prepare('SELECT name, mime FROM ways_files WHERE id = ?'); $st->execute([$fid]); $f = $st->fetch();
                if (!$f) { db()->rollBack(); return ['error' => 'fileId inconnu : utilise celui indiqué dans « Fichier joint ».']; }
                if (!isset(AI_VDOC_TYPES[$in['docType'] ?? ''])) { db()->rollBack(); return ['error' => 'docType invalide']; }
                $date = fn($x) => preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $x) ? (string) $x : '';
                $doc = ['id' => bin2hex(random_bytes(5)), 'type' => $in['docType'], 'name' => mb_substr((string) ($in['name'] ?? ''), 0, 120), 'number' => mb_substr((string) ($in['number'] ?? ''), 0, 60),
                    'issued' => $date($in['issued'] ?? ''), 'expires' => $date($in['expires'] ?? ''), 'note' => mb_substr((string) ($in['note'] ?? ''), 0, 600),
                    'file' => $fid, 'mime' => (string) $f['mime'], 'fileName' => (string) $f['name'], 'by' => AI_NAME];
                $docs = array_values((array) ($old['docs'] ?? [])); $docs[] = $doc;
                $changes = ['docs' => $docs];
                $latest = function ($t) use ($docs) { $c = array_filter($docs, fn($x) => ($x['type'] ?? '') === $t && !empty($x['expires']) && empty($x['old'])); usort($c, fn($a, $b) => strcmp($b['expires'], $a['expires'])); return $c[0]['expires'] ?? null; };
                if ($doc['type'] === 'assurance' && $latest('assurance')) $changes['insuranceDate'] = $latest('assurance');
                if ($doc['type'] === 'ct' && $latest('ct')) $changes['ctDate'] = $latest('ct');
            } else $changes = (array) ($in['changes'] ?? []);
            unset($changes['id'], $changes['_rev']);
            if ($coll === 'notes' && !empty($changes['team']) && empty($old['team'])) { db()->rollBack(); return ['error' => "Partage d'une note personnelle : utilise propose_share_note puis demande confirmation."]; }
            if ($coll === 'notes' && perm_view($role, 'notes', $old) === null) { db()->rollBack(); return ['error' => 'Fiche introuvable : vérifie l\'identifiant avec search_records.']; }
            $new = $old; foreach ($changes as $k => $v) { if ($v === null) unset($new[$k]); else $new[$k] = $v; }
            $new = ai_mark_tasks($coll, $old, $new);
            $new = perm_write($wrole, $coll, 'patch', $old, $new, $changes, $id);
            write_doc($coll, $id, $new, $by);
            db()->commit();
            $actions[] = ['op' => 'update', 'coll' => $coll, 'id' => $id, 'label' => log_label($coll, $new) ?: $id, 'before' => $old, 'fields' => array_keys($changes)];
            return ['ok' => true, 'id' => $id, 'record' => ai_record($coll, $id, $new)];
        }
    } catch (Throwable $e) {
        if (db()->inTransaction()) db()->rollBack();
        return ['error' => $e->getMessage()];
    } finally { $GLOBALS['PERM_THROW'] = false; $GLOBALS['AI_WRITE'] = false; }
    return ['error' => 'Outil inconnu'];
}

/* résumé du shift rédigé par Huginn pour le handover (toute l'équipe) : un brouillon, relu et corrigé par la personne
   avant d'être enregistré sur la fiche du shift et envoyé avec la page Notion. Rien n'est écrit ici. */
function ai_shift_summary($who, $role, $b) {
    if (aik('ai_key') === '') fail(400, "Huginn n'est pas encore configuré : un administrateur doit saisir la clé API dans Paramètres.");
    $ho = (string) ($b['ho'] ?? ''); if (!preg_match(SHIFT_ID_RE, $ho)) fail(400, 'Shift inconnu');
    $us = ai_usage(); if ($us['usd'] >= ai_cap()) fail(429, 'Plafond mensuel de l\'assistant atteint.');
    $staff = coll_docs('staff'); $nm = fn($id) => (string) ($staff[$id]['name'] ?? '');
    $h = (array) (coll_docs('handovers')[$ho] ?? []); $lines = [];
    foreach (coll_docs('shiftItems') as $x) {
        if (($x['ho'] ?? '') !== $ho) continue;
        $k = $x['kind'] ?? '';
        if ($k === 'visit') {
            $t = []; foreach ((array) ($x['tasks'] ?? []) as $tk) $t[] = !empty($tk['sp']) ? '  - SPECIAL TASK (not maintenance): ' . ($tk['text'] ?? '') . ' => ' . (!empty($tk['spDone']) ? 'done' : 'NOT DONE') : '  - ' . ($tk['text'] ?? '') . ' => ' . (($tk['action'] ?? '') !== '' ? $tk['action'] : 'NOT DONE') . (!empty($tk['unc']) ? ' [UNCOMPLETED, handed over]' : '');
            $lines[] = 'Aircraft ' . ($x['reg'] ?? '') . ' ' . ($x['acType'] ?? '') . ' ARR ' . ($x['arr'] ?? '-') . ' DEP ' . ($x['dep'] ?? '-') . ' CRS: ' . implode(', ', array_map($nm, (array) ($x['crs'] ?? []))) . "\n" . implode("\n", $t) . (($x['notes'] ?? '') !== '' ? "\n  notes: " . $x['notes'] : '');
        } elseif ($k === 'todo') $lines[] = 'Uncompleted work: ' . ($x['reg'] ?? '') . ' ' . ($x['text'] ?? '') . (!empty($x['done']) ? ' (done)' : '') . (($x['note'] ?? '') !== '' ? ' — ' . $x['note'] : '');
        elseif ($k === 'equip') $lines[] = 'Equipment: ' . ($x['user'] ?? '') . ' ' . ($x['reg'] ?? '') . ' ' . ($x['item'] ?? '') . ' ' . ($x['qty'] ?? '') . ' ' . ($x['unit'] ?? '');
    }
    foreach (coll_docs('situations') as $s) if (($s['status'] ?? 'open') === 'open') $lines[] = 'Open situation: ' . ($s['title'] ?? '') . ' ' . ($s['party'] ?? '') . (($s['dueBack'] ?? '') !== '' ? ' due back ' . $s['dueBack'] : '');
    if (($h['checkNote'] ?? '') !== '') $lines[] = 'Station Control remark: ' . $h['checkNote'];
    $lang = ($b['lang'] ?? 'en') === 'fr' ? 'French' : 'English';
    $prompt = "You write the short shift handover summary of an aviation line maintenance station (EASA Part-145). Shift: $ho. Shift Foreman: " . $nm($h['foreman'] ?? '') . ".\n"
        . "Write in $lang, 3 to 8 short bullet lines, factual, no invention, no greeting: aircraft handled, defects or tasks still open and what the next shift must do first, open situations, anything unusual. "
        . "Every time you write must carry its reference: Z for UTC (e.g. 20:30Z) or LT for station local time. Never state that an aircraft is airworthy or released: the CRS is done in AMOS.\n\nShift data:\n" . (implode("\n", $lines) ?: '(nothing entered)');
    try { $d = ai_request(['model' => ai_model(), 'max_tokens' => 600, 'messages' => [['role' => 'user', 'content' => $prompt]]]); }
    catch (Throwable $e) { fail($e->getCode() === 429 ? 429 : 502, $e->getMessage()); }
    $txt = trim(implode('', array_map(fn($c) => ($c['type'] ?? '') === 'text' ? (string) $c['text'] : '', (array) ($d['content'] ?? []))));
    log_event('handovers', $ho, 'update', 'Résumé du shift proposé par ' . AI_NAME);
    out(['ok' => true, 'text' => $txt]);
}
function assistant_routes($route, $parts, $method, $who, $role) {
    if ($route !== 'assistant') return;
    auth_tables();
    if (($parts[1] ?? '') === 'shift-summary' && $method === 'POST') ai_shift_summary($who, $role, body_json());
    if ($role === 'terrain') fail(403, "Dans l'outil, l'assistant est réservé au bureau et aux administrateurs (l'équipe terrain l'utilise sur WhatsApp).");
    @set_time_limit(150);
    $act = $parts[1] ?? '';
    if ($act === 'status' && $method === 'GET') {
        $us = ai_usage();
        out(['configured' => aik('ai_key') !== '', 'model' => ai_model(), 'models' => array_map(fn($m) => $m[0], AI_MODELS), 'cap' => ai_cap(),
             'usage' => ['usd' => round($us['usd'], 2), 'questions' => (int) $us['q']], 'keyHint' => aik('ai_key') !== '' ? '…' . substr(aik('ai_key'), -4) : null]);
    }
    $b = $method === 'POST' ? body_json() : [];
    if ($act === 'config' && $method === 'POST') {
        if ($role !== 'admin') fail(403, 'Réservé aux administrateurs');
        if (!empty($b['disconnect'])) { kv_set('ai_key', ''); out(['ok' => true]); }
        if (($v = trim((string) ($b['key'] ?? ''))) !== '') kv_set('ai_key', mb_substr($v, 0, 300));
        if (isset($b['model']) && isset(AI_MODELS[$b['model']])) kv_set('ai_model', $b['model']);
        if (isset($b['cap']) && (float) $b['cap'] > 0) kv_set('ai_cap', (string) min(5000, round((float) $b['cap'], 2)));
        out(['ok' => true]);
    }
    if (aik('ai_key') === '') fail(400, "L'assistant n'est pas encore configuré : un administrateur doit saisir la clé API dans Paramètres.");
    if ($act === 'test' && $method === 'POST') {
        if ($role !== 'admin') fail(403, 'Réservé aux administrateurs');
        try { $d = ai_request(['model' => ai_model(), 'max_tokens' => 20, 'messages' => [['role' => 'user', 'content' => 'Réponds juste : OK']]]); }
        catch (Throwable $e) { fail(502, $e->getMessage()); }
        out(['ok' => true, 'model' => $d['model'] ?? ai_model()]);
    }
    if ($act === 'thread' && $method === 'GET') { ai_tables(); out(ai_view_out(ai_thread_load($who))); }
    if ($act === 'topic' && $method === 'POST') { ai_tables(); $t = ai_thread_load($who); $t['msgs'] = []; $t['newTopic'] = true; ai_thread_save($who, $t); out(['ok' => true]); }
    if ($act === 'mark' && $method === 'POST') {   // état d'une action affichée (annulée, supprimée…) + note de contexte pour Huginn
        ai_tables(); $t = ai_thread_load($who); $i = (int) ($b['i'] ?? -1); $k = (int) ($b['a'] ?? -1);
        if (isset($t['view'][$i]['actions'][$k]) && in_array($b['state'] ?? '', ['done', 'undone', 'skip'], true)) $t['view'][$i]['actions'][$k]['state'] = $b['state'];
        if (($n = trim((string) ($b['note'] ?? ''))) !== '') { $t['msgs'][] = ['role' => 'user', 'content' => mb_substr($n, 0, 500)]; $t['msgs'][] = ['role' => 'assistant', 'content' => [['type' => 'text', 'text' => "C'est noté."]]]; }
        ai_thread_save($who, $t); out(['ok' => true]);
    }
    if ($act === 'say' && $method === 'POST') {
        ai_tables();
        try { ai_say($who, $role, $b); }
        catch (Throwable $e) { fail($e->getCode() === 429 ? 429 : 502, $e->getMessage()); }
    }
    if ($act === 'memory' && $method === 'GET') { if ($role !== 'admin') fail(403, 'Réservé aux administrateurs'); out(['notes' => ai_memory()]); }
    if ($act === 'memory' && $method === 'POST') {
        if ($role !== 'admin') fail(403, 'Réservé aux administrateurs');
        $id = (string) ($b['delete'] ?? ''); kv_set('ai_memory', json_encode(array_values(array_filter(ai_memory(), fn($m) => $m['id'] !== $id)), JSON_UNESCAPED_UNICODE));
        out(['ok' => true]);
    }
    if ($act === 'chat' && $method === 'POST') {
        try { ai_chat($who, $role, $b['messages'] ?? []); }
        catch (Throwable $e) { fail($e->getCode() === 429 ? 429 : 502, $e->getMessage()); }
    }
    fail(404, 'Route inconnue');
}
