/* 원본 사진 자동 교체 — 나스에 있는 원본 폴더를 훑어 예전 저화질 사진을 원본으로 바꾼다 (운영진 전용)
   서버 쪽은 api.php?orig=… (orig.php). 여기서는 단계를 순서대로 부르고 결과를 눈으로 확인하게 해 준다. */
(function () {
  var h = UI.h;
  window.PAGES = window.PAGES || {};

  async function api(q, body) {
    var opt = { credentials: 'same-origin', cache: 'no-store' };
    if (body !== undefined) {
      opt.method = 'POST';
      opt.headers = { 'Content-Type': 'application/json' };
      opt.body = JSON.stringify(body);
    }
    var r = await fetch('api.php?orig=' + q, opt);
    var j = await r.json().catch(function () { return null; });
    if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || ('요청 실패 (' + r.status + ')'));
    return j;
  }
  function sizeText(n) {
    return n >= 1048576 ? (Math.round(n / 104857.6) / 10) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';
  }

  PAGES.originals = function (view) {
    view.appendChild(h('div.card',
      h('h2', { text: '원본 사진 자동 교체' }),
      h('p.small', { text: '나스에 있는 원본 사진 폴더를 훑어, 예전에 줄여서 올라간 사진과 같은 사진을 찾아 원본으로 바꿉니다. 사진 내용을 보고 짝을 찾으므로 파일 이름이 달라도 됩니다.' }),
      h('p.tiny.muted', { text: '바꾸기 전에 짝을 눈으로 확인할 수 있고, 바뀐 예전 사진은 지우지 않고 나스의 data/_replaced 폴더에 따로 보관합니다.' }),
      h('a.btn.sm', { href: '#/settings', text: '← 설정으로' })));

    if (!SG.isAdmin()) { view.appendChild(h('div.card', h('p', { text: '운영진만 쓸 수 있습니다.' }))); return; }
    if (SG.mode !== 'server') { view.appendChild(h('div.card', h('p', { text: '나스 저장일 때만 쓸 수 있습니다.' }))); return; }

    var busy = false;
    var rootIn = h('input', { type: 'text', placeholder: '예) /volume1/photo', style: 'width:100%' });
    try { rootIn.value = localStorage.getItem('sg.origroot') || ''; } catch (e) { }
    var check = h('div.small', { style: 'margin-top:6px' });
    var hints = h('div.row', { style: 'flex-wrap:wrap;gap:6px;margin-top:8px' });
    var freshCb = h('input', { type: 'checkbox' });
    var go = h('button.btn.pri', { type: 'button', text: '찾기 시작' });
    var prog = h('div', { style: 'margin-top:10px' });
    var out = h('div');

    view.appendChild(h('div.card',
      h('h2', { text: '1. 원본 사진이 든 폴더' }),
      UI.field('나스 경로', rootIn, '나스에서 사진이 들어 있는 폴더의 경로입니다. 하위 폴더까지 전부 훑습니다.'),
      h('div.row', { style: 'margin-top:8px' },
        h('button.btn.sm', { type: 'button', text: '이 폴더 읽을 수 있는지 확인', onclick: doCheck })),
      check, hints,
      h('label', { style: 'display:flex;gap:6px;align-items:center;margin-top:10px' }, freshCb,
        h('span.small', { text: '지난번 훑은 기록을 버리고 처음부터 다시 훑기' })),
      h('div.row', { style: 'margin-top:12px' }, go), prog));
    view.appendChild(out);
    var tail = h('div'); view.appendChild(tail);

    function setCheck(ok, msg) {
      check.className = 'small ' + (ok ? '' : 'err');
      check.textContent = (ok ? '✓ ' : '✕ ') + msg;
    }
    async function doCheck() {
      var v = rootIn.value.trim();
      if (!v) { setCheck(false, '경로를 적어 주세요.'); return false; }
      try {
        var j = await api('roots&path=' + encodeURIComponent(v));
        if (j.usable) { setCheck(true, '읽을 수 있습니다 — ' + j.path); try { localStorage.setItem('sg.origroot', j.path); } catch (e) { } return true; }
        setCheck(false, j.reason); return false;
      } catch (e) { setCheck(false, e.message); return false; }
    }
    api('roots').then(function (j) {
      (j.roots || []).forEach(function (r) {
        hints.appendChild(h('button.btn.sm', { type: 'button', title: r.usable ? '읽을 수 있음' : r.reason,
          text: (r.usable ? '✓ ' : '✕ ') + r.path, onclick: function () { rootIn.value = r.path; doCheck(); } }));
      });
      if (!j.imagick) setCheck(false, '나스 PHP 에 Imagick 이 꺼져 있어 쓸 수 없습니다. phpcheck.php 를 확인하세요.');
    }).catch(function () { });

    function bar(label, cur, tot) {
      var pct = tot ? Math.min(100, Math.round(cur * 100 / tot)) : 0;
      return h('div', { style: 'margin:6px 0' },
        h('div.tiny.muted', { text: label + ' ' + cur + ' / ' + tot }),
        h('div', { style: 'height:8px;border-radius:4px;background:rgba(127,127,127,.25);overflow:hidden' },
          h('div', { style: 'height:100%;width:' + pct + '%;background:var(--accent,#3b82f6)' })));
    }
    function say(a, b) { prog.textContent = ''; if (a) prog.appendChild(a); if (b) prog.appendChild(b); }

    go.onclick = async function () {
      if (busy) return;
      if (!(await doCheck())) return;
      busy = true; go.disabled = true; out.textContent = '';
      try {
        /* 1) 예전 사진 지문 */
        var w = await api('want&reset=1');
        while (!w.finished) { say(bar('예전 사진 지문 계산', w.hashed + w.missing, w.total)); w = await api('want'); }
        if (!w.total) { say(h('p', { text: '교체할 예전 사진이 없습니다. 모두 이미 원본이거나 사진이 없습니다.' })); return; }
        /* 2) 폴더 훑기 */
        say(h('div.tiny.muted', { text: '원본 폴더의 파일 목록을 만드는 중… (사진이 많으면 몇 분 걸릴 수 있습니다)' }));
        var s0 = await api('start', { root: rootIn.value.trim(), fresh: freshCb.checked });
        var st = { cursor: 0, total: s0.total, cands: 0, finished: s0.total === 0 };
        while (!st.finished) {
          say(bar('원본 폴더 훑는 중', st.cursor, st.total), h('div.tiny.muted', { text: '닮을 만한 사진 ' + st.cands + '장 찾음 · 이 창을 닫아도 나중에 이어서 할 수 있습니다' }));
          st = await api('step', {});
        }
        /* 3) 짝짓기 */
        say(h('div.tiny.muted', { text: '짝을 맞추는 중…' }));
        var m = await api('match');
        say(h('div.tiny.muted', { text: '훑기 끝 — 예전 사진 ' + w.total + '장 중 짝을 찾은 것 ' + (m.counts.sure + m.counts.unsure) + '장' }));
        showResults(m);
      } catch (e) {
        say(h('p.err', { text: '중간에 멈췄습니다 — ' + e.message }), h('p.tiny.muted', { text: '다시 "찾기 시작" 을 누르면 이어서 합니다.' }));
      } finally { busy = false; go.disabled = false; drawTail(); }
    };

    /* ── 결과 ── */
    function showResults(m) {
      out.textContent = '';
      var pairs = m.pairs || [], none = m.none || [];
      var rows = {}, boxes = {};
      var sel = h('button.btn.pri', { type: 'button', text: '선택한 0장 바꾸기' });
      function count() { var n = 0; Object.keys(boxes).forEach(function (k) { if (boxes[k].checked && !boxes[k].disabled) n++; }); sel.textContent = '선택한 ' + n + '장 바꾸기'; sel.disabled = !n; return n; }

      function row(pr) {
        var cb = h('input', { type: 'checkbox', checked: pr.grade === 'sure', onchange: count });
        boxes[pr.id] = cb;
        var st = h('span.tiny', { style: 'display:block;margin-top:4px' });
        var r = h('label', { style: 'display:flex;gap:8px;align-items:flex-start;padding:8px 0;border-top:1px solid rgba(127,127,127,.25)' },
          cb,
          h('img', { src: SG.src(pr.old.url), alt: '', loading: 'lazy', style: 'width:96px;height:96px;object-fit:contain;border-radius:8px;background:rgba(127,127,127,.12);flex:none' }),
          h('span', { text: '→', style: 'align-self:center' }),
          h('img', { src: 'api.php?orig=src&i=' + pr.id, alt: '', loading: 'lazy', style: 'width:96px;height:96px;object-fit:contain;border-radius:8px;background:rgba(127,127,127,.12);flex:none' }),
          h('span', { style: 'flex:1;min-width:0' },
            h('span.small', { text: pr.old.label || '(모임 정보 없음)', style: 'display:block' }),
            h('span.tiny.muted', { style: 'display:block', text: pr.old.w + '×' + pr.old.h + ' → ' + pr.src.w + '×' + pr.src.h + ' · ' + sizeText(pr.src.s)
              + (pr.src.t ? ' · 촬영 ' + pr.src.t : '') + (pr.old.by ? ' · ' + pr.old.by + ' 올림' : '') }),
            h('span.tiny.muted', { style: 'display:block;word-break:break-all', text: pr.src.p }),
            pr.reason ? h('span.tiny.err', { style: 'display:block', text: pr.reason }) : null,
            st));
        rows[pr.id] = { el: r, st: st };
        return r;
      }

      var sure = pairs.filter(function (p) { return p.grade === 'sure'; });
      var uns = pairs.filter(function (p) { return p.grade !== 'sure'; });
      var bulk = h('div.row', { style: 'gap:6px;flex-wrap:wrap;margin:8px 0' },
        h('button.btn.sm', { type: 'button', text: '확실한 것 전부 선택', onclick: function () { sure.forEach(function (p) { if (!boxes[p.id].disabled) boxes[p.id].checked = true; }); count(); } }),
        h('button.btn.sm', { type: 'button', text: '전부 해제', onclick: function () { Object.keys(boxes).forEach(function (k) { boxes[k].checked = false; }); count(); } }));

      var card = h('div.card',
        h('h2', { text: '2. 찾은 결과' }),
        h('p.small', { text: '확실 ' + m.counts.sure + '장 · 애매 ' + m.counts.unsure + '장 · 못 찾음 ' + m.counts.none + '장'
          + (m.counts.noPrint ? ' · 예전 파일을 못 열어 건너뜀 ' + m.counts.noPrint + '장' : '') }),
        h('p.tiny.muted', { text: '왼쪽이 지금 올라가 있는 사진, 오른쪽이 나스에서 찾은 원본입니다. 같은 사진인지 눈으로 보고 바꿀 것만 체크해 두세요. 애매한 것은 기본으로 체크가 꺼져 있습니다.' }),
        bulk);
      if (sure.length) { card.appendChild(h('h3', { text: '확실 (' + sure.length + ')', style: 'margin:14px 0 0' })); sure.forEach(function (p) { card.appendChild(row(p)); }); }
      if (uns.length) { card.appendChild(h('h3', { text: '애매 (' + uns.length + ') — 눈으로 확인', style: 'margin:18px 0 0' })); uns.forEach(function (p) { card.appendChild(row(p)); }); }
      if (!pairs.length) card.appendChild(h('p', { text: '짝을 찾은 사진이 없습니다.' }));
      card.appendChild(h('div.row', { style: 'margin-top:14px;position:sticky;bottom:8px' }, sel));
      out.appendChild(card);

      if (none.length) {
        var nc = h('div.card', h('h2', { text: '원본을 못 찾은 사진 (' + none.length + ')' }),
          h('p.tiny.muted', { text: '이 폴더에는 같은 사진의 원본이 없었습니다. 폰에만 있거나 다른 폴더에 있을 수 있습니다. 다른 폴더를 골라 다시 찾아볼 수 있습니다.' }));
        none.slice(0, 60).forEach(function (n) {
          nc.appendChild(h('div', { style: 'display:flex;gap:8px;align-items:center;padding:4px 0' },
            h('img', { src: SG.src(n.url), alt: '', loading: 'lazy', style: 'width:48px;height:48px;object-fit:cover;border-radius:6px' }),
            h('span.tiny.muted', { text: (n.label || '') + ' · ' + n.w + '×' + n.h + (n.by ? ' · ' + n.by : '') })));
        });
        if (none.length > 60) nc.appendChild(h('p.tiny.muted', { text: '… 외 ' + (none.length - 60) + '장' }));
        out.appendChild(nc);
      }

      sel.onclick = function () {
        var ids = Object.keys(boxes).filter(function (k) { return boxes[k].checked && !boxes[k].disabled; }).map(Number);
        if (!ids.length) return;
        UI.confirm(ids.length + '장을 원본으로 바꿉니다. 예전 사진은 나스의 data/_replaced 폴더로 옮겨 보관되고(지워지지 않음), 모임 기록에는 원본이 들어갑니다. 진행할까요?',
          function () { run(ids); }, '바꾸기');
      };

      async function run(ids) {
        if (busy) return; busy = true; sel.disabled = true;
        var ok = 0, bad = 0;
        try {
          for (var i = 0; i < ids.length; i += 5) {
            var chunk = ids.slice(i, i + 5);
            say(bar('원본으로 바꾸는 중', i, ids.length));
            var j = await api('apply', { ids: chunk });
            j.results.forEach(function (r) {
              var row = rows[r.id]; if (!row) return;
              if (r.ok) { ok++; row.st.className = 'tiny'; row.st.textContent = '✓ 원본으로 바꿨습니다'; boxes[r.id].checked = false; boxes[r.id].disabled = true; row.el.style.opacity = '.55'; }
              else { bad++; row.st.className = 'tiny err'; row.st.textContent = '✕ ' + r.msg; }
            });
          }
        } catch (e) { say(h('p.err', { text: '중간에 멈췄습니다 — ' + e.message }), h('p.tiny.muted', { text: '여기까지 바뀐 것은 그대로 적용돼 있습니다.' })); }
        say(h('p', { text: '끝났습니다 — ' + ok + '장 바꿈' + (bad ? ', ' + bad + '장은 건너뜀(각 줄에 이유 표시)' : '') }));
        UI.toast && UI.toast(ok + '장을 원본으로 바꿨습니다');
        busy = false; count(); drawTail();
      }
      count();
    }

    /* ── 보관 중인 예전 파일 ── */
    function drawTail() {
      api('status').then(function (j) {
        tail.textContent = '';
        var r = j.replaced || { files: 0, bytes: 0 };
        var card = h('div.card', h('h2', { text: '바뀐 예전 사진 보관함' }));
        if (!r.files) { card.appendChild(h('p.small.muted', { text: '보관 중인 예전 사진이 없습니다.' })); tail.appendChild(card); return; }
        card.appendChild(h('p.small', { text: '예전 사진 ' + r.files + '장(' + sizeText(r.bytes) + ')을 나스의 data/_replaced 폴더에 보관 중입니다. 원본으로 잘 바뀐 걸 확인한 뒤에 비우면 용량이 줄어듭니다. 비우면 되돌릴 수 없습니다.' }));
        card.appendChild(h('button.btn.sm.danger', { type: 'button', text: '보관 중인 예전 사진 비우기', onclick: function () {
          UI.confirm('예전 사진 ' + r.files + '장을 나스에서 완전히 지웁니다. 되돌릴 수 없습니다. 정말 지울까요?', async function () {
            try { var d = await api('purge', {}); UI.toast && UI.toast(d.deleted + '개를 지웠습니다'); } catch (e) { alert(e.message); }
            drawTail();
          }, '완전히 지우기');
        } }));
        tail.appendChild(card);
      }).catch(function () { });
    }
    drawTail();
  };
})();
