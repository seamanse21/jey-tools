<?php
/**
 * Daily To-Do List — 저장소
 *
 * 같은 폴더에 두는 파일
 *   token.txt   접속 암호 (첫 줄). 직접 만들어야 한다. 없으면 동작하지 않는다.
 *   data.json   자동으로 만들어진다. 이게 실제 데이터다 — 백업은 이 파일만 챙기면 된다.
 *
 * GET   → {rev, updatedAt, data}
 * POST  → {baseRev, data}  저장. baseRev 가 서버와 다르면 409 와 함께 현재 내용을 돌려준다.
 */
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

$dir       = __DIR__;
$tokenFile = $dir . '/token.txt';
$dataFile  = $dir . '/data.json';

function out(int $code, array $obj): void {
    http_response_code($code);
    echo json_encode($obj, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

if (!is_file($tokenFile)) {
    out(500, ['error' => 'setup', 'message' => 'token.txt 가 없습니다. 같은 폴더에 만들어 주세요.']);
}
// 윈도우 메모장이 UTF-8 로 저장하면 파일 앞에 보이지 않는 BOM 을 붙인다.
// 그대로 두면 암호가 영영 안 맞으므로 떼어 낸다. 줄바꿈·공백도 같이 정리한다.
$token = (string)file_get_contents($tokenFile);
if (substr($token, 0, 3) === "\xEF\xBB\xBF") { $token = substr($token, 3); }
$token = trim($token);
if ($token === '') {
    out(500, ['error' => 'setup', 'message' => 'token.txt 가 비어 있습니다.']);
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'OPTIONS') { exit; }

// 헤더에는 ASCII 만 담기므로 앱이 퍼센트 인코딩해서 보낸다. 한글 암호도 쓸 수 있다.
$given = rawurldecode((string)($_SERVER['HTTP_X_TODO_TOKEN'] ?? ''));
if (!hash_equals($token, $given)) {
    out(401, ['error' => 'auth', 'message' => '접속 암호가 맞지 않습니다.']);
}

if ($method === 'GET') {
    if (!is_file($dataFile)) { out(200, ['rev' => 0, 'updatedAt' => 0, 'data' => null]); }
    // 객체로 디코드한다. 연관배열로 받으면 빈 객체 {} 가 [] 로 바뀌어 되돌아가고,
    // 그러면 앱에서 항목을 담을 수 없게 된다.
    $cur = json_decode((string)file_get_contents($dataFile));
    if (!is_object($cur)) { out(200, ['rev' => 0, 'updatedAt' => 0, 'data' => null]); }
    out(200, [
        'rev'       => (int)($cur->rev ?? 0),
        'updatedAt' => (int)($cur->updatedAt ?? 0),
        'data'      => $cur->data ?? null,
    ]);
}

if ($method === 'POST') {
    $raw = (string)file_get_contents('php://input');
    if (strlen($raw) > 4 * 1024 * 1024) {
        out(413, ['error' => 'too_large', 'message' => '보낸 내용이 너무 큽니다.']);
    }
    $in = json_decode($raw);                       // 객체 그대로 (위 GET 주석과 같은 이유)
    if (!is_object($in) || !property_exists($in, 'data')) {
        out(400, ['error' => 'bad_body', 'message' => 'data 가 없습니다.']);
    }
    $base = (int)($in->baseRev ?? 0);

    $fp = fopen($dataFile, 'c+');
    if ($fp === false) {
        out(500, ['error' => 'open_failed', 'message' => 'data.json 을 열 수 없습니다. 폴더 권한을 확인해 주세요.']);
    }
    if (!flock($fp, LOCK_EX)) {
        fclose($fp);
        out(500, ['error' => 'lock_failed', 'message' => '파일을 잠그지 못했습니다.']);
    }

    $cur    = json_decode((string)stream_get_contents($fp));
    $curRev = is_object($cur) ? (int)($cur->rev ?? 0) : 0;

    if ($base !== $curRev) {
        flock($fp, LOCK_UN);
        fclose($fp);
        out(409, [
            'error'     => 'conflict',
            'rev'       => $curRev,
            'updatedAt' => is_object($cur) ? (int)($cur->updatedAt ?? 0) : 0,
            'data'      => is_object($cur) ? ($cur->data ?? null) : null,
        ]);
    }

    $next = [
        'rev'       => $curRev + 1,
        'updatedAt' => (int)round(microtime(true) * 1000),
        'data'      => $in->data,
    ];
    $enc = json_encode($next, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($enc === false) {
        flock($fp, LOCK_UN);
        fclose($fp);
        out(400, ['error' => 'encode_failed', 'message' => '저장할 수 없는 내용입니다.']);
    }
    ftruncate($fp, 0);
    rewind($fp);
    fwrite($fp, $enc);
    fflush($fp);
    flock($fp, LOCK_UN);
    fclose($fp);

    out(200, ['rev' => $next['rev'], 'updatedAt' => $next['updatedAt']]);
}

out(405, ['error' => 'method', 'message' => '지원하지 않는 요청입니다.']);
