// Two-mic recording for Summit Sessions: speaker labels, pauses and voice cues.
//
// Works with one receiver carrying two mics on its left and right channels (RØDE Wireless GO II / PRO / ME in Split
// mode) or with two separate mics. Each mic gets a voice-activity detector (who is talking, when) and, when that mic is
// loud, a pitch track. Speech-to-text stays Chrome's: with Chrome 135+ each mic gets its own recognizer (fed only while
// that person is talking), so every line knows its speaker; otherwise one recognizer hears both and each phrase goes to
// whoever was talking while it was said. Audio is never recorded or stored: only text and numbers leave this file.
import { attribute, placeOwn, isEcho, mergeLines, isQuestion, countQuestions, speakingIn, voiceCues, metrics, transcriptText, WAIT } from "./timeline.js";

const SR = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);
const chromeMajor = () => { const m = (typeof navigator !== "undefined" && navigator.userAgent || "").match(/Chrom(?:e|ium)\/(\d+)/); return m ? +m[1] : 0; };
export const canTrack = () => !!SR && chromeMajor() >= 135;   // SpeechRecognition.start(MediaStreamTrack): Chrome/Edge 135+
export const canTwoMics = () => !!SR && typeof AudioWorkletNode !== "undefined" && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
const CONSTRAINTS = id => ({ audio: { ...(id ? { deviceId: { exact: id } } : {}), channelCount: { ideal: 2 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });

export async function listMics(ask) {
  if (ask) { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop()); }
  return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "audioinput").map(d => ({ id: d.deviceId, label: d.label || "Microphone", rode: /r(ø|o)de|wireless (go|pro|me|micro)/i.test(d.label || "") }));
}

export class Voices {
  constructor({ names, onLevels, onLine, onInterim, onNudge, onStatus } = {}) {
    Object.assign(this, { names, onLevels, onLine, onInterim, onNudge, onStatus });
    this.ctx = null; this.streams = []; this.cfg = null; this.G = 0; this.S = 1; this.x = { g: 16, s: 16 };
    this.floor = [-70, -70]; this.nf = [0, 0]; this.run = [0, 0]; this.hang = [0, 0]; this.on = [false, false]; this.open_ = [null, null];
    this.segs = []; this.lines = []; this.marks = []; this.t0 = null; this.recording = false; this.recs = []; this.mode = "";
    this.last = { db: [-90, -90] }; this.probe = null; this.nudged = {}; this.lastNudge = -99; this.cueSeen = 0; this.turnQ = 0; this.turnWho = "";
  }
  get guideIdx() { return this.G; }
  // cfg: { mode: "split", dev, guideCh } or { mode: "two", devG, devS }
  async open(cfg) {
    await this.close(); this.cfg = cfg;
    const ctx = this.ctx = new AudioContext({ latencyHint: "interactive" });
    await ctx.audioWorklet.addModule(new URL("./voices-worklet.js", import.meta.url));
    const node = this.node = new AudioWorkletNode(ctx, "wl-voices", { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit", channelInterpretation: "speakers" });
    const zero = ctx.createGain(); zero.gain.value = 0; node.connect(zero).connect(ctx.destination);
    const raw = [];   // raw[c] = an AudioNode output carrying mic c, as [node, outputIndex]
    if (cfg.mode === "two") {
      for (const id of [cfg.devG, cfg.devS]) { const st = await navigator.mediaDevices.getUserMedia(CONSTRAINTS(id)); this.streams.push(st); raw.push([ctx.createMediaStreamSource(st), 0]); }
      this.G = 0; this.S = 1; this.stereo = true;
    } else {
      const st = await navigator.mediaDevices.getUserMedia(CONSTRAINTS(cfg.dev)); this.streams.push(st);
      const set = st.getAudioTracks()[0].getSettings ? st.getAudioTracks()[0].getSettings() : {};
      this.stereo = set.channelCount == null ? true : set.channelCount >= 2;
      const src = ctx.createMediaStreamSource(st), sp = ctx.createChannelSplitter(2); src.connect(sp);
      raw.push([sp, 0], [sp, 1]);
      this.G = cfg.guideCh === 1 ? 1 : 0; this.S = 1 - this.G;
    }
    raw.forEach(([n, o], c) => n.connect(node, o, c));
    // Per-mic feeds for the recognizers: delayed 0.2 s so the detector can open the gate before the first word arrives,
    // and closed while that person is silent, so each recognizer mostly hears its own speaker.
    this.gates = []; this.dests = [];
    raw.forEach(([n, o], c) => { const d = ctx.createDelay(0.5); d.delayTime.value = 0.2; const g = ctx.createGain(); g.gain.value = 0; const dest = ctx.createMediaStreamDestination(); dest.channelCount = 1; n.connect(d, o); d.connect(g).connect(dest); this.gates[c] = g; this.dests[c] = dest; });
    const mix = ctx.createMediaStreamDestination(); mix.channelCount = 1; raw.forEach(([n, o]) => n.connect(mix, o)); this.mix = mix;
    node.port.onmessage = e => e.data.forEach(f => this.frame(f));
    if (cfg.x) this.x = { g: cfg.x.g || 16, s: cfg.x.s || 16 };
    return { stereo: this.stereo };
  }
  async close() {
    this.stopRecs(); this.streams.forEach(s => s.getTracks().forEach(t => t.stop())); this.streams = [];
    if (this.ctx) { try { await this.ctx.close(); } catch (e) { } } this.ctx = null;
  }
  now() { return this.ctx && this.t0 != null ? Math.max(0, this.ctx.currentTime - this.t0) : 0; }

  /* ---- voice activity, per mic ---- */
  frame(f) {
    const db = f.db; this.last = f;
    if (this.probe) this.probe.push(f);
    for (let c = 0; c < 2; c++) {
      const o = 1 - c, own = c === this.G ? "g" : "s", xt = c === this.G ? this.x.s : this.x.g;   // how far this mic sits below the other when only the other person talks
      // Noise floor: the quietest level in the first second, then it follows the room (down fast, up slowly).
      if (this.nf[c] < 48) { this.floor[c] = this.nf[c] ? Math.min(this.floor[c], db[c]) : db[c]; this.nf[c]++; }
      else if (!this.on[c]) this.floor[c] = db[c] < this.floor[c] ? this.floor[c] * 0.7 + db[c] * 0.3 : Math.min(this.floor[c] + 0.01, -30);
      const loud = db[c] > this.floor[c] + 9 && db[c] > -62, notLeak = db[c] > db[o] - Math.max(3, xt / 2);
      if (loud && notLeak) { this.run[c]++; this.hang[c] = 14; } else { this.run[c] = 0; if (this.hang[c] > 0) this.hang[c]--; }
      const was = this.on[c], is = was ? this.hang[c] > 0 : this.run[c] >= 2;
      this.on[c] = is;
      // Open the gate as soon as they start; close it 0.2 s after they stop (the audio to the recognizer runs 0.2 s behind).
      if (is !== was && this.gates && this.gates[c] && this.ctx) { const g = this.gates[c].gain, now = this.ctx.currentTime; g.cancelScheduledValues(now); g.setTargetAtTime(is ? 1 : 0, now + (is ? 0 : 0.2), is ? 0.01 : 0.05); }
      if (this.recording && this.t0 != null) {
        const t = f.t - this.t0;
        if (is && !was) this.open_[c] = { who: own, a: Math.max(0, t - 0.05), b: t, n: 0, m: 0, db: 0, voiced: 0, f0: [] };
        const s = this.open_[c];
        if (s && is) { s.b = t; s.m++; if (loud && notLeak) { s.n++; s.db += db[c]; if (f.f0[c] > 0) { s.voiced++; s.f0.push(f.f0[c]); } } }
        if (s && !is && was) { s.b = Math.max(s.a + 0.05, t - 0.3); if (s.n) this.segs.push(s); this.open_[c] = null; }
      }
    }
    this.onLevels && this.onLevels({ g: db[this.G], s: db[this.S], gOn: this.on[this.G], sOn: this.on[this.S] });
    // Every 5 s: talk share and voice cues (crying often produces no recognized words, so this can't wait for text).
    if (this.recording && this.t0 != null) { const t = f.t - this.t0; if (t - (this.lastTick || 0) >= 5) { this.lastTick = t; this.periodic(t); } }
  }
  segsNow() { const t = this.now(); return this.segs.concat(this.open_.filter(Boolean).map(s => ({ ...s, b: Math.max(s.b, t) }))); }

  /* ---- mic check: who sits on which channel, and how much each mic hears the other ---- */
  async probeFor(ms = 3500) { this.probe = []; await new Promise(r => setTimeout(r, ms)); const p = this.probe; this.probe = null; return p; }
  // Call while only one person talks. Returns the raw channel that was louder and by how many dB.
  async measure(ms) {
    const p = await this.probeFor(ms), fl = Math.max(...this.floor);
    const act = p.filter(f => Math.max(f.db[0], f.db[1]) > fl + 10);
    if (act.length < 8) return { ok: false };
    const d = act.reduce((s, f) => s + (f.db[0] - f.db[1]), 0) / act.length;
    return { ok: true, louder: d >= 0 ? 0 : 1, diff: Math.abs(d) };
  }
  setGuide(rawCh) { if (this.cfg.mode === "split") { this.G = rawCh; this.S = 1 - rawCh; } }
  swap() { [this.G, this.S] = [this.S, this.G]; }

  /* ---- speech to text ---- */
  start() {
    if (!this.ctx) return;
    if (this.t0 == null) this.t0 = this.ctx.currentTime;
    else this.ctx.resume();
    this.recording = true;
    if (!this.mode) this.mode = canTrack() && this.stereo ? "dual" : "mixed";
    this.startRecs();
  }
  pause() {
    this.recording = false; this.stopRecs();
    // Close open segments at the pause and stop the clock.
    const t = this.now(); this.open_.forEach((s, c) => { if (s) { s.b = t; if (s.n) this.segs.push(s); this.open_[c] = null; } });
    if (this.ctx) this.ctx.suspend();
  }
  startRecs() {
    this.stopRecs();
    const mk = (who, track) => {
      const rec = new SR(); rec.continuous = true; rec.interimResults = true; rec.lang = "en-US";
      const first = {}; let alive = true, errors = 0;
      rec.onresult = e => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i]; if (first[i] == null) first[i] = this.now();
          if (r.isFinal) { this.addText(who, r[0].transcript.trim(), first[i], this.now()); delete first[i]; } else interim += r[0].transcript;
        }
        this.onInterim && this.onInterim(who, interim);
      };
      rec.onerror = e => {
        errors++;
        if (e.error === "not-allowed" || e.error === "service-not-allowed") { this.onStatus && this.onStatus("blocked"); alive = false; }
        else if (e.error === "network") this.onStatus && this.onStatus("network");
        else if (this.mode === "dual" && (e.error === "aborted" || e.error === "audio-capture") && errors >= 2) this.fallback();
      };
      rec.onend = () => { for (const k in first) delete first[k]; if (alive && this.recording && this.recs.includes(rec)) setTimeout(() => { if (this.recording && this.recs.includes(rec)) try { track ? rec.start(track) : rec.start(); } catch (err) { } }, 250); };
      rec.halt = () => { alive = false; try { rec.abort(); } catch (err) { } };
      try { track ? rec.start(track) : rec.start(); } catch (err) { if (this.mode === "dual") { setTimeout(() => this.fallback(), 0); } else this.onStatus && this.onStatus("nostart"); }
      return rec;
    };
    if (this.mode === "dual") this.recs = [mk("g", this.dests[this.G].stream.getAudioTracks()[0]), mk("s", this.dests[this.S].stream.getAudioTracks()[0])];
    else this.recs = [mk("", canTrack() && !this.plainMic ? this.mix.stream.getAudioTracks()[0] : null)];
  }
  stopRecs() { const r = this.recs; this.recs = []; r.forEach(x => x.halt && x.halt()); }
  fallback() { if (this.mode !== "dual") return; this.mode = "mixed"; this.onStatus && this.onStatus("fallback"); if (this.recording) this.startRecs(); }

  addText(who, x, ti, tf) {
    if (!x) return;
    const segs = this.segsNow();
    const p = who ? placeOwn(segs, who, ti, tf) : attribute(segs, ti, tf);
    const line = { ...p, x };
    if (this.mode === "dual") {
      const recent = this.lines.filter(l => tf - (l.end || l.t) < 8);
      if (isEcho(line, recent, segs)) return;
      const echo = recent.find(l => isEcho(l, [line], segs)); if (echo) this.lines.splice(this.lines.indexOf(echo), 1);
    }
    this.lines.push(line);
    this.onLine && this.onLine(line);
    this.liveNudges(line);
  }
  mark(tag) { if (this.t0 != null) this.marks.push({ t: this.now(), tag }); }

  /* ---- gentle live nudges (at most one every 40 s, each kind at most every 3 minutes) ---- */
  nudge(kind, text, urgent) { const t = this.now(); if ((!urgent && t - this.lastNudge < 40) || t - (this.nudged[kind] ?? -999) < 180) return; this.lastNudge = t; this.nudged[kind] = t; this.onNudge && this.onNudge(kind, text); }
  liveNudges(line) {
    const N = this.names || {}, segs = this.segsNow(), t = this.now();
    if (line.who && line.who !== this.turnWho) { this.turnWho = line.who; this.turnQ = 0; }
    if (line.who === "g") {
      this.turnQ += Math.max(isQuestion(line.x) ? 1 : 0, countQuestions(line.x));
      if (this.turnQ >= 3) this.nudge("stack", "That was " + this.turnQ + " questions in a row. Pick one, then let " + (N.s || "them") + " answer.");
      // The previous guide line was a question and the guide spoke again within 3 s, with no answer in between.
      const prev = this.lines.filter(l => l !== line && l.who).slice(-1)[0];
      if (prev && prev.who === "g" && isQuestion(prev.x)) { const gap = line.t - (prev.end || prev.t), heard = speakingIn(segs, prev.end || prev.t, line.t).s; if (gap < WAIT && heard < 0.3) this.nudge("wait", "You spoke again " + Math.max(0, gap).toFixed(1) + " s after asking. Count to five in your head before you add anything."); }
    }
  }
  periodic(t) {
    const N = this.names || {}, segs = this.segsNow();
    // Watchdog: people have been talking but no words have come back. Step down: two recognizers, then one on both mics,
    // then one on Chrome's default microphone (still labeled by who was talking).
    if (this.modeAt == null) { this.modeAt = t; this.modeLines = this.lines.length; }
    const talked = speakingIn(segs, this.modeAt, t), heard = this.lines.length - this.modeLines;
    if (talked.g + talked.s >= 6 && heard === 0 && t - this.modeAt >= 12) {
      if (this.mode === "dual") this.fallback();
      else if (!this.plainMic) { this.plainMic = true; this.onStatus && this.onStatus("fallback"); if (this.recording) this.startRecs(); }
      this.modeAt = t; this.modeLines = this.lines.length;
    }
    if (t > 180) { const w = speakingIn(segs, 0, t); if (w.g + w.s > 60 && w.g / (w.g + w.s) >= 0.65) this.nudge("talk", "You've done about " + Math.round(100 * w.g / (w.g + w.s)) + "% of the talking so far. Ask one open question and wait."); }
    const c = voiceCues(segs, "s"), lastC = c[c.length - 1];
    if (lastC && t - lastC.b < 20) this.nudge("upset", (N.s || "They") + "'s voice changed a lot just now (" + lastC.cues.slice(0, 2).join(", ") + "). If they're upset: slow down, “This matters to you, I can see that,” then wait.", true);
  }
  /* ---- the result ---- */
  result() {
    const total = this.now(), segs = this.segsNow().sort((p, q) => p.a - q.a), raw = [...this.lines].sort((p, q) => p.t - q.t), lines = mergeLines(raw);
    const cues = voiceCues(segs, "s"), m = metrics(segs, raw, total), names = this.names || {};
    const text = transcriptText({ lines, segs, marks: this.marks, cues, names, metricsCut: m.cutInTimes });
    return { mode: this.mode, text, lines, metrics: m, cues: cues.map(c => ({ a: Math.round(c.a), b: Math.round(c.b), cues: c.cues })), marks: this.marks.map(x => ({ t: Math.round(x.t), tag: x.tag })) };
  }
}
