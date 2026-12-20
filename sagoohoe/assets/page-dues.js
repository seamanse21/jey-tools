/* 회비 현황 — 연도별 · 회원별 · 월별 납입 표 */
(function () {
  var h = UI.h;
  var MONTHS = [1,2,3,4,5,6,7,8,9,10,11,12];

  function dueOf(year) {
    var s = SG.db.settings;
    var ex = s.dueYearly && s.dueYearly[String(year)];
    return ex ? +ex : +s.monthlyDue || 0;
  }
  function yearBook(year) {
    var y = SG.db.dues.years;
    if (!y[String(year)]) y[String(year)] = {};
    return y[String(year)];
  }
  function cellAmt(year, mid, m) {
    var b = SG.db.dues.years[String(year)];
    return (b && b[mid] && +b[mid][String(m)]) || 0;
  }
  function setCell(year, mid, m, amt) {
    var b = yearBook(year);
    if (!b[mid]) b[mid] = {};
    if (amt > 0) b[mid][String(m)] = amt; else delete b[mid][String(m)];
    SG.save('dues');
  }
  function memberTotal(year, mid) {
    return MONTHS.reduce(function (s, m) { return s + cellAmt(year, mid, m); }, 0);
  }
  function monthTotal(year, m) {
    return SG.db.members.reduce(function (s, mb) { return s + cellAmt(year, mb.id, m); }, 0);
  }
  function spendOf(year) {
    var sp = SG.db.dues.spend || (SG.db.dues.spend = {});
    if (!sp[String(year)]) sp[String(year)] = { summer: 0, winter: 0, etc: 0, note: '' };
    return sp[String(year)];
  }
  function spendSum(year) {
    var s = spendOf(year);
    return (+s.summer || 0) + (+s.winter || 0) + (+s.etc || 0);
  }
  function grandTotal() {
    var t = 0, years = SG.db.dues.years;
    for (var y in years) for (var mid in years[y]) for (var m in years[y][mid]) t += +years[y][mid][m] || 0;
    return t;
  }

  window.PAGES = window.PAGES || {};
  window.PAGES.dues = function (view, params) {
    var now = new Date();
    var members = SG.db.members.slice().sort(function (a, b) {
      return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
    });
    var startY = +SG.db.settings.startYear || 2006;
    var year = +(params.y || sessionStorage.getItem('sg.year') || now.getFullYear());
    if (year < startY) year = startY;
    sessionStorage.setItem('sg.year', year);

    if (!members.length) {
      view.appendChild(h('div.card', h('div.empty', '회원 명단이 아직 없습니다. ',
        h('a', { href: '#/settings', text: '설정에서 회원을 먼저 등록' }), '해 주세요.')));
      return;
    }

    var admin = SG.isAdmin();
    var due = dueOf(year);
    // '미납'은 이미 지난 달까지만 센다. 올해라면 이번 달까지, 지난해면 12개월, 내년이면 0.
    var elapsed = year < now.getFullYear() ? 12 : (year === now.getFullYear() ? now.getMonth() + 1 : 0);

    /* 가입 전 달은 회비 대상이 아니다 (가입일이 적힌 회원만 해당) */
    function fromMonth(mb) {
      var m = String(mb.joinedAt || '').match(/^(\d{4})-(\d{2})/);
      if (!m) return 1;
      var jy = +m[1], jm = +m[2];
      if (year < jy) return 13;
      if (year > jy) return 1;
      return jm;
    }
    function countMonths(mb, upto) {
      var f = fromMonth(mb), n = 0;
      for (var m = 1; m <= upto; m++) if (m >= f) n++;
      return n;
    }
    function dutyOf(mb) { return due * countMonths(mb, elapsed); }
    function targetOf(mb) { return due * countMonths(mb, 12); }
    var years = [];
    for (var y = now.getFullYear() + 1; y >= startY; y--) years.push(y);

    /* ── 머리말 ── */
    var head = h('div.card',
      h('div.spread',
        h('div.row',
          h('button.btn.sm', { text: '‹', title: '이전 해', onclick: function () { go(year - 1); } }),
          UI.select(years, year, function (v) { go(+v); }, { style: 'width:110px;font-weight:700' }),
          h('button.btn.sm', { text: '›', title: '다음 해', onclick: function () { go(year + 1); } }),
          h('span.tiny.muted', { text: '월 회비 ' + UI.money(due) })
        ),
        h('div.row',
          h('button.btn.sm', { text: '미납 현황 복사', onclick: copyUnpaid }),
          h('button.btn.sm', { text: '인쇄', onclick: function () { window.print(); } })
        )
      )
    );
    view.appendChild(head);

    function go(y) { location.hash = '#/dues?y=' + y; }

    /* ── 요약 ── */
    var shouldPay = members.reduce(function (s, m) { return s + targetOf(m); }, 0);
    var dutyAll = members.reduce(function (s, m) { return s + dutyOf(m); }, 0);
    var paid = members.reduce(function (s, m) { return s + memberTotal(year, m.id); }, 0);
    function unpaidAll() {
      return members.reduce(function (s, m) {
        return s + Math.max(0, dutyOf(m) - memberTotal(year, m.id));
      }, 0);
    }
    function summaryCards(p) {
      return [
        UI.stat(year + '년 납입액', UI.money(p)),
        UI.stat(year + '년 목표', UI.money(shouldPay), (shouldPay ? Math.round(p / shouldPay * 100) : 0) + '%'),
        UI.stat('지금까지 미납', UI.money(unpaidAll()), elapsed + '개월분 기준'),
        UI.stat('전체 누적 회비', UI.money(grandTotal()), startY + '년부터')
      ];
    }
    var summary = h('div.grid.g3', { style: 'margin-bottom:14px' }, summaryCards(paid));
    view.appendChild(summary);

    /* ── 표 ── */
    var tbl = h('table');
    var thr = h('tr', h('th.name', { text: '회원' }));
    MONTHS.forEach(function (m) {
      thr.appendChild(h('th', admin ? {
        text: m + '월', title: '클릭하면 ' + m + '월 전원 납입/해제',
        style: 'cursor:pointer',
        onclick: function () { toggleMonth(m); }
      } : { text: m + '월' }));
    });
    thr.appendChild(h('th', { text: '합계' }));
    thr.appendChild(h('th', { text: '미납', title: '가입 이후 ' + elapsed + '월까지를 기준으로 모자란 금액' }));
    tbl.appendChild(h('thead', thr));

    var tbody = h('tbody');
    members.forEach(function (mb) {
      var tr = h('tr', { 'data-mid': mb.id });
      tr.appendChild(h('td.name', admin ? {
        text: mb.name, title: '클릭하면 ' + mb.name + ' 12개월 전체 납입/해제',
        style: 'cursor:pointer', onclick: function () { toggleRow(mb.id); }
      } : { text: mb.name }));
      MONTHS.forEach(function (m) { tr.appendChild(h('td', cellBtn(mb, m))); });
      tr.appendChild(h('td', { class: 'sum', text: UI.num(memberTotal(year, mb.id)) }));
      tr.appendChild(h('td', { class: 'rest', text: UI.num(Math.max(0, dutyOf(mb) - memberTotal(year, mb.id))) }));
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);

    var tfr = h('tr', h('td.name', { text: '월 합계' }));
    MONTHS.forEach(function (m) { tfr.appendChild(h('td', { 'data-mtot': m, text: UI.num(monthTotal(year, m)) })); });
    tfr.appendChild(h('td', { 'data-gtot': 1, text: UI.num(paid) }));
    tfr.appendChild(h('td', { text: '' }));
    tbl.appendChild(h('tfoot', tfr));

    view.appendChild(h('div.card',
      h('div.spread', h('div.row', h('h2', { text: year + '년 회비 납입 현황' }),
          h('button.btn.sm', { text: '이미지로 복사', title: '단톡방 공지용 — 표 전체를 이미지로 만듭니다', 'data-act': 'img', onclick: copyImage })),
        h('span.tiny.muted', { text: admin
          ? '칸을 누르면 납입 처리 · 꾹 누르거나 더블클릭하면 금액 직접 입력'
          : '보기 전용입니다. 회비 입력은 운영진이 합니다.' })),
      h('div.scroll', { style: 'max-height:62vh' }, tbl)
    ));

    function cellBtn(mb, m) {
      var amt = cellAmt(year, mb.id, m);
      var future = (year > now.getFullYear()) || (year === now.getFullYear() && m > now.getMonth() + 1);
      var before = m < fromMonth(mb);
      if (before && !amt) {
        return h('button', { class: 'cell na', disabled: true, 'data-m': m, 'data-mid': mb.id,
          text: '–', title: mb.name + ' — 가입 전' });
      }
      var cls = 'cell' + (amt >= due && amt > 0 ? ' paid' : amt > 0 ? ' part' : future ? ' future' : '');
      var attrs = {
        class: cls, 'data-m': m, 'data-mid': mb.id,
        text: amt > 0 ? (amt === due ? '✓' : UI.num(Math.round(amt / 10000)) + '만') : '·',
        title: mb.name + ' ' + year + '년 ' + m + '월' + (amt ? ' — ' + UI.money(amt) : ' — 미납')
      };
      if (!admin) { attrs.disabled = true; attrs.style = 'cursor:default'; return h('button', attrs); }
      attrs.onclick = function () {
        var cur = cellAmt(year, mb.id, m);
        setCell(year, mb.id, m, cur > 0 ? 0 : due); refresh();
      };
      attrs.ondblclick = function (e) { e.preventDefault(); askAmount(mb, m); };
      attrs.oncontextmenu = function (e) { e.preventDefault(); askAmount(mb, m); };
      var b = h('button', attrs);
      var t;
      b.addEventListener('touchstart', function () { t = setTimeout(function () { askAmount(mb, m); }, 600); }, { passive: true });
      ['touchend', 'touchmove', 'touchcancel'].forEach(function (ev) { b.addEventListener(ev, function () { clearTimeout(t); }); });
      return b;
    }

    function askAmount(mb, m) {
      var inp = h('input', { type: 'number', step: 10000, value: cellAmt(year, mb.id, m) || due, inputmode: 'numeric' });
      UI.modal(mb.name + ' · ' + year + '년 ' + m + '월 회비',
        UI.field('납입 금액 (원)', inp, '0 을 넣으면 미납으로 돌아갑니다'),
        [{ label: '취소' }, {
          label: '저장', cls: 'pri', run: function () {
            setCell(year, mb.id, m, UI.parseNum(inp.value)); refresh();
          }
        }]);
    }
    function toggleMonth(m) {
      var allPaid = members.every(function (mb) { return cellAmt(year, mb.id, m) > 0; });
      members.forEach(function (mb) { setCell(year, mb.id, m, allPaid ? 0 : due); });
      refresh(); UI.toast(m + '월 ' + (allPaid ? '전원 미납 처리' : '전원 납입 처리'));
    }
    function toggleRow(mid) {
      var allPaid = MONTHS.every(function (m) { return cellAmt(year, mid, m) > 0; });
      MONTHS.forEach(function (m) { setCell(year, mid, m, allPaid ? 0 : due); });
      refresh();
    }

    function refresh() {
      var p = 0;
      members.forEach(function (mb) {
        var tr = tbody.querySelector('tr[data-mid="' + mb.id + '"]');
        MONTHS.forEach(function (m) {
          var amt = cellAmt(year, mb.id, m);
          var b = tr.querySelector('button[data-m="' + m + '"]');
          if (b.classList.contains('na') && !amt) return;
          var future = (year > now.getFullYear()) || (year === now.getFullYear() && m > now.getMonth() + 1);
          b.className = 'cell' + (amt >= due && amt > 0 ? ' paid' : amt > 0 ? ' part' : future ? ' future' : '');
          b.textContent = amt > 0 ? (amt === due ? '✓' : UI.num(Math.round(amt / 10000)) + '만') : '·';
          b.title = mb.name + ' ' + year + '년 ' + m + '월' + (amt ? ' — ' + UI.money(amt) : ' — 미납');
        });
        var tot = memberTotal(year, mb.id); p += tot;
        tr.querySelector('.sum').textContent = UI.num(tot);
        tr.querySelector('.rest').textContent = UI.num(Math.max(0, dutyOf(mb) - tot));
      });
      MONTHS.forEach(function (m) { tfr.querySelector('[data-mtot="' + m + '"]').textContent = UI.num(monthTotal(year, m)); });
      tfr.querySelector('[data-gtot]').textContent = UI.num(p);
      summary.textContent = '';
      summaryCards(p).forEach(function (s) { summary.appendChild(s); });
    }

    function copyUnpaid() {
      var lines = ['[사구회 ' + year + '년 회비 현황]', '월 회비 ' + UI.money(due), ''];
      var any = false;
      members.forEach(function (mb) {
        var miss = MONTHS.filter(function (m) {
          if (year === now.getFullYear() && m > now.getMonth() + 1) return false;
          if (m < fromMonth(mb)) return false;
          return cellAmt(year, mb.id, m) < due;
        });
        if (miss.length) {
          any = true;
          lines.push('· ' + mb.name + ' — ' + miss.join(', ') + '월 미납 (' +
            UI.money(miss.reduce(function (s, m) { return s + (due - cellAmt(year, mb.id, m)); }, 0)) + ')');
        }
      });
      if (!any) lines.push('지금까지 전원 완납입니다. 👏');
      UI.copy(lines.join('\n'));
    }

    /* ── 표를 이미지(PNG)로 — 단톡방 공지용. 화면과 무관하게 항상 전체 표를 밝은 배경으로 그린다 ── */
    function makeImage() {
      var S = 2, W = 1080, PAD = 28, ROW = 46;
      var colName = 96, colM = 56, colSum = 128, colRest = 128;
      var tableW = colName + colM * 12 + colSum + colRest;
      var top = PAD + 74, H = top + ROW * (members.length + 2) + 42 + PAD;
      var c = document.createElement('canvas');
      c.width = W * S; c.height = H * S;
      var g = c.getContext('2d');
      g.scale(S, S);
      var F = "'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR','Noto Sans CJK KR',sans-serif";
      var C = { bg: '#ffffff', ink: '#15181d', dim: '#636b78', line: '#e3e6ec', head: '#f1f3f7',
        ok: '#0f8a4d', okBg: '#e5f6ec', no: '#c62828', noBg: '#fdeaea', part: '#9a6200', partBg: '#fff3d6', na: '#b6bcc8' };
      function man(n) { return String(Math.round(n / 1000) / 10).replace(/\.0$/, '') + '만'; }
      function font(w, px) { g.font = w + ' ' + px + 'px ' + F; }
      function text(t, x, y, color, align) { g.fillStyle = color; g.textAlign = align || 'center'; g.textBaseline = 'middle'; g.fillText(t, x, y); }
      function rr(x, y, w, hh, r, fill) {
        g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + hh, r); g.arcTo(x + w, y + hh, x, y + hh, r);
        g.arcTo(x, y + hh, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); g.fillStyle = fill; g.fill();
      }
      function check(cx, cy, color) {
        g.strokeStyle = color; g.lineWidth = 3; g.lineCap = 'round'; g.lineJoin = 'round';
        g.beginPath(); g.moveTo(cx - 7, cy + 1); g.lineTo(cx - 2, cy + 6); g.lineTo(cx + 8, cy - 6); g.stroke();
      }
      g.fillStyle = C.bg; g.fillRect(0, 0, W, H);

      /* 제목 */
      font('800', 30); text('사구회 ' + year + '년 회비 납입 현황', PAD, PAD + 18, C.ink, 'left');
      var d = new Date(), pad2 = function (x) { return String(x).padStart(2, '0'); };
      font('500', 15);
      text('월 회비 ' + UI.money(due) + '  ·  ' + d.getFullYear() + '.' + pad2(d.getMonth() + 1) + '.' + pad2(d.getDate()) + ' 기준',
        PAD, PAD + 52, C.dim, 'left');

      /* 열 가운데 x 좌표 */
      var x0 = PAD, mx = function (m) { return x0 + colName + colM * (m - 1) + colM / 2; };
      var sumX = x0 + colName + colM * 12 + colSum / 2, restX = x0 + colName + colM * 12 + colSum + colRest / 2;

      /* 머리줄 */
      rr(x0, top, tableW, ROW, 8, C.head);
      font('700', 14); text('회원', x0 + 14, top + ROW / 2, C.dim, 'left');
      MONTHS.forEach(function (m) { text(m + '월', mx(m), top + ROW / 2, C.dim); });
      text('합계', sumX, top + ROW / 2, C.dim); text('미납', restX, top + ROW / 2, C.dim);

      /* 회원 줄 */
      members.forEach(function (mb, i) {
        var y = top + ROW * (i + 1), cy = y + ROW / 2;
        g.fillStyle = C.line; g.fillRect(x0, y + ROW - 1, tableW, 1);
        font('700', 17); text(mb.name, x0 + 14, cy, C.ink, 'left');
        MONTHS.forEach(function (m) {
          var amt = cellAmt(year, mb.id, m), cx = mx(m);
          var future = (year > now.getFullYear()) || (year === now.getFullYear() && m > now.getMonth() + 1);
          if (m < fromMonth(mb) && !amt) { font('500', 15); text('–', cx, cy, C.na); return; }
          if (amt > 0 && amt === due) { rr(cx - 22, cy - 15, 44, 30, 8, C.okBg); check(cx, cy, C.ok); return; }
          if (amt > 0) { rr(cx - 22, cy - 15, 44, 30, 8, C.partBg); font('800', 14); text(man(amt), cx, cy, C.part); return; }
          if (!future) { rr(cx - 22, cy - 15, 44, 30, 8, C.noBg); font('700', 13); text('미납', cx, cy, C.no); return; }
          font('500', 15); text('·', cx, cy, C.na);
        });
        font('700', 16); text(UI.num(memberTotal(year, mb.id)), sumX, cy, C.ink);
        var rest = Math.max(0, dutyOf(mb) - memberTotal(year, mb.id));
        font(rest > 0 ? '800' : '500', 16); text(UI.num(rest), restX, cy, rest > 0 ? C.no : C.dim);
      });

      /* 월 합계 줄 */
      var ty = top + ROW * (members.length + 1), tcy = ty + ROW / 2;
      rr(x0, ty, tableW, ROW, 8, C.head);
      font('800', 15); text('월 합계', x0 + 14, tcy, C.ink, 'left');
      font('700', 13);
      MONTHS.forEach(function (m) {
        var t = monthTotal(year, m);
        text(t >= 10000 ? man(t) : (t ? UI.num(t) : '·'), mx(m), tcy, t ? C.ink : C.na);
      });
      var paidNow = members.reduce(function (sum, m) { return sum + memberTotal(year, m.id); }, 0);
      font('800', 16); text(UI.num(paidNow), sumX, tcy, C.ink);
      var restAll = members.reduce(function (s, m) { return s + Math.max(0, dutyOf(m) - memberTotal(year, m.id)); }, 0);
      text(restAll ? UI.num(restAll) : '0', restX, tcy, restAll ? C.no : C.dim);

      /* 맨 아래 한 줄 */
      font('600', 15);
      text('올해 납입 합계 ' + UI.money(paidNow) + (restAll ? '  ·  미납 합계 ' + UI.money(restAll) : '  ·  전원 완납'),
        PAD, ty + ROW + 26, restAll ? C.no : C.ok, 'left');
      return c;
    }

    function canvasBlob(c) {
      return new Promise(function (res, rej) { c.toBlob(function (b) { b ? res(b) : rej(new Error('toBlob')); }, 'image/png'); });
    }
    function imageName() {
      var d = new Date();
      return '사구회-회비현황-' + year + '-' + String(d.getMonth() + 1).padStart(2, '0') + '.png';
    }
    function copyImage() {
      var canvas;
      try { canvas = makeImage(); } catch (e) { UI.toast('이미지를 만들지 못했습니다'); return; }
      var blobP = canvasBlob(canvas);
      var canClip = window.ClipboardItem && navigator.clipboard && navigator.clipboard.write;
      if (canClip) {
        try {
          navigator.clipboard.write([new ClipboardItem({ 'image/png': blobP })]).then(
            function () { UI.toast('이미지를 복사했습니다. 단톡방에 붙여넣기 하세요'); },
            function () { blobP.then(showImage); });
          return;
        } catch (e) { /* 아래 미리보기로 */ }
      }
      blobP.then(showImage);
    }
    /* 클립보드를 못 쓰는 환경(HTTP 접속·카카오 인앱 등) — 미리보기 + 저장 */
    function showImage(blob) {
      var url = URL.createObjectURL(blob);
      var body = h('div',
        h('img', { src: url, alt: year + '년 회비 납입 현황', style: 'width:100%;height:auto;border:1px solid var(--line);border-radius:8px;background:#fff' }),
        h('p.small.muted', { style: 'margin-top:8px',
          text: '이 접속 방식에서는 바로 복사가 안 돼요. 아래 [이미지 저장] 을 누르거나, 폰은 이미지를 길게 눌러 저장·공유하세요. PC 는 이미지를 우클릭해서 복사해도 됩니다.' }));
      UI.modal(year + '년 회비 납입 현황 이미지', body, [
        { label: '닫기', run: function () { setTimeout(function () { URL.revokeObjectURL(url); }, 500); } },
        { label: '이미지 저장', cls: 'pri', run: function () {
          var a = h('a', { href: url, download: imageName() });
          document.body.appendChild(a); a.click(); a.remove();
          return false;
        } }
      ]);
    }

    /* ── 그 해 모임에 쓴 돈 ── */
    (function () {
      var sp = spendOf(year);
      var card = h('div.card');
      card.appendChild(h('div.spread',
        h('h2', { text: year + '년 모임 지출' }),
        h('span.tiny.muted', { text: admin ? '여름·겨울 모임에서 쓴 금액을 적어 두세요' : '운영진이 기록합니다' })));

      var line = h('div.grid.g3', { style: 'margin-top:10px' });
      function paint() {
        line.textContent = '';
        /* 아래 연도별 누적표의 지출 줄도 같이 고친다 */
        var cell = view.querySelector('[data-spend="' + year + '"]');
        if (cell) {
          var v = spendSum(year);
          cell.textContent = v ? '−' + UI.num(v) : '·';
          cell.className = v ? '' : 'muted';
        }
        var tcell = view.querySelector('[data-spend-total]');
        if (tcell) {
          var ysAll = Object.keys(SG.db.dues.years || {});
          var st = ysAll.reduce(function (s, y) { return s + spendSum(+y); }, 0);
          tcell.textContent = st ? '−' + UI.num(st) : '·';
        }
        var income = members.reduce(function (s, m) { return s + memberTotal(year, m.id); }, 0);
        [UI.stat('여름 모임', UI.money(sp.summer)),
         UI.stat('겨울 모임', UI.money(sp.winter)),
         UI.stat('기타 지출', UI.money(sp.etc)),
         UI.stat('그 해 남은 돈', UI.money(income - spendSum(year)), '회비 ' + UI.money(income) + ' − 지출 ' + UI.money(spendSum(year)))
        ].forEach(function (x) { line.appendChild(x); });
      }
      paint();
      card.appendChild(line);

      if (admin) {
        var mk = function (key, label, hint) {
          var i = h('input', { type: 'number', value: sp[key] || '', placeholder: '0',
            oninput: function () { sp[key] = UI.parseNum(i.value); SG.save('dues'); paint(); } });
          return UI.field(label, i, hint);
        };
        var noteI = h('input', { value: sp.note || '', placeholder: '예: 여름 고흥 1박2일 · 겨울 무주',
          oninput: function () { sp.note = noteI.value; SG.save('dues'); } });
        card.appendChild(h('div.grid.g2', { style: 'margin-top:12px' },
          mk('summer', '여름 모임 지출 (원)', '7월 첫째 주 모임'),
          mk('winter', '겨울 모임 지출 (원)', '11월 셋째 주 정기총회'),
          mk('etc', '기타 지출 (원)', '경조사·임시모임 등'),
          UI.field('메모', noteI)));
      } else if (sp.note) {
        card.appendChild(h('p.small.muted', { style: 'margin-top:10px', text: sp.note }));
      }
      view.appendChild(card);
    })();

    /* ── 연도별 누적 ── */
    var ys = Object.keys(SG.db.dues.years).sort();
    if (ys.length) {
      var t2 = h('table');
      t2.appendChild(h('thead', h('tr', h('th.name', { text: '회원' }),
        ys.map(function (y) { return h('th', { text: y }); }), h('th', { text: '누적' }))));
      var b2 = h('tbody');
      members.forEach(function (mb) {
        var row = h('tr', h('td.name', { text: mb.name }));
        var tot = 0;
        ys.forEach(function (y) {
          var v = memberTotal(+y, mb.id); tot += v;
          row.appendChild(h('td', { text: v ? UI.num(v) : '·', class: v ? '' : 'muted' }));
        });
        row.appendChild(h('td', { text: UI.num(tot), style: 'font-weight:700' }));
        b2.appendChild(row);
      });
      t2.appendChild(b2);
      var spendTotal = ys.reduce(function (s, y) { return s + spendSum(+y); }, 0);
      t2.appendChild(h('tfoot',
        h('tr', h('td.name', { text: '연 합계' }),
          ys.map(function (y) {
            return h('td', { text: UI.num(MONTHS.reduce(function (s, m) { return s + monthTotal(+y, m); }, 0)) });
          }),
          h('td', { text: UI.num(grandTotal()) })),
        h('tr', h('td.name', { text: '모임 지출' }),
          ys.map(function (y) {
            var v = spendSum(+y);
            return h('td', { 'data-spend': y, class: v ? '' : 'muted', text: v ? '−' + UI.num(v) : '·' });
          }),
          h('td', { 'data-spend-total': '1', text: spendTotal ? '−' + UI.num(spendTotal) : '·' }))));
      view.appendChild(h('div.card',
        h('h2', { text: '연도별 누적' }),
        h('div.scroll', t2)
      ));
    }
  };
})();
