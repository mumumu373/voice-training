// 声の記録から、歌い出し・下り・音程・くり返しの変化を計算する。画面や音には触らず、どこにも送らない。
// 記録は約10ミリ秒ごとの { t: 時刻(秒), m: 高さ(半音単位の番号, 声がなければ NaN), r: 音量 }。
const Analyze = (() => {
  const has = f => f.m === f.m;
  const pick = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.round(p * (s.length - 1))] : NaN; };
  const mid = a => { const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length ? s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2 : NaN; };
  const ease = (a, b, x) => a + (b - a) * (1 - Math.cos(Math.PI * x)) / 2;
  const total = p => p.reduce((a, x) => a + x[2], 0);
  const at = (p, x) => { // 始まってから x 秒のときの、お手本の高さ
    if (x <= 0) return p[0][0];
    for (const [a, b, d] of p) { if (x < d) return ease(a, b, x / d); x -= d; }
    return p[p.length - 1][1];
  };
  const db = a => 10 * Math.log10(a.reduce((s, f) => s + f.r * f.r, 0) / a.length + 1e-12);

  // 声が出始めた位置。一瞬の雑音は数えない
  function start(F) {
    for (let i = 0; i < F.length; i++) {
      if (!has(F[i])) continue;
      let k = i, n = 0;
      for (; k < F.length && F[k].t - F[i].t < .15; k++) if (has(F[k])) n++;
      if (k - i >= 8 && n >= .7 * (k - i)) return i;
    }
    return -1;
  }

  // お手本の間に、お手本と同じ音がマイクに入っていないか（イヤホンなし、または一緒に歌っている）
  function leak(frames, p, root, c0) {
    const F = frames.filter(f => f.t >= c0 && f.t < c0 + total(p));
    return F.length > 20 && F.filter(f => has(f) && Math.abs(f.m - root - at(p, f.t - c0)) < .4).length > F.length * .5;
  }

  // 1回分。p: 音型, root: 始まりの音, c0: お手本の開始時刻, s0: 声を出す開始時刻
  function rep(frames, { p, root, c0, s0, id }) {
    const D = total(p), F = frames.filter(f => f.t >= s0 - .5 && f.t <= s0 + D + .45);
    if (!F.length || F[0].t > s0 - .3) return { skip: 'start' };
    const on = F.filter(has);
    if (on.length < F.length * .2) return { skip: 'quiet' };
    if (leak(frames, p, root, c0)) return { skip: 'leak' };
    // 全体を1オクターブ違いで歌っているときは、その分をそろえてから比べる
    const raw = mid(on.map(f => f.m - root - at(p, f.t - s0))), oct = Math.abs(raw) > 9 ? Math.round(raw / 12) * 12 : 0;
    const G = F.map(f => ({ t: f.t, m: f.m - oct, r: f.r }));
    const flat = p.every(x => x[0] === x[1]), out = { on: null, reach: null, notes: [], down: null };

    // 歌い出し: 声が出てから0.3秒間の高さ（半音単位のずれ）と、目標に届くまでの時間
    const i = start(G);
    if (i > 0 && G[i].t < s0 + D * .6) {
      const t0 = G[i].t, late = flat && t0 - s0 > .4;
      const dev = G.slice(i).filter(f => f.t < t0 + 1).map(f => ({ x: f.t - t0, d: f.m - root - at(p, late ? f.t - s0 : f.t - t0) }));
      const head = dev.filter(f => f.x < .3 && f.d === f.d);
      if (head.length >= 8) {
        out.on = mid(head.map(f => f.d));
        const lim = flat ? Math.min(1, p[0][2]) : 1;
        for (let k = 0; k + 4 < dev.length && dev[k].x < lim; k++) if (dev.slice(k, k + 5).every(f => Math.abs(f.d) <= .5)) { out.reach = dev[k].x; break; }
      }
    }

    // 音ごとのずれ: 音の遅れや歌う人の間合いで全体がずれるので、いちばん合う位置にずらしてから測る
    if (flat) {
      let sh = 0, best = Infinity;
      for (let d = -.1; d <= .401; d += .02) {
        const v = G.filter(f => has(f) && f.t - s0 - d >= 0 && f.t - s0 - d < D);
        if (v.length < on.length * .6) continue;
        const c = v.reduce((a, f) => a + Math.min(2, Math.abs(f.m - root - at(p, f.t - s0 - d))), 0) / v.length;
        if (c < best - 1e-6) { best = c; sh = d; }
      }
      let a = 0;
      for (const [s, , d] of p) {
        const W = G.filter(f => f.t - s0 - sh >= a + .12 && f.t - s0 - sh < a + d - .06), v = W.filter(has).map(f => f.m);
        if (v.length >= 8 && v.length >= W.length * .5) {
          const dev = mid(v) - root - s, wob = pick(v, .85) - pick(v, .15);
          out.notes.push({ n: root + s + oct, dev, ok: Math.abs(dev) <= .5 && wob <= 1 });
        }
        a += d;
      }
    }
    if (id === 'siren') out.down = down(F);
    return out;
  }

  // サイレンの下り: 音程が急に飛んだ所と、音が途切れた長さ
  function down(F) {
    let e = F.length - 1, run = 0; // 終わりぎわの切れ端は除く
    for (; e >= 0; e--) { run = has(F[e]) ? run + 1 : 0; if (run >= 8) { e += 7; break; } }
    const v = [];
    for (let i = 0; i <= e; i++) {
      if (!has(F[i])) continue;
      const a = [];
      for (let k = Math.max(0, i - 2); k <= Math.min(e, i + 2); k++) if (has(F[k])) a.push(F[k].m);
      v.push({ t: F[i].t, m: mid(a), r: F[i].r });
    }
    if (v.length < 40) return null;
    const top = pick(v.map(x => x.m), .98);
    let i = v.length - 1;
    while (i > 0 && v[i].m < top - .7) i--;
    const w = v.slice(i), low = pick(w.map(x => x.m), .05);
    if (w.length < 20 || top - low < 4) return null; // 下りていない
    let jump = null, gap = null, j = 0;
    for (let k = 1; k < w.length; k++) {
      const d = w[k].t - w[k - 1].t;
      if (d > .065 && (!gap || d > gap.sec)) gap = { sec: d, at: w[k - 1].m, t: w[k - 1].t };
      while (j < k - 1 && w[k].t - w[j + 1].t >= .07) j++;
      const s = w[k].m - w[j].m, dt = w[k].t - w[j].t;
      if (Math.abs(s) - 10 * dt >= 1.2 && (!jump || Math.abs(s) > jump.size)) jump = { size: Math.abs(s), at: w[j].m, t: w[j].t, up: s > 0 };
    }
    return { top, low, jump, gap, smooth: !jump && !gap };
  }

  // 同じフレーズを何回か歌ったときの変化。1回目と比べる
  const bins = T => { const o = []; for (const f of T) { const k = Math.floor((f.t - T[0].t) / .05); (o[k] ||= []).push(f); } return o.filter(b => b && b.filter(has).length >= 2).map(b => mid(b.filter(has).map(f => f.m))); };
  function path(a, b) { // 速さの違いを吸収して、同じ所どうしを対応させる
    const n = a.length, m = b.length, off = mid(b) - mid(a), C = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(Infinity));
    C[0][0] = 0;
    for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) C[i][j] = Math.abs(b[j - 1] - off - a[i - 1]) + Math.min(C[i - 1][j - 1], C[i - 1][j], C[i][j - 1]);
    const P = []; let i = n, j = m;
    while (i > 0 && j > 0) { P.push([i - 1, j - 1]); const x = C[i - 1][j - 1], y = C[i - 1][j], z = C[i][j - 1]; if (x <= y && x <= z) { i--; j--; } else if (y <= z) i--; else j--; }
    return { P, fit: C[n][m] / P.length };
  }
  function takes(T) {
    const A = bins(T[0]), hi = pick(A, .8), vol = t => db(t.filter(has)), sec = t => t[t.length - 1].t - t[0].t;
    return T.map((t, k) => {
      if (!k) return { pitch: 0, high: 0, db: 0, sec: sec(t), fit: 0 };
      const B = bins(t), { P, fit } = path(A, B), d = P.map(([i, j]) => B[j] - A[i]);
      return { pitch: mid(d), high: mid(d.filter((_, x) => A[P[x][0]] >= hi)), db: vol(t) - vol(T[0]), sec: sec(t), fit };
    });
  }

  // 高さごとに分けた音のずれ（半音4つぶんずつ）と、3回以上安定して出せた音
  function zones(rec) {
    const zone = new Map();
    for (const n of rec.reps.flatMap(r => r.notes)) { const k = Math.floor(n.n / 4) * 4; zone.has(k) || zone.set(k, []); zone.get(k).push(n); }
    return [...zone].filter(([, a]) => a.length >= 3).sort((a, b) => a[0] - b[0]).map(([k, a]) => ({ k, n: a.length, dev: mid(a.map(x => x.dev)), miss: mid(a.map(x => Math.abs(x.dev))) }));
  }
  function steady(rec) {
    const cnt = new Map();
    for (const r of rec.reps) for (const n of r.notes) if (n.ok) { const c = cnt.get(n.n) || { n: 0, ids: new Set() }; c.n++; c.ids.add(r.id); cnt.set(n.n, c); }
    return [...cnt].filter(([, c]) => c.n >= 3).sort((a, b) => a[0] - b[0]).map(([n, c]) => ({ n, ids: [...c.ids] }));
  }
  // 前回と比べるための数字。回数が少なすぎるものは出さない
  function metrics(rec, nm) {
    const M = [], add = (k, name, text) => M.push({ k, name, text }), on = rec.reps.filter(r => r.on !== null), L = on.filter(r => r.on <= -.5), got = L.filter(r => r.reach !== null), dn = rec.reps.map(r => r.down).filter(Boolean);
    if (on.length >= 3) add('on', '歌い出しが低い音から入った割合', Math.round(L.length / on.length * 100) + '%');
    if (got.length >= 3) add('reach', '低く入ったとき、目標に届くまで', mid(got.map(r => r.reach)).toFixed(2) + '秒');
    if (dn.length >= 2) add('down', 'サイレンの下りがなめらかだった割合', Math.round(dn.filter(d => d.smooth).length / dn.length * 100) + '%');
    const T = rec.five, z = T && T[T.length - 1];
    if (z && z.fit <= 2) { add('high' + T.length, `${T.length}回くり返したときの高い所の変化`, semi(z.high)); add('db' + T.length, `${T.length}回くり返したときの音量の変化`, semi(z.db).replace('半音', 'dB')); }
    for (const q of zones(rec)) if (q.n >= 5) add('z' + q.k, `${nm(q.k)}〜${nm(q.k + 3)}の音程のずれ`, size(q.miss));
    const st = steady(rec); if (st.length) add('range', '安定して出た音域', `${nm(st[0].n)}〜${nm(st[st.length - 1].n)}`);
    return M;
  }

  // まとめ。nm は高さを「ラ（A4）」のような名前にする関数、title は練習の名前、set は使っている設定
  const semi = x => (Math.abs(x) < .05 ? '±' : x < 0 ? '−' : '+') + Math.abs(x).toFixed(1) + '半音';
  const size = x => Math.abs(x).toFixed(1) + '半音';
  function summary(rec, nm, title, set = {}) {
    const rows = [], ideas = [], on = rec.reps.filter(r => r.on !== null), dn = rec.reps.map(r => r.down).filter(Boolean);
    // bad: 0 に近いほど得意、1 に近いほど苦手。並べるためだけに使い、点数としては見せない
    if (on.length) {
      const L = on.filter(r => r.on <= -.5), low = L.length, pct = Math.round(low / on.length * 100), got = L.filter(r => r.reach !== null), never = low - got.length;
      rows.push(['歌い出し', `${on.length}回のうち${low}回（${pct}%）が、目標より低い音から入りました。` + (got.length ? `低く入ったときは、目標の高さに届くまで、ふだん${mid(got.map(r => r.reach)).toFixed(2)}秒かかっています。` : '') + (never ? `${never}回は、1秒以内に届きませんでした。` : '')]);
      if (on.length >= 5) ideas.push({ bad: pct / 60, good: '歌い出しの高さ', weak: '歌い出しが低い音から入る', num: `${on.length}回のうち${low}回が、目標より低い音からでした`, next: set.cue ? '「タンタン」の間に鳴る音を、頭の中で歌ってから声を出してみましょう。' : '「歌い出しの助け」を「あり」にすると、「タンタン」の間に最初の音が小さく鳴ります。' });
    }
    if (dn.length) {
      const ok = dn.filter(d => d.smooth).length, J = dn.map(d => d.jump).filter(Boolean), K = dn.map(d => d.gap).filter(Boolean), part = [];
      if (J.length) part.push(`${J.length}回は、${nm(mid(J.map(x => x.at)))}のあたりで${size(mid(J.map(x => x.size)))}ほど急に飛びました。`);
      if (K.length) part.push(`${K.length}回は、${nm(mid(K.map(x => x.at)))}のあたりで${mid(K.map(x => x.sec)).toFixed(2)}秒ほど途切れました。`);
      rows.push(['裏声から地声への戻り', `サイレンの下り${dn.length}回のうち${ok}回は、なめらかでした。` + part.join('')]);
      if (dn.length >= 3) ideas.push({ bad: (1 - ok / dn.length) / .75, good: '裏声から地声への戻り', weak: '裏声から地声へ戻る所', num: `下り${dn.length}回のうち${ok}回がなめらかでした`, next: set.dn ? '声を急に強めず、小さな声のまま下りてみましょう。' : '「サイレンの形」を「下りだけ」にして、小さな声のまま下りてみましょう。' });
    }
    if (rec.five) {
      const T = rec.five, z = T[T.length - 1], off = z.fit > 2;
      const word = (x, u, d, s) => Math.abs(x) < s ? 'ほぼ同じ' : x > 0 ? u : d;
      rows.push([`同じフレーズを${T.length}回`, off ? '1回目と最後のメロディーが大きく違うため、比べられませんでした。同じフレーズで、もう一度測ってください。'
        : `1回目と${T.length}回目を比べると、音程は${word(z.pitch, size(z.pitch) + '高く', size(z.pitch) + '低く', .15)}、高い所は${word(z.high, size(z.high) + '高く', size(z.high) + '低く', .15)}、音量は${word(z.db, z.db.toFixed(1) + 'dB大きく', (-z.db).toFixed(1) + 'dB小さく', 1)}なっています。`.replace(/ほぼ同じなって/g, 'ほぼ同じになって')]);
      if (!off) ideas.push({ bad: Math.max(Math.abs(z.pitch), Math.abs(z.high), Math.abs(z.db) / 6), good: 'くり返しても変わりにくいこと', weak: 'くり返したときの変化', num: `${T.length}回目は1回目より、高い所が${semi(z.high)}、音量が${z.db < 0 ? '−' : '+'}${Math.abs(z.db).toFixed(1)}dBでした`, next: 'フレーズの間の休みを長めにして、楽に歌える回数から始めましょう。' });
    }
    const Z = zones(rec), zn = z => `${nm(z.k)}〜${nm(z.k + 3)}`;
    if (Z.length) rows.push(['高さごとの音程', Z.map(z => `${zn(z)}：${Math.abs(z.dev) < .2 ? 'ほぼ合っている' : z.dev > 0 ? '上ずりぎみ' : '下がりぎみ'}（${semi(z.dev)}、${z.n}音）`)]);
    for (const z of Z) if (z.n >= 5) ideas.push({ bad: z.miss / .8, good: `${zn(z)}の音程`, weak: `${zn(z)}の音程`, num: `${z.n}音のずれは、ふだん${size(z.miss)}でした`, next: z.dev < 0 ? 'お手本をよく聴いてから、同じ高さに乗せるつもりで出してみましょう。' : '息を強めず、小さめの声で合わせてみましょう。', zone: true });
    const st = steady(rec);
    if (st.length) { const h = st[st.length - 1]; rows.push(['安定して出た音域', `${nm(st[0].n)}から${nm(h.n)}まで。3回以上、安定して出せた音だけを数えています。いちばん高い音は${h.ids.map(title).join('、')}で出ました。`]); }
    ideas.sort((a, b) => a.bad - b.bad);
    const fair = ideas.length > 0 && ideas[0].bad >= .75, good = ideas.length > 1 || ideas.length && !fair ? ideas[0] : null, rest = ideas.filter(x => x !== good), w = rest[rest.length - 1];
    return { rows, good, fair, weak: w || null, mild: !!w && w.bad < .5 };
  }
  return { start, rep, down, takes, summary, metrics, at, total, mid, pick };
})();
