<?php
/* 사구회 — 엑셀에서 뽑은 회비 납입 현황을 한 번에 넣는 페이지.
 * data/dues.json 을 채우고, 회원 가입일과 연도별 월회비만 보태 넣는다.
 * 회장·총무·유류비 단가 같은 기존 설정은 건드리지 않는다.
 * 다 넣고 나면 이 파일은 지워도 된다. */

$dir     = dirname(__FILE__);
$dataDir = $dir . '/data';
$srcFile = $dir . '/seed/dues-import.json';
$msg = ''; $type = ''; $lines = array();

function h($s) { return htmlspecialchars($s, ENT_QUOTES, 'UTF-8'); }
function jwrite($path, $data) {
    $f = 0;
    if (defined('JSON_UNESCAPED_UNICODE')) $f = $f | JSON_UNESCAPED_UNICODE;
    if (defined('JSON_PRETTY_PRINT'))      $f = $f | JSON_PRETTY_PRINT;
    return @file_put_contents($path, json_encode($data, $f)) !== false;
}
function jread($path) {
    if (!is_file($path)) return null;
    $v = json_decode((string)@file_get_contents($path), true);
    return is_array($v) ? $v : null;
}

$src = jread($srcFile);
$cur = jread($dataDir . '/dues.json');
$curYears = ($cur && isset($cur['years'])) ? count($cur['years']) : 0;

if ($_SERVER['REQUEST_METHOD'] === 'POST' && $src && isset($src['years'])) {
    if (!is_dir($dataDir)) @mkdir($dataDir, 0775, true);

    /* 이미 있던 회비 기록은 날짜를 붙여 백업 */
    if (is_file($dataDir . '/dues.json')) {
        $bak = $dataDir . '/_backup';
        if (!is_dir($bak)) @mkdir($bak, 0775, true);
        @copy($dataDir . '/dues.json', $bak . '/dues-가져오기전-' . date('Ymd-His') . '.json');
        $lines[] = '기존 회비 기록을 data/_backup 에 백업했습니다.';
    }

    if (!jwrite($dataDir . '/dues.json', $src)) {
        $msg = 'data/dues.json 을 쓰지 못했습니다. 폴더 쓰기 권한을 확인해 주세요.'; $type = 'no';
    } else {
        $tot = 0; $ycnt = 0;
        foreach ($src['years'] as $y => $book) {
            $ycnt++;
            foreach ($book as $row) foreach ($row as $a) $tot += (int)$a;
        }
        $lines[] = $ycnt . '개 연도 · 합계 ' . number_format($tot) . '원을 넣었습니다.';

        /* 회원 가입일 — 비어 있을 때만 채운다 */
        $joins = isset($src['_joinedAt']) ? $src['_joinedAt'] : array('송창순' => '2022-04-01');
        $mem = jread($dataDir . '/members.json');
        if (is_array($mem)) {
            $n = 0;
            foreach ($mem as $i => $m) {
                $nm = isset($m['name']) ? $m['name'] : '';
                if (isset($joins[$nm]) && empty($m['joinedAt'])) { $mem[$i]['joinedAt'] = $joins[$nm]; $n++; }
            }
            if ($n && jwrite($dataDir . '/members.json', $mem))
                $lines[] = '회원 ' . $n . '명의 가입일을 채웠습니다. (가입 전 달은 미납으로 세지 않습니다)';
        }

        /* 연도별 월회비 — 이미 적어 둔 해는 그대로 둔다 */
        $set = jread($dataDir . '/settings.json');
        if (!is_array($set)) $set = array();
        if (!isset($set['dueYearly']) || !is_array($set['dueYearly'])) $set['dueYearly'] = array();
        $added = 0;
        for ($y = 2006; $y <= 2023; $y++) {
            if (!isset($set['dueYearly'][(string)$y])) { $set['dueYearly'][(string)$y] = 30000; $added++; }
        }
        if (!isset($set['monthlyDue']) || !$set['monthlyDue']) $set['monthlyDue'] = 50000;
        if (jwrite($dataDir . '/settings.json', $set) && $added)
            $lines[] = $added . '개 연도의 월회비를 3만원으로 설정했습니다. (2024년부터는 5만원 그대로)';
        $lines[] = '회장·총무·유류비 단가 등 다른 설정은 손대지 않았습니다.';

        $msg = '회비 납입 현황을 넣었습니다.'; $type = 'ok';
        $cur = jread($dataDir . '/dues.json');
        $curYears = count($cur['years']);
    }
}

$sitePath = preg_replace('#[^/]*$#', '', strtok(isset($_SERVER['REQUEST_URI']) ? $_SERVER['REQUEST_URI'] : '/', '?'));
$srcYears = ($src && isset($src['years'])) ? count($src['years']) : 0;
$srcTot = 0;
if ($src && isset($src['years'])) foreach ($src['years'] as $book) foreach ($book as $row) foreach ($row as $a) $srcTot += (int)$a;
?><!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>회비 가져오기</title>
<link rel="stylesheet" href="assets/app.css?v=13">
</head>
<body>
<main class="view" style="max-width:620px">
  <h1 style="font-size:20px">회비 납입 현황 가져오기</h1>
  <p class="small muted">엑셀 장부(2015~2026)에서 뽑은 월별 회비 납입 기록을 사이트에 넣습니다.
     한 번만 누르면 되고, 끝나면 이 파일은 지워도 됩니다.</p>

  <?php if ($msg !== ''): ?>
    <div class="card" style="border-color:var(--<?php echo $type === 'ok' ? 'ok' : 'no'; ?>)">
      <b><?php echo h($msg); ?></b>
      <?php if ($lines): ?><ul class="small" style="margin:8px 0 0 18px">
        <?php foreach ($lines as $l): ?><li><?php echo h($l); ?></li><?php endforeach; ?>
      </ul><?php endif; ?>
    </div>
  <?php endif; ?>

  <div class="card">
    <h2 style="font-size:16px">넣을 내용</h2>
    <?php if (!$src): ?>
      <p class="small" style="color:var(--no)">seed/dues-import.json 파일이 없습니다. 업데이트 파일을 다시 올려 주세요.</p>
    <?php else: ?>
      <table style="font-size:13px">
        <tbody>
          <tr><td class="name">연도</td><td><?php echo $srcYears; ?>개 (2015~2026)</td></tr>
          <tr><td class="name">합계</td><td><?php echo number_format($srcTot); ?>원</td></tr>
          <tr><td class="name">지금 사이트</td><td><?php echo $curYears ? $curYears . '개 연도 기록 있음' : '비어 있음'; ?></td></tr>
        </tbody>
      </table>
      <p class="tiny muted" style="margin-top:10px">모임 기록·정산 신청·사진은 건드리지 않습니다.
         기존 회비 기록이 있으면 data/_backup 에 백업한 뒤 덮어씁니다.</p>
      <form method="post" style="margin-top:12px">
        <button class="btn pri" type="submit">회비 기록 넣기</button>
      </form>
    <?php endif; ?>
  </div>

  <p class="small"><a href="<?php echo h($sitePath); ?>#/dues">회비 현황 보러 가기</a></p>
</main>
</body>
</html>
