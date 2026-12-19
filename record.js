// 録音と分析結果を、この端末の中（IndexedDB）にだけ残す。どこにも送らない。
// days: 練習1回ごとの結果、clips: 録音の見出しと声の高さの線、pcm: 録音の音そのもの
const Rec = (() => {
  const NAME = 'voice-db', api = { ok: false };
  let db = null;

  const connect = () => new Promise((yes, no) => {
    if (!window.indexedDB) return no(Error('no db'));
    const q = indexedDB.open(NAME, 1);
    q.onupgradeneeded = () => { for (const s of ['days', 'clips', 'pcm']) q.result.createObjectStore(s, { keyPath: 'id' }); };
    q.onsuccess = () => { const d = q.result; d.onversionchange = () => d.close(); d.onclose = () => { if (db === d) db = null; }; yes(d); };
    q.onerror = () => no(q.error);
    q.onblocked = () => no(Error('blocked'));
  });
  const once = (stores, mode, work) => new Promise((yes, no) => {
    const t = db.transaction(stores, mode), out = work(t);
    t.oncomplete = () => yes(Array.isArray(out) ? out.map(r => r.result) : out && out.result);
    t.onerror = t.onabort = () => no(t.error || Error('abort'));
  });
  // iPhoneでは、画面を離れている間に保存先とのつながりが切れることがある。切れていたら、つなぎ直して1回だけやり直す
  async function run(stores, mode, work) {
    if (!db) db = await connect();
    try { return await once(stores, mode, work); }
    catch (e) {
      if (e && e.name === 'QuotaExceededError') throw e;
      try { db && db.close(); } catch {}
      db = await connect();
      return once(stores, mode, work);
    }
  }

  api.open = async () => {
    db = await connect();
    const [days, clips] = await run(['days', 'clips'], 'readonly', t => [t.objectStore('days').getAll(), t.objectStore('clips').getAll()]);
    api.ok = true;
    return { days, clips };
  };
  api.saveDay = d => run(['days'], 'readwrite', t => { t.objectStore('days').put(d); });
  // 録音を足す。入れ替えで要らなくなった録音（drop）は、同じ処理の中で消す
  api.addClip = (c, p, drop = []) => run(['clips', 'pcm'], 'readwrite', t => {
    t.objectStore('clips').put(c); t.objectStore('pcm').put({ id: c.id, p });
    for (const id of drop) { t.objectStore('clips').delete(id); t.objectStore('pcm').delete(id); }
  });
  api.remove = (clipIds, dayIds = []) => run(['days', 'clips', 'pcm'], 'readwrite', t => {
    for (const id of clipIds) { t.objectStore('clips').delete(id); t.objectStore('pcm').delete(id); }
    for (const id of dayIds) t.objectStore('days').delete(id);
  });
  api.pcm = id => run(['pcm'], 'readonly', t => t.objectStore('pcm').get(id)).then(x => x && x.p);

  // 声には十分な細かさ（毎秒22050〜32000回）まで間引いて、容量を減らす。間引く前に、高すぎる音を落とす
  api.thin = (x, sr) => {
    const n = Math.max(1, Math.floor(sr / 22050));
    if (n === 1) return { p: x.slice(), sr };
    const H = 24 * n, h = new Float32Array(2 * H + 1), fc = .45 / n; let sum = 0;
    for (let k = -H; k <= H; k++) { const w = .42 + .5 * Math.cos(Math.PI * k / H) + .08 * Math.cos(2 * Math.PI * k / H); sum += h[k + H] = (k ? Math.sin(2 * Math.PI * fc * k) / (Math.PI * k) : 2 * fc) * w; }
    const out = new Int16Array(Math.floor(x.length / n));
    for (let i = 0; i < out.length; i++) {
      let s = 0; const c = i * n;
      for (let k = -H; k <= H; k++) { const j = c + k; if (j >= 0 && j < x.length) s += x[j] * h[k + H]; }
      out[i] = Math.max(-32768, Math.min(32767, Math.round(s / sum)));
    }
    return { p: out, sr: sr / n };
  };

  // 書き出し用のファイル。どのスマホやパソコンでも開ける WAV と ZIP
  api.wav = (p, sr, gain = 1) => {
    const b = new ArrayBuffer(44 + p.length * 2), v = new DataView(b), s = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    s(0, 'RIFF'); v.setUint32(4, 36 + p.length * 2, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, Math.round(sr), true); v.setUint32(28, Math.round(sr) * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, p.length * 2, true);
    for (let i = 0; i < p.length; i++) v.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(p[i] * gain))), true);
    return new Uint8Array(b);
  };
  const T = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ n >>> 1 : n >>> 1; return n >>> 0; });
  const crc = a => { let c = ~0; for (let i = 0; i < a.length; i++) c = T[(c ^ a[i]) & 255] ^ c >>> 8; return ~c >>> 0; };
  api.zip = files => { // files: [{ name, data: Uint8Array, at: 日時 }]
    const parts = [], dir = [], enc = new TextEncoder(); let pos = 0, size = 0;
    for (const f of files) {
      const n = enc.encode(f.name), d = new Date(f.at), c = crc(f.data);
      const head = (sig, more) => { const b = new Uint8Array((more ? 46 : 30) + n.length), v = new DataView(b.buffer), o = more ? 2 : 0;
        v.setUint32(0, sig, true); if (more) v.setUint16(4, 20, true); v.setUint16(4 + o, 20, true); v.setUint16(6 + o, 0x800, true);
        v.setUint16(10 + o, d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, true); v.setUint16(12 + o, d.getFullYear() - 1980 << 9 | d.getMonth() + 1 << 5 | d.getDate(), true);
        v.setUint32(14 + o, c, true); v.setUint32(18 + o, f.data.length, true); v.setUint32(22 + o, f.data.length, true); v.setUint16(26 + o, n.length, true);
        if (more) v.setUint32(42, pos, true); b.set(n, more ? 46 : 30); return b; };
      const a = head(0x04034b50, false), z = head(0x02014b50, true);
      parts.push(a, f.data); dir.push(z); pos += a.length + f.data.length; size += z.length;
    }
    const e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, pos, true);
    return new Blob([...parts, ...dir, e.buffer], { type: 'application/zip' });
  };
  return api;
})();
