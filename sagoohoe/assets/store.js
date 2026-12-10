/* 사구회 — 데이터 저장 계층
 * 저장 위치를 자동으로 고른다.
 *   1) api.php 가 응답하면  → 나스의 data/ 폴더에 저장 (모든 회원이 같은 자료를 봄)
 *   2) 응답이 없으면        → 이 브라우저에만 저장 (혼자 쓰기 / 미리보기용)
 * 사진·영수증도 같은 규칙. 서버가 있으면 photos/, receipts/ 에 올라가고
 * 없으면 작게 줄인 이미지를 브라우저 안에 넣어 둔다.
 */
window.SG = (function () {
  var STORES = ['settings', 'members', 'rules', 'history', 'dues', 'expenses'];
  var LSK = 'sagoohoe:';
  var mode = 'local';
  var auth = 'none';          // 'none' 안 잠금 · 'required' 로그인 필요 · 'ok' 로그인됨
  var role = 'admin';         // 'admin' 운영진(다 고칠 수 있음) · 'member' 회원(사진·정산 신청만)
  var maxUpload = 0;          // 나스가 한 번에 받을 수 있는 파일 크기 (바이트, 0이면 모름)
  var heicOk = false;         // 나스가 아이폰 사진(HEIC)을 JPEG 로 바꿔 줄 수 있는지
  var db = {};
  var dirty = {};
  var timer = null;

  var DEFAULTS = {
    settings: {
      monthlyDue: 50000,       // 월 회비
      kmPerLiter: 10,          // 자차 연비 기준 (회칙상 10km/L)
      fuelPrice: 1700,         // 유류비 단가 (원/L)
      startYear: 2006,         // 회비 기록 시작 연도
      chairman: '',            // 회장
      treasurer: '',           // 총무
      dueYearly: {}            // 연도별 월 회비 예외 { "2006": 30000 }
    },
    members: [],
    rules: { chapters: [] },
    history: { meetings: [] },
    dues: { years: {}, spend: {} },
    expenses: { requests: [], seq: 0 }
  };

  /* ── 공통 ───────────────────────────────── */
  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function uid(p) { return (p || 'id') + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  function merged(name, loaded) {
    var base = clone(DEFAULTS[name]);
    if (loaded === null || loaded === undefined) return base;
    if (Array.isArray(base)) return Array.isArray(loaded) ? loaded : base;
    if (typeof base === 'object' && typeof loaded === 'object') {
      for (var k in loaded) base[k] = loaded[k];
      return base;
    }
    return loaded;
  }

  /* ── 불러오기 ───────────────────────────── */
  async function ping() {
    try {
      var r = await fetch('api.php?ping=1', { cache: 'no-store', credentials: 'same-origin' });
      if (!r.ok) return false;
      var j = await r.json();
      if (!j) return false;
      if (j.auth) auth = j.auth;
      if (j.role) role = j.role;
      if (j.maxUpload) maxUpload = +j.maxUpload;
      heicOk = !!j.heic;
      return !!j.ok;
    } catch (e) { return false; }
  }

  /* 로그인 — 맞으면 자료를 다시 읽어 온다 */
  async function login(id, pw) {
    var r = await fetch('api.php?login=1', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id, pw: pw })
    });
    var j = await r.json().catch(function () { return null; });
    if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || '로그인하지 못했습니다.');
    auth = 'ok';
    role = j.role || 'member';
    await loadAll();
    return true;
  }

  async function logout() {
    try { await fetch('api.php?logout=1', { method: 'POST', credentials: 'same-origin' }); } catch (e) { }
    auth = 'required';
  }

  /* 사진·영수증 주소 — 서버 저장일 때는 api.php 를 거쳐야 보인다 */
  function src(url) {
    if (!url) return '';
    if (url.indexOf('data:') === 0 || url.indexOf('http') === 0) return url;
    return 'api.php?file=' + encodeURIComponent(url);
  }

  async function fetchJson(url) {
    try {
      var r = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
      if (!r.ok) {
        if (r.status === 401) { try { return await r.json(); } catch (e2) { return null; } }
        return null;
      }
      return await r.json();
    } catch (e) { return null; }
  }

  var seedPack = null;   // 브라우저 저장 모드에서 쓰는 초기 자료 (seed/seed.json)
  async function loadOne(name) {
    if (mode === 'server') {
      // 자료가 없으면 api.php 가 seed/seed.json 을 대신 심어 준다
      var j = await fetchJson('api.php?store=' + name);
      if (j && j.auth === 'required') auth = 'required';
      return merged(name, j && j.ok ? j.data : null);
    }
    var raw = null;
    try { raw = localStorage.getItem(LSK + name); } catch (e) { }
    if (raw) { try { return merged(name, JSON.parse(raw)); } catch (e) { } }
    // 브라우저가 비어 있으면 data/ 폴더, 그다음 seed/seed.json 을 본다
    var fromData = await fetchJson('data/' + name + '.json');
    if (fromData) return merged(name, fromData);
    if (seedPack === null) seedPack = (await fetchJson('seed/seed.json')) || {};
    return merged(name, seedPack[name]);
  }

  async function loadAll() {
    var names = STORES.slice();
    var out = [];
    for (var i = 0; i < names.length; i++) out.push(await loadOne(names[i]));
    names.forEach(function (n, k) { db[n] = out[k]; });
  }

  async function init() {
    mode = (await ping()) ? 'server' : 'local';
    if (mode === 'local') { auth = 'none'; role = 'admin'; }
    if (auth === 'required') {           // 로그인 전에는 자료를 읽지 않는다
      STORES.forEach(function (n) { db[n] = merged(n, null); });
      return mode;
    }
    await loadAll();
    return mode;
  }

  /* ── 저장 ───────────────────────────────── */
  async function writeOne(name) {
    var data = db[name];
    if (mode === 'server') {
      var r = await fetch('api.php?store=' + name, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      var j = await r.json().catch(function () { return null; });
      if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || '저장 실패');
      return;
    }
    try { localStorage.setItem(LSK + name, JSON.stringify(data)); }
    catch (e) { throw new Error('브라우저 저장 공간이 꽉 찼습니다. 사진을 줄이거나 나스 저장(api.php)을 켜 주세요.'); }
  }

  function flush() {
    var names = Object.keys(dirty);
    dirty = {};
    if (!names.length) return Promise.resolve();
    return Promise.all(names.map(writeOne)).then(function () {
      if (SG.onsaved) SG.onsaved(null);
    }, function (err) {
      if (SG.onsaved) SG.onsaved(err);
      else alert(err.message);
    });
  }

  function save(name) {
    dirty[name] = 1;
    clearTimeout(timer);
    timer = setTimeout(flush, 350);
  }

  /* ── 파일 올리기 ─────────────────────────── */
  // 사진은 올리기 전에 가로·세로 1600px 이하로 줄인다 (용량·속도)
  function isHeic(file) {
    return /heic|heif/i.test(file.type || '') || /\.(heic|heif)$/i.test(file.name || '');
  }
  function shrink(file, max, quality) {
    return new Promise(function (resolve) {
      /* HEIC 도 일단 열어 본다. 사파리는 열리고, 그러면 그 자리에서 JPEG 가 된다.
         못 열면 원본 그대로 보내고 나스가 바꾼다. */
      if (!/^image\//.test(file.type) && !isHeic(file)) return resolve(file);
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var w = img.width, h = img.height, s = Math.min(1, max / Math.max(w, h));
        if (s === 1 && file.size < 900 * 1024 && !isHeic(file)) { URL.revokeObjectURL(url); return resolve(file); }
        var c = document.createElement('canvas');
        c.width = Math.round(w * s); c.height = Math.round(h * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        c.toBlob(function (b) {
          URL.revokeObjectURL(url);
          resolve(b ? new File([b], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file);
        }, 'image/jpeg', quality || 0.82);
      };
      img.onerror = function () { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }

  function toDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(new Error('파일을 읽지 못했습니다')); };
      fr.readAsDataURL(file);
    });
  }

  function isVideo(file) {
    return /^video\//.test(file.type || '') || /\.(mp4|mov|m4v|webm|3gp)$/i.test(file.name || '');
  }
  function sizeText(n) {
    return n >= 1048576 ? (Math.round(n / 1048576 * 10) / 10) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';
  }

  /* 파일 한 장을 나스로 보낸다 */
  async function post(file, kind, folder) {
    var fd = new FormData();
    fd.append('file', file, file.name);
    if (folder) fd.append('folder', folder);
    var r = await fetch('api.php?upload=' + kind, { method: 'POST', credentials: 'same-origin', body: fd });
    var j = await r.json().catch(function () { return null; });
    if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || '올리기 실패');
    return j;
  }

  /* 예전 사진의 지문. 한 번 받은 건 기억해 둔다. 못 구하면 null */
  var phashCache = {};
  async function phash(url) {
    if (mode !== 'server' || !url || /^data:/.test(url)) return null;
    if (phashCache[url] !== undefined) return phashCache[url];
    var v = null;
    try {
      var r = await fetch('api.php?phash=' + encodeURIComponent(url), { credentials: 'same-origin', cache: 'no-store' });
      var j = await r.json().catch(function () { return null; });
      if (r.ok && j && j.ok && j.hash) v = { hash: j.hash, w: j.w, h: j.h };
    } catch (e) { }
    phashCache[url] = v;
    return v;
  }

  /* 두 지문(16자리 hex)이 몇 비트 다른가. 0 이면 똑같이 생긴 사진 */
  function hamming(a, b) {
    if (!a || !b || a.length !== b.length) return 64;
    var n = 0;
    for (var i = 0; i < a.length; i++) {
      var x = parseInt(a.charAt(i), 16) ^ parseInt(b.charAt(i), 16);
      while (x) { n += x & 1; x >>= 1; }
    }
    return n;
  }

  /* 모임 기록에서 빠진 사진 파일을 나스에서 지운다. 실패하면 false */
  async function trash(url) {
    if (mode !== 'server' || !url) return false;
    try {
      var r = await fetch('api.php?trash=' + encodeURIComponent(url), { method: 'POST', credentials: 'same-origin' });
      var j = await r.json().catch(function () { return null; });
      delete phashCache[url];
      return !!(r.ok && j && j.ok);
    } catch (e) { return false; }
  }

  /* kind: 'photos' | 'receipts'  →  {name, url, thumb}
     나스 저장일 때는 고른 파일을 '원본 그대로' 올리고, 목록에 쓸 작은 미리보기를 따로 둔다. */
  async function upload(file, kind, folder) {
    if (mode !== 'server') {
      if (isVideo(file)) throw new Error('영상은 나스 저장일 때만 올릴 수 있습니다.');
      var small = await shrink(file, 1600, 0.82);
      if (isHeic(small)) throw new Error('아이폰 사진(HEIC)은 나스 저장일 때만 올릴 수 있습니다.');
      var tiny = await shrink(file, 1100, 0.7);
      return { name: file.name, url: await toDataUrl(tiny) };
    }

    if (maxUpload && file.size > maxUpload)
      throw new Error(file.name + ' 은 ' + sizeText(file.size) + ' 라 너무 큽니다 (이 나스는 '
        + sizeText(maxUpload) + '까지). Web Station 의 PHP 설정에서 올릴 수 있습니다.');

    var j = await post(file, kind, folder);
    var out = { name: file.name, url: j.path, heicKept: !!j.heicKept };
    /* 같은 사진 찾기에 쓰는 지문·크기. 기록에는 남기지 않고 올린 직후에만 쓴다. */
    if (j.hash) { out.hash = j.hash; out.w = j.w; out.h = j.h; }

    if (j.thumb) { out.thumb = j.thumb; return out; }

    /* 나스가 미리보기를 못 만들었으면(Imagick 없음) 브라우저가 만들어 한 번 더 올린다.
       영상이나 브라우저가 못 여는 형식이면 미리보기 없이 둔다. */
    if (!isVideo(file)) {
      try {
        var mini = await shrink(file, 600, 0.8);
        if (mini !== file && /^image\/jpeg$/.test(mini.type || '')) {
          var t = await post(mini, kind, folder);
          if (t && t.path) out.thumb = t.path;
        }
      } catch (e) { }
    }
    return out;
  }

  /* ── 백업 ───────────────────────────────── */
  function exportAll() {
    return { _app: 'sagoohoe', _at: new Date().toISOString(), data: clone(db) };
  }
  async function importAll(obj) {
    if (!obj || obj._app !== 'sagoohoe' || !obj.data) throw new Error('사구회 백업 파일이 아닙니다');
    STORES.forEach(function (n) {
      if (obj.data[n] !== undefined) { db[n] = merged(n, obj.data[n]); dirty[n] = 1; }
    });
    await flush();
  }

  return {
    STORES: STORES, DEFAULTS: DEFAULTS,
    init: init, save: save, flush: flush, upload: upload, phash: phash, hamming: hamming, trash: trash,
    login: login, logout: logout, src: src, isVideo: isVideo, isHeic: isHeic, sizeText: sizeText,
    exportAll: exportAll, importAll: importAll,
    uid: uid, clone: clone,
    get mode() { return mode; },
    get auth() { return auth; },
    get role() { return role; },
    get maxUpload() { return maxUpload; },
    get heicOk() { return heicOk; },
    isAdmin: function () { return role === 'admin'; },
    get db() { return db; },
    onsaved: null
  };
})();
