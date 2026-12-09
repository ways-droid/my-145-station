<?php
// Fake ADS-B Exchange (RapidAPI v2) for the tests: key "adsbx-good"; OO-NOP on the ground at TLV, 4X-EKA airborne 100 km out.
header('Content-Type: application/json');
if (($_SERVER['HTTP_X_RAPIDAPI_KEY'] ?? '') !== 'adsbx-good') { http_response_code(403); echo json_encode(['message' => 'You are not subscribed to this API.']); exit; }
if (($_SERVER['HTTP_X_RAPIDAPI_HOST'] ?? '') !== 'adsbexchange-com1.p.rapidapi.com') { http_response_code(400); echo json_encode(['message' => 'host']); exit; }
$p = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$reg = preg_match('#/v2/registration/([^/]+)/?$#', $p, $m) ? strtoupper(urldecode($m[1])) : '';
$now = (int) round(microtime(true) * 1000); $ac = [];
if ($reg === 'OO-NOP') $ac[] = ['hex' => '44a001', 'r' => 'OO-NOP', 't' => 'B763', 'flight' => 'MT201  ', 'alt_baro' => 'ground', 'gs' => 3.2, 'lat' => 32.012, 'lon' => 34.885, 'seen_pos' => 2.1, 'seen' => 1.0];
if ($reg === '4X-EKA') $ac[] = ['hex' => '738b01', 'r' => '4X-EKA', 't' => 'B77W', 'flight' => 'ELY028 ', 'alt_baro' => 18000, 'gs' => 380.4, 'lat' => 32.5, 'lon' => 33.95, 'seen_pos' => 1.0];
if ($reg === '9H-CAZ') $ac[] = ['hex' => '4d2001', 'r' => '9H-CAZ', 't' => 'B748', 'flight' => 'ICL770 ', 'alt_baro' => 36975, 'gs' => 479.0, 'lat' => 34.3, 'lon' => 27.8, 'seen_pos' => 3600.0];
echo json_encode(['ac' => $ac, 'msg' => 'No error', 'now' => $now, 'total' => count($ac)]);
