/* 사구회 — 화면 만들 때 쓰는 작은 도구들 */
window.UI = (function () {
  function h(tag, attrs) {
    var parts = tag.split('.');
    var e = document.createElement(parts[0] || 'div');
    if (parts.length > 1) e.className = parts.slice(1).join(' ');
    if (attrs && typeof attrs === 'object' && !(attrs instanceof Node) && !Array.isArray(attrs)) {
      for (var k in attrs) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') e.className += (e.className ? ' ' : '') + v;
        else if (k === 'text') e.textContent = v;
        else if (k === 'html') e.innerHTML = v;
        else if (k === 'style') e.setAttribute('style', v);
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') e.addEventListener(k.slice(2), v);
        else if (k === 'value') e.value = v;
        else if (k === 'checked' || k === 'selected' || k === 'disabled' || k === 'hidden') e[k] = !!v;
        else e.setAttribute(k, v);
      }
    } else if (attrs !== undefined) { add(e, attrs); }
    for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }
  function add(e, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) return c.forEach(function (x) { add(e, x); });
    e.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }

  var won = new Intl.NumberFormat('ko-KR');
  function money(n) { return won.format(Math.round(n || 0)) + '원'; }
  function num(n) { return won.format(Math.round(n || 0)); }
  function parseNum(v) { var n = parseInt(String(v == null ? '' : v).replace(/[^\d-]/g, ''), 10); return isNaN(n) ? 0 : n; }

  function today() {
    var d = new Date(), p = function (x) { return String(x).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function dateKo(s) {
    if (!s) return '';
    var m = String(s).match(/(\d{4})-(\d{2})-(\d{2})/);
    return m ? m[1] + '. ' + +m[2] + '. ' + +m[3] + '.' : s;
  }

  var tEl, tTimer;
  function toast(msg, ms) {
    tEl = tEl || document.getElementById('toast');
    if (!tEl) return;
    tEl.textContent = msg; tEl.hidden = false;
    clearTimeout(tTimer);
    tTimer = setTimeout(function () { tEl.hidden = true; }, ms || 1800);
  }

  /* 모달: UI.modal('제목', 내용요소, [{label,cls,run}] ) */
  function modal(title, body, buttons) {
    var wrap = document.getElementById('modal');
    var box = document.getElementById('modal-box');
    box.textContent = '';
    box.appendChild(h('h3', { text: title }));
    box.appendChild(body);
    var bar = h('div.row.end', { style: 'margin-top:16px' });
    (buttons || [{ label: '닫기' }]).forEach(function (b) {
      bar.appendChild(h('button', {
        class: 'btn ' + (b.cls || ''), text: b.label,
        onclick: function () { if (!b.run || b.run() !== false) close(); }
      }));
    });
    box.appendChild(bar);
    wrap.hidden = false;
    wrap.onclick = function (ev) { if (ev.target === wrap) close(); };
    function close() { wrap.hidden = true; box.textContent = ''; }
    return close;
  }
  function confirmBox(msg, onYes, yesLabel) {
    modal('확인', h('p', { text: msg }), [
      { label: '취소' },
      { label: yesLabel || '진행', cls: 'danger', run: onYes }
    ]);
  }

  /* 라벨 + 입력칸 한 묶음 */
  function field(label, input, hint) {
    return h('div', h('label.f', { text: label }), input, hint ? h('div.tiny.muted', { text: hint, style: 'margin-top:3px' }) : null);
  }
  function selectOf(options, value, onchange, attrs) {
    var s = h('select', attrs || {});
    options.forEach(function (o) {
      var val = (o && typeof o === 'object') ? o.value : o;
      var lab = (o && typeof o === 'object') ? o.label : o;
      s.appendChild(h('option', { value: val, text: lab, selected: String(val) === String(value) }));
    });
    if (onchange) s.addEventListener('change', function () { onchange(s.value); });
    return s;
  }
  function stat(label, value, note) {
    return h('div.stat', h('b', { text: value }), h('span', { text: label + (note ? ' · ' + note : '') }));
  }

  /* 파일 첨부 묶음: 고른 파일을 바로 올리고 목록을 보여준다
     opts.by       — 올린 사람 이름을 같이 기록한다
     opts.canDelete— 이 첨부를 지울 수 있는지 판단하는 함수 (없으면 전부 지울 수 있음) */
  function attach(list, kind, folder, onchange, label, opts) {
    opts = opts || {};
    var box = h('div');
    var isPhoto = kind === 'photos';
    var status = h('div.picked');
    var input = h('input', {
      type: 'file', multiple: true,
      accept: isPhoto ? 'image/*,video/*' : 'image/*,.pdf',
      style: 'position:absolute;width:1px;height:1px;opacity:0',
      onchange: function () { take(input.files); }
    });
    var btn = h('button.btn', {
      type: 'button',
      text: isPhoto ? '📷 사진 · 영상 올리기' : '🧾 파일 올리기',
      onclick: function () { input.click(); }
    });
    var unit = isPhoto ? '개' : '개';

    /* 같은 모임에 올라 있는 '예전 사진'(미리보기 없는 1600px 판) 중 방금 올린 원본과 같은 사진을 찾는다.
       지문이 거의 같고(64비트 중 6비트 이하 차이), 가로세로 비율이 같고, 예전 쪽 픽셀이 더 적을 때만 후보. 못 찾으면 null. */
    async function findOld(info, taken) {
      var best = null, bestD = 99, tried = 0;
      for (var k = 0; k < list.length && tried < 400; k++) {
        var f = list[k];
        if (!f || f.thumb || !isImgUrl(f.url)) continue;
        if (taken && taken.indexOf(f) >= 0) continue;
        if (opts.canDelete && !opts.canDelete(f)) continue;
        tried++;
        var ph = await SG.phash(f.url);
        if (!ph || !ph.w || !ph.h) continue;
        var d = SG.hamming(info.hash, ph.hash);
        var ra = ph.w / ph.h, rb = info.w / info.h;
        if (d <= 6 && Math.abs(ra - rb) / rb <= 0.02 && ph.w * ph.h < info.w * info.h * 0.95 && d < bestD) {
          bestD = d; best = { item: f, w: ph.w, h: ph.h, w2: info.w, h2: info.h };
        }
      }
      return best;
    }

    /* 쌍 목록을 눈으로 확인받고, 체크된 것만 바꾼다. 예전 파일은 나스에서 지운다.
       돌려주는 값: { ok: 바꾼 장수, fail: 파일을 못 지운 장수 } */
    function offerReplace(pairs) {
      var many = pairs.length > 1;
      return new Promise(function (resolve) {
        function pic(f) {
          return h('img', { src: SG.src(f.thumb || f.url), alt: '',
            style: 'width:' + (many ? '64px;height:64px' : '100%;max-height:200px') + ';object-fit:contain;border-radius:8px;background:rgba(127,127,127,.12)' });
        }
        var boxes = [];
        var rows = pairs.map(function (pr) {
          var cb = h('input', { type: 'checkbox', checked: true });
          boxes.push(cb);
          var oldCap = '예전 ' + pr.old.w + '×' + pr.old.h + (pr.old.item.by ? ' · ' + pr.old.item.by : '');
          var newCap = '원본 ' + pr.old.w2 + '×' + pr.old.h2;
          if (!many) return h('div', { style: 'display:flex;gap:10px' },
            h('figure', { style: 'margin:0;flex:1;min-width:0;text-align:center' }, pic(pr.old.item), h('figcaption.tiny.muted', { text: oldCap, style: 'margin-top:4px' })),
            h('figure', { style: 'margin:0;flex:1;min-width:0;text-align:center' }, pic(pr.up), h('figcaption.tiny.muted', { text: newCap, style: 'margin-top:4px' })));
          return h('label', { style: 'display:flex;align-items:center;gap:8px;padding:6px 0;border-top:1px solid rgba(127,127,127,.25)' },
            cb, pic(pr.old.item), h('span', { text: '→' }), pic(pr.up),
            h('span.tiny.muted', { text: oldCap + ' → ' + newCap, style: 'flex:1;min-width:0' }));
        });
        var body = h('div',
          h('p', { text: many
            ? '방금 올린 원본 중 같은 사진으로 보이는 예전 사진이 ' + pairs.length + '쌍 있습니다. 바꿀 것만 체크해 두세요.'
            : '방금 올린 원본과 같은 사진으로 보이는 예전 사진이 있습니다. 원본으로 바꿀까요?', style: 'margin:0 0 10px' }),
          h('div', { style: many ? 'max-height:50vh;overflow:auto' : '' }, rows),
          h('p.tiny.muted', { text: '바꾸면 예전 사진은 나스에서 지워지고, 그 자리에 원본이 들어갑니다. 사진이 다르면 체크를 끄거나 "그대로 두기" 를 누르세요.', style: 'margin:10px 0 0' }));
        var wrap = document.getElementById('modal');
        var close = modal(many ? '같은 사진 ' + pairs.length + '쌍 찾았어요' : '같은 사진 찾았어요', body, [
          { label: '그대로 두기', run: function () { resolve([]); } },
          { label: many ? '체크한 것 바꾸기' : '원본으로 바꾸기', cls: 'pri', run: function () {
              resolve(pairs.filter(function (pr, n) { return !many || boxes[n].checked; })); } }
        ]);
        wrap.onclick = function (ev) { if (ev.target === wrap) { close(); resolve([]); } };
      }).then(async function (chosen) {
        var out = { ok: 0, fail: 0 };
        var gone = [];
        chosen.forEach(function (pr) {
          var cur = list.indexOf(pr.up);
          if (list.indexOf(pr.old.item) < 0 || cur < 0) return;
          if (pr.old.item.by) pr.up.by = pr.old.item.by;
          if (pr.old.item.at) pr.up.at = pr.old.item.at;
          list.splice(cur, 1);                              // 새로 붙은 자리에서 빼고
          list.splice(list.indexOf(pr.old.item), 1, pr.up); // 예전 자리에 끼운다
          gone.push(pr.old.item.url);
        });
        if (!gone.length) return out;
        render(); if (onchange) onchange();
        await SG.flush();                                   // 기록 저장이 먼저, 그다음 파일 삭제
        out.ok = gone.length;                               // 바뀐 장수
        for (var n = 0; n < gone.length; n++) {
          if (!(await SG.trash(gone[n]))) out.fail++;       // 못 지운 파일은 따로 센다
        }
        return out;
      });
    }

    /* 고르든 끌어다 놓든 같은 길로 들어온다 */
    async function take(fileList) {
      var files = Array.prototype.slice.call(fileList || []);
      if (!files.length) return;
      btn.disabled = true;
      var done = 0, kept = 0, replaced = 0, notErased = 0;
      var bulk = isPhoto && files.length > 1;      // 여러 장이면 확인창을 마지막에 한 번만
      var pairs = [], taken = [];
      for (var i = 0; i < files.length; i++) {
        status.className = 'picked go';
        status.textContent = '올리는 중… ' + (i + 1) + ' / ' + files.length + unit +
          (SG.isVideo(files[i]) ? ' (영상은 오래 걸립니다)' : '');
        try {
          var up = await SG.upload(files[i], kind, folder);
          if (opts.by) { up.by = opts.by; up.at = today(); }
          if (up.heicKept) kept++;
          delete up.heicKept;
          var info = up.hash ? { hash: up.hash, w: up.w, h: up.h } : null;
          delete up.hash; delete up.w; delete up.h;
          var oldPic = null;
          if (isPhoto && info) {
            status.textContent = '같은 사진이 이미 있는지 확인 중… ' + (i + 1) + ' / ' + files.length + unit;
            oldPic = await findOld(info, taken);
          }
          list.push(up);
          done++;
          render(); if (onchange) onchange();
          if (oldPic && bulk) { pairs.push({ old: oldPic, up: up }); taken.push(oldPic.item); }
          else if (oldPic) {
            var one = await offerReplace([{ old: oldPic, up: up }]);
            replaced += one.ok; notErased += one.fail;
          }
        } catch (e) {
          status.className = 'picked err';
          status.textContent = '올리지 못했습니다 — ' + e.message;
          btn.disabled = false; input.value = '';
          return;
        }
      }
      if (pairs.length) {
        var res = await offerReplace(pairs);
        replaced = res.ok; notErased = res.fail;
      }
      status.className = (kept || notErased) ? 'picked err' : 'picked go';
      status.textContent = done + unit + ' 올렸습니다'
        + (replaced ? ' · 그중 ' + replaced + '장은 예전 사진을 원본으로 바꿨습니다' : '')
        + (notErased ? ' · 예전 사진 ' + notErased + '장은 나스에서 지우지 못했습니다' : '')
        + (kept ? ' · 그중 ' + kept + '개는 아이폰 사진(HEIC) 그대로라 기기에 따라 안 보일 수 있습니다' : '');
      /* 안내가 붙은 경우에는 지우지 않는다 */
      if (!kept && !notErased) setTimeout(function () {
        if (status.textContent.indexOf('올렸습니다') >= 0) { status.textContent = ''; status.className = 'picked'; }
      }, 4000);
      btn.disabled = false; input.value = '';
    }

    var zone = h('div.drop',
      h('div.pickrow', btn, status),
      h('div.tiny.muted', { text: isPhoto
        ? '버튼을 누르거나, 여기로 사진·영상을 끌어다 놓으세요'
        : '버튼을 누르거나, 여기로 파일을 끌어다 놓으세요 · 사진 · PDF' }));

    var depth = 0;
    zone.addEventListener('dragenter', function (e) { e.preventDefault(); depth++; zone.classList.add('over'); });
    zone.addEventListener('dragover', function (e) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    zone.addEventListener('dragleave', function () { depth = Math.max(0, depth - 1); if (!depth) zone.classList.remove('over'); });
    zone.addEventListener('drop', function (e) {
      e.preventDefault(); depth = 0; zone.classList.remove('over');
      if (e.dataTransfer && e.dataTransfer.files) take(e.dataTransfer.files);
    });

    var shelf = h('div');
    box.appendChild(h('label.f', { text: label || '파일 첨부' }));
    box.appendChild(zone);
    box.appendChild(input);
    box.appendChild(shelf);
    function render() {
      shelf.textContent = '';
      if (!list.length) return;
      var g = h('div.thumbs');
      list.forEach(function (f, i) {
        var who = f.by ? (f.by + ' 올림' + (f.at ? ' · ' + dateKo(f.at) : '')) : '';
        var cell;
        if (isImgUrl(f.url) || isVidUrl(f.url)) {
          var media = isVidUrl(f.url)
            ? h('video', { src: SG.src(f.url), preload: 'metadata', muted: true, playsinline: true, class: 'vid' })
            : h('img', { src: SG.src(f.thumb || f.url), alt: f.name, loading: 'lazy' });
          cell = h('figure.media', { title: who || f.name,
            onclick: function () { gallery(list, i); } }, media);
          if (isVidUrl(f.url)) cell.appendChild(h('span.play', { text: '▶' }));
        } else {
          cell = h('figure', h('a.btn.sm', { href: SG.src(f.url), target: '_blank', title: who,
            text: '📄 ' + (f.name || '파일'), style: 'display:block;text-align:center' }));
        }
        if (who) cell.appendChild(h('figcaption.tiny.muted', { text: f.by, style: 'text-align:center;margin-top:2px' }));
        if (!opts.canDelete || opts.canDelete(f)) {
          cell.appendChild(h('button.x', {
            text: '×', title: '첨부 지우기',
            onclick: function () { list.splice(i, 1); render(); if (onchange) onchange(); }
          }));
        }
        g.appendChild(cell);
      });
      shelf.appendChild(g);
    }
    render();
    return box;
  }

  /* ── 사진·영상 크게 보기 (좌우로 넘김) ──
     items: [{url, name, by, at}] · start: 처음 보여줄 번호 */
  function isImgUrl(u) { return /^data:image|\.(jpe?g|png|webp|gif|heic|heif)$/i.test(u || ''); }
  function isVidUrl(u) { return /^data:video|\.(mp4|mov|m4v|webm|3gp)$/i.test(u || ''); }

  function gallery(items, start) {
    items = (items || []).filter(function (f) { return isImgUrl(f.url) || isVidUrl(f.url); });
    if (!items.length) return;
    var i = Math.max(0, Math.min(items.length - 1, start | 0));

    var stage = h('div.lb-stage');
    var count = h('div.lb-count');
    var cap = h('div.lb-cap');
    var prev = h('button.lb-nav.prev', { type: 'button', text: '‹', title: '이전 (←)', onclick: function (e) { e.stopPropagation(); go(-1); } });
    var next = h('button.lb-nav.next', { type: 'button', text: '›', title: '다음 (→)', onclick: function (e) { e.stopPropagation(); go(1); } });
    var close = h('button.lb-close', { type: 'button', text: '×', title: '닫기 (Esc)', onclick: function (e) { e.stopPropagation(); shut(); } });
    var wrap = h('div.lb', stage, prev, next, close,
      h('div.lb-bar', count, cap));

    function show() {
      stage.textContent = '';
      var f = items[i];
      if (isVidUrl(f.url)) {
        stage.appendChild(h('video.lb-media', { src: SG.src(f.url), controls: true, autoplay: true, playsinline: true }));
      } else {
        /* 원본은 무거우니 미리보기를 먼저 보여주고, 원본이 다 받아지면 바꿔 끼운다 */
        var full = SG.src(f.url);
        var el = h('img.lb-media', { src: SG.src(f.thumb || f.url), alt: f.name || '' });
        stage.appendChild(el);
        if (f.thumb) {
          var want = i;
          el.classList.add('loading');
          var big = new Image();
          big.onload = function () {
            if (want !== i) return;             // 그새 다른 장으로 넘어갔으면 버린다
            el.src = full;
            el.classList.remove('loading');
          };
          big.onerror = function () { el.classList.remove('loading'); };
          big.src = full;
        }
      }
      count.textContent = (i + 1) + ' / ' + items.length;
      cap.textContent = f.by ? (f.by + (f.at ? ' · ' + dateKo(f.at) : '') + ' 올림') : (f.name || '');
      var hide = items.length < 2;
      prev.hidden = hide; next.hidden = hide;
      /* 다음 장을 미리 받아둬 넘길 때 끊기지 않게 */
      var nx = items[(i + 1) % items.length];
      if (nx && isImgUrl(nx.url)) { var im = new Image(); im.src = SG.src(nx.url); }
    }
    function go(d) { i = (i + d + items.length) % items.length; show(); }
    function shut() {
      document.removeEventListener('keydown', key);
      document.body.style.overflow = '';
      wrap.remove();
    }
    function key(e) {
      if (e.key === 'Escape') shut();
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
    }

    /* 손가락으로 좌우 밀기 */
    var sx = 0, sy = 0, moving = false;
    wrap.addEventListener('touchstart', function (e) {
      if (e.target.tagName === 'VIDEO') return;       // 영상 조작은 방해하지 않는다
      if (e.touches.length !== 1) return;
      sx = e.touches[0].clientX; sy = e.touches[0].clientY; moving = true;
    }, { passive: true });
    wrap.addEventListener('touchend', function (e) {
      if (!moving) return;
      moving = false;
      var t = e.changedTouches[0];
      var dx = t.clientX - sx, dy = t.clientY - sy;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
    });
    /* 마우스로도 끌어서 넘기기 */
    var mx = null;
    wrap.addEventListener('mousedown', function (e) { if (e.target.tagName !== 'VIDEO') mx = e.clientX; });
    wrap.addEventListener('mouseup', function (e) {
      if (mx === null) return;
      var dx = e.clientX - mx; mx = null;
      if (Math.abs(dx) > 60) go(dx < 0 ? 1 : -1);
    });

    wrap.addEventListener('click', function (e) { if (e.target === wrap || e.target === stage) shut(); });
    document.addEventListener('keydown', key);
    document.body.style.overflow = 'hidden';
    document.body.appendChild(wrap);
    show();
  }

  /* 보기 전용 첨부 목록 */
  function attachView(list) {
    if (!list || !list.length) return null;
    var g = h('div.thumbs');
    list.forEach(function (f, i) {
      var cell;
      if (isImgUrl(f.url) || isVidUrl(f.url)) {
        var media = isVidUrl(f.url)
          ? h('video', { src: SG.src(f.url), preload: 'metadata', muted: true, playsinline: true, class: 'vid' })
          : h('img', { src: SG.src(f.thumb || f.url), alt: f.name, loading: 'lazy' });
        cell = h('figure.media', { onclick: function () { gallery(list, i); } }, media);
        if (isVidUrl(f.url)) cell.appendChild(h('span.play', { text: '▶' }));
      } else {
        cell = h('figure', h('a.btn.sm', { href: SG.src(f.url), target: '_blank', text: '📄 ' + (f.name || '파일'), style: 'display:block;text-align:center' }));
      }
      if (f.by) cell.appendChild(h('figcaption.tiny.muted', { text: f.by, style: 'text-align:center;margin-top:2px' }));
      g.appendChild(cell);
    });
    return g;
  }

  function download(filename, text, type) {
    var b = new Blob([text], { type: type || 'application/json;charset=utf-8' });
    var a = h('a', { href: URL.createObjectURL(b), download: filename });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  function copy(text) {
    if (navigator.clipboard) return navigator.clipboard.writeText(text).then(function () { toast('복사했습니다'); },
      function () { fallbackCopy(text); });
    fallbackCopy(text);
  }
  function fallbackCopy(text) {
    var t = h('textarea', { value: text, style: 'position:fixed;left:-9999px' });
    document.body.appendChild(t); t.select();
    try { document.execCommand('copy'); toast('복사했습니다'); } catch (e) { toast('복사하지 못했습니다'); }
    t.remove();
  }

  return {
    h: h, money: money, num: num, parseNum: parseNum, today: today, dateKo: dateKo,
    toast: toast, modal: modal, confirm: confirmBox, field: field, select: selectOf, stat: stat,
    attach: attach, attachView: attachView, gallery: gallery, download: download, copy: copy
  };
})();
