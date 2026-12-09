<?php
// Flightradar24 : suivi des avions du shift par immatriculation (API officielle FR24, offre « API » payante,
// différente de l'abonnement de l'application). Sans clé : la saisie manuelle des heures reste la règle.
// La clé est gardée dans ways_kv et n'est jamais renvoyée au navigateur.
//
//   GET  fr24/status            { configured, hint }
//   POST fr24/config            { key }            (administrateurs)
//   POST fr24/test              {}                 (administrateurs)
//   POST fr24/track             { regs: [..] }     → { items: { REG: { live?, last? } } }
//   POST fr24/aircraft          { reg }            → détails de l'avion (bureau) : ADSBdb (gratuit, sans clé), puis FR24 si besoin
//   POST fr24/check             { reg, station? }  → Flight Check: position, current / last / next flight, every value with its source
//   POST fr24/aircraft-msn      { modeS }          → MSN, année, moteurs (OpenSky), demandé à part
//
//   GET  adsbx/status · POST adsbx/config { key } · POST adsbx/test   ADS-B Exchange (RapidAPI), position en direct
//
// Fournisseur interchangeable : fr24_provider_track() est le seul endroit qui parle à FR24.
// ADS-B Exchange (via RapidAPI, clé X-RapidAPI-Key) complète « live » : position en direct, au sol / en vol, distance de la station.
// Pas d'historique ni d'origine / destination chez ADSBx : les heures d'arrivée et de départ restent celles de FR24.

const FR24_API = 'https://fr24api.flightradar24.com/api/';

function fr24_key() { return (string) (kv_get('fr24_key') ?? ''); }
function fr24_base() { $b = (string) (kv_get('fr24_base') ?? ''); return $b !== '' ? rtrim($b, '/') . '/' : FR24_API; }   // faux FR24 des tests
function fr24_http($path, $q) {
    $ch = curl_init(fr24_base() . $path . '?' . http_build_query($q));
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 20, CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_HTTPHEADER => ['Accept: application/json', 'Accept-Version: v1', 'Authorization: Bearer ' . fr24_key()]]);
    $res = curl_exec($ch); $st = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE); $err = curl_error($ch); curl_close($ch);
    if ($res === false) throw new RuntimeException("Flightradar24 injoignable : $err");
    $d = json_decode($res, true);
    if ($st === 401 || $st === 403) throw new RuntimeException('Flightradar24 : clé API refusée (vérifiez la clé et l\'offre API dans Paramètres).');
    if ($st === 402) throw new RuntimeException('Flightradar24 : crédits API épuisés.');
    if ($st === 429) throw new RuntimeException('Flightradar24 : trop de demandes, réessayez dans un instant.');
    if ($st >= 400 || !is_array($d)) throw new RuntimeException('Flightradar24 : ' . (is_array($d) ? (string) ($d['message'] ?? $d['error'] ?? "erreur HTTP $st") : "erreur HTTP $st"));
    return $d;
}
/* détails d'un avion d'après son immatriculation : fabricant, type exact, code OACI, opérateur, Mode S.
   1) ADSBdb (base publique gratuite, sans clé) ; 2) Flightradar24 (vols des 14 derniers jours) si la clé existe et qu'il manque le type ou l'opérateur ;
   Le MSN vient d'une requête séparée (opensky_lookup) : une source lente ou en panne ne bloque jamais les autres. */
function opensky_base() { $b = (string) (kv_get('opensky_base') ?? ''); return $b !== '' ? rtrim($b, '/') . '/' : 'https://opensky-network.org/api/'; }
function adsbdb_base() { $b = (string) (kv_get('adsbdb_base') ?? ''); return $b !== '' ? rtrim($b, '/') . '/' : 'https://api.adsbdb.com/v0/'; }
function aircraft_lookup($reg) {
    $out = ['reg' => $reg, 'sources' => [], 'errors' => []];
    $ch = curl_init(adsbdb_base() . 'aircraft/' . rawurlencode($reg));
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 8, CURLOPT_CONNECTTIMEOUT => 4, CURLOPT_HTTPHEADER => ['Accept: application/json'], CURLOPT_USERAGENT => 'my-145-station']);
    $res = curl_exec($ch); $st = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE); curl_close($ch);
    $a = $res !== false ? ((json_decode($res, true) ?: [])['response']['aircraft'] ?? null) : null;
    if (is_array($a)) {
        $out['sources'][] = 'ADSBdb';
        foreach (['manufacturer' => 'manufacturer', 'typeName' => 'type', 'icaoType' => 'icao_type', 'modeS' => 'mode_s', 'operator' => 'registered_owner',
            'operatorIcao' => 'registered_owner_operator_flag_code', 'country' => 'registered_owner_country_name'] as $k => $src)
            if (is_scalar($a[$src] ?? null) && trim((string) $a[$src]) !== '') $out[$k] = mb_substr(trim((string) $a[$src]), 0, 80);
    } elseif ($res === false) $out['errors'][] = 'ADSBdb injoignable';
    elseif ($st !== 404 && $st !== 200) $out['errors'][] = "ADSBdb : erreur HTTP $st";
    if (fr24_key() !== '' && (empty($out['icaoType']) || empty($out['operatorIcao']))) {
        try {
            $d = fr24_http('flight-summary/full', ['registrations' => $reg, 'flight_datetime_from' => gmdate('Y-m-d\TH:i:s\Z', time() - 14 * 86400), 'flight_datetime_to' => gmdate('Y-m-d\TH:i:s\Z'), 'limit' => 1]);
            $f = ((array) ($d['data'] ?? []))[0] ?? null;
            if (is_array($f)) {
                $out['sources'][] = 'Flightradar24';
                if (empty($out['icaoType']) && !empty($f['type'])) $out['icaoType'] = (string) $f['type'];
                if (empty($out['operatorIcao'])) foreach (['operating_as', 'painted_as'] as $k) if (!empty($f[$k])) { $out['operatorIcao'] = (string) $f[$k]; break; }
                if (empty($out['modeS']) && !empty($f['hex'])) $out['modeS'] = strtoupper((string) $f['hex']);
            }
        } catch (RuntimeException $e) { $out['errors'][] = $e->getMessage(); }
    }
    $out['found'] = !empty($out['sources']);
    return $out;
}
/* base d'avions OpenSky Network (gratuite, d'après le Mode S) : MSN, numéro de ligne, année, moteurs quand elle les connaît. Délai court. */
function opensky_lookup($hex) {
    $out = ['modeS' => $hex, 'found' => false, 'errors' => []];
    $ch = curl_init(opensky_base() . 'metadata/aircraft/icao/' . strtolower($hex));
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 6, CURLOPT_CONNECTTIMEOUT => 3, CURLOPT_HTTPHEADER => ['Accept: application/json'], CURLOPT_USERAGENT => 'my-145-station']);
    $res = curl_exec($ch); $st = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE); curl_close($ch);
    $o = $res !== false && $st === 200 ? json_decode($res, true) : null;
    if (is_array($o)) foreach (['msn' => 'serialNumber', 'lineNumber' => 'lineNumber', 'built' => 'built', 'engines' => 'engines'] as $k => $src)
        if (is_scalar($o[$src] ?? null) && trim((string) $o[$src]) !== '') { $out[$k] = mb_substr(trim((string) $o[$src]), 0, 80); $out['found'] = true; }
    if ($res === false) $out['errors'][] = 'OpenSky injoignable';
    elseif ($st !== 200 && $st !== 404) $out['errors'][] = "OpenSky : erreur HTTP $st";
    return $out;
}
function fr24_norm_reg($r) { return strtoupper(preg_replace('/[^A-Za-z0-9-]/', '', (string) $r)); }
function fr24_key_reg($r) { return str_replace('-', '', fr24_norm_reg($r)); }    // 9H-CAC et 9HCAC : même avion
function fr24_iata($x, $a, $b) { foreach ([$a, $b] as $k) if (!empty($x[$k])) return strtoupper((string) $x[$k]); return ''; }
/* Suivi par immatriculation. FR24 ne donne pas les horaires prévus : seulement les vols en cours (live) et les vols
   passés (flight-summary, filtré sur « first_seen », d'où une fenêtre de 72 h). Pour chaque avion :
   live (en vol), last (dernier vol), arr (dernier atterrissage à la station), dep (dernier décollage de la station). */
function fr24_provider_track(array $regs, $station = '') {
    $regs = array_values(array_unique(array_filter(array_map('fr24_norm_reg', $regs))));
    $out = []; $byKey = []; foreach ($regs as $r) { $out[$r] = []; $byKey[fr24_key_reg($r)] = $r; }
    if (!$regs) return $out;
    $st = strtoupper(preg_replace('/[^A-Za-z]/', '', (string) $station));
    $from = gmdate('Y-m-d\TH:i:s\Z', time() - 72 * 3600); $to = gmdate('Y-m-d\TH:i:s\Z');
    $GLOBALS['FR24_ERRORS'] = [];
    foreach (array_chunk($regs, 15) as $chunk) {
        $list = implode(',', $chunk);
        try { $live = fr24_http('live/flight-positions/full', ['registrations' => $list]); }
        catch (RuntimeException $e) { $GLOBALS['FR24_ERRORS'][] = 'Vols en cours : ' . $e->getMessage(); $live = []; }
        foreach ((array) ($live['data'] ?? []) as $p) { $r = $byKey[fr24_key_reg($p['reg'] ?? '')] ?? null; if ($r === null) { $GLOBALS['FR24_FOREIGN'] = ($GLOBALS['FR24_FOREIGN'] ?? 0) + 1; continue; }
            $out[$r]['live'] = ['flight' => (string) ($p['flight'] ?? $p['callsign'] ?? ''), 'from' => fr24_iata($p, 'orig_iata', 'orig_icao'), 'to' => fr24_iata($p, 'dest_iata', 'dest_icao'),
                'eta' => (string) ($p['eta'] ?? ''), 'alt' => (int) ($p['alt'] ?? 0), 'gspeed' => (int) ($p['gspeed'] ?? 0), 'type' => (string) ($p['type'] ?? ''), 'at' => (string) ($p['timestamp'] ?? '')]; }
        try { $sum = fr24_http('flight-summary/full', ['registrations' => $list, 'flight_datetime_from' => $from, 'flight_datetime_to' => $to]); }
        catch (RuntimeException $e) { $GLOBALS['FR24_ERRORS'][] = 'Vols récents : ' . $e->getMessage(); $sum = []; }
        foreach ((array) ($sum['data'] ?? []) as $f) { $r = $byKey[fr24_key_reg($f['reg'] ?? '')] ?? null; if ($r === null) { $GLOBALS['FR24_FOREIGN'] = ($GLOBALS['FR24_FOREIGN'] ?? 0) + 1; continue; }
            $x = ['flight' => (string) ($f['flight'] ?? $f['callsign'] ?? ''), 'from' => fr24_iata($f, 'orig_iata', 'orig_icao'), 'to' => fr24_iata($f, 'dest_iata_actual', 'dest_iata') ?: fr24_iata($f, 'dest_icao_actual', 'dest_icao'),
                'takeoff' => (string) ($f['datetime_takeoff'] ?? ''), 'landed' => (string) ($f['datetime_landed'] ?? ''), 'type' => (string) ($f['type'] ?? '')];
            if (!isset($out[$r]['last']) || strcmp($x['takeoff'], $out[$r]['last']['takeoff']) > 0) $out[$r]['last'] = $x;
            if ($st !== '' && $x['to'] === $st && $x['landed'] !== '' && (!isset($out[$r]['arr']) || strcmp($x['landed'], $out[$r]['arr']['at']) > 0)) $out[$r]['arr'] = ['at' => $x['landed'], 'from' => $x['from'], 'flight' => $x['flight']];
            if ($st !== '' && $x['from'] === $st && $x['takeoff'] !== '' && (!isset($out[$r]['dep']) || strcmp($x['takeoff'], $out[$r]['dep']['at']) > 0)) $out[$r]['dep'] = ['at' => $x['takeoff'], 'to' => $x['to'], 'flight' => $x['flight']]; }
    }
    return $out;
}

/* ---------- ADS-B Exchange (RapidAPI) ---------- */
const ADSBX_HOST = 'adsbexchange-com1.p.rapidapi.com';
function adsbx_key() { return (string) (kv_get('adsbx_key') ?? ''); }
function adsbx_base() { $b = (string) (kv_get('adsbx_base') ?? ''); return $b !== '' ? rtrim($b, '/') . '/' : 'https://' . ADSBX_HOST . '/'; }   // faux ADSBx des tests
function adsbx_http($path) {
    $ch = curl_init(adsbx_base() . ltrim($path, '/'));
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 15, CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_HTTPHEADER => ['Accept: application/json', 'X-RapidAPI-Key: ' . adsbx_key(), 'X-RapidAPI-Host: ' . ADSBX_HOST]]);
    $res = curl_exec($ch); $st = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE); $err = curl_error($ch); curl_close($ch);
    if ($res === false) throw new RuntimeException("ADS-B Exchange unreachable: $err");
    $d = json_decode($res, true);
    if ($st === 401 || $st === 403) throw new RuntimeException('ADS-B Exchange: key refused (check the RapidAPI key and that you are subscribed to "ADSBexchange")');
    if ($st === 429) throw new RuntimeException('ADS-B Exchange: monthly or per-second quota reached (RapidAPI plan)');
    if ($st >= 400 || !is_array($d)) throw new RuntimeException('ADS-B Exchange: ' . (is_array($d) ? ($d['message'] ?? $d['msg'] ?? "HTTP $st") : "HTTP $st"));
    return $d;
}
/* coordonnées des stations connues (distance avion ↔ station) */
const STATION_POS = ['TLV' => [32.0114, 34.8867], 'LLBG' => [32.0114, 34.8867], 'LGG' => [50.6374, 5.4432], 'EBLG' => [50.6374, 5.4432]];
function adsbx_km($la1, $lo1, $la2, $lo2) { $r = M_PI / 180; $a = sin(($la2 - $la1) * $r / 2) ** 2 + cos($la1 * $r) * cos($la2 * $r) * sin(($lo2 - $lo1) * $r / 2) ** 2; return 6371 * 2 * atan2(sqrt($a), sqrt(1 - $a)); }
/* position en direct par immatriculation : { REG: { flight, alt, gspeed, type, ground, lat, lon, dist, at, src } } (absent = pas vu en ce moment) */
function adsbx_live(array $regs, $station = '') {
    $out = []; $pos = STATION_POS[strtoupper((string) $station)] ?? null;
    $GLOBALS['ADSBX_ERRORS'] = [];
    foreach (array_slice($regs, 0, 30) as $r) {
        try { $d = adsbx_http('v2/registration/' . rawurlencode($r) . '/'); }
        catch (RuntimeException $e) { $GLOBALS['ADSBX_ERRORS'][] = $e->getMessage(); if (preg_match('/refused|quota/', $e->getMessage())) break; continue; }
        $a = null; foreach ((array) ($d['ac'] ?? []) as $x) if (fr24_key_reg($x['r'] ?? '') === fr24_key_reg($r)) { $a = $x; break; }
        if (!$a) continue;
        $ground = ($a['alt_baro'] ?? null) === 'ground';
        $x = ['flight' => trim((string) ($a['flight'] ?? '')), 'from' => '', 'to' => '', 'eta' => '', 'alt' => $ground ? 0 : (int) ($a['alt_baro'] ?? $a['alt_geom'] ?? 0),
              'gspeed' => (int) round((float) ($a['gs'] ?? 0)), 'type' => (string) ($a['t'] ?? ''), 'ground' => $ground, 'src' => 'ADSBx',
              'at' => gmdate('Y-m-d\TH:i:s\Z', (int) ((((float) ($d['now'] ?? microtime(true) * 1000)) / 1000) - (float) ($a['seen_pos'] ?? $a['seen'] ?? 0)))];
        if (isset($a['lat'], $a['lon'])) { $x['lat'] = (float) $a['lat']; $x['lon'] = (float) $a['lon']; if ($pos) $x['dist'] = (int) round(adsbx_km($pos[0], $pos[1], $x['lat'], $x['lon'])); }
        $out[$r] = $x;
    }
    return $out;
}

/* vols du personnel (Travel) : suivi par numéro de vol, une étape à la fois (LGG-MUC-FRA-TLV = 3 vols).
   { NO: { live?, last? } } : live = en vol maintenant, last = dernier vol de ce numéro sur 48 h (décollage / atterrissage). */
function fr24_norm_flight($f) { $f = strtoupper(preg_replace('/[^A-Za-z0-9]/', '', (string) $f)); return preg_match('/^[A-Z0-9]{2,3}\d{1,5}[A-Z]?$/', $f) ? $f : ''; }
function fr24_flights_track(array $nos) {
    $nos = array_slice(array_values(array_unique(array_filter(array_map('fr24_norm_flight', $nos)))), 0, 30);
    $out = array_fill_keys($nos, []); $GLOBALS['FR24_ERRORS'] = [];
    if (!$nos) return $out;
    $from = gmdate('Y-m-d\TH:i:s\Z', time() - 48 * 3600); $to = gmdate('Y-m-d\TH:i:s\Z');
    $key = fn($p) => fr24_norm_flight($p['flight'] ?? '');
    if (fr24_key() !== '') foreach (array_chunk($nos, 15) as $chunk) {
        $list = implode(',', $chunk);
        try { $live = fr24_http('live/flight-positions/full', ['flights' => $list]); } catch (RuntimeException $e) { $GLOBALS['FR24_ERRORS'][] = $e->getMessage(); $live = []; }
        foreach ((array) ($live['data'] ?? []) as $p) { $n = $key($p); if (!isset($out[$n])) continue;
            $out[$n]['live'] = ['flight' => $n, 'reg' => (string) ($p['reg'] ?? ''), 'from' => fr24_iata($p, 'orig_iata', 'orig_icao'), 'to' => fr24_iata($p, 'dest_iata', 'dest_icao'), 'eta' => (string) ($p['eta'] ?? ''),
                'alt' => (int) ($p['alt'] ?? 0), 'gspeed' => (int) ($p['gspeed'] ?? 0), 'lat' => isset($p['lat']) ? (float) $p['lat'] : null, 'lon' => isset($p['lon']) ? (float) $p['lon'] : null, 'at' => (string) ($p['timestamp'] ?? ''), 'src' => 'FR24']; }
        try { $sum = fr24_http('flight-summary/full', ['flights' => $list, 'flight_datetime_from' => $from, 'flight_datetime_to' => $to]); } catch (RuntimeException $e) { $GLOBALS['FR24_ERRORS'][] = $e->getMessage(); $sum = []; }
        foreach ((array) ($sum['data'] ?? []) as $f) { $n = $key($f); if (!isset($out[$n])) continue;
            $x = ['flight' => $n, 'reg' => (string) ($f['reg'] ?? ''), 'from' => fr24_iata($f, 'orig_iata', 'orig_icao'), 'to' => fr24_iata($f, 'dest_iata_actual', 'dest_iata') ?: fr24_iata($f, 'dest_icao_actual', 'dest_icao'),
                'takeoff' => (string) ($f['datetime_takeoff'] ?? ''), 'landed' => (string) ($f['datetime_landed'] ?? '')];
            if (!isset($out[$n]['last']) || strcmp($x['takeoff'], $out[$n]['last']['takeoff']) > 0) $out[$n]['last'] = $x; }
    }
    /* ADS-B Exchange : position en direct par indicatif quand FR24 ne voit pas le vol (l'indicatif radio est souvent le code OACI : ELY336) */
    if (adsbx_key() !== '') foreach (array_slice(array_keys(array_filter($out, fn($x) => empty($x['live']))), 0, 10) as $n) {
        try { $d = adsbx_http('v2/callsign/' . rawurlencode($n) . '/'); } catch (RuntimeException $e) { $GLOBALS['FR24_ERRORS'][] = $e->getMessage(); if (preg_match('/refused|quota/', $e->getMessage())) break; continue; }
        $a = ((array) ($d['ac'] ?? []))[0] ?? null; if (!$a) continue;
        $ground = ($a['alt_baro'] ?? null) === 'ground';
        $out[$n]['live'] = ['flight' => $n, 'reg' => (string) ($a['r'] ?? ''), 'from' => '', 'to' => '', 'eta' => '', 'alt' => $ground ? 0 : (int) ($a['alt_baro'] ?? 0), 'gspeed' => (int) round((float) ($a['gs'] ?? 0)), 'ground' => $ground,
            'lat' => isset($a['lat']) ? (float) $a['lat'] : null, 'lon' => isset($a['lon']) ? (float) $a['lon'] : null, 'at' => gmdate('Y-m-d\TH:i:s\Z'), 'src' => 'ADSBx'];
    }
    return $out;
}

/* Huginn: live status of flights by number (FR24 position + last 48 h, ADS-B Exchange fallback), matched with the Travel legs of the
   same number around the date, so a delay is measured against the planned local times. FR24 has no schedules and no gates. */
const AP_TZ = ['TLV' => 'Asia/Jerusalem', 'ETM' => 'Asia/Jerusalem', 'HFA' => 'Asia/Jerusalem', 'LGG' => 'Europe/Brussels', 'BRU' => 'Europe/Brussels', 'CRL' => 'Europe/Brussels', 'OST' => 'Europe/Brussels', 'ANR' => 'Europe/Brussels',
    'CGN' => 'Europe/Berlin', 'FRA' => 'Europe/Berlin', 'LEJ' => 'Europe/Berlin', 'MUC' => 'Europe/Berlin', 'DUS' => 'Europe/Berlin', 'BER' => 'Europe/Berlin', 'HAM' => 'Europe/Berlin', 'STR' => 'Europe/Berlin', 'HHN' => 'Europe/Berlin',
    'MLA' => 'Europe/Malta', 'AMS' => 'Europe/Amsterdam', 'EIN' => 'Europe/Amsterdam', 'MST' => 'Europe/Amsterdam', 'LUX' => 'Europe/Luxembourg', 'CDG' => 'Europe/Paris', 'ORY' => 'Europe/Paris', 'NCE' => 'Europe/Paris', 'LYS' => 'Europe/Paris', 'MRS' => 'Europe/Paris',
    'LHR' => 'Europe/London', 'LGW' => 'Europe/London', 'STN' => 'Europe/London', 'LTN' => 'Europe/London', 'EMA' => 'Europe/London', 'MAN' => 'Europe/London', 'DUB' => 'Europe/Dublin', 'SNN' => 'Europe/Dublin',
    'ZRH' => 'Europe/Zurich', 'GVA' => 'Europe/Zurich', 'BSL' => 'Europe/Zurich', 'VIE' => 'Europe/Vienna', 'PRG' => 'Europe/Prague', 'WAW' => 'Europe/Warsaw', 'KRK' => 'Europe/Warsaw', 'BUD' => 'Europe/Budapest', 'OTP' => 'Europe/Bucharest', 'SOF' => 'Europe/Sofia',
    'ATH' => 'Europe/Athens', 'LCA' => 'Asia/Nicosia', 'PFO' => 'Asia/Nicosia', 'IST' => 'Europe/Istanbul', 'SAW' => 'Europe/Istanbul', 'FCO' => 'Europe/Rome', 'MXP' => 'Europe/Rome', 'BGY' => 'Europe/Rome', 'MAD' => 'Europe/Madrid', 'BCN' => 'Europe/Madrid', 'LIS' => 'Europe/Lisbon',
    'CPH' => 'Europe/Copenhagen', 'ARN' => 'Europe/Stockholm', 'OSL' => 'Europe/Oslo', 'HEL' => 'Europe/Helsinki', 'RIX' => 'Europe/Riga', 'VNO' => 'Europe/Vilnius', 'TLL' => 'Europe/Tallinn', 'KBP' => 'Europe/Kyiv',
    'DXB' => 'Asia/Dubai', 'DWC' => 'Asia/Dubai', 'AUH' => 'Asia/Dubai', 'SHJ' => 'Asia/Dubai', 'DOH' => 'Asia/Qatar', 'BAH' => 'Asia/Bahrain', 'AMM' => 'Asia/Amman', 'CAI' => 'Africa/Cairo', 'RUH' => 'Asia/Riyadh', 'JED' => 'Asia/Riyadh',
    'BOM' => 'Asia/Kolkata', 'DEL' => 'Asia/Kolkata', 'BLR' => 'Asia/Kolkata', 'MAA' => 'Asia/Kolkata', 'HKG' => 'Asia/Hong_Kong', 'NMI' => 'Asia/Kolkata', 'SIN' => 'Asia/Singapore', 'BKK' => 'Asia/Bangkok', 'PVG' => 'Asia/Shanghai', 'ICN' => 'Asia/Seoul', 'NRT' => 'Asia/Tokyo',
    'JFK' => 'America/New_York', 'EWR' => 'America/New_York', 'ORD' => 'America/Chicago', 'MIA' => 'America/New_York', 'LAX' => 'America/Los_Angeles', 'ANC' => 'America/Anchorage', 'YYZ' => 'America/Toronto', 'NBO' => 'Africa/Nairobi', 'ADD' => 'Africa/Addis_Ababa', 'JNB' => 'Africa/Johannesburg'];
function ap_tz($iata) { return AP_TZ[strtoupper((string) $iata)] ?? ''; }
/* "2026-12-08" + "09:35" local at the airport → epoch; null when the airport's time zone is unknown */
function ap_epoch($date, $hm, $iata) {
    $tz = ap_tz($iata); if ($tz === '' || !preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $date) || !preg_match('/^(\d{1,2}):?(\d{2})$/', trim((string) $hm), $m)) return null;
    try { return (new DateTime(sprintf('%s %02d:%02d', $date, $m[1], $m[2]), new DateTimeZone($tz)))->getTimestamp(); } catch (Exception $e) { return null; }
}
function ap_local($epoch, $iata) { $tz = ap_tz($iata); if ($tz === '' || !$epoch) return ''; try { return (new DateTime('@' . $epoch))->setTimezone(new DateTimeZone($tz))->format('Y-m-d H:i') . ' LT'; } catch (Exception $e) { return ''; } }
function delay_txt($s) { $m = (int) round(abs($s) / 60); return ($s < 0 ? '-' : '+') . intdiv($m, 60) . 'h' . str_pad((string) ($m % 60), 2, '0', STR_PAD_LEFT); }
/* ---------- AeroDataBox (RapidAPI, same key as ADS-B Exchange): schedules, estimated times, terminal, gate ----------
   FR24's API has no schedules; AeroDataBox gives scheduled / revised (estimated) / actual times, gate and status by flight number and date. */
const ADB_HOST = 'aerodatabox.p.rapidapi.com';
function adb_base() { $b = (string) (kv_get('adb_base') ?? ''); return $b !== '' ? rtrim($b, '/') . '/' : 'https://' . ADB_HOST . '/'; }   // fake AeroDataBox in tests
function adb_http($path) {
    $ch = curl_init(adb_base() . ltrim($path, '/'));
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 15, CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_HTTPHEADER => ['Accept: application/json', 'X-RapidAPI-Key: ' . adsbx_key(), 'X-RapidAPI-Host: ' . ADB_HOST]]);
    $res = curl_exec($ch); $st = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE); $err = curl_error($ch); curl_close($ch);
    if ($res === false) throw new RuntimeException("AeroDataBox unreachable: $err");
    if ($st === 204 || trim((string) $res) === '') return [];
    $d = json_decode($res, true);
    if ($st === 401 || $st === 403) throw new RuntimeException('Schedules: the RapidAPI key is not subscribed to AeroDataBox (rapidapi.com → AeroDataBox → Subscribe, free Basic plan)');
    if ($st === 429) throw new RuntimeException('AeroDataBox: quota reached (RapidAPI plan)');
    if ($st === 404) return [];
    if ($st >= 400 || !is_array($d)) throw new RuntimeException('AeroDataBox: ' . (is_array($d) ? ($d['message'] ?? "HTTP $st") : "HTTP $st"));
    return $d;
}
/* "2026-12-08 09:10+01:00" / {local, utc} / older *TimeLocal fields → ['local' => 'YYYY-MM-DD HH:MM', 'utc' => epoch] */
function adb_time($side, $k) {
    $v = $side[$k . 'Time'] ?? null; $loc = is_array($v) ? ($v['local'] ?? '') : ($side[$k . 'TimeLocal'] ?? ''); $utc = is_array($v) ? ($v['utc'] ?? '') : ($side[$k . 'TimeUtc'] ?? '');
    if ($loc === '' && $utc === '') return null;
    $e = $utc !== '' ? strtotime(str_replace('Z', ' UTC', $utc)) : strtotime($loc);
    return ['local' => substr((string) $loc, 0, 16), 'utc' => $e ?: null];
}
function adb_side($x) {
    $x = (array) $x; $ap = (array) ($x['airport'] ?? []);
    $o = ['airport' => (string) ($ap['iata'] ?? $ap['icao'] ?? '')];
    foreach (['scheduled' => 'scheduled', 'revised' => 'estimated', 'predicted' => 'predicted', 'runway' => 'actual_runway', 'actual' => 'actual'] as $k => $n) { $t = adb_time($x, $k); if ($t) { $o[$n . '_local'] = $t['local']; $o['_' . $n] = $t['utc']; } }
    foreach (['terminal', 'gate', 'checkInDesk', 'baggageBelt'] as $k) if (!empty($x[$k])) $o[$k] = (string) $x[$k];
    return $o;
}
/* AeroDataBox quota (Basic plan is small): one answer per flight and date is kept 60 min (15 min when the flight is within 3 h),
   and at most settings "adb_daily" calls a day (default 40); past the cap, the last answer kept is used. */
function adb_raw($no, $date) {
    $ck = 'adb:' . $no . ':' . $date; $c = json_decode((string) (kv_get($ck) ?? ''), true);
    $soon = false; foreach ((array) ($c['d'] ?? []) as $f) { $t = adb_time((array) ($f['departure'] ?? []), 'scheduled'); if ($t && $t['utc'] && abs($t['utc'] - time()) < 3 * 3600) $soon = true; }
    if ($c && time() - (int) $c['at'] < ($soon ? 900 : 3600)) return $c['d'];
    $day = 'adb_n:' . gmdate('Y-m-d'); $n = (int) (kv_get($day) ?? 0); $cap = (int) (kv_get('adb_daily') ?? 0) ?: 40;
    if ($n >= $cap) { if ($c) return $c['d']; throw new RuntimeException("Schedules: daily limit of $cap AeroDataBox calls reached (RapidAPI quota)"); }
    kv_set($day, (string) ($n + 1));
    $d = adb_http('flights/number/' . rawurlencode($no) . '/' . $date . '?withAircraftImage=false&withLocation=false');
    kv_set($ck, json_encode(['at' => time(), 'd' => $d]));
    return $d;
}
/* schedule of a flight on a date (local date at departure); the entry closest to $ref when there are several */
function adb_flight($no, $date, $ref = null) {
    if (adsbx_key() === '') return null;
    $d = adb_raw($no, $date);
    $best = null; $bd = PHP_INT_MAX;
    foreach ((array) $d as $f) { if (!is_array($f)) continue; $dep = adb_side($f['departure'] ?? []); $t = $dep['_scheduled'] ?? null; $dd = $ref && $t ? abs($t - $ref) : 0; if ($dd < $bd) { $bd = $dd; $best = $f; } }
    if (!$best) return null;
    $dep = adb_side($best['departure'] ?? []); $arr = adb_side($best['arrival'] ?? []);
    $o = ['flight' => $no, 'status' => (string) ($best['status'] ?? ''), 'reg' => (string) (($best['aircraft'] ?? [])['reg'] ?? ''), 'departure' => $dep, 'arrival' => $arr];
    foreach (['departure' => $dep, 'arrival' => $arr] as $k => $s) {
        $exp = $s['_actual_runway'] ?? $s['_actual'] ?? $s['_estimated'] ?? $s['_predicted'] ?? null;
        if (!empty($s['_scheduled']) && $exp) $o[$k . '_delay'] = delay_txt($exp - $s['_scheduled']);
    }
    /* UTC instants (ISO) for the screens; the local strings stay for Huginn */
    foreach (['departure', 'arrival'] as $k) foreach (array_keys($o[$k]) as $kk) if ($kk[0] === '_') { if ($o[$k][$kk]) $o[$k][substr($kk, 1) . '_utc'] = gmdate('Y-m-d\TH:i:s\Z', $o[$k][$kk]); unset($o[$k][$kk]); }
    return $o;
}

function flight_status(array $nos, $date = '', array $legs = []) {
    if (fr24_key() === '' && adsbx_key() === '') return ['error' => 'Flight tracking is not configured: a Flightradar24 or ADS-B Exchange key must be added in Settings.'];
    $nos = array_slice(array_values(array_unique(array_filter(array_map('fr24_norm_flight', $nos)))), 0, 10);
    if (!$nos) return ['error' => 'No valid flight number (e.g. LH2283).'];
    $day = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $date) ? $date : gmdate('Y-m-d');
    $T = fr24_flights_track($nos); $now = time(); $res = []; $schedOk = true;
    foreach ($nos as $n) {
        $t = $T[$n] ?? []; $leg = null;
        foreach ($legs as $l) if (fr24_norm_flight($l['flightNo'] ?? '') === $n && (!$leg || abs(strtotime($l['date']) - strtotime($day)) < abs(strtotime($leg['date']) - strtotime($day)))) $leg = $l;
        $pd = $leg ? ap_epoch($leg['date'], $leg['dep'] ?? '', $leg['from'] ?? '') : null;
        $pa = $leg ? ap_epoch(($leg['arrDate'] ?? '') ?: $leg['date'], $leg['arr'] ?? '', $leg['to'] ?? '') : null;
        if ($pa && $pd && $pa < $pd) $pa += 86400;
        $ref = $pd ?? ($leg ? strtotime($leg['date'] . ' 12:00 UTC') : strtotime($day . ' 12:00 UTC'));
        $x = ['flight' => $n];
        if ($leg) $x['planned'] = array_filter(['traveller' => $leg['who'] ?? '', 'travelId' => $leg['travelId'] ?? '', 'date' => $leg['date'], 'route' => trim(($leg['from'] ?? '') . '-' . ($leg['to'] ?? ''), '-'), 'dep_local' => $leg['dep'] ?? '', 'arr_local' => $leg['arr'] ?? '']);
        /* the same number flies every day: keep a flight only if it took off (or is in the air) within 14 h of the planned or asked time */
        $last = $t['last'] ?? null; $lt = $last ? strtotime($last['takeoff'] ?: $last['landed']) : null;
        if ($last && $lt && abs($lt - $ref) > ($pd ? 14 : 20) * 3600) { $x['other_day'] = 'FR24 last saw ' . $n . ' on ' . substr($last['takeoff'] ?: $last['landed'], 0, 16) . 'Z: another day, ignored.'; $last = null; }
        $live = $t['live'] ?? null;
        if ($live && empty($live['ground'])) {
            $eta = $live['eta'] ? strtotime($live['eta']) : null;
            $x['status'] = 'airborne'; $x['from'] = $live['from']; $x['to'] = $live['to']; $x['source'] = $live['src'];
            if ($last && $last['takeoff'] && !$last['landed']) { $x['took_off_utc'] = $last['takeoff']; $x['took_off_local'] = ap_local(strtotime($last['takeoff']), $live['from'] ?: ($leg['from'] ?? '')); if ($pd) $x['departure_delay'] = delay_txt(strtotime($last['takeoff']) - $pd); }
            if ($eta) { $x['eta_utc'] = gmdate('Y-m-d H:i', $eta) . 'Z'; $x['eta_local'] = ap_local($eta, $live['to'] ?: ($leg['to'] ?? '')); if ($pa) $x['arrival_delay'] = delay_txt($eta - $pa); }
            $x['position'] = array_filter(['altitude_ft' => $live['alt'] ?: null, 'speed_kt' => $live['gspeed'] ?: null, 'reg' => $live['reg'] ?? '']);
        } elseif ($last && $last['landed']) {
            $x['status'] = 'landed'; $x['from'] = $last['from']; $x['to'] = $last['to'];
            $x['took_off_utc'] = $last['takeoff']; $x['landed_utc'] = $last['landed']; $x['landed_local'] = ap_local(strtotime($last['landed']), $last['to'] ?: ($leg['to'] ?? ''));
            if ($pd && $last['takeoff']) $x['departure_delay'] = delay_txt(strtotime($last['takeoff']) - $pd);
            if ($pa) $x['arrival_delay'] = delay_txt(strtotime($last['landed']) - $pa);
        } elseif ($last && $last['takeoff']) {
            $x['status'] = 'departed'; $x['from'] = $last['from']; $x['to'] = $last['to']; $x['took_off_utc'] = $last['takeoff']; $x['took_off_local'] = ap_local(strtotime($last['takeoff']), $last['from'] ?: ($leg['from'] ?? ''));
            if ($pd) $x['departure_delay'] = delay_txt(strtotime($last['takeoff']) - $pd);
        } elseif ($live && !empty($live['ground'])) { $x['status'] = 'on_ground'; $x['source'] = $live['src']; $x['note'] = 'Seen on the ground by ADS-B Exchange (not yet departed, or already landed).'; }
        else {
            $x['status'] = 'not_departed_or_not_seen';
            $x['note'] = 'Not in the air and no take-off seen: FR24 gives no schedules, so this means not departed yet (or not tracked).' . ($pd && $now > $pd ? ' Planned departure passed ' . delay_txt($now - $pd) . ' ago: the departure is at least that late.' : '');
            if ($pd && $now > $pd) $x['departure_delay_at_least'] = delay_txt($now - $pd);
        }
        /* official schedule and estimated times (AeroDataBox), when the RapidAPI key is subscribed to it */
        if (adsbx_key() !== '' && $schedOk) {
            $sd = $leg ? $leg['date'] : $day;
            try { $sc = adb_flight($n, $sd, $pd); if ($sc) { $x['schedule'] = $sc; if ($x['status'] === 'not_departed_or_not_seen') { unset($x['departure_delay_at_least']); $x['note'] = 'Not in the air yet: see schedule for the scheduled and estimated times.'; } } else $x['schedule'] = 'No schedule found for ' . $n . ' on ' . $sd . '.'; }
            catch (RuntimeException $e) { $GLOBALS['FR24_ERRORS'][] = $e->getMessage(); if (preg_match('/subscribed|quota/', $e->getMessage())) $schedOk = false; }
        }
        $res[] = $x;
    }
    return ['checked_at_utc' => gmdate('Y-m-d H:i') . 'Z', 'flights' => $res, 'errors' => $GLOBALS['FR24_ERRORS'] ?? [],
        'limits' => 'FR24 gives the live position, take-off and landing. schedule (AeroDataBox) gives scheduled / estimated / actual times, terminal, gate and status when available; without it, no official schedule or gate.'];
}

/* ---------- Flight Check (dashboard widget, Huginn): everything known about one aircraft, by registration ----------
   Merges Flightradar24 (live position, take-off / landing of the last 72 h), ADS-B Exchange (live position, ground / airborne)
   and AeroDataBox (scheduled / estimated / actual times, gate, status, next flight). Every value carries its source. */
const ADB_STATUS_AIR = ['enroute', 'departed', 'approaching'];
function adb_reg($reg) {   // flights of a registration from 24 h ago to 24 h ahead; kept 15 min; counts in the daily AeroDataBox cap
    $ck = 'adbreg:' . $reg; $c = json_decode((string) (kv_get($ck) ?? ''), true);
    if ($c && time() - (int) $c['at'] < 900) return $c['d'];
    $day = 'adb_n:' . gmdate('Y-m-d'); $n = (int) (kv_get($day) ?? 0); $cap = (int) (kv_get('adb_daily') ?? 0) ?: 40;
    if ($n >= $cap) { if ($c) return $c['d']; throw new RuntimeException("Schedules: daily limit of $cap AeroDataBox calls reached (RapidAPI quota)"); }
    kv_set($day, (string) ($n + 1));
    $q = '?withAircraftImage=false&withLocation=true';
    /* yesterday → tomorrow (local dates); if the range is refused: today, then the nearest flight */
    $d = null; foreach (['/' . gmdate('Y-m-d', time() - 86400) . '/' . gmdate('Y-m-d', time() + 86400), '/' . gmdate('Y-m-d'), ''] as $path) {
        try { $d = adb_http('flights/reg/' . rawurlencode($reg) . $path . $q); if ($d) break; }
        catch (RuntimeException $e) { if (preg_match('/subscribed|quota/', $e->getMessage())) throw $e; } }
    $d = $d ?: [];
    kv_set($ck, json_encode(['at' => time(), 'd' => $d]));
    return $d;
}
/* flight number → the aircraft flying it: FR24 (in the air now, or flown in the last 48 h, ADS-B Exchange by callsign), else AeroDataBox today.
   null = not a flight number; ['reg' => ''] = a flight number with no aircraft found */
function fc_flight_reg($q, $station = '') {
    if (strpos($q, '-') !== false || !preg_match('/^([A-Z0-9]{2}|[A-Z]{3})\d{1,4}[A-Z]?$/', $q) || !preg_match('/\d{2,}|^[A-Z]{2,3}\d/', $q)) return null;
    $no = fr24_norm_flight($q); if ($no === '') return null;
    $T = fr24_flights_track([$no])[$no] ?? [];
    if (!empty($T['live']['reg'])) return ['flight' => $no, 'reg' => fr24_norm_reg($T['live']['reg']), 'via' => $T['live']['src'] ?? 'FR24'];
    if (!empty($T['last']['reg'])) return ['flight' => $no, 'reg' => fr24_norm_reg($T['last']['reg']), 'via' => 'FR24'];
    if (adsbx_key() !== '') {
        $tz = ap_tz($station) ?: 'UTC'; $day = (new DateTime('now', new DateTimeZone($tz)))->format('Y-m-d');
        try { $f = adb_flight($no, $day, time()); if ($f && $f['reg'] !== '') { $r = fr24_norm_reg($f['reg']);
            $raw = array_values(array_filter((array) adb_raw($no, $day), fn($x) => is_array($x) && fr24_key_reg(($x['aircraft'] ?? [])['reg'] ?? '') === fr24_key_reg($r)));   // cached: no extra call
            return ['flight' => $no, 'reg' => $r, 'via' => 'AeroDataBox', '_raw' => $raw]; } } catch (RuntimeException $e) { }
    }
    return ['flight' => $no, 'reg' => ''];
}
function fc_t($epoch, $src) { return $epoch ? ['utc' => gmdate('Y-m-d\TH:i:s\Z', $epoch), 'src' => $src] : null; }
/* "CAZ" → 9H-CAZ: a short registration is the end of a known one (Aircraft records, then the shift aircraft). [] = unknown, several = ambiguous */
function fc_resolve_reg($q) {
    $q = fr24_norm_reg($q); if ($q === '' || strpos($q, '-') !== false || strlen($q) > 4) return [$q];
    $all = [];
    foreach (['aircraft', 'shiftItems'] as $c) foreach (coll_docs($c) as $d) { $r = fr24_norm_reg($d['reg'] ?? ''); if ($r !== '' && empty($d['deleted'])) $all[$r] = 1; }
    $hit = array_values(array_filter(array_keys($all), fn($r) => fr24_key_reg($r) === $q || preg_match('/-' . preg_quote($q, '/') . '$/', $r)));
    if (!$hit) foreach (array_keys($all) as $r) if (str_ends_with(fr24_key_reg($r), $q)) $hit[] = $r;
    return $hit ?: (strlen($q) >= 4 ? [$q] : []);
}
function flight_check($reg, $station = '', array $extra = []) {   // $extra: AeroDataBox entries already known (the flight searched)
    $reg = fr24_norm_reg($reg); $st = strtoupper(preg_replace('/[^A-Za-z]/', '', (string) $station)); $home = STATION_POS[$st] ?? null; $now = time();
    $out = ['reg' => $reg, 'station' => $st, 'checked_at' => gmdate('Y-m-d\TH:i:s\Z'), 'sources' => [], 'errors' => [], 'position' => null, 'flights' => []];
    if (fr24_key() === '' && adsbx_key() === '') { $out['errors'][] = 'Flight tracking is not configured: add a Flightradar24 or ADS-B Exchange key in Settings.'; return $out; }
    $pos = []; $legs = [];
    /* 1. Flightradar24: live position and flights of the last 72 h */
    if (fr24_key() !== '') {
        $out['sources']['FR24'] = 'ok';
        try { foreach ((array) (fr24_http('live/flight-positions/full', ['registrations' => $reg])['data'] ?? []) as $p) if (fr24_key_reg($p['reg'] ?? '') === fr24_key_reg($reg) && isset($p['lat'], $p['lon'])) {
            $alt = (int) ($p['alt'] ?? 0); $gs = (int) ($p['gspeed'] ?? 0);
            $pos[] = ['src' => 'FR24', 'lat' => (float) $p['lat'], 'lon' => (float) $p['lon'], 'alt' => $alt, 'gspeed' => $gs, 'track' => isset($p['track']) ? (int) $p['track'] : null, 'ground' => $alt <= 0 && $gs < 50,
                'at' => strtotime((string) ($p['timestamp'] ?? '')) ?: $now, 'flight' => (string) ($p['flight'] ?? $p['callsign'] ?? ''), 'type' => (string) ($p['type'] ?? '')];
            $legs[] = ['flight' => fr24_norm_flight($p['flight'] ?? '') ?: (string) ($p['callsign'] ?? ''), 'from' => fr24_iata($p, 'orig_iata', 'orig_icao'), 'to' => fr24_iata($p, 'dest_iata', 'dest_icao'), 'src' => ['FR24'], 'live' => true,
                'dep' => [], 'arr' => ['est' => fc_t(strtotime((string) ($p['eta'] ?? '')) ?: null, 'FR24')]];
            break; } }
        catch (RuntimeException $e) { $out['errors'][] = $e->getMessage(); $out['sources']['FR24'] = 'error'; }
        try { $sum = (array) (fr24_http('flight-summary/full', ['registrations' => $reg, 'flight_datetime_from' => gmdate('Y-m-d\TH:i:s\Z', $now - 72 * 3600), 'flight_datetime_to' => gmdate('Y-m-d\TH:i:s\Z')])['data'] ?? []);
            foreach ($sum as $f) { if (fr24_key_reg($f['reg'] ?? '') !== fr24_key_reg($reg)) continue;
                $to = strtotime((string) ($f['datetime_takeoff'] ?? '')) ?: null; $la = strtotime((string) ($f['datetime_landed'] ?? '')) ?: null;
                $x = ['flight' => fr24_norm_flight($f['flight'] ?? '') ?: (string) ($f['callsign'] ?? ''), 'from' => fr24_iata($f, 'orig_iata', 'orig_icao'), 'to' => fr24_iata($f, 'dest_iata_actual', 'dest_iata') ?: fr24_iata($f, 'dest_icao_actual', 'dest_icao'), 'src' => ['FR24'],
                    'dep' => ['act' => fc_t($to, 'FR24')], 'arr' => ['act' => fc_t($la, 'FR24')], '_t' => $to];
                if (!empty($out['_type']) || empty($f['type'])) {} else $out['_type'] = (string) $f['type'];
                /* the live flight is the same as the last take-off without landing */
                $li = null; foreach ($legs as $i => $l) if (!empty($l['live']) && $to && !$la && ($l['flight'] === $x['flight'] || $l['from'] === $x['from'])) $li = $i;
                if ($li !== null) { $legs[$li]['dep']['act'] = $x['dep']['act']; $legs[$li]['_t'] = $to; if (!$legs[$li]['from']) $legs[$li]['from'] = $x['from']; } else $legs[] = $x; } }
        catch (RuntimeException $e) { $out['errors'][] = $e->getMessage(); $out['sources']['FR24'] = 'error'; }
    } else $out['sources']['FR24'] = 'off';
    /* 2. ADS-B Exchange: live position (also on the ground) */
    if (adsbx_key() !== '') {
        $a = adsbx_live([$reg], $st)[$reg] ?? null; $out['sources']['ADSBx'] = ($GLOBALS['ADSBX_ERRORS'] ?? []) ? 'error' : 'ok'; $out['errors'] = array_merge($out['errors'], $GLOBALS['ADSBX_ERRORS'] ?? []);
        if ($a && isset($a['lat'])) $pos[] = ['src' => 'ADSBx', 'lat' => $a['lat'], 'lon' => $a['lon'], 'alt' => $a['alt'], 'gspeed' => $a['gspeed'], 'track' => null, 'ground' => !empty($a['ground']), 'at' => strtotime($a['at']) ?: $now, 'flight' => $a['flight'], 'type' => $a['type']];
    } else $out['sources']['ADSBx'] = 'off';
    /* 3. AeroDataBox: schedules, estimates, gates, next flight (same RapidAPI key) */
    if (adsbx_key() !== '') {
        $out['sources']['AeroDataBox'] = 'ok';
        try { $seen = []; foreach (array_merge($extra, (array) adb_reg($reg)) as $f) { if (!is_array($f)) continue;
            $sk = ($f['number'] ?? '') . '|' . json_encode(($f['departure'] ?? [])['scheduledTime'] ?? ''); if (isset($seen[$sk])) continue; $seen[$sk] = 1;
            $d = adb_side($f['departure'] ?? []); $r = adb_side($f['arrival'] ?? []);
            $x = ['flight' => fr24_norm_flight($f['number'] ?? '') ?: (string) ($f['number'] ?? ''), 'from' => $d['airport'], 'to' => $r['airport'], 'status' => (string) ($f['status'] ?? ''), 'src' => ['AeroDataBox'], '_t' => $d['_scheduled'] ?? null,
                'dep' => ['sched' => fc_t($d['_scheduled'] ?? null, 'AeroDataBox'), 'est' => fc_t($d['_estimated'] ?? $d['_predicted'] ?? null, 'AeroDataBox'), 'act' => fc_t($d['_actual_runway'] ?? $d['_actual'] ?? null, 'AeroDataBox')],
                'arr' => ['sched' => fc_t($r['_scheduled'] ?? null, 'AeroDataBox'), 'est' => fc_t($r['_estimated'] ?? $r['_predicted'] ?? null, 'AeroDataBox'), 'act' => fc_t($r['_actual_runway'] ?? $r['_actual'] ?? null, 'AeroDataBox')]];
            foreach (['terminal', 'gate'] as $k) { if (!empty($d[$k])) $x['dep'][$k] = $d[$k]; if (!empty($r[$k])) $x['arr'][$k] = $r[$k]; }
            if (!empty($f['aircraft']['model'])) $out['_model'] = (string) $f['aircraft']['model'];
            $loc = (array) ($f['location'] ?? []);
            if (isset($loc['lat'], $loc['lon'])) $pos[] = ['src' => 'AeroDataBox', 'lat' => (float) $loc['lat'], 'lon' => (float) $loc['lon'], 'alt' => (int) (($loc['altitude'] ?? $loc['pressureAltitude'] ?? [])['feet'] ?? 0), 'gspeed' => (int) round((float) (($loc['groundSpeed'] ?? [])['kt'] ?? 0)),
                'track' => isset($loc['trueTrack']['deg']) ? (int) $loc['trueTrack']['deg'] : null, 'ground' => false, 'at' => strtotime(str_replace('Z', ' UTC', (string) ($loc['reportedAtUtc'] ?? ''))) ?: $now, 'flight' => $x['flight'], 'type' => ''];
            /* same flight as one seen by FR24: same route and take-off within 6 h of the schedule → merge */
            $m = null; foreach ($legs as $i => $l) { $lt = $l['_t'] ?? null; if (in_array('AeroDataBox', $l['src'], true)) continue;
                if (($l['flight'] !== '' && $l['flight'] === $x['flight'] || ($l['from'] === $x['from'] && $l['to'] === $x['to'])) && (!$lt || !$x['_t'] || abs($lt - $x['_t']) < 6 * 3600)) { $m = $i; break; } }
            if ($m === null) { $legs[] = $x; continue; }
            $l = &$legs[$m]; $l['src'][] = 'AeroDataBox'; $l['status'] = $x['status']; if ($l['flight'] === '' || !fr24_norm_flight($l['flight'])) $l['flight'] = $x['flight'];
            foreach (['from', 'to'] as $k) if (!$l[$k]) $l[$k] = $x[$k];
            foreach (['dep', 'arr'] as $s) foreach ($x[$s] as $k => $v) if ($v && empty($l[$s][$k])) $l[$s][$k] = $v;
            if ($x['_t']) $l['_s'] = $x['_t']; unset($l); } }
        catch (RuntimeException $e) { $out['errors'][] = $e->getMessage(); $out['sources']['AeroDataBox'] = preg_match('/subscribed/', $e->getMessage()) ? 'off' : 'error'; }
    } else $out['sources']['AeroDataBox'] = 'off';
    /* position: the freshest report (ties: FR24, then ADS-B Exchange) */
    usort($pos, fn($a, $b) => $b['at'] <=> $a['at']);
    if ($pos) { $p = $pos[0];
        $out['position'] = array_filter(['lat' => round($p['lat'], 4), 'lon' => round($p['lon'], 4), 'alt_ft' => $p['ground'] ? 0 : $p['alt'], 'speed_kt' => $p['gspeed'], 'track' => $p['track'], 'ground' => $p['ground'], 'callsign' => trim($p['flight']),
            'at' => gmdate('Y-m-d\TH:i:s\Z', $p['at']), 'src' => $p['src'], 'also' => array_values(array_unique(array_map(fn($q) => $q['src'], array_slice($pos, 1)))),
            'dist_km' => $home ? (int) round(adsbx_km($home[0], $home[1], $p['lat'], $p['lon'])) : null], fn($v) => $v !== null && $v !== '');
        $out['position']['ground'] = $p['ground']; $out['position']['alt_ft'] = $p['ground'] ? 0 : $p['alt'];
        if ($now - $p['at'] > 1800) $out['position']['stale'] = true; }
    /* legs: delays, then current / last / next */
    foreach ($legs as &$l) {
        foreach (['dep', 'arr'] as $s) { $sc = $l[$s]['sched']['utc'] ?? null; $ex = $l[$s]['act']['utc'] ?? $l[$s]['est']['utc'] ?? null;
            if ($sc && $ex) { $dl = strtotime($ex) - strtotime($sc); if (abs($dl) >= 300) $l[$s]['delay'] = delay_txt($dl); } }
        $l['_k'] = $l['dep']['act']['utc'] ?? $l['dep']['sched']['utc'] ?? $l['arr']['act']['utc'] ?? '';
        $l['src'] = array_values(array_unique($l['src']));
        $l['dep'] = array_filter($l['dep']); $l['arr'] = array_filter($l['arr']);
    } unset($l);
    usort($legs, fn($a, $b) => strcmp($a['_k'], $b['_k']));
    $airborne = $out['position'] && !$out['position']['ground'] && empty($out['position']['stale']);
    $groundNow = $out['position'] && $out['position']['ground'] && empty($out['position']['stale']);
    $cur = null; $last = null; $next = null;
    foreach ($legs as $i => $l) {
        $landed = !empty($l['arr']['act']) || strtolower($l['status'] ?? '') === 'arrived';
        $gone = !empty($l['dep']['act']) || !empty($l['live']) || in_array(strtolower($l['status'] ?? ''), ADB_STATUS_AIR, true);
        $due = strtotime($l['arr']['est']['utc'] ?? $l['arr']['sched']['utc'] ?? '1970-01-01');
        if (!$landed && $gone && ($airborne || !empty($l['live']))) $cur = $i;
        /* took off, not landed, arrival still ahead, and not seen on the ground: in flight out of radar coverage (ocean) */
        elseif (!$landed && $gone && !$groundNow && $due > $now - 3600) { $cur = $i; $legs[$i]['unseen'] = true; }
        elseif ($landed) $last = $i;
        elseif (!$gone && $next === null && strtotime($l['dep']['est']['utc'] ?? $l['dep']['sched']['utc'] ?? '1970-01-01') > $now - 3 * 3600 && strtolower($l['status'] ?? '') !== 'canceled') $next = $i;
    }
    $clean = fn($i) => $i === null ? null : array_diff_key($legs[$i], ['_t' => 1, '_s' => 1, '_k' => 1]);
    $out['flights'] = ['current' => $clean($cur), 'last' => $clean($last), 'next' => $clean($next)];
    $out['type'] = $out['_model'] ?? ($pos[0]['type'] ?? '') ?: ($out['_type'] ?? ''); unset($out['_model'], $out['_type']);
    /* where is it, in one line */
    $p = $out['position']; $L = $out['flights']['last']; $C = $out['flights']['current'];
    if ($C) $out['where'] = 'Airborne' . ($C['from'] || $C['to'] ? ' ' . trim($C['from'] . ' → ' . $C['to']) : '');
    elseif ($p && $p['ground'] && $home && ($p['dist_km'] ?? 99) <= 5) $out['where'] = 'On the ground at ' . $st;
    elseif ($p && $p['ground']) $out['where'] = 'On the ground' . ($L && $L['to'] ? ' at ' . $L['to'] : '');
    elseif ($p && !$p['ground'] && empty($p['stale'])) $out['where'] = 'Airborne';
    elseif ($L && $L['to']) $out['where'] = 'Last landed at ' . $L['to'];
    else $out['where'] = 'Not seen in the last 72 h';
    /* actual status (banner): in flight FROM → TO, taxiing in XXX, in XXX (the stand comes from the shift, on the screen) */
    $N = $out['flights']['next']; $nearSt = $p && $home && ($p['dist_km'] ?? 99) <= 5;
    if ($C || ($p && !$p['ground'] && empty($p['stale']))) $out['status'] = array_filter(['kind' => 'air', 'from' => $C['from'] ?? '', 'to' => $C['to'] ?? '', 'unseen' => !empty($C['unseen'])]) + ['from' => '', 'to' => ''];
    elseif ($p && $p['ground'] && empty($p['stale'])) $out['status'] = ['kind' => ($p['speed_kt'] ?? 0) >= 5 ? 'taxi' : 'ground', 'airport' => $nearSt ? $st : (($L['to'] ?? '') ?: ($N['from'] ?? ''))];
    elseif ($L && $L['to']) $out['status'] = ['kind' => 'ground', 'airport' => $L['to'], 'assumed' => true];   // not seen live: still where it last landed
    else $out['status'] = ['kind' => 'unknown'];
    if (!empty($out['status']['airport']) && $out['status']['airport'] === $st) $out['status']['atStation'] = true;
    $out['errors'] = array_values(array_unique($out['errors']));
    return $out;
}

function fr24_routes($route, $parts, $method, $who, $role) {
    if ($route !== 'fr24' && $route !== 'adsbx') return;
    $act = $parts[1] ?? ''; $b = $method === 'POST' ? body_json() : [];
    if ($route === 'adsbx') {
        if ($act === 'status' && $method === 'GET') { $k = adsbx_key(); out(['configured' => $k !== '', 'hint' => $k !== '' && $role === 'admin' ? '…' . substr($k, -4) : '']); }
        if ($role !== 'admin') fail(403, 'Réservé aux administrateurs');
        if ($act === 'config' && $method === 'POST') {
            $k = trim((string) ($b['key'] ?? ''));
            if ($k !== '' && !preg_match('/^[A-Za-z0-9_\-]{16,120}$/', $k)) fail(400, 'Clé API invalide');
            kv_set('adsbx_key', $k); log_event('settings', 'adsbx', 'update', $k === '' ? 'ADS-B Exchange disconnected' : 'ADS-B Exchange key saved');
            out(['ok' => true, 'configured' => $k !== '']);
        }
        if ($act === 'test' && $method === 'POST') {
            if (adsbx_key() === '') fail(400, 'ADS-B Exchange is not configured.');
            try { $d = adsbx_http('v2/registration/' . rawurlencode(fr24_norm_reg($b['reg'] ?? '4X-EKA')) . '/'); } catch (RuntimeException $e) { fail(502, $e->getMessage()); }
            out(['ok' => true, 'seen' => count((array) ($d['ac'] ?? []))]);
        }
        fail(404, 'Route inconnue');
    }
    if ($act === 'status' && $method === 'GET') { $k = fr24_key(); out(['configured' => $k !== '' || adsbx_key() !== '', 'fr24' => $k !== '', 'adsbx' => adsbx_key() !== '', 'hint' => $k !== '' && $role === 'admin' ? '…' . substr($k, -4) : '']); }
    if ($act === 'config' && $method === 'POST') {
        if ($role !== 'admin') fail(403, 'Réservé aux administrateurs');
        $k = trim((string) ($b['key'] ?? ''));
        if ($k !== '' && !preg_match('/^[A-Za-z0-9|._\-]{8,300}$/', $k)) fail(400, 'Clé API invalide');
        kv_set('fr24_key', $k); log_event('settings', 'fr24', 'update', $k === '' ? 'Flightradar24 déconnecté' : 'Clé Flightradar24 enregistrée');
        out(['ok' => true, 'configured' => $k !== '']);
    }
    if ($act === 'aircraft' && $method === 'POST') {
        if (!in_array($role, ['admin', 'bureau'], true)) fail(403, 'Réservé au bureau');
        $reg = fr24_norm_reg($b['reg'] ?? ''); if (!preg_match('/^[A-Z0-9]{1,3}-?[A-Z0-9]{1,6}$/', $reg)) fail(400, 'Immatriculation invalide');
        out(aircraft_lookup($reg));
    }
    if ($act === 'aircraft-msn' && $method === 'POST') {
        if (!in_array($role, ['admin', 'bureau'], true)) fail(403, 'Réservé au bureau');
        $hex = strtoupper(trim((string) ($b['modeS'] ?? ''))); if (!preg_match('/^[0-9A-F]{6}$/', $hex)) fail(400, 'Mode S invalide');
        out(opensky_lookup($hex));
    }
    if (($route === 'fr24') && $act === 'track' && $method === 'POST' && fr24_key() === '' && adsbx_key() !== '') {   // ADSBx seul : position en direct
        $regs = array_values(array_unique(array_filter(array_map('fr24_norm_reg', array_slice((array) ($b['regs'] ?? []), 0, 60)))));
        if (!$regs) fail(400, 'Aucune immatriculation');
        $c = get_doc('settings', 'company'); $set = $c ? (json_decode($c['data'], true) ?: []) : [];
        $items = array_fill_keys($regs, []); foreach (adsbx_live($regs, (string) ($b['station'] ?? $set['stationCode'] ?? '')) as $r => $x) $items[$r]['live'] = $x;
        out(['items' => $items, 'errors' => $GLOBALS['ADSBX_ERRORS'] ?? [], 'at' => gmdate('c')]);
    }
    if ($route === 'fr24' && $act === 'schedules' && $method === 'POST') {   // screens: schedules of up to 12 flights {flight, date}
        if (adsbx_key() === '') out(['items' => [], 'errors' => [], 'off' => true]);
        $items = []; $errs = [];
        foreach (array_slice((array) ($b['items'] ?? []), 0, 12) as $q) { $q = (array) $q; $no = fr24_norm_flight($q['flight'] ?? ''); $dt = (string) ($q['date'] ?? '');
            if ($no === '' || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $dt) || abs(strtotime($dt) - time()) > 3 * 86400) continue;
            try { $items["$no|$dt"] = adb_flight($no, $dt, isset($q['ref']) ? (int) $q['ref'] : null); } catch (RuntimeException $e) { $errs[] = $e->getMessage(); if (preg_match('/subscribed|quota|limit/', $e->getMessage())) break; } }
        out(['items' => $items, 'errors' => array_values(array_unique($errs)), 'at' => gmdate('c')]);
    }
    if ($route === 'fr24' && $act === 'schedule-test' && $method === 'POST') {
        if ($role !== 'admin') fail(403, 'Réservé aux administrateurs');
        if (adsbx_key() === '') fail(400, 'Save a RapidAPI key first (ADS-B Exchange card).');
        try { $r = adb_flight(fr24_norm_flight($b['flight'] ?? 'LH2283') ?: 'LH2283', gmdate('Y-m-d')); } catch (RuntimeException $e) { fail(502, $e->getMessage()); }
        out(['ok' => true, 'found' => (bool) $r, 'sample' => $r]);
    }
    if ($route === 'fr24' && $act === 'check' && $method === 'POST') {   // dashboard "Flight Check": one aircraft (by registration or flight number), all sources merged
        $c = get_doc('settings', 'company'); $set = $c ? (json_decode($c['data'], true) ?: []) : []; $st = (string) ($b['station'] ?? $set['stationCode'] ?? 'TLV');
        $q = fr24_norm_reg($b['reg'] ?? $b['q'] ?? '');
        $fl = fc_flight_reg($q, $st);
        if ($fl && $fl['reg'] !== '') out(flight_check($fl['reg'], $st, $fl['_raw'] ?? []) + ['searched' => array_diff_key($fl, ['_raw' => 1])]);
        if ($fl) fail(404, "No aircraft found for flight $q (not seen in the last 48 h, not in today's schedule). For a registration, type it with its dash (9H-CAZ).");
        if (!preg_match('/^[A-Z0-9]{1,3}-?[A-Z0-9]{1,6}$/', $q)) fail(400, 'Invalid registration or flight number');
        $hit = fc_resolve_reg($q);
        if (!$hit) fail(404, "Unknown aircraft $q: type the full registration (e.g. 9H-$q) or a flight number.");
        if (count($hit) > 1) out(['choose' => array_slice($hit, 0, 8)]);
        out(flight_check($hit[0], $st));
    }
    if ($route === 'fr24' && $act === 'flights' && $method === 'POST') {
        if (fr24_key() === '' && adsbx_key() === '') fail(400, 'Flight tracking is not configured: add a Flightradar24 or ADS-B Exchange key in Settings.');
        $items = fr24_flights_track((array) ($b['flights'] ?? []));
        if (!$items) fail(400, 'No flight number');
        out(['items' => $items, 'errors' => $GLOBALS['FR24_ERRORS'] ?? [], 'at' => gmdate('c')]);
    }
    if (fr24_key() === '') fail(400, "Flightradar24 n'est pas configuré : saisissez les heures à la main, ou ajoutez une clé API FR24 dans Paramètres.");
    try {
        if ($act === 'test' && $method === 'POST') { if ($role !== 'admin') fail(403, 'Réservé aux administrateurs'); fr24_http('live/flight-positions/full', ['registrations' => 'TEST-REG']); out(['ok' => true]); }
        if ($act === 'diag' && $method === 'POST') {
            if ($role !== 'admin') fail(403, 'Réservé aux administrateurs');
            $reg = fr24_norm_reg($b['reg'] ?? ''); if ($reg === '') fail(400, 'Immatriculation manquante');
            $from = gmdate('Y-m-d\TH:i:s\Z', time() - 72 * 3600); $to = gmdate('Y-m-d\TH:i:s\Z'); $res = [];
            foreach ([['live/flight-positions/full', ['registrations' => $reg]], ['flight-summary/full', ['registrations' => $reg, 'flight_datetime_from' => $from, 'flight_datetime_to' => $to]]] as [$path, $q]) {
                try { $d = fr24_http($path, $q); $rows = (array) ($d['data'] ?? []);
                    $res[] = ['endpoint' => $path, 'params' => $q, 'ok' => true, 'count' => count($rows), 'keys' => $rows ? array_keys((array) $rows[0]) : array_keys($d),
                        'sample' => array_map(fn($r) => array_intersect_key((array) $r, array_flip(['reg', 'flight', 'callsign', 'orig_iata', 'orig_icao', 'dest_iata', 'dest_icao', 'dest_iata_actual', 'eta', 'datetime_takeoff', 'datetime_landed', 'first_seen', 'timestamp', 'alt'])), array_slice($rows, -3))]; }
                catch (RuntimeException $e) { $res[] = ['endpoint' => $path, 'params' => $q, 'ok' => false, 'error' => $e->getMessage()]; }
            }
            out(['reg' => $reg, 'results' => $res, 'at' => gmdate('c')]);
        }
        if ($act === 'track' && $method === 'POST') {
            $regs = array_slice(array_map('strval', (array) ($b['regs'] ?? [])), 0, 60);
            if (!$regs) fail(400, 'Aucune immatriculation');
            $c = get_doc('settings', 'company'); $set = $c ? (json_decode($c['data'], true) ?: []) : [];
            $items = fr24_provider_track($regs, (string) ($b['station'] ?? $set['stationCode'] ?? ''));
            $errs = $GLOBALS['FR24_ERRORS'] ?? [];
            if (adsbx_key() !== '') {   // ADSBx : position en direct quand FR24 ne voit pas l'avion en vol (ou au sol)
                $miss = array_keys(array_filter($items, fn($x) => empty($x['live'])));
                foreach (adsbx_live($miss, (string) ($b['station'] ?? $set['stationCode'] ?? '')) as $r => $x) $items[$r]['live'] = $x;
                $errs = array_merge($errs, $GLOBALS['ADSBX_ERRORS'] ?? []);
            }
            // FR24 a répondu avec d'autres avions que ceux demandés, et aucun des nôtres : c'est le comportement d'une clé de test (sandbox)
            if (!empty($GLOBALS['FR24_FOREIGN']) && !array_filter($items)) $errs[] = 'Flightradar24 renvoie des données de démonstration : la clé enregistrée est une clé de test (sandbox). Créez une clé de production sur fr24api.flightradar24.com et remplacez-la dans Paramètres.';
            if ($errs && count($errs) >= 2 * (int) ceil(count($regs) / 15)) fail(502, $errs[0]);   // tout a échoué : on le dit
            out(['items' => $items, 'errors' => $errs, 'at' => gmdate('c')]);
        }
    } catch (RuntimeException $e) { fail(502, $e->getMessage()); }
    fail(404, 'Route inconnue');
}
