// 声の高さを測る（YIN法）。マイクの音はここで計算するだけで、どこにも送らない。
// 約10ミリ秒ごとに { t: 時刻(秒), f: 高さ(Hz, 測れないとき0), a: 揺れの大きさ(0〜1, 小さいほど澄んだ音), r: 音量 } を送る。
class Pitch extends AudioWorkletProcessor {
  constructor() {
    super();
    const sr = sampleRate;
    this.tMin = Math.floor(sr / 1100);          // いちばん高い音 1100Hz
    this.tMax = Math.ceil(sr / 80);             // いちばん低い音 80Hz
    this.W = Math.round(sr * 0.02);             // 比べる長さ 20ミリ秒
    this.N = this.W + this.tMax + 2;
    this.buf = new Float32Array(this.N * 2);    // 2回書いて、最新N個をいつも1続きで読めるようにする
    this.w = 0;
    this.got = 0;
    this.cnt = 0;
    this.hop = Math.max(128, Math.round(sr * 0.01 / 128) * 128);
    this.d = new Float32Array(this.tMax + 2);
    this.raw = new Int16Array(2048);            // 録音用の音。ページに渡すだけで、残すかどうかはページが決める
    this.rn = 0;
    this.rt = 0;
  }

  process(inputs) {
    const x = inputs[0] && inputs[0][0];
    if (!x) return true;
    const N = this.N, b = this.buf;
    for (let k = 0; k < x.length; k++) {
      b[this.w] = b[this.w + N] = x[k];
      this.w = (this.w + 1) % N;
      if (!this.rn) this.rt = currentTime + k / sampleRate;
      this.raw[this.rn++] = Math.max(-32768, Math.min(32767, Math.round(x[k] * 32767)));
      if (this.rn === this.raw.length) { this.port.postMessage({ p: this.raw.slice(), t: this.rt }); this.rn = 0; }
    }
    this.got = Math.min(N, this.got + x.length);
    this.cnt += x.length;
    if (this.cnt >= this.hop && this.got >= N) {
      this.cnt = 0;
      this.port.postMessage(this.find(currentTime + x.length / sampleRate));
    }
    return true;
  }

  find(end) {
    const b = this.buf, o = this.w, N = this.N, W = this.W, tMin = this.tMin, tMax = this.tMax, d = this.d, sr = sampleRate;
    // 音量は最新の W 個で測る
    let e = 0;
    for (let j = o + N - W; j < o + N; j++) e += b[j] * b[j];
    const r = Math.sqrt(e / W);
    const at = tau => end - (N - (W + tau) / 2) / sr; // 比べた区間のまん中の時刻
    if (r < 2e-4) return { t: at(tMax / 2), f: 0, a: 1, r };

    // ずらして重ねたときの差（累積平均で割って正規化）
    let run = 0;
    d[0] = 1;
    for (let tau = 1; tau <= tMax; tau++) {
      let s = 0;
      for (let j = o, z = o + W; j < z; j++) { const v = b[j] - b[j + tau]; s += v * v; }
      run += s;
      d[tau] = run > 0 ? s * tau / run : 1;
    }

    // しきい値を下回った最初の谷を選ぶ（1オクターブ低く取り違えるのを防ぐ）
    let tau = -1;
    for (let k = Math.max(2, tMin); k < tMax; k++) {
      if (d[k] < 0.15) { while (k + 1 < tMax && d[k + 1] < d[k]) k++; tau = k; break; }
    }
    if (tau < 0) { // 見つからなければ、いちばん深い谷で妥協する
      let best = Math.max(2, tMin);
      for (let k = best + 1; k < tMax; k++) if (d[k] < d[best]) best = k;
      if (d[best] < 0.35) tau = best;
    }
    if (tau < 0) return { t: at(tMax / 2), f: 0, a: 1, r };

    // 谷の底を放物線で補う
    const p = d[tau - 1], q = d[tau], s = d[tau + 1], den = p + s - 2 * q;
    const T = tau + (den > 0 ? (p - s) / (2 * den) : 0);
    const f = sr / T;
    if (f < 80 || f > 1100) return { t: at(tau), f: 0, a: q, r };
    return { t: at(tau), f, a: q, r };
  }
}
registerProcessor('pitch', Pitch);
