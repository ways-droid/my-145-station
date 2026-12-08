<?php
// Fake AeroDataBox (RapidAPI) for the tests: LH2001 on 2026-12-08, scheduled 07:00 LT, estimated 07:47 LT, gate A41.
header('Content-Type: application/json');
if (($_SERVER['HTTP_X_RAPIDAPI_KEY'] ?? '') !== 'adsbx-good') { http_response_code(403); echo json_encode(['message' => 'You are not subscribed to this API.']); exit; }
$p = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if (preg_match('#/flights/number/LH2001/2026-12-08$#', $p)) { echo json_encode([['number' => 'LH 2001', 'status' => 'Delayed', 'aircraft' => ['reg' => 'D-AIBA', 'model' => 'Airbus A319'],
    'departure' => ['airport' => ['iata' => 'LGG'], 'scheduledTime' => ['utc' => '2026-12-08 06:00Z', 'local' => '2026-12-08 07:00+01:00'], 'revisedTime' => ['utc' => '2026-12-08 06:47Z', 'local' => '2026-12-08 07:47+01:00'], 'terminal' => '1', 'gate' => 'A41'],
    'arrival' => ['airport' => ['iata' => 'MUC'], 'scheduledTime' => ['utc' => '2026-12-08 07:00Z', 'local' => '2026-12-08 08:00+01:00'], 'terminal' => '2']]]); exit; }
http_response_code(204);
