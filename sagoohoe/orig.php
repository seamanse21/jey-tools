<?php
/* 사구회 — 나스에 있는 원본 사진으로 예전 저화질 사진을 자동 교체 (운영진 전용)
 *
 * api.php 가 `?orig=...` 요청일 때만 불러 쓴다. 직접 열면 아무 일도 하지 않는다.
 *   roots   읽을 수 있는 원본 폴더 후보와 막힌 이유
 *   want    모임 기록에서 '예전 저화질' 사진을 모아 지문을 계산 (이어서 부름)
 *   start   원본 폴더를 훑어 파일 목록을 만든다
 *   step    목록을 25장 안팎씩 보고 닮을 만한 것만 지문을 계산 (이어서 부름)
 *   match   예전 사진 ↔ 원본 짝짓기 (확실 / 애매 / 못 찾음)
 *   src     검토 화면용 원본 미리보기
 *   apply   고른 짝을 바꾼다 (예전 파일은 지우지 않고 data/_replaced 로 옮김)
 *   purge   data/_replaced 비우기
 *   status  진행 상황
 *
 * 작업 파일은 data/_orig/ 에 둔다(data/ 는 외부 접근이 막혀 있다).
 * 나스 PHP 5.4+ 에서도 돌도록 옛 문법으로 썼다.
 */
if (!defined('SG_API')) { exit; }

sg_need_admin($conf, '원본 자동 교체');

$og = $dataDir . '/_orig';
if (!is_dir($og) && !@mkdir($og, 0775, true)) fail('작업 폴더를 만들 수 없습니다. data 폴더 권한을 확인해 주세요.', 500);
sg_guard($base);
@set_time_limit(120);
@ini_set('memory_limit', '512M');
$OG_T0 = microtime(true);
$OG_SRC_EXT = array('jpg', 'jpeg', 'png', 'webp', 'heic', 'heif');

/* ── 작은 도구들 ── */
function og_read($file, $def) {
    if (!is_file($file)) return $def;
    $j = json_decode((string)@file_get_contents($file), true);
    return is_array($j) ? $j : $def;
}
function og_write($file, $data) {
    $tmp = $file . '.tmp' . getmypid();
    if (@file_put_contents($tmp, enc($data)) === false) return false;
    if (!@rename($tmp, $file)) { @unlink($tmp); return false; }
    @chmod($file, 0664);
    return true;
}
function og_body() {
    $raw = file_get_contents('php://input');
    $j = json_decode((string)$raw, true);
    return is_array($j) ? $j : array();
}
function og_left($budget) {
    global $OG_T0;
    return (microtime(true) - $OG_T0) < $budget;
}
/* 16자리 지문 둘이 몇 비트 다른가 */
function og_ham($a, $b) {
    static $pc = null;
    if ($pc === null) {
        $pc = array();
        for ($i = 0; $i < 256; $i++) { $n = 0; $x = $i; while ($x) { $n += $x & 1; $x >>= 1; } $pc[$i] = $n; }
    }
    if (strlen($a) !== 16 || strlen($b) !== 16) return 64;
    $x = pack('H*', $a) ^ pack('H*', $b);
    $n = 0;
    for ($i = 0; $i < 8; $i++) $n += $pc[ord($x[$i])];
    return $n;
}
function og_ext($p) { return strtolower(pathinfo($p, PATHINFO_EXTENSION)); }

/* 헤더만 읽어 가로·세로 (디코딩하지 않는다). 못 읽으면 null */
function og_dims($path) {
    $i = @getimagesize($path);
    if ($i && $i[0] && $i[1]) return array((int)$i[0], (int)$i[1]);
    $e = og_ext($path);
    if (($e === 'heic' || $e === 'heif') && class_exists('Imagick')) {
        try {
            $im = new Imagick();
            $im->pingImage($path);
            $w = $im->getImageWidth(); $h = $im->getImageHeight();
            $im->clear();
            if ($w && $h) return array((int)$w, (int)$h);
        } catch (Exception $e2) { }
    }
    return null;
}
/* 찍은 날 (없으면 빈 문자열) */
function og_taken($path) {
    if (!class_exists('Imagick')) return '';
    try {
        $im = new Imagick();
        $im->pingImage($path);
        $v = (string)$im->getImageProperty('exif:DateTimeOriginal');
        $im->clear();
        if (preg_match('/^(\d{4}):(\d\d):(\d\d)/', $v, $m)) return $m[1] . '-' . $m[2] . '-' . $m[3];
    } catch (Exception $e) { }
    return '';
}

/* 원본 폴더로 써도 되는지 본다. 돌려주는 값: array(ok, path(실제 경로), reason) */
function og_check_root($p, $base) {
    $p = trim((string)$p);
    if ($p === '' || strpos($p, "\0") !== false) return array(false, '', '경로를 적어 주세요.');
    $real = @realpath($p);
    if ($real === false || !is_dir($real)) return array(false, '', '그런 폴더가 없습니다. (나스에서 본 경로는 /volume1/… 으로 시작합니다)');
    $real = rtrim(str_replace('\\', '/', $real), '/');
    if (count(array_filter(explode('/', $real), 'strlen')) < 2)
        return array(false, $real, '너무 위쪽 폴더입니다. 사진이 든 공유 폴더(예: /volume1/photo)를 적어 주세요.');
    $site = rtrim(str_replace('\\', '/', (string)@realpath($base)), '/');
    if ($site !== '' && ($real === $site || strpos($real . '/', $site . '/') === 0 || strpos($site . '/', $real . '/') === 0))
        return array(false, $real, '이 사이트가 들어 있는 폴더(또는 그 위 폴더)는 고를 수 없습니다. 원본 사진이 든 폴더를 적어 주세요.');
    $ob = (string)ini_get('open_basedir');
    if ($ob !== '') {
        $okb = false;
        foreach (explode(PATH_SEPARATOR, $ob) as $b) {
            $b = rtrim(str_replace('\\', '/', trim($b)), '/');
            if ($b !== '' && ($real === $b || strpos($real . '/', $b . '/') === 0)) { $okb = true; break; }
        }
        if (!$okb) return array(false, $real, 'PHP 의 open_basedir 제한에 막혀 있습니다. Web Station → 스크립트 언어 설정 → PHP 프로필 편집 → open_basedir 에 이 폴더를 추가해 주세요. (지금 값: ' . $ob . ')');
    }
    if (!is_readable($real) || @scandir($real) === false)
        return array(false, $real, '읽을 수 없습니다. DSM 제어판 → 공유 폴더 → 이 폴더 편집 → 권한 → 로컬 사용자에서 http 에 "읽기" 를 주세요.');
    return array(true, $real, '');
}

/* ── roots ── */
if ($act === 'roots') {
    $check = isset($_GET['path']) ? (string)$_GET['path'] : '';
    $out = array('ok' => true, 'open_basedir' => (string)ini_get('open_basedir'), 'imagick' => class_exists('Imagick'));
    if ($check !== '') {
        $r = og_check_root($check, $base);
        out(array_merge($out, array('path' => $r[1] !== '' ? $r[1] : $check, 'usable' => $r[0], 'reason' => $r[2])));
    }
    $cand = array();
    foreach (array('/volume1/photo', '/volume2/photo', '/volume1/Photos', '/volume1/pictures') as $c) $cand[] = $c;
    foreach ((array)@glob('/volume*/homes/*/Photos', GLOB_ONLYDIR) as $c) $cand[] = $c;
    foreach ((array)@glob('/volume*/homes/*/Drive', GLOB_ONLYDIR) as $c) $cand[] = $c;
    foreach ((array)@glob('/volume*/*', GLOB_ONLYDIR) as $c) {
        $n = basename($c);
        if ($n[0] === '@' || $n[0] === '#' || in_array($n, array('web', 'web_packages', 'docker', 'homes', 'music', 'video'), true)) continue;
        $cand[] = $c;
    }
    $list = array(); $seen = array();
    foreach ($cand as $c) {
        if (isset($seen[$c]) || !is_dir($c)) continue;
        $seen[$c] = 1;
        $r = og_check_root($c, $base);
        $list[] = array('path' => $c, 'usable' => $r[0], 'reason' => $r[2]);
        if (count($list) >= 30) break;
    }
    out(array_merge($out, array('roots' => $list)));
}

/* ── want : 모임 기록에서 예전 저화질 사진 모으기 + 지문 ── */
if ($act === 'want') {
    $wf = $og . '/want.json';
    $state = og_read($wf, array());
    $reset = isset($_GET['reset']);
    if ($reset || !isset($state['items'])) {
        $old = array();
        if (isset($state['items'])) foreach ($state['items'] as $it) $old[$it['url']] = $it;
        $hf = $dataDir . '/history.json';
        $hist = is_file($hf) ? json_decode((string)file_get_contents($hf), true) : array();
        $items = array();
        $ms = (is_array($hist) && isset($hist['meetings']) && is_array($hist['meetings'])) ? $hist['meetings'] : array();
        foreach ($ms as $m) {
            $label = (isset($m['year']) ? $m['year'] . '년 ' : '') . (isset($m['season']) ? $m['season'] : '')
                   . (isset($m['place']) && $m['place'] !== '' ? ' · ' . $m['place'] : '');
            $ph = (isset($m['photos']) && is_array($m['photos'])) ? $m['photos'] : array();
            foreach ($ph as $p) {
                if (!isset($p['url']) || !is_string($p['url']) || !empty($p['thumb'])) continue;   // 이미 원본(미리보기 있음)
                if (strpos($p['url'], 'photos/') !== 0) continue;
                if (!in_array(og_ext($p['url']), array('jpg', 'jpeg', 'png', 'webp'), true)) continue;
                $it = array(
                    'url' => $p['url'],
                    'name' => isset($p['name']) ? (string)$p['name'] : '',
                    'by' => isset($p['by']) ? (string)$p['by'] : '',
                    'at' => isset($p['at']) ? (string)$p['at'] : '',
                    'label' => trim($label),
                    'hash' => null, 'w' => 0, 'h' => 0, 'missing' => false
                );
                /* 지난번에 계산한 지문은 파일이 그대로일 때(크기·수정시각 같음)만 다시 쓴다 */
                $fp = sg_photo_path($base, $p['url']);
                $it['s'] = $fp !== '' ? (int)@filesize($fp) : 0;
                $it['m'] = $fp !== '' ? (int)@filemtime($fp) : 0;
                if (isset($old[$p['url']]) && !empty($old[$p['url']]['hash'])
                    && isset($old[$p['url']]['s']) && $old[$p['url']]['s'] === $it['s'] && $old[$p['url']]['m'] === $it['m']) {
                    $it['hash'] = $old[$p['url']]['hash'];
                    $it['w'] = $old[$p['url']]['w']; $it['h'] = $old[$p['url']]['h'];
                }
                $items[] = $it;
            }
        }
        $state = array('items' => $items, 'made' => date('c'));
    }
    $done = 0;
    foreach ($state['items'] as $k => $it) {
        if ($it['hash'] === null && empty($it['missing']) && og_left(15)) {
            $full = sg_photo_path($base, $it['url']);
            $d = $full !== '' ? sg_dhash($full) : null;
            if ($d) { $state['items'][$k]['hash'] = $d['hash']; $state['items'][$k]['w'] = $d['w']; $state['items'][$k]['h'] = $d['h']; }
            else $state['items'][$k]['missing'] = true;
        }
    }
    $hashed = 0; $missing = 0;
    foreach ($state['items'] as $it) { if ($it['hash'] !== null) $hashed++; elseif (!empty($it['missing'])) $missing++; }
    if (!og_write($wf, $state)) fail('작업 파일을 쓰지 못했습니다. data 폴더 권한을 확인해 주세요.', 500);
    out(array('ok' => true, 'total' => count($state['items']), 'hashed' => $hashed, 'missing' => $missing,
              'finished' => ($hashed + $missing) >= count($state['items'])));
}

/* ── start : 원본 폴더 훑어 파일 목록 만들기 ── */
if ($act === 'start') {
    if ($method !== 'POST') fail('POST 만 받습니다.', 405);
    $in = og_body();
    $r = og_check_root(isset($in['root']) ? $in['root'] : '', $base);
    if (!$r[0]) fail($r[2]);
    $root = $r[1];
    $lst = $og . '/files.lst';
    $fh = @fopen($lst . '.tmp', 'wb');
    if (!$fh) fail('작업 파일을 쓰지 못했습니다. data 폴더 권한을 확인해 주세요.', 500);
    $skipDir = array('.thumbnails', '.Trashes', '.Trash', 'node_modules');
    $n = 0; $cap = 400000;
    try {
        $dir = new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS);
        $flt = new RecursiveCallbackFilterIterator($dir, function ($cur, $key, $it) use ($skipDir) {
            $name = $cur->getFilename();
            if ($it->hasChildren()) {
                if ($name !== '' && ($name[0] === '@' || $name[0] === '#' || in_array($name, $skipDir, true))) return false;   // @eaDir · #recycle …
                return !$cur->isLink();
            }
            return true;
        });
        $rit = new RecursiveIteratorIterator($flt, RecursiveIteratorIterator::LEAVES_ONLY, RecursiveIteratorIterator::CATCH_GET_CHILD);
        foreach ($rit as $f) {
            if (!$f->isFile()) continue;
            if (!in_array(og_ext($f->getFilename()), $OG_SRC_EXT, true)) continue;
            fwrite($fh, str_replace(array("\n", "\r"), '', $f->getPathname()) . "\n");
            if (++$n >= $cap) break;
            if (!og_left(100)) break;
        }
    } catch (Exception $e) {
        fclose($fh); @unlink($lst . '.tmp');
        fail('폴더를 훑는 중 오류: ' . $e->getMessage(), 500);
    }
    fclose($fh);
    if (!@rename($lst . '.tmp', $lst)) fail('작업 파일을 저장하지 못했습니다.', 500);
    $prev = og_read($og . '/index.json', array());
    $fresh = !empty($in['fresh']) || !isset($prev['root']) || $prev['root'] !== $root;
    if ($fresh) @unlink($og . '/idx.jsonl');
    @unlink($og . '/match.json');
    og_write($og . '/index.json', array('root' => $root, 'total' => $n, 'cursor' => 0, 'cands' => 0, 'seenSkipped' => 0, 'started' => date('c')));
    out(array('ok' => true, 'root' => $root, 'total' => $n, 'capped' => $n >= $cap));
}

/* ── step : 목록을 이어서 보며 닮을 만한 것만 지문 계산 ── */
if ($act === 'step') {
    if ($method !== 'POST') fail('POST 만 받습니다.', 405);
    $ix = og_read($og . '/index.json', array());
    $lst = $og . '/files.lst';
    if (!isset($ix['root']) || !is_file($lst)) fail('먼저 폴더를 골라 훑기를 시작해 주세요.');
    $want = og_read($og . '/want.json', array('items' => array()));
    $W = array();
    foreach ($want['items'] as $it) if ($it['hash'] !== null && $it['w'] && $it['h']) $W[] = array($it['w'], $it['h']);
    if (!count($W)) fail('교체할 예전 사진이 없습니다. (이미 모두 원본이거나, 아직 지문을 만들지 않았습니다)');

    /* 이미 본 파일(경로·크기·수정시각)은 건너뛴다 */
    $seen = array();
    $idxFile = $og . '/idx.jsonl';
    if (is_file($idxFile)) {
        foreach (file($idxFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $ln) {
            $j = json_decode($ln, true);
            if (is_array($j)) $seen[$j['p'] . '|' . $j['s'] . '|' . $j['m']] = 1;
        }
    }
    $out = fopen($idxFile, 'ab');
    $spl = new SplFileObject($lst, 'r');
    $spl->setFlags(SplFileObject::DROP_NEW_LINE);
    $cur = (int)$ix['cursor'];
    $spl->seek($cur);
    $looked = 0;
    while (!$spl->eof() && $cur < (int)$ix['total'] && og_left(18) && $looked < 3000) {
        $p = (string)$spl->current();
        $spl->next();
        $cur++; $looked++;
        if ($p === '') continue;
        $st = @stat($p);
        if (!$st) continue;
        $key = $p . '|' . $st['size'] . '|' . $st['mtime'];
        if (isset($seen[$key])) { $ix['seenSkipped'] = (int)$ix['seenSkipped'] + 1; continue; }
        $d = og_dims($p);
        if (!$d) continue;
        $pix = $d[0] * $d[1];
        $r = $d[0] / $d[1];
        $hit = false;
        foreach ($W as $w) {
            $wr = $w[0] / $w[1];
            if ($pix < $w[0] * $w[1] * 1.05) continue;                                  // 원본은 더 커야 한다
            if (abs($r - $wr) / $wr <= 0.03 || abs(1 / $r - $wr) / $wr <= 0.03) { $hit = true; break; }   // 비율(회전 포함)
        }
        if (!$hit) continue;
        $hh = sg_dhash($p);
        if (!$hh) continue;
        fwrite($out, json_encode(array('p' => $p, 's' => (int)$st['size'], 'm' => (int)$st['mtime'],
            'w' => $hh['w'], 'h' => $hh['h'], 'hash' => $hh['hash'], 't' => og_taken($p))) . "\n");
        $ix['cands'] = (int)$ix['cands'] + 1;
    }
    fclose($out);
    $ix['cursor'] = $cur;
    og_write($og . '/index.json', $ix);
    out(array('ok' => true, 'cursor' => $cur, 'total' => (int)$ix['total'], 'cands' => (int)$ix['cands'],
              'finished' => $cur >= (int)$ix['total']));
}

/* ── match : 짝짓기 ── */
if ($act === 'match') {
    $want = og_read($og . '/want.json', array('items' => array()));
    $ix = og_read($og . '/index.json', array());
    if (!isset($ix['root'])) fail('먼저 원본 폴더를 훑어 주세요.');
    $C = array();
    $idxFile = $og . '/idx.jsonl';
    if (is_file($idxFile)) {
        foreach (file($idxFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $ln) {
            $j = json_decode($ln, true);
            if (is_array($j) && !empty($j['hash']) && $j['w'] && $j['h']) $C[] = $j;
        }
    }
    $pairs = array(); $none = array(); $noPrint = 0;
    foreach ($want['items'] as $wi) {
        if ($wi['hash'] === null) { $noPrint++; continue; }
        $wr = $wi['w'] / $wi['h']; $wp = $wi['w'] * $wi['h'];
        $cs = array();
        foreach ($C as $c) {
            if ($c['w'] * $c['h'] < $wp * 1.05) continue;
            $cr = $c['w'] / $c['h'];
            if (abs($cr - $wr) / $wr > 0.02) continue;
            $d = og_ham($wi['hash'], $c['hash']);
            if ($d > 6) continue;
            $c['d'] = $d;
            $cs[] = $c;
        }
        if (!count($cs)) { $none[] = array('url' => $wi['url'], 'name' => $wi['name'], 'by' => $wi['by'], 'label' => $wi['label'], 'w' => $wi['w'], 'h' => $wi['h']); continue; }
        usort($cs, function ($a, $b) {
            if ($a['d'] !== $b['d']) return $a['d'] - $b['d'];
            $pa = $a['w'] * $a['h']; $pb = $b['w'] * $b['h'];
            if ($pa !== $pb) return $pb - $pa;
            return strlen($a['p']) - strlen($b['p']) ?: strcmp($a['p'], $b['p']);
        });
        $best = $cs[0];
        $gap = 99; $copies = 0;
        for ($i = 1; $i < count($cs); $i++) {
            $c = $cs[$i];
            if ($c['w'] === $best['w'] && $c['h'] === $best['h'] && og_ham($c['hash'], $best['hash']) <= 1) { $copies++; continue; }   // 같은 사진의 복사본
            $gap = $c['d'] - $best['d']; break;
        }
        $pairs[] = array(
            'id' => count($pairs), 'grade' => $gap >= 3 ? 'sure' : 'unsure',
            'reason' => $gap >= 3 ? '' : '비슷하게 생긴 다른 사진도 있어 눈으로 확인이 필요합니다.',
            'old' => array('url' => $wi['url'], 'name' => $wi['name'], 'by' => $wi['by'], 'at' => $wi['at'], 'label' => $wi['label'], 'w' => $wi['w'], 'h' => $wi['h'], 'hash' => $wi['hash']),
            'src' => array('p' => $best['p'], 'w' => $best['w'], 'h' => $best['h'], 's' => $best['s'], 't' => $best['t']),
            'd' => $best['d'], 'gap' => $gap >= 99 ? null : $gap, 'copies' => $copies, 'done' => false
        );
    }
    /* 같은 원본을 서로 다른 예전 사진 여럿이 가리키면 애매하게 돌린다 */
    $claim = array();
    foreach ($pairs as $k => $pr) $claim[$pr['src']['p']][] = $k;
    foreach ($claim as $ks) {
        if (count($ks) < 2) continue;
        $diff = false;
        foreach ($ks as $a) foreach ($ks as $b) if ($a < $b && og_ham($pairs[$a]['old']['hash'], $pairs[$b]['old']['hash']) > 1) $diff = true;
        if (!$diff) continue;
        foreach ($ks as $k) { $pairs[$k]['grade'] = 'unsure'; $pairs[$k]['reason'] = '같은 원본이 서로 다른 예전 사진 여러 장과 닮았습니다.'; }
    }
    $sure = 0; $uns = 0;
    foreach ($pairs as $pr) { if ($pr['grade'] === 'sure') $sure++; else $uns++; }
    $res = array('made' => date('c'), 'root' => $ix['root'], 'pairs' => $pairs, 'none' => $none,
                 'counts' => array('sure' => $sure, 'unsure' => $uns, 'none' => count($none), 'noPrint' => $noPrint, 'candidates' => count($C)));
    if (!og_write($og . '/match.json', $res)) fail('결과를 저장하지 못했습니다.', 500);
    out(array('ok' => true, 'counts' => $res['counts'], 'pairs' => $pairs, 'none' => $none));
}

/* ── src : 검토 화면용 원본 미리보기 ── */
if ($act === 'src') {
    $m = og_read($og . '/match.json', array('pairs' => array()));
    $id = isset($_GET['i']) ? (int)$_GET['i'] : -1;
    if (!isset($m['pairs'][$id])) fail('목록에 없는 사진입니다.', 404);
    $p = $m['pairs'][$id]['src']['p'];
    $r = og_check_root($m['root'], $base);
    $real = @realpath($p);
    $rr = rtrim(str_replace('\\', '/', (string)$r[1]), '/');
    if (!$r[0] || $real === false || !is_file($real) || strpos(str_replace('\\', '/', $real), $rr . '/') !== 0) fail('파일이 없습니다.', 404);
    if (!class_exists('Imagick')) fail('미리보기를 만들 수 없습니다.', 500);
    try {
        $im = new Imagick();
        @$im->setOption('jpeg:size', '800x800');
        $im->readImage($real);
        if (method_exists($im, 'autoOrient')) @$im->autoOrient();
        $w = $im->getImageWidth(); $h = $im->getImageHeight(); $big = $w > $h ? $w : $h;
        if ($big > 400) { $rt = 400 / $big; $im->resizeImage((int)round($w * $rt), (int)round($h * $rt), Imagick::FILTER_LANCZOS, 1); }
        $im->setImageFormat('jpeg'); $im->setImageCompressionQuality(70); $im->stripImage();
        $blob = $im->getImageBlob(); $im->clear();
    } catch (Exception $e) { fail('미리보기를 만들 수 없습니다.', 500); }
    header('Content-Type: image/jpeg');
    header('Cache-Control: private, max-age=3600');
    header('Content-Length: ' . strlen($blob));
    echo $blob;
    exit;
}

/* ── apply ── */
function og_swap_history($dataDir, $oldUrl, $newUrl, $newThumb, &$backed) {
    $hf = $dataDir . '/history.json';
    $j = is_file($hf) ? json_decode((string)file_get_contents($hf), true) : null;
    if (!is_array($j) || !isset($j['meetings']) || !is_array($j['meetings'])) return false;
    $hit = false;
    foreach ($j['meetings'] as $mi => $mt) {
        if (!isset($mt['photos']) || !is_array($mt['photos'])) continue;
        foreach ($mt['photos'] as $pi => $ph) {
            if (isset($ph['url']) && $ph['url'] === $oldUrl) {
                $j['meetings'][$mi]['photos'][$pi]['url'] = $newUrl;
                $j['meetings'][$mi]['photos'][$pi]['thumb'] = $newThumb;
                $hit = true; break 2;
            }
        }
    }
    if (!$hit) return false;
    if (!$backed) {
        $bak = $dataDir . '/_backup';
        if (!is_dir($bak)) @mkdir($bak, 0775, true);
        @copy($hf, $bak . '/history-원본교체-' . date('Ymd-His') . '.json');
        $backed = true;
    }
    return og_write($hf, $j);
}

if ($act === 'apply') {
    if ($method !== 'POST') fail('POST 만 받습니다.', 405);
    $in = og_body();
    $ids = isset($in['ids']) && is_array($in['ids']) ? array_slice($in['ids'], 0, 10) : array();
    $m = og_read($og . '/match.json', array('pairs' => array()));
    $lock = @fopen($og . '/apply.lock', 'c');
    if ($lock) flock($lock, LOCK_EX);
    $batch = $dataDir . '/_replaced/' . date('Ymd-His');
    $backed = false; $results = array();
    foreach ($ids as $id) {
        $id = (int)$id;
        if (!isset($m['pairs'][$id])) { $results[] = array('id' => $id, 'ok' => false, 'msg' => '목록에 없는 사진입니다.'); continue; }
        $pr = $m['pairs'][$id];
        if (!empty($pr['done'])) { $results[] = array('id' => $id, 'ok' => false, 'msg' => '이미 바꿨습니다.'); continue; }
        $oldUrl = $pr['old']['url'];
        $oldFull = sg_photo_path($base, $oldUrl);
        $rootChk = og_check_root($m['root'], $base);
        $srcReal = @realpath($pr['src']['p']);
        $rr = rtrim(str_replace('\\', '/', (string)$rootChk[1]), '/');
        $fail = function ($msg) use (&$results, $id) { $results[] = array('id' => $id, 'ok' => false, 'msg' => $msg); };
        if ($oldFull === '') { $fail('예전 사진 파일이 이미 없습니다.'); continue; }
        if (!$rootChk[0] || $srcReal === false || !is_file($srcReal) || strpos(str_replace('\\', '/', $srcReal), $rr . '/') !== 0) { $fail('원본 파일을 읽을 수 없습니다.'); continue; }
        $destDir = dirname($oldFull);
        $ext = og_ext($srcReal);
        $safe = substr((string)preg_replace('/[^0-9A-Za-z가-힣ㄱ-ㅎㅏ-ㅣ._-]/u', '_', pathinfo($srcReal, PATHINFO_FILENAME)), 0, 40);
        $fname = date('Ymd-His') . '-' . substr(rand_hex(3), 0, 6) . ($safe !== '' ? '-' . $safe : '') . '.' . $ext;
        $newFull = $destDir . '/' . $fname;
        if (!@copy($srcReal, $newFull)) { $fail('원본을 복사하지 못했습니다. photos 폴더 권한이나 남은 용량을 확인해 주세요.'); continue; }
        @chmod($newFull, 0664);
        if ($ext === 'heic' || $ext === 'heif') {
            $conv = sg_heic_can() ? sg_heic_to_jpg($newFull, 0) : '';
            if ($conv === '') { @unlink($newFull); $fail('아이폰 사진(HEIC)을 JPEG 로 바꾸지 못했습니다.'); continue; }
            $newFull = $conv;
        }
        /* 새 파일을 다시 열어 크기와 닮은 정도를 재검증 */
        $chk = sg_dhash($newFull);
        if (!$chk || $chk['w'] !== (int)$pr['src']['w'] || $chk['h'] !== (int)$pr['src']['h'] || og_ham($chk['hash'], $pr['old']['hash']) > 6
            || $chk['w'] * $chk['h'] < $pr['old']['w'] * $pr['old']['h'] * 1.05) {
            @unlink($newFull); $fail('복사한 파일을 확인하지 못해 건너뜁니다. (크기나 모양이 달랐습니다)'); continue;
        }
        $th = sg_make_thumb($newFull, 600);
        if ($th === '') { @unlink($newFull); $fail('미리보기를 만들지 못했습니다.'); continue; }
        $relDir = dirname($oldUrl);
        $newUrl = $relDir . '/' . basename($newFull);
        $newThumb = $relDir . '/' . basename($th);
        if (!og_swap_history($dataDir, $oldUrl, $newUrl, $newThumb, $backed)) {
            @unlink($newFull); @unlink($th);
            $fail('모임 기록을 바꾸지 못했습니다. (그 사이 기록이 바뀌었을 수 있습니다)'); continue;
        }
        /* 예전 파일은 지우지 않고 옮겨 둔다 */
        $moved = '';
        if (!is_dir($batch)) @mkdir($batch, 0775, true);
        $to = $batch . '/' . str_replace('/', '__', $oldUrl);
        if (@rename($oldFull, $to) || (@copy($oldFull, $to) && @unlink($oldFull))) $moved = $to;
        @file_put_contents($dataDir . '/_replaced/log.jsonl', json_encode(array('at' => date('c'), 'old' => $oldUrl,
            'new' => $newUrl, 'thumb' => $newThumb, 'src' => $pr['src']['p'], 'moved' => $moved)) . "\n", FILE_APPEND);
        $m['pairs'][$id]['done'] = true;
        $results[] = array('id' => $id, 'ok' => true, 'new' => $newUrl, 'kept' => $moved !== '');
    }
    og_write($og . '/match.json', $m);
    if ($lock) { flock($lock, LOCK_UN); fclose($lock); }
    out(array('ok' => true, 'results' => $results));
}

/* ── purge : 옮겨 둔 예전 파일 비우기 ── */
function og_rm($dir) {
    $n = 0;
    foreach ((array)@scandir($dir) as $f) {
        if ($f === '.' || $f === '..') continue;
        $p = $dir . '/' . $f;
        if (is_dir($p) && !is_link($p)) { $n += og_rm($p); @rmdir($p); }
        elseif (@unlink($p)) $n++;
    }
    return $n;
}
function og_du($dir, &$files) {
    $s = 0;
    foreach ((array)@scandir($dir) as $f) {
        if ($f === '.' || $f === '..') continue;
        $p = $dir . '/' . $f;
        if (is_dir($p) && !is_link($p)) $s += og_du($p, $files);
        elseif ($f !== 'log.jsonl') { $s += (int)@filesize($p); $files++; }
    }
    return $s;
}
if ($act === 'purge') {
    if ($method !== 'POST') fail('POST 만 받습니다.', 405);
    $d = $dataDir . '/_replaced';
    $n = is_dir($d) ? og_rm($d) : 0;
    out(array('ok' => true, 'deleted' => $n));
}

/* ── status ── */
if ($act === 'status') {
    $want = og_read($og . '/want.json', array('items' => array()));
    $ix = og_read($og . '/index.json', array());
    $m = og_read($og . '/match.json', array());
    $files = 0; $bytes = is_dir($dataDir . '/_replaced') ? og_du($dataDir . '/_replaced', $files) : 0;
    $hashed = 0; foreach ($want['items'] as $it) if ($it['hash'] !== null) $hashed++;
    out(array('ok' => true, 'want' => array('total' => count($want['items']), 'hashed' => $hashed),
              'index' => $ix, 'match' => isset($m['counts']) ? $m['counts'] : null,
              'replaced' => array('files' => $files, 'bytes' => $bytes)));
}

fail('알 수 없는 요청입니다.', 404);
