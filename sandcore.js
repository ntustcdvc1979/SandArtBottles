/* 沙畫瓶共用核心：沙子格子模型、確定性的倒沙/戳沙、壓縮編碼、繪圖、連線設定
   - 所有操作都是「確定性」的：同樣的事件、同樣的順序 → 同樣的結果
   - 每個動作存進 Firebase Realtime Database，所有裝置依相同順序套用
   - 簡報頁（index.html）和學員手機（group.html）都是平等的，不需要主畫面 */
(function () {
  const GW = 110, GH = 206;            // 格子大小
  const L = 10, R = GW - 11, TOP = 40, BOT = GH - 5;
  const S = 3;                         // 每格的像素
  const COLS = ['#e8503a','#f39a2b','#f6d33c','#3cae5a','#2bb3a3','#6cc3ea','#2f86d6','#8a5cc7','#f48fb1','#f8b892','#f7f3ea','#3a3430'];
  const RGB = COLS.map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
  const GROUPS = [
    { n: 1, label: '第 1 組', color: '#f0644f' },
    { n: 2, label: '第 2 組', color: '#e9a800' },
    { n: 3, label: '第 3 組', color: '#3cae5a' },
    { n: 4, label: '第 4 組', color: '#2f86d6' },
  ];

  const idx = (x, y) => y * GW + x;
  function inside(x, y) {
    if (x < L || x > R || y < TOP || y > BOT) return false;
    const r = 8;
    if (y > BOT - r) {
      const dy = y - (BOT - r);
      if (x < L + r) { const dx = L + r - x; return dx * dx + dy * dy <= r * r; }
      if (x > R - r) { const dx = x - (R - r); return dx * dx + dy * dy <= r * r; }
    }
    return true;
  }
  const newGrid = () => new Uint8Array(GW * GH);

  function rng(seed) {
    let s = (seed >>> 0) || 0x9e3779b9;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  }

  function surfaceAt(g, x) { for (let y = TOP; y <= BOT; y++) if (g[idx(x, y)]) return y; return BOT + 1; }

  // 一顆沙從瓶口掉下去，滑到停住為止
  function dropGrain(g, x, c, r) {
    if (!inside(x, TOP) || g[idx(x, TOP)]) return false;
    let y = TOP;
    for (let guard = 0; guard < 600; guard++) {
      if (inside(x, y + 1) && !g[idx(x, y + 1)]) { y++; continue; }
      const d = r() < 0.5 ? -1 : 1; let moved = false;
      for (const dx of [d, -d]) {
        const nx = x + dx;
        if (inside(nx, y + 1) && !g[idx(nx, y + 1)] && !g[idx(nx, y)]) { x = nx; y++; moved = true; break; }
      }
      if (!moved) break;
    }
    g[idx(x, y)] = c;
    return true;
  }

  function pour(g, x, c, n, seed) {
    const r = rng(seed);
    for (let i = 0; i < n; i++) dropGrain(g, x + Math.round((r() - 0.5) * 5), c, r);
  }

  // 木棒戳下去：把表面的顏色往下帶，形成尖角
  function poke(g, px, py) {
    if (px < L || px > R) return;
    const s0 = surfaceAt(g, px);
    if (py <= s0 + 1) return;
    const D = Math.min(py, BOT) - s0, rad = 5;
    for (let dx = -rad; dx <= rad; dx++) {
      const x = px + dx; if (x < L || x > R) continue;
      const s = surfaceAt(g, x), len = Math.round(D * (1 - Math.abs(dx) / (rad + 1)));
      if (len < 2) continue;
      const k = Math.max(1, Math.round(len * 0.55));
      const end = Math.min(BOT, s + len);
      for (let y = end; y >= s + k; y--) if (inside(x, y) && inside(x, y - k)) g[idx(x, y)] = g[idx(x, y - k)];
      for (let y = s + 1; y < s + k; y++) if (inside(x, y)) g[idx(x, y)] = g[idx(x, s)];
    }
  }

  // 檢查並套用一個事件；不合法就忽略
  function apply(g, ev) {
    if (!ev || typeof ev !== 'object') return false;
    const int = v => Number.isInteger(v);
    if (ev.t === 'p' && int(ev.x) && int(ev.c) && int(ev.n) && int(ev.s) &&
        ev.x >= L && ev.x <= R && ev.c >= 1 && ev.c <= COLS.length && ev.n >= 1 && ev.n <= 24) {
      pour(g, ev.x, ev.c, ev.n, ev.s); return true;
    }
    if (ev.t === 'k' && int(ev.x) && int(ev.y) && ev.x >= L && ev.x <= R && ev.y >= TOP && ev.y <= BOT) {
      poke(g, ev.x, ev.y); return true;
    }
    if (ev.t === 'clr') { g.fill(0); return true; }
    return false;
  }

  // 以欄為單位的 RLE 壓縮 → base64
  function encode(g) {
    const out = [];
    for (let x = L; x <= R; x++) {
      let v = g[idx(x, TOP)], len = 0;
      for (let y = TOP; y <= BOT; y++) {
        const c = g[idx(x, y)];
        if (c === v && len < 255) len++;
        else { out.push(v, len); v = c; len = 1; }
      }
      out.push(v, len);
    }
    let s = '';
    for (let i = 0; i < out.length; i += 4096) s += String.fromCharCode.apply(null, out.slice(i, i + 4096));
    return btoa(s);
  }
  function decode(b64) {
    const g = newGrid();
    let bytes;
    try { const s = atob(b64); bytes = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i); }
    catch (e) { return g; }
    let x = L, y = TOP;
    for (let i = 0; i + 1 < bytes.length && x <= R; i += 2) {
      const v = bytes[i] <= COLS.length ? bytes[i] : 0;
      for (let k = 0; k < bytes[i + 1]; k++) {
        if (y > BOT) { y = TOP; x++; if (x > R) break; }
        if (v) g[idx(x, y)] = v;
        y++;
      }
      if (y > BOT) { y = TOP; x++; }
    }
    return g;
  }

  // 繪圖：沙子 + 玻璃 + 瓶口軟木塞
  const caches = new WeakMap();
  function render(canvas, g, { cork = true } = {}) {
    let c = caches.get(canvas);
    if (!c) {
      const off = document.createElement('canvas'); off.width = GW; off.height = GH;
      c = { off, octx: off.getContext('2d'), img: new ImageData(GW, GH) };
      caches.set(canvas, c);
    }
    if (canvas.width !== GW * S) { canvas.width = GW * S; canvas.height = GH * S; }
    const d = c.img.data;
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
      const p = idx(x, y), o = p * 4, v = g[p];
      if (v) {
        const sh = (((x * 73856093) ^ (y * 19349663)) >>> 0) % 33 - 16;
        const [r, gg, b] = RGB[v - 1]; d[o] = r + sh; d[o + 1] = gg + sh; d[o + 2] = b + sh; d[o + 3] = 255;
      } else if (inside(x, y)) { d[o] = 236; d[o + 1] = 246; d[o + 2] = 252; d[o + 3] = 170; }
      else d[o + 3] = 0;
    }
    c.octx.putImageData(c.img, 0, 0);
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(c.off, 0, 0, GW * S, GH * S);
    // 瓶口
    const cx = (L + R + 1) / 2 * S, neckW = (R - L) * S * 0.62;
    ctx.lineWidth = 5; ctx.strokeStyle = '#8fbcd8';
    ctx.fillStyle = 'rgba(234,246,253,.55)';
    ctx.beginPath(); ctx.roundRect(cx - neckW / 2, (TOP - 15) * S, neckW, 13 * S, 6); ctx.fill(); ctx.stroke();
    if (cork) {
      ctx.fillStyle = '#d6a76b'; ctx.strokeStyle = '#b5814a'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.roundRect(cx - neckW * 0.42, (TOP - 26) * S, neckW * 0.84, 15 * S, 8); ctx.fill(); ctx.stroke();
      ctx.lineWidth = 5; ctx.strokeStyle = '#8fbcd8';
    }
    ctx.beginPath(); ctx.roundRect((L - 1) * S, (TOP - 3) * S, (R - L + 3) * S, (BOT - TOP + 5) * S, [14, 14, 26, 26]); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,.38)'; ctx.fillRect((L + 2) * S, (TOP + 4) * S, 10, (BOT - TOP - 14) * S);
  }

  /* ---------- Firebase Realtime Database 同步 ----------
     資料結構：rooms/{room}/g{1-4}/events/{pushKey} = 一個動作
               rooms/{room}/g{1-4}/name = 組名
     每個裝置都把同一組的所有動作「依 key 排序」後依序套用，所以大家最後看到的瓶子一定一樣。
     Firebase 會先在本機觸發自己送出的動作（畫面立刻反應），若之後有更早的動作晚到，就從檢查點重算。 */
  function initDB() {
    const cfg = window.FIREBASE_CONFIG;
    if (!window.firebase || !cfg || !cfg.databaseURL || /YOUR|<|^$/.test(cfg.databaseURL)) return null;
    if (!firebase.apps.length) firebase.initializeApp(cfg);
    return firebase.database();
  }
  function onConnected(db, cb) { db.ref('.info/connected').on('value', s => cb(!!s.val())); }

  const CK = 100;  // 每 100 個動作存一個檢查點
  function cleanEvent(v) {
    if (!v || typeof v !== 'object') return null;
    const ev = { t: v.t };
    for (const k of ['x', 'y', 'c', 'n', 's']) if (k in v) ev[k] = v[k];
    return ev;
  }
  class EventLog {
    constructor() { this.keys = []; this.events = []; this.grid = newGrid(); this.cps = new Map([[0, newGrid()]]); }
    _replayFrom(i) {
      for (const k of [...this.cps.keys()]) if (k > i) this.cps.delete(k);
      let base = 0; for (const k of this.cps.keys()) if (k <= i && k > base) base = k;
      const g = this.cps.get(base).slice();
      for (let j = base; j < this.events.length; j++) {
        apply(g, this.events[j]);
        if ((j + 1) % CK === 0) this.cps.set(j + 1, g.slice());
      }
      this.grid = g;
    }
    add(key, ev) {
      ev = cleanEvent(ev); if (!ev) return;
      let lo = 0, hi = this.keys.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (this.keys[m] < key) lo = m + 1; else hi = m; }
      if (this.keys[lo] === key) return;
      this.keys.splice(lo, 0, key); this.events.splice(lo, 0, ev);
      if (lo === this.events.length - 1) {
        apply(this.grid, ev);
        if (this.events.length % CK === 0) this.cps.set(this.events.length, this.grid.slice());
      } else this._replayFrom(lo);
    }
    remove(key) {
      const i = this.keys.indexOf(key); if (i < 0) return;
      this.keys.splice(i, 1); this.events.splice(i, 1); this._replayFrom(i);
    }
  }

  class GroupSync {
    constructor(db, room, g, { onName } = {}) {
      this.log = new EventLog();
      this.ref = db.ref(`rooms/${room}/g${g}`);
      const evs = this.ref.child('events');
      evs.on('child_added', s => this.log.add(s.key, s.val()));
      evs.on('child_removed', s => this.log.remove(s.key));   // 被安全規則退回的動作
      this.ref.child('name').on('value', s => onName && onName(typeof s.val() === 'string' ? s.val() : ''));
    }
    get grid() { return this.log.grid; }
    send(ev) { this.ref.child('events').push(ev); }
    setName(v) { return this.ref.child('name').set(String(v).slice(0, 12)); }
    clear() { this.send({ t: 'clr' }); return this.setName(''); }
  }

  const validRoom = r => typeof r === 'string' && /^[a-z0-9]{4,16}$/.test(r);

  window.SandCore = { GW, GH, L, R, TOP, BOT, S, COLS, GROUPS, inside, newGrid, surfaceAt, apply, encode, decode, render, initDB, onConnected, EventLog, GroupSync, validRoom };
})();
