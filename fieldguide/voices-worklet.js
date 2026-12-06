// Runs on the audio thread. Two inputs (0 = guide's mic, 1 = student's mic). Every ~21 ms it measures each mic's
// loudness (dB) and, when that mic is loud enough, its pitch (Hz, 0 if no clear pitch). It sends numbers only, never audio.
class Voices extends AudioWorkletProcessor {
  constructor() {
    super();
    this.hop = 1024; this.win = 2048; this.buf = [new Float32Array(this.win), new Float32Array(this.win)]; this.fill = 0; this.out = [];
    this.ds = Math.max(1, Math.round(sampleRate / 16000)); this.sr = sampleRate / this.ds; this.frame = 0;
  }
  pitch(x) {
    // Normalized autocorrelation on a 16 kHz copy, 80 to 700 Hz (adult and child voices, raised voices).
    const ds = this.ds, n = Math.floor(x.length / ds), y = new Float32Array(n);
    let mean = 0; for (let i = 0; i < n; i++) { y[i] = x[i * ds]; mean += y[i]; } mean /= n; for (let i = 0; i < n; i++) y[i] -= mean;
    const lo = Math.floor(this.sr / 700), hi = Math.min(n - 32, Math.ceil(this.sr / 80));
    let e0 = 0; for (let i = 0; i < n; i++) e0 += y[i] * y[i]; if (e0 < 1e-7) return 0;
    const r = new Float32Array(hi + 2); let top = 0;
    for (let lag = lo; lag <= hi; lag++) {
      let c = 0, e1 = 0, e2 = 0; for (let i = 0; i + lag < n; i++) { c += y[i] * y[i + lag]; e1 += y[i] * y[i]; e2 += y[i + lag] * y[i + lag]; }
      r[lag] = c / Math.sqrt(e1 * e2 + 1e-12); if (r[lag] > top) top = r[lag];
    }
    // The first peak close to the best one, so a period isn't mistaken for two (octave errors).
    let best = 0, bestLag = 0;
    for (let lag = lo + 1; lag < hi; lag++) if (r[lag] >= r[lag - 1] && r[lag] >= r[lag + 1] && r[lag] >= 0.9 * top) { best = r[lag]; bestLag = lag; break; }
    return best >= 0.6 && bestLag ? this.sr / bestLag : 0;
  }
  process(inputs) {
    const a = inputs[0] && inputs[0][0], b = inputs[1] && inputs[1][0], len = (a || b || []).length;
    if (!len) return true;
    for (let ch = 0; ch < 2; ch++) { const src = ch ? b : a, buf = this.buf[ch]; buf.copyWithin(0, len); buf.set(src || new Float32Array(len), this.win - len); }
    this.fill += len;
    if (this.fill >= this.hop) {
      this.fill = 0; this.frame++;
      const f = { t: currentTime, db: [0, 0], f0: [0, 0] };
      for (let ch = 0; ch < 2; ch++) {
        const buf = this.buf[ch]; let s = 0; for (let i = this.win - this.hop; i < this.win; i++) s += buf[i] * buf[i];
        f.db[ch] = 10 * Math.log10(s / this.hop + 1e-10);
        if (f.db[ch] > -55) f.f0[ch] = this.pitch(buf);
      }
      this.out.push(f);
      if (this.out.length >= 4) { this.port.postMessage(this.out); this.out = []; }
    }
    return true;
  }
}
registerProcessor("wl-voices", Voices);
