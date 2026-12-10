<?php // Faux OpenAI (transcription + synthèse vocale) pour les tests
$log = getenv('OAI_MOCK_LOG') ?: sys_get_temp_dir() . '/oai-mock.log';
$u = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
header('Content-Type: application/json');
if (($_SERVER['HTTP_AUTHORIZATION'] ?? '') !== 'Bearer sk-test') { http_response_code(401); echo json_encode(['error' => ['message' => 'Incorrect API key']]); exit; }
if ($u === '/v1/audio/transcriptions') {
    file_put_contents($log, json_encode(['stt' => $_POST['model'] ?? '', 'name' => $_FILES['file']['name'] ?? '', 'type' => $_FILES['file']['type'] ?? '', 'size' => $_FILES['file']['size'] ?? 0]) . "\n", FILE_APPEND);
    echo json_encode(['text' => 'Combien de véhicules avons-nous ?']); exit;
}
if ($u === '/v1/audio/speech') {
    $b = json_decode(file_get_contents('php://input'), true);
    file_put_contents($log, json_encode(['tts' => $b], JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND);
    header('Content-Type: audio/ogg'); echo 'OggS fake reply'; exit;
}
http_response_code(404); echo json_encode(['error' => ['message' => "Unknown path $u"]]);
