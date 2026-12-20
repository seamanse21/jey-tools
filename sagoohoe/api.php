<?php
/* 사구회 — 나스 저장용 API + 로그인
 *  GET  api.php?ping=1              → 상태 확인 (저장 가능 여부, 로그인 필요 여부)
 *  POST api.php?login=1             → 로그인 {id, pw}
 *  POST api.php?logout=1            → 로그아웃
 *  GET  api.php?store=dues          → data/dues.json 읽기
 *  POST api.php?store=dues          → data/dues.json 쓰기
 *  POST api.php?upload=photos       → photos/ 에 파일 올리기 (multipart, 필드명 file)
 *  GET  api.php?file=photos/a.jpg   → 올린 파일 내려주기 (로그인한 사람만)
 *
 * 사진·영수증·기록 파일은 폴더째 직접 접근을 막아두고(각 폴더의 .htaccess),
 * 반드시 이 파일을 거쳐서만 나간다. 로그인 창을 사이트 안에 두는 이유는
 * 카카오톡 같은 앱 내장 브라우저가 서버 기본 인증 창을 띄우지 못하기 때문이다.
 *
 * 나스마다 PHP 버전이 달라서 옛 버전(5.4+)에서도 돌아가게 썼다.
 */

@ini_set('display_errors', '0');

function sg_shutdown() {
    $e = error_get_last();
    if ($e && in_array($e['type'], array(E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR), true)) {
        if (!headers_sent()) {
            header('Content-Type: application/json; charset=utf-8');
            http_response_code(500);
        }
        echo json_encode(array(
            'ok' => false,
            'error' => 'PHP 오류: ' . $e['message'],
            'file' => basename($e['file']) . ':' . $e['line'],
            'php' => phpversion()
        ));
    }
}
register_shutdown_function('sg_shutdown');

define('SG_API', 1);                                              // orig.php 가 직접 열리지 않게
$base    = dirname(__FILE__);
$dataDir = $base . '/data';
$method  = isset($_SERVER['REQUEST_METHOD']) ? $_SERVER['REQUEST_METHOD'] : 'GET';

$STORES   = array('settings', 'members', 'rules', 'history', 'dues', 'expenses');
$KINDS    = array('photos', 'receipts');
$EXT_OK   = array('jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'pdf',
                  'mp4', 'mov', 'm4v', 'webm', '3gp');          // 영상도 받는다
$MAX_FILE = 500 * 1024 * 1024;                                   // 실제 상한은 PHP 설정이 결정한다
$MAX_BODY = 20 * 1024 * 1024;
$MIME = array(
    'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png',
    'webp' => 'image/webp', 'gif' => 'image/gif', 'heic' => 'image/heic',
    'heif' => 'image/heif', 'pdf' => 'application/pdf',
    'mp4' => 'video/mp4', 'mov' => 'video/quicktime', 'm4v' => 'video/x-m4v',
    'webm' => 'video/webm', '3gp' => 'video/3gpp'
);

/* PHP 설정의 '8M' 같은 표기를 바이트로 */
function sg_bytes($v) {
    $v = trim((string)$v);
    if ($v === '') return 0;
    $unit = strtolower(substr($v, -1));
    $n = (float)$v;
    if ($unit === 'g') $n *= 1024 * 1024 * 1024;
    elseif ($unit === 'm') $n *= 1024 * 1024;
    elseif ($unit === 'k') $n *= 1024;
    return (int)$n;
}
/* 실제로 받을 수 있는 한 파일 크기 */
function sg_upload_limit() {
    $a = sg_bytes(ini_get('upload_max_filesize'));
    $b = sg_bytes(ini_get('post_max_size'));
    $lim = $a;
    if ($b > 0 && ($lim === 0 || $b < $lim)) $lim = $b;
    return $lim;
}

/* ── 로그인 상태 유지 (60일) ── */
$cookiePath = preg_replace('#[^/]*$#', '', strtok(isset($_SERVER['REQUEST_URI']) ? $_SERVER['REQUEST_URI'] : '/', '?'));
if ($cookiePath === '') $cookiePath = '/';
@session_name('SGSESS');
@session_set_cookie_params(60 * 60 * 24 * 60, $cookiePath, '', false, true);
@session_start();

function jflags() {
    $f = 0;
    if (defined('JSON_UNESCAPED_UNICODE')) $f = $f | JSON_UNESCAPED_UNICODE;
    if (defined('JSON_UNESCAPED_SLASHES')) $f = $f | JSON_UNESCAPED_SLASHES;
    return $f;
}
function out($a, $code = 200) {
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        http_response_code($code);
    }
    echo json_encode($a, jflags());
    exit;
}
function fail($msg, $code = 400) { out(array('ok' => false, 'error' => $msg), $code); }
function enc($data) {
    $f = jflags();
    if (defined('JSON_PRETTY_PRINT')) $f = $f | JSON_PRETTY_PRINT;
    return json_encode($data, $f);
}
function rand_hex($n) {
    if (function_exists('random_bytes')) return bin2hex(random_bytes($n));
    if (function_exists('openssl_random_pseudo_bytes')) return bin2hex(openssl_random_pseudo_bytes($n));
    $s = '';
    for ($i = 0; $i < $n * 2; $i++) $s .= dechex(mt_rand(0, 15));
    return $s;
}

/* Imagick 이 있으면 일단 바꿔 본다 */
function sg_heic_can() { return class_exists('Imagick'); }

/* 진짜로 바꿀 수 있는지 작은 샘플로 한 번 열어 본다.
   Imagick 이 HEIC 를 '지원한다'고 해도 HEVC 디코더가 없으면 실패한다. 결과는 파일에 적어 둔다. */
function sg_heic_probe($base, $dataDir) {
    $cache = $dataDir . '/_heic.txt';
    if (is_file($cache)) return trim((string)@file_get_contents($cache)) === '1';
    $ok = false;
    if (class_exists('Imagick')) {
        $b64 = @file_get_contents($base . '/seed/heic-probe.b64');
        if ($b64) {
            try {
                $im = new Imagick();
                $im->readImageBlob(base64_decode(trim($b64)));
                $ok = $im->getImageWidth() > 0;
                $im->clear();
            } catch (Exception $e) { $ok = false; }
        }
    }
    if (is_dir($dataDir) && is_writable($dataDir)) @file_put_contents($cache, $ok ? '1' : '0');
    return $ok;
}
/* 바꾸면 새 파일 경로, 못 바꾸면 빈 문자열 */
function sg_heic_to_jpg($path, $max) {
    try {
        $im = new Imagick();
        $im->readImage($path);
        if (method_exists($im, 'autoOrient')) @$im->autoOrient();
        $w = $im->getImageWidth(); $h = $im->getImageHeight();
        $big = $w > $h ? $w : $h;
        if ($max && $big > $max) {
            $r = $max / $big;
            $im->resizeImage((int)round($w * $r), (int)round($h * $r), Imagick::FILTER_LANCZOS, 1);
        }
        $im->setImageFormat('jpeg');
        $im->setImageCompressionQuality(85);
        $im->stripImage();
        $new = preg_replace('/\.(heic|heif)$/i', '.jpg', $path);
        if ($new === $path) $new = $path . '.jpg';
        $ok = $im->writeImage($new);
        $im->clear();
        if (method_exists($im, 'destroy')) $im->destroy();
        if ($ok && is_file($new)) { @unlink($path); return $new; }
    } catch (Exception $e) { }
    return '';
}

/* 목록에 쓸 작은 미리보기를 만든다. 성공하면 만든 파일 경로, 못 만들면 빈 문자열 */
function sg_make_thumb($path, $max) {
    if (!class_exists('Imagick')) return '';
    try {
        $im = new Imagick();
        $im->readImage($path);
        if (method_exists($im, 'autoOrient')) @$im->autoOrient();
        $w = $im->getImageWidth(); $h = $im->getImageHeight();
        if (!$w || !$h) { $im->clear(); return ''; }
        $big = $w > $h ? $w : $h;
        if ($big > $max) {
            $r = $max / $big;
            $im->resizeImage((int)round($w * $r), (int)round($h * $r), Imagick::FILTER_LANCZOS, 1);
        }
        $im->setImageFormat('jpeg');
        $im->setImageCompressionQuality(80);
        $im->stripImage();
        $new = preg_replace('/\.[^.]+$/', '', $path) . '_t.jpg';
        $ok = $im->writeImage($new);
        $im->clear();
        if (method_exists($im, 'destroy')) $im->destroy();
        if ($ok && is_file($new)) { @chmod($new, 0664); return $new; }
    } catch (Exception $e) { }
    return '';
}

/* 닮은 사진을 찾기 위한 지문(dHash 64비트, 16자리 hex)과 가로·세로.
   방향(EXIF)을 바로잡은 뒤 9x8 흑백으로 줄여 옆 칸과 밝기를 비교한다.
   Imagick 이 없거나 못 열면 null. */
function sg_dhash($path) {
    if (!class_exists('Imagick')) return null;
    try {
        $im = new Imagick();
        @$im->setOption('jpeg:size', '320x320');
        $im->readImage($path);
        $orient = method_exists($im, 'getImageOrientation') ? (int)$im->getImageOrientation() : 0;
        if (method_exists($im, 'autoOrient')) @$im->autoOrient();
        $w = $im->getImageWidth(); $h = $im->getImageHeight();
        if (!$w || !$h) { $im->clear(); return null; }
        /* jpeg:size 힌트로 줄여 읽었을 수 있으니, 진짜 크기는 파일 머리말에서 잰다.
           EXIF 방향이 5~8 이면 가로·세로가 바뀐다. */
        $info = @getimagesize($path);
        if ($info && $info[0] && $info[1]) {
            $w = (int)$info[0]; $h = (int)$info[1];
            if ($orient >= 5 && $orient <= 8) { $t = $w; $w = $h; $h = $t; }
        }
        $im->resizeImage(9, 8, Imagick::FILTER_BOX, 1);
        $im->transformImageColorspace(Imagick::COLORSPACE_GRAY);
        $px = $im->exportImagePixels(0, 0, 9, 8, 'I', Imagick::PIXEL_CHAR);
        $im->clear();
        if (!is_array($px) || count($px) < 72) return null;
        $bits = '';
        for ($y = 0; $y < 8; $y++)
            for ($x = 0; $x < 8; $x++)
                $bits .= ($px[$y * 9 + $x] > $px[$y * 9 + $x + 1]) ? '1' : '0';
        $hex = '';
        for ($i = 0; $i < 64; $i += 4) $hex .= dechex(bindec(substr($bits, $i, 4)));
        return array('hash' => $hex, 'w' => (int)$w, 'h' => (int)$h);
    } catch (Exception $e) { }
    return null;
}

/* photos/ 아래의 실제 파일만 허용한다. 통과하면 절대경로, 아니면 '' */
function sg_photo_path($base, $rel) {
    if (strpos($rel, "\0") !== false || strpos($rel, '..') !== false) return '';
    $parts = explode('/', $rel);
    if (count($parts) < 2 || $parts[0] !== 'photos') return '';
    $full = realpath($base . '/' . $rel);
    $root = realpath($base . '/photos');
    if ($full === false || $root === false || strpos($full, $root . DIRECTORY_SEPARATOR) !== 0 || !is_file($full)) return '';
    return $full;
}

/* 지금 모임 기록이 이 사진을 아직 가리키는가 */
function sg_photo_in_use($dataDir, $rel) {
    $f = $dataDir . '/history.json';
    if (!is_file($f)) return false;
    $j = json_decode((string)file_get_contents($f), true);
    if (!is_array($j) || !isset($j['meetings']) || !is_array($j['meetings'])) return true;  // 못 읽으면 안전하게 "쓰는 중"
    foreach ($j['meetings'] as $m) {
        if (!isset($m['photos']) || !is_array($m['photos'])) continue;
        foreach ($m['photos'] as $ph) {
            if (isset($ph['url']) && $ph['url'] === $rel) return true;
            if (isset($ph['thumb']) && $ph['thumb'] === $rel) return true;
        }
    }
    return false;
}

/* ── 직접 접근 차단막을 폴더마다 깔아 둔다 (없으면 만든다) ── */
function sg_guard($base) {
    $folders = array('data', 'photos', 'receipts', 'seed');
    foreach ($folders as $f) {
        $d = $base . '/' . $f;
        if (!is_dir($d)) continue;
        $g = $d . '/.htaccess';
        if (!is_file($g)) @file_put_contents($g, "Require all denied\n");
    }
}

/* ── 비밀번호 설정 읽기 ── */
/* data/auth.php 는 이런 모양이다
 *   $SG_AUTH = array(
 *     'admin'  => array('id' => '...', 'hash' => '...'),   // 운영진(나)
 *     'member' => array('id' => '...', 'hash' => '...')    // 회원 9명 공용
 *   );
 * 예전 방식(맨 위에 id/hash 하나)도 읽어서 관리자 계정으로 본다. */
function sg_conf($dataDir) {
    $f = $dataDir . '/auth.php';
    if (!is_file($f)) return null;
    $SG_AUTH = null;
    include $f;
    if (!is_array($SG_AUTH)) return null;
    if (isset($SG_AUTH['id']) && isset($SG_AUTH['hash']))
        return array('admin' => array('id' => $SG_AUTH['id'], 'hash' => $SG_AUTH['hash']));
    $out = array();
    foreach (array('admin', 'member') as $r) {
        if (isset($SG_AUTH[$r]['id']) && isset($SG_AUTH[$r]['hash'])) $out[$r] = $SG_AUTH[$r];
    }
    return count($out) ? $out : null;
}
function sg_ok($conf) {
    if ($conf === null) return true;                       // 아직 잠그지 않았으면 통과
    return !empty($_SESSION['sg_ok']);
}
/* 'admin' = 다 고칠 수 있음 · 'member' = 사진 올리기와 정산 신청만 */
function sg_role($conf) {
    if ($conf === null) return 'admin';
    if (empty($_SESSION['sg_ok'])) return '';
    return isset($_SESSION['sg_role']) ? $_SESSION['sg_role'] : 'member';
}
function sg_need($conf) {
    if (!sg_ok($conf)) out(array('ok' => false, 'error' => '로그인이 필요합니다.', 'auth' => 'required'), 401);
}
function sg_need_admin($conf, $what) {
    if (sg_role($conf) !== 'admin')
        out(array('ok' => false, 'error' => $what . '은(는) 운영진만 할 수 있습니다.', 'role' => 'member'), 403);
}

/* 회원이 보낸 히스토리는 사진만 바뀐 것이어야 한다 */
function sg_history_ok($old, $new) {
    $strip = function ($m) {
        unset($m['photos']);
        return $m;
    };
    $oldM = array(); $newM = array();
    foreach ((isset($old['meetings']) && is_array($old['meetings'])) ? $old['meetings'] : array() as $m)
        if (isset($m['id'])) $oldM[$m['id']] = $strip($m);
    foreach ((isset($new['meetings']) && is_array($new['meetings'])) ? $new['meetings'] : array() as $m) {
        if (!isset($m['id'])) return false;
        $newM[$m['id']] = $strip($m);
    }
    if (count($oldM) !== count($newM)) return false;        // 모임 추가·삭제 불가
    foreach ($newM as $id => $m) {
        if (!isset($oldM[$id])) return false;
        if (json_encode($m) !== json_encode($oldM[$id])) return false;
    }
    return true;
}

/* 회원이 보낸 회원 명단은 연락처·은행·계좌·메모만 바뀐 것이어야 한다.
   이름·활동·가입일을 바꾸거나 사람을 넣고 빼는 건 운영진만. */
function sg_members_ok($old, $new) {
    if (!is_array($old) || !is_array($new)) return false;
    if (count($old) !== count($new)) return false;
    $free = array('phone', 'bank', 'account', 'memo');
    $byId = array();
    foreach ($old as $m) { if (isset($m['id'])) $byId[$m['id']] = $m; }
    foreach ($new as $m) {
        if (!isset($m['id']) || !isset($byId[$m['id']])) return false;
        $o = $byId[$m['id']];
        $a = $m; $b = $o;
        foreach ($free as $k) { unset($a[$k]); unset($b[$k]); }
        ksort($a); ksort($b);
        if (json_encode($a) !== json_encode($b)) return false;
    }
    return true;
}

/* 회원이 보낸 정산 신청은 자기 신청을 쓰고 제출하는 것까지만 */
function sg_expenses_ok($old, $new) {
    $locked = array('승인', '지급완료');                     // 처리된 건은 손 못 댐
    $allowed = array('작성중', '접수');                      // 회원이 만들 수 있는 상태
    $oldR = array(); $newR = array();
    foreach ((isset($old['requests']) && is_array($old['requests'])) ? $old['requests'] : array() as $r)
        if (isset($r['id'])) $oldR[$r['id']] = $r;
    foreach ((isset($new['requests']) && is_array($new['requests'])) ? $new['requests'] : array() as $r) {
        if (!isset($r['id'])) return false;
        $newR[$r['id']] = $r;
    }
    foreach ($oldR as $id => $r) {
        $st = isset($r['status']) ? $r['status'] : '작성중';
        if (!isset($newR[$id])) {                            // 지우기
            if ($st !== '작성중') return false;
            continue;
        }
        if (in_array($st, $locked, true) && json_encode($newR[$id]) !== json_encode($r)) return false;
    }
    foreach ($newR as $id => $r) {
        $st = isset($r['status']) ? $r['status'] : '작성중';
        $oldSt = isset($oldR[$id]['status']) ? $oldR[$id]['status'] : null;
        if ($st !== $oldSt && !in_array($st, $allowed, true)) return false;   // 승인·반려·지급완료는 운영진만
    }
    return true;
}

/* ── 로그인 실패 제한 (같은 주소에서 10번 틀리면 10분 쉼) ── */
function sg_fail_file($dataDir) { return $dataDir . '/_login_fail.json'; }
function sg_fail_load($dataDir) {
    $f = sg_fail_file($dataDir);
    if (!is_file($f)) return array();
    $j = json_decode((string)@file_get_contents($f), true);
    return is_array($j) ? $j : array();
}
function sg_ip() { return isset($_SERVER['REMOTE_ADDR']) ? $_SERVER['REMOTE_ADDR'] : '?'; }
function sg_locked($dataDir) {
    $all = sg_fail_load($dataDir);
    $me = isset($all[sg_ip()]) ? $all[sg_ip()] : null;
    if ($me && isset($me['until']) && $me['until'] > time()) return (int)ceil(($me['until'] - time()) / 60);
    return 0;
}
function sg_fail_add($dataDir) {
    $all = sg_fail_load($dataDir);
    $ip = sg_ip();
    $now = time();
    foreach ($all as $k => $v) { if (!isset($v['at']) || $v['at'] < $now - 3600) unset($all[$k]); }
    $n = (isset($all[$ip]['n']) ? (int)$all[$ip]['n'] : 0) + 1;
    $all[$ip] = array('n' => $n, 'at' => $now, 'until' => ($n >= 10 ? $now + 600 : 0));
    @file_put_contents(sg_fail_file($dataDir), json_encode($all));
}
function sg_fail_clear($dataDir) {
    $all = sg_fail_load($dataDir);
    unset($all[sg_ip()]);
    @file_put_contents(sg_fail_file($dataDir), json_encode($all));
}

$conf = sg_conf($dataDir);

/* ── 상태 확인 ── */
if (isset($_GET['ping'])) {
    if (!is_dir($dataDir)) @mkdir($dataDir, 0775, true);
    sg_guard($base);
    out(array(
        'ok'    => is_dir($dataDir) && is_writable($dataDir),
        'php'   => phpversion(),
        'write' => is_writable($dataDir) ? 'ok' : 'no',
        'auth'  => ($conf === null ? 'none' : (sg_ok($conf) ? 'ok' : 'required')),
        'role'  => sg_role($conf),
        'maxUpload'     => sg_upload_limit(),
        'maxUploadText' => ini_get('upload_max_filesize') . ' / ' . ini_get('post_max_size'),
        'heic'          => sg_heic_probe($base, $dataDir)
    ));
}

/* ── 로그인 ── */
if (isset($_GET['login'])) {
    if ($method !== 'POST') fail('POST 만 받습니다.', 405);
    if ($conf === null) out(array('ok' => true, 'auth' => 'none'));
    $wait = sg_locked($dataDir);
    if ($wait > 0) out(array('ok' => false, 'error' => '너무 여러 번 틀렸습니다. ' . $wait . '분 뒤에 다시 시도해 주세요.'), 429);

    $raw = file_get_contents('php://input');
    $in = json_decode((string)$raw, true);
    if (!is_array($in)) $in = $_POST;
    $id = isset($in['id']) ? trim((string)$in['id']) : '';
    $pw = isset($in['pw']) ? (string)$in['pw'] : '';

    $role = '';
    foreach (array('admin', 'member') as $r) {
        if (isset($conf[$r]) && $id === $conf[$r]['id'] && password_verify($pw, $conf[$r]['hash'])) { $role = $r; break; }
    }
    if ($role === '') {
        sleep(1);
        sg_fail_add($dataDir);
        out(array('ok' => false, 'error' => '아이디나 비밀번호가 맞지 않습니다.'), 401);
    }
    sg_fail_clear($dataDir);
    $_SESSION['sg_ok'] = true;
    $_SESSION['sg_role'] = $role;
    out(array('ok' => true, 'auth' => 'ok', 'role' => $role));
}

/* ── 로그아웃 ── */
if (isset($_GET['logout'])) {
    $_SESSION = array();
    @session_destroy();
    out(array('ok' => true, 'auth' => 'required'));
}

/* ── 올린 파일 내려주기 ── */
if (isset($_GET['file'])) {
    sg_need($conf);
    $rel = (string)$_GET['file'];
    if (strpos($rel, "\0") !== false || strpos($rel, '..') !== false) fail('잘못된 경로입니다.');
    $parts = explode('/', $rel);
    if (count($parts) < 2 || !in_array($parts[0], $KINDS, true)) fail('잘못된 경로입니다.');
    $full = realpath($base . '/' . $rel);
    $root = realpath($base . '/' . $parts[0]);
    if ($full === false || $root === false || strpos($full, $root) !== 0 || !is_file($full)) fail('파일이 없습니다.', 404);

    $ext = strtolower(pathinfo($full, PATHINFO_EXTENSION));
    if (!isset($MIME[$ext])) fail('내려줄 수 없는 파일입니다.');
    $size = filesize($full);
    header('Content-Type: ' . $MIME[$ext]);
    header('Cache-Control: private, max-age=604800');
    header('Content-Disposition: inline; filename="' . basename($full) . '"');
    header('Accept-Ranges: bytes');

    /* 영상은 브라우저가 구간을 끊어 달라고 한다. 이걸 받아주지 않으면 재생이 안 된다. */
    $range = isset($_SERVER['HTTP_RANGE']) ? $_SERVER['HTTP_RANGE'] : '';
    if ($range !== '' && preg_match('/bytes=(\d*)-(\d*)/', $range, $mm)) {
        $start = ($mm[1] === '') ? 0 : (int)$mm[1];
        $end   = ($mm[2] === '') ? $size - 1 : (int)$mm[2];
        if ($end >= $size) $end = $size - 1;
        if ($start > $end || $start >= $size) {
            http_response_code(416);
            header('Content-Range: bytes */' . $size);
            exit;
        }
        http_response_code(206);
        header('Content-Range: bytes ' . $start . '-' . $end . '/' . $size);
        header('Content-Length: ' . ($end - $start + 1));
        $fp = fopen($full, 'rb');
        if ($fp === false) exit;
        fseek($fp, $start);
        $left = $end - $start + 1;
        while ($left > 0 && !feof($fp)) {
            $chunk = fread($fp, min(262144, $left));
            if ($chunk === false) break;
            echo $chunk;
            $left -= strlen($chunk);
            flush();
        }
        fclose($fp);
        exit;
    }

    header('Content-Length: ' . $size);
    readfile($full);
    exit;
}

/* ── 자료 읽기·쓰기 ── */
if (isset($_GET['store'])) {
    sg_need($conf);
    $name = (string)$_GET['store'];
    if (!in_array($name, $STORES, true)) fail('알 수 없는 자료 이름입니다.');
    $file = $dataDir . '/' . $name . '.json';

    if ($method === 'GET') {
        if (!is_file($file)) {
            $seedFile = $base . '/seed/seed.json';
            if (is_file($seedFile)) {
                $seed = json_decode((string)file_get_contents($seedFile), true);
                if (is_array($seed) && array_key_exists($name, $seed)) {
                    if (!is_dir($dataDir)) @mkdir($dataDir, 0775, true);
                    @file_put_contents($file, enc($seed[$name]));
                    out(array('ok' => true, 'data' => $seed[$name], 'seeded' => true));
                }
            }
            out(array('ok' => true, 'data' => null));
        }
        $raw = file_get_contents($file);
        $data = json_decode($raw, true);
        if ($data === null && trim($raw) !== 'null') fail('저장된 파일이 깨졌습니다: ' . $name . '.json', 500);

        /* 모임 구분의 옛 이름(여름(7월 첫째주) 등)을 새 이름으로 한 번 정리한다 */
        if ($name === 'history' && isset($data['meetings']) && is_array($data['meetings'])) {
            $map = array('여름' => '여름 모임', '겨울' => '겨울 모임', '임시' => '임시 모임');
            $hit = false;
            foreach ($data['meetings'] as $i => $mt) {
                $se = isset($mt['season']) ? (string)$mt['season'] : '';
                foreach ($map as $key => $want) {
                    if ($se !== '' && $se !== $want && strpos($se, $key) !== false) {
                        $data['meetings'][$i]['season'] = $want;
                        $hit = true;
                        break;
                    }
                }
            }
            if ($hit) {
                $bak = $dataDir . '/_backup';
                if (!is_dir($bak)) @mkdir($bak, 0775, true);
                @copy($file, $bak . '/history-구분이름-' . date('Ymd-His') . '.json');
                @file_put_contents($file, enc($data));
            }
        }

        /* 회칙이 옛 형식(조항 목록 + 버전 스냅샷)이면 새 형식(장/조/줄)으로 한 번 갈아끼운다 */
        if ($name === 'rules' && is_array($data) && !isset($data['chapters'])) {
            $seedFile = $base . '/seed/seed.json';
            if (is_file($seedFile)) {
                $seed = json_decode((string)file_get_contents($seedFile), true);
                if (isset($seed['rules']['chapters'])) {
                    $bak = $dataDir . '/_backup';
                    if (!is_dir($bak)) @mkdir($bak, 0775, true);
                    @copy($file, $bak . '/rules-옛형식-' . date('Ymd-His') . '.json');
                    @file_put_contents($file, enc($seed['rules']));
                    out(array('ok' => true, 'data' => $seed['rules'], 'migrated' => true));
                }
            }
        }
        out(array('ok' => true, 'data' => $data));
    }

    if ($method !== 'POST') fail('GET 또는 POST 만 받습니다.', 405);

    $raw = file_get_contents('php://input');
    if ($raw === false) fail('본문을 읽지 못했습니다.');
    if (strlen($raw) > $MAX_BODY) fail('자료가 너무 큽니다.', 413);
    $parsed = json_decode($raw, true);
    if ($parsed === null && trim($raw) !== 'null') fail('JSON 형식이 아닙니다.');

    /* 여기서부터 쓰기 — 운영진만 고칠 수 있는 것들을 가린다 */
    $label = array('settings' => '설정 변경', 'rules' => '회칙 수정', 'dues' => '회비 입력');
    if (isset($label[$name])) sg_need_admin($conf, $label[$name]);
    if (sg_role($conf) !== 'admin') {
        $cur = is_file($file) ? json_decode((string)@file_get_contents($file), true) : array();
        if (!is_array($cur)) $cur = array();
        if ($name === 'members' && !sg_members_ok($cur, $parsed))
            out(array('ok' => false, 'error' => '회원 명단은 운영진만 고칠 수 있습니다. 회원은 연락처·은행·계좌·메모만 바꿀 수 있습니다.', 'role' => 'member'), 403);
        if ($name === 'history' && !sg_history_ok($cur, $parsed))
            out(array('ok' => false, 'error' => '모임 기록은 운영진만 고칠 수 있습니다. 회원은 사진만 올릴 수 있습니다.', 'role' => 'member'), 403);
        if ($name === 'expenses' && !sg_expenses_ok($cur, $parsed))
            out(array('ok' => false, 'error' => '정산 신청의 승인·반려·지급 처리는 운영진만 할 수 있습니다.', 'role' => 'member'), 403);
    }

    if (!is_dir($dataDir) && !@mkdir($dataDir, 0775, true)) fail('data 폴더를 만들 수 없습니다.', 500);

    if (is_file($file)) {
        $bak = $dataDir . '/_backup';
        if (!is_dir($bak)) @mkdir($bak, 0775, true);
        $stamp = $bak . '/' . $name . '-' . date('Ymd') . '.json';
        if (!is_file($stamp)) @copy($file, $stamp);
    }

    $tmp = $file . '.tmp' . getmypid();
    $pretty = enc($parsed);
    if ($pretty === false) fail('JSON 으로 바꾸지 못했습니다.', 500);
    if (@file_put_contents($tmp, $pretty) === false) fail('파일을 쓰지 못했습니다. 폴더 권한을 확인해 주세요.', 500);
    if (!@rename($tmp, $file)) { @unlink($tmp); fail('파일을 저장하지 못했습니다.', 500); }
    @chmod($file, 0664);
    out(array('ok' => true, 'bytes' => strlen($pretty)));
}

/* ── 예전 사진의 지문 (같은 사진 찾기용) ── */
if (isset($_GET['phash'])) {
    sg_need($conf);
    $full = sg_photo_path($base, (string)$_GET['phash']);
    if ($full === '') fail('파일이 없습니다.', 404);
    $d = sg_dhash($full);
    if (!$d) out(array('ok' => true, 'hash' => ''));
    out(array('ok' => true, 'hash' => $d['hash'], 'w' => $d['w'], 'h' => $d['h']));
}

/* ── 나스에 있는 원본으로 예전 저화질 사진 자동 교체 (운영진 전용, 코드는 orig.php) ── */
if (isset($_GET['orig'])) {
    sg_need($conf);
    $act = (string)$_GET['orig'];
    require $base . '/orig.php';
}

/* ── 사진 파일 지우기 ──
   이미 모임 기록에서 빠진 파일만 지운다. 기록이 아직 가리키는 파일은 거절한다. */
if (isset($_GET['trash'])) {
    sg_need($conf);
    if ($method !== 'POST') fail('POST 만 받습니다.', 405);
    $rel = (string)$_GET['trash'];
    $full = sg_photo_path($base, $rel);
    if ($full === '') fail('파일이 없습니다.', 404);
    if (sg_photo_in_use($dataDir, $rel)) fail('아직 모임 기록에 쓰이는 사진이라 지울 수 없습니다.', 409);
    $gone = array();
    if (@unlink($full)) $gone[] = $rel;
    else fail('파일을 지우지 못했습니다. 폴더 권한을 확인해 주세요.', 500);
    /* 같이 만든 미리보기(_t.jpg)가 있고 아무도 안 쓰면 함께 지운다 */
    $tRel = preg_replace('/\.[^.\/]+$/', '', $rel) . '_t.jpg';
    $tFull = sg_photo_path($base, $tRel);
    if ($tFull !== '' && $tRel !== $rel && !sg_photo_in_use($dataDir, $tRel) && @unlink($tFull)) $gone[] = $tRel;
    out(array('ok' => true, 'deleted' => $gone));
}

/* ── 파일 올리기 ── */
if (isset($_GET['upload'])) {
    sg_need($conf);
    if ($method !== 'POST') fail('POST 만 받습니다.', 405);
    $kind = (string)$_GET['upload'];
    if (!in_array($kind, $KINDS, true)) fail('알 수 없는 올리기 종류입니다.');
    $limit = sg_upload_limit();
    $limitMB = $limit ? round($limit / 1048576, 1) : 0;
    $tooBig = '이 나스가 한 번에 받을 수 있는 크기는 ' . $limitMB . 'MB 입니다. '
            . 'Web Station → 스크립트 언어 설정 → PHP 프로필 편집에서 '
            . 'upload_max_filesize 와 post_max_size 를 올리면 더 큰 영상도 올라갑니다.';

    if (!isset($_FILES['file']) || !count($_FILES)) {
        /* 본문 자체가 한도를 넘으면 PHP 가 $_FILES 를 비워서 넘긴다 */
        $sent = isset($_SERVER['CONTENT_LENGTH']) ? (int)$_SERVER['CONTENT_LENGTH'] : 0;
        if ($limit && $sent > $limit) fail('파일이 너무 큽니다. ' . $tooBig, 413);
        fail('파일이 없습니다.');
    }

    $f = $_FILES['file'];
    $err = isset($f['error']) ? $f['error'] : UPLOAD_ERR_NO_FILE;
    if ($err === UPLOAD_ERR_INI_SIZE || $err === UPLOAD_ERR_FORM_SIZE)
        fail('파일이 너무 큽니다. ' . $tooBig, 413);
    if ($err === UPLOAD_ERR_PARTIAL) fail('올리는 도중 끊겼습니다. 다시 시도해 주세요.');
    if ($err !== UPLOAD_ERR_OK) fail('올리기 중 오류 (코드 ' . $err . ')');
    $size = isset($f['size']) ? $f['size'] : 0;
    if ($size > $MAX_FILE) fail('파일이 너무 큽니다. ' . $tooBig, 413);

    $ext = strtolower(pathinfo((string)$f['name'], PATHINFO_EXTENSION));
    if (!in_array($ext, $EXT_OK, true)) fail('사진 · 영상 · PDF 만 올릴 수 있습니다.');

    $rawFolder = isset($_POST['folder']) ? (string)$_POST['folder'] : '';
    $folder = preg_replace('/[^0-9A-Za-z가-힣ㄱ-ㅎㅏ-ㅣ_-]/u', '', $rawFolder);
    $folder = substr((string)$folder, 0, 40);
    $dir = $base . '/' . $kind . ($folder !== '' ? '/' . $folder : '');
    if (!is_dir($dir) && !@mkdir($dir, 0775, true)) fail($kind . ' 폴더를 만들 수 없습니다.', 500);
    sg_guard($base);

    $safe = preg_replace('/[^0-9A-Za-z가-힣ㄱ-ㅎㅏ-ㅣ._-]/u', '_', pathinfo((string)$f['name'], PATHINFO_FILENAME));
    $safe = substr((string)$safe, 0, 40);
    $file = date('Ymd-His') . '-' . substr(rand_hex(3), 0, 6) . ($safe !== '' ? '-' . $safe : '') . '.' . $ext;

    if (!@move_uploaded_file($f['tmp_name'], $dir . '/' . $file)) fail('파일을 옮기지 못했습니다. 폴더 권한을 확인해 주세요.', 500);
    @chmod($dir . '/' . $file, 0664);

    /* 아이폰 사진(HEIC)은 여기서 JPEG 로 바꾼다. 크기는 줄이지 않는다(원본 보관).
       못 바꾸면 원본을 그대로 두고 알려 준다. */
    $converted = false; $heicKept = false;
    if ($ext === 'heic' || $ext === 'heif') {
        if (sg_heic_can()) {
            $new = sg_heic_to_jpg($dir . '/' . $file, 0);
            if ($new !== '') { $file = basename($new); @chmod($new, 0664); $converted = true; }
            else $heicKept = true;
        } else {
            $heicKept = true;
        }
    }

    $rel = $kind . ($folder !== '' ? '/' . $folder : '');

    /* 목록에 쓸 작은 미리보기. 원본은 그대로 두고 옆에 한 장 더 만든다. */
    $thumb = '';
    $thumbExt = strtolower(pathinfo($file, PATHINFO_EXTENSION));
    if (in_array($thumbExt, array('jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif'), true)) {
        $t = sg_make_thumb($dir . '/' . $file, 600);
        if ($t !== '') $thumb = $rel . '/' . basename($t);
    }

    $res = array(
        'ok' => true,
        'path' => $rel . '/' . $file,
        'thumb' => $thumb,
        'converted' => $converted,
        'heicKept' => $heicKept
    );
    if (in_array($thumbExt, array('jpg', 'jpeg', 'png', 'webp', 'gif'), true) && $kind === 'photos') {
        $d = sg_dhash($dir . '/' . $file);
        if ($d) { $res['hash'] = $d['hash']; $res['w'] = $d['w']; $res['h'] = $d['h']; }
    }
    out($res);
}

fail('무엇을 할지 알 수 없습니다. ?ping=1 · ?store=이름 · ?upload=photos 를 쓰세요.', 404);
