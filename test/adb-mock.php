<?php
// Fake AeroDataBox (RapidAPI) for the tests: LH2001 on any date (the screens only ask within 3 days of today), scheduled 07:00 LT, estimated 07:47 LT, gate A41.
header('Content-Type: application/json');
if (($_SERVER['HTTP_X_RAPIDAPI_KEY'] ?? '') !== 'adsbx-good') { http_response_code(403); echo json_encode(['message' => 'You are not subscribed to this API.']); exit; }
$p = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: strtok($_SERVER['REQUEST_URI'], '?');   // parse_url fails on "T09:09" in a path
if (preg_match('#/flights/number/LH2001/(\d{4}-\d{2}-\d{2})$#', $p, $m)) { echo str_replace('2026-12-08', $m[1], json_encode([['number' => 'LH 2001', 'status' => 'Delayed', 'aircraft' => ['reg' => 'D-AIBA', 'model' => 'Airbus A319'],
    'departure' => ['airport' => ['iata' => 'LGG'], 'scheduledTime' => ['utc' => '2026-12-08 06:00Z', 'local' => '2026-12-08 07:00+01:00'], 'revisedTime' => ['utc' => '2026-12-08 06:47Z', 'local' => '2026-12-08 07:47+01:00'], 'terminal' => '1', 'gate' => 'A41'],
    'arrival' => ['airport' => ['iata' => 'MUC'], 'scheduledTime' => ['utc' => '2026-12-08 07:00Z', 'local' => '2026-12-08 08:00+01:00'], 'terminal' => '2']]])); exit; }
if (preg_match('#/flights/reg/9H-CAZ/#', $p)) { $t = fn($h) => ['utc' => gmdate('Y-m-d H:i\Z', time() + $h * 3600), 'local' => gmdate('Y-m-d H:i+00:00', time() + $h * 3600)];   // 9H-CAZ: 5C770 LGG-TLV in the air (late), next 5C773 TLV-HAJ, gate at TLV
    echo json_encode([['number' => '5C 770', 'status' => 'EnRoute', 'aircraft' => ['reg' => '9H-CAZ', 'model' => 'Boeing 747-8F'], 'location' => ['lat' => 34.4, 'lon' => 27.9, 'altitude' => ['feet' => 37000], 'groundSpeed' => ['kt' => 478], 'reportedAtUtc' => gmdate('Y-m-d H:i\Z', time() - 300)],
        'departure' => ['airport' => ['iata' => 'LGG'], 'scheduledTime' => $t(-3.5), 'runwayTime' => $t(-3)], 'arrival' => ['airport' => ['iata' => 'TLV'], 'scheduledTime' => $t(0.5), 'revisedTime' => $t(1), 'terminal' => '3']],
        ['number' => '5C 773', 'status' => 'Expected', 'aircraft' => ['reg' => '9H-CAZ'], 'departure' => ['airport' => ['iata' => 'TLV'], 'scheduledTime' => $t(4), 'gate' => 'C7'], 'arrival' => ['airport' => ['iata' => 'HAJ'], 'scheduledTime' => $t(8)]]]); exit; }
if (preg_match('#/flights/number/5C983/#', $p)) { $t = fn($h) => ['utc' => gmdate('Y-m-d H:i\Z', time() + $h * 3600), 'local' => gmdate('Y-m-d H:i+00:00', time() + $h * 3600)];   // 4X-IAB over the Atlantic: no live position anywhere
    echo json_encode([['number' => '5C 983', 'status' => 'EnRoute', 'aircraft' => ['reg' => '4X-IAB', 'model' => 'Boeing 747-400'], 'departure' => ['airport' => ['iata' => 'TLV'], 'scheduledTime' => $t(-9), 'runwayTime' => $t(-8.6)], 'arrival' => ['airport' => ['iata' => 'JFK'], 'scheduledTime' => $t(3), 'revisedTime' => $t(3.1)]]]); exit; }
if (preg_match('#/flights/reg/4X-IAB#', $p)) { $t = fn($h) => ['utc' => gmdate('Y-m-d H:i\Z', time() + $h * 3600), 'local' => gmdate('Y-m-d H:i+00:00', time() + $h * 3600)];   // by registration: only the previous flight
    echo json_encode([['number' => '5C 900', 'status' => 'Arrived', 'aircraft' => ['reg' => '4X-IAB'], 'departure' => ['airport' => ['iata' => 'ZRH'], 'scheduledTime' => $t(-30)], 'arrival' => ['airport' => ['iata' => 'TLV'], 'scheduledTime' => $t(-26), 'actualTime' => $t(-26)]]]); exit; }
http_response_code(204);
