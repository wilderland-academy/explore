// Summit Session timeline: who spoke when, the silences between, and voice cues, from two microphones.
// Pure functions only (no browser APIs), so they run the same in the session room and in tests.
//
// Inputs, all times in seconds of session time (paused time doesn't count):
//   segs:  [{ who: "g"|"s", a, b, n, db, f0: [Hz…], voiced }] speech segments from the voice-activity detector.
//          n = frames, db = summed frame dB, voiced = frames with a clear pitch, f0 = those pitches.
//   lines: [{ who: "g"|"s"|"", t, end, x, mixed? }] recognized text, attributed to a speaker.
//   marks: [{ t, tag }] moments the guide marked during the session.
// Nothing here stores or needs audio.

export const WAIT = 3;          // seconds: Rowe's wait-time threshold (marked effects from about 2.7 s up)
export const SILENCE_NOTE = 2.5; // seconds of silence worth writing into the transcript
const COMMON = new Set("will may june april august grace hope faith joy rose summer art bill mark pat sue sky river autumn dawn hunter piper ivy lily daisy max sunny star page chase reed brook".split(" "));

const median = xs => { const v = xs.filter(x => isFinite(x)).sort((p, q) => p - q); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const r1 = x => Math.round(x * 10) / 10;
export const clockOf = s => { s = Math.max(0, Math.floor(s)); return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); };

// A rough "is this a question" check for unpunctuated speech-to-text. Used for counts and live nudges only; the AI
// review makes its own judgment from the words.
const QSTART = /^(what|why|how|when|where|who|whom|whose|which|do|does|did|is|are|was|were|am|can|could|would|will|should|shall|have|has|had|may|might|any|anything|tell me|walk me|help me understand|i wonder|so what|and what|but what|and how|so how|and why|so why|okay what|ok what|okay so|so do|so are|and do|and is)\b(?!['’])/i;
const QTAIL = /\b(right|okay|ok|yeah|huh|you think|do you think|isn't it|aren't you|don't you|didn't you|can you|could you|would you|will you|does that work|what do you think|how come)\s*\??$/i;
// How many questions one stretch of speech holds ("how are you feeling what was the hardest part" is two).
const QSPLIT = /\?|\s+(?=(?:(?:and|or|so|okay|ok|like)\s+)?(?:what|why|how|when|where|who|which|do you|did you|does it|are you|were you|can you|could you|would you|will you|is it|is that|was it|have you|has it)\b)/i;
export function isQuestion(text) {
  const t = String(text || "").trim().toLowerCase().replace(/[.!]+$/, "");
  if (!t) return false;
  if (/\?\s*$/.test(t)) return true;
  if (/^(?:just\s+)?do (?:your|it|that|this|the|a|an|some|what)\b/.test(t)) return false;   // "do your best" is an instruction
  if (QSTART.test(t) || QTAIL.test(t)) return true;
  // Look at the last clause: questions often follow a lead-in ("I noticed you've been waiting, what have you tried").
  const parts = t.split(/[,;]/).map(x => x.trim()).filter(Boolean), last = parts[parts.length - 1] || t;
  if (QSTART.test(last)) return true;
  const bits = t.split(QSPLIT).map(x => x.trim()).filter(x => x.split(/\s+/).length >= 2);
  return bits.length > 1 && QSTART.test(bits[bits.length - 1]);
}
export const countQuestions = text => String(text || "").split(QSPLIT).map(x => x.trim()).filter(x => x.split(/\s+/).length >= 2 && isQuestion(x)).length;

// Speaking time per speaker in a window, from the segments.
export function speakingIn(segs, a, b) {
  const o = { g: 0, s: 0 };
  for (const x of segs) { const lo = Math.max(a, x.a), hi = Math.min(b, x.b); if (hi > lo) o[x.who] += hi - lo; }
  return o;
}

// One recognizer heard both mics (or the browser can't run two): give each recognized phrase to whoever was speaking
// while it was said. ti = when its first words appeared, tf = when it was final. Recognition runs a little behind speech.
// Where a phrase started: the speaker's latest segment that had begun by the time its first words were recognized.
function startOf(segs, who, ti, lag) {
  let best = null; for (const x of segs) if (x.who === who && x.a <= ti + 0.05 && (!best || x.a > best.a)) best = x;
  return best && best.b > ti - 2.5 ? best.a : Math.max(0, ti - lag);
}
function endOf(segs, who, t, tf) { let e = null; for (const x of segs) if (x.who === who && x.a < tf && x.b > t) e = Math.max(e ?? 0, Math.min(tf, x.b)); return e ?? tf; }
export function attribute(segs, ti, tf, lag = 0.6) {
  const a = Math.max(0, ti - lag - 1.0), b = Math.max(a + 0.2, tf - 0.2), w = speakingIn(segs, a, b), tot = w.g + w.s;
  if (tot < 0.15) return { who: "", mixed: false, t: Math.max(0, ti - lag), end: tf };
  const who = w.g >= w.s ? "g" : "s", minor = Math.min(w.g, w.s), t = startOf(segs, who, ti, lag);
  return { who, mixed: minor >= 0.6 && minor / tot >= 0.35, t, end: endOf(segs, who, t, tf) };
}
// Each mic had its own recognizer: the speaker is known; find when they started and stopped saying it.
export function placeOwn(segs, who, ti, tf, lag = 0.6) {
  const t = startOf(segs, who, ti, lag);
  return { who, mixed: false, t, end: endOf(segs, who, t, tf) };
}

// With two recognizers, a loud voice can leak into the other mic and be transcribed twice. Drop the copy heard on the
// mic of whoever wasn't speaking.
const words = s => String(s || "").toLowerCase().replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter(w => w.length > 1);
export function isEcho(line, others, segs) {
  const A = new Set(words(line.x)); if (A.size < 2) return false;
  for (const o of others) {
    if (o.who === line.who || Math.abs(o.t - line.t) > 4) continue;
    const B = new Set(words(o.x)); let hit = 0; A.forEach(w => { if (B.has(w)) hit++; });
    if (hit / Math.min(A.size, B.size) < 0.6) continue;
    const w = speakingIn(segs, Math.min(o.t, line.t) - 0.5, Math.max(o.end || o.t, line.end || line.t) + 0.5);
    if (w[line.who] < w[o.who]) return true;
  }
  return false;
}

// Join a speaker's back-to-back phrases into one line for reading.
export function mergeLines(lines, gap = 1.2) {
  const out = [];
  for (const l of [...lines].sort((p, q) => p.t - q.t)) {
    const p = out[out.length - 1];
    if (p && p.who === l.who && !p.mixed && !l.mixed && l.t - (p.end || p.t) < gap && (p.x.length + l.x.length) < 400) { p.x += " " + l.x; p.end = Math.max(p.end || p.t, l.end || l.t); }
    else out.push({ ...l });
  }
  return out;
}

// Per-segment voice summary: loudness, pitch (median, and spread in semitones) and how much of it had a clear pitch.
const st = (f, ref) => 12 * Math.log2(f / ref);
export function voiceOf(seg) {
  const f0 = (seg.f0 || []).filter(x => x > 60 && x < 900), m0 = median(f0), f = m0 ? f0.filter(x => Math.abs(st(x, m0)) <= 9) : f0, med = median(f);   // drop likely octave errors
  const spread = med && f.length > 4 ? Math.sqrt(f.reduce((p, x) => p + st(x, med) ** 2, 0) / f.length) : null;
  return { dur: seg.b - seg.a, db: seg.n ? seg.db / seg.n : null, f0: med, spread, voiced: seg.n ? (seg.voiced || 0) / seg.n : null, dense: seg.m ? seg.n / seg.m : null };
}

// Voice cues for one speaker, compared with that speaker's own usual voice in this session. These are acoustic signs
// (pitch up and unsteady, broken-up or very quiet speech), not emotions. The review reads them alongside the words.
export function voiceCues(segs, who = "s") {
  const mine = segs.filter(x => x.who === who && x.b - x.a >= 0.8).map(x => ({ seg: x, v: voiceOf(x) })).filter(x => x.v.db != null);
  if (mine.length < 5) return [];
  const base = { f0: median(mine.map(x => x.v.f0)), spread: median(mine.map(x => x.v.spread)), db: median(mine.map(x => x.v.db)), voiced: median(mine.map(x => x.v.voiced)), dense: median(mine.map(x => x.v.dense)) };
  const out = [];
  for (const { seg, v } of mine) {
    const up = !!(base.f0 && v.f0 && v.f0 >= base.f0 * 1.2), shaky = !!(base.spread && v.spread && v.spread >= Math.max(3, base.spread * 1.6)),
      broken = !!(base.voiced && v.voiced != null && v.voiced <= base.voiced * 0.6), choppy = !!(base.dense && v.dense != null && v.dense <= base.dense * 0.75),
      quiet = base.db != null && v.db <= base.db - 6, loud = base.db != null && v.db >= base.db + 6;
    const c = [up && "pitch well above their usual", shaky && "unsteady pitch", broken && "breathy or broken-up voice", choppy && "speech in short bursts", quiet && "much quieter than usual", loud && "much louder than usual"].filter(Boolean);
    if ((up && (shaky || broken || choppy)) || ((choppy || broken) && quiet)) out.push({ a: seg.a, b: seg.b, cues: c });
  }
  // Merge flagged stretches within 20 s into one moment.
  const merged = [];
  for (const x of out) { const p = merged[merged.length - 1]; if (p && x.a - p.b < 20) { p.b = x.b; x.cues.forEach(c => { if (!p.cues.includes(c)) p.cues.push(c); }); p.n++; } else merged.push({ ...x, cues: [...x.cues], n: 1 }); }
  return merged;
}

// Turns and pacing, measured from the segments (and the text, for which turns were questions).
export function metrics(segs, lines, total) {
  segs = [...segs].sort((p, q) => p.a - q.a);
  const g = segs.filter(x => x.who === "g").reduce((p, x) => p + x.b - x.a, 0), s = segs.filter(x => x.who === "s").reduce((p, x) => p + x.b - x.a, 0);
  const nextOnset = (t, skipWho) => { let best = null; for (const x of segs) if (x.a > t + 0.05 && (!skipWho || x.who !== skipWho)) { if (!best || x.a < best.a) best = x; } return best; };
  // Questions: a guide line that reads as a question. What happened next: the student answered, or the guide kept going.
  const qs = lines.filter(l => l.who === "g" && isQuestion(l.x));
  let answered = 0, keptGoing = 0, gaveSpace = 0; const waits = [], fills = [];
  for (const q of qs) {
    const end = q.end || q.t, nx = nextOnset(end - 0.05);
    if (!nx) continue;
    const w = Math.max(0, nx.a - end);
    if (nx.who === "s") { answered++; waits.push(w); if (w >= WAIT) gaveSpace++; }
    else if (w < WAIT) { keptGoing++; fills.push(w); }
    else { const after = nextOnset(end - 0.05, "g"); if (after) { answered++; waits.push(after.a - end); gaveSpace++; } }
  }
  // Stacked questions: two or more questions in one guide turn (no student speech in between).
  let stacked = 0, turnQ = 0, lastWho = "";
  for (const l of [...lines].sort((p, q) => p.t - q.t)) {
    if (!l.who) continue;
    if (l.who !== lastWho) { if (lastWho === "g" && turnQ >= 2) stacked++; turnQ = 0; lastWho = l.who; }
    if (l.who === "g") turnQ += Math.max(isQuestion(l.x) ? 1 : 0, countQuestions(l.x));
  }
  if (lastWho === "g" && turnQ >= 2) stacked++;
  // Cut-ins: the guide started while the student was mid-sentence and kept talking (short "mm-hm"s don't count), and the
  // student stopped soon after.
  const cutIns = [];
  for (const x of segs) if (x.who === "g" && x.b - x.a >= 1.0) { const on = segs.find(y => y.who === "s" && y.a < x.a - 0.2 && y.b > x.a + 0.1); if (on && on.b - x.a < 1.5) cutIns.push(x.a); }
  // Wait time II: after the student stops, how long before the guide speaks.
  const after = [];
  for (let i = 0; i < segs.length; i++) { const x = segs[i]; if (x.who !== "s") continue; const nx = nextOnset(x.b - 0.05); if (nx && nx.who === "g" && !segs.some(y => y.who === "s" && y.a > x.b && y.a < nx.a)) after.push(Math.max(0, nx.a - x.b)); }
  // Student thinking pauses the guide waited through: silence of 2 s or more between two of the student's own segments.
  let thinking = 0; for (let i = 1; i < segs.length; i++) { const p = segs[i - 1], x = segs[i]; if (p.who === "s" && x.who === "s" && x.a - p.b >= 2) thinking++; }
  // Longest student turn: student segments joined until the guide speaks for more than a second.
  let longest = 0, cur = 0, curStart = null;
  for (const x of segs) { if (x.who === "s") { if (curStart == null) curStart = x.a; cur = x.b - curStart; longest = Math.max(longest, cur); } else if (x.b - x.a > 1) { curStart = null; cur = 0; } }
  return {
    total: r1(total || 0), guideSecs: Math.round(g), studentSecs: Math.round(s), guidePct: g + s > 5 ? Math.round(100 * g / (g + s)) : null,
    questions: qs.length, answered, keptGoing, gaveSpace, medianWait: waits.length ? r1(median(waits)) : null, medianFill: fills.length ? r1(median(fills)) : null,
    stacked, cutIns: cutIns.length, cutInTimes: cutIns.map(r1).slice(0, 20), waitAfterStudent: after.length ? r1(median(after)) : null, thinking, longestStudent: Math.round(longest)
  };
}

// The written transcript: labeled lines, plus notes in parentheses for long silences, cut-ins, voice cues and the
// guide's marks. The guide can edit it on the wrap-up screen, and the review reads it.
export function transcriptText({ lines, segs = [], marks = [], cues = [], names, metricsCut = [] }) {
  const N = { g: names.g || "Guide", s: names.s || "Student", "": "?" }, items = [];
  for (const l of lines) items.push({ t: l.t, k: 1, s: "[" + clockOf(l.t) + "] " + (l.who ? N[l.who] + (l.mixed ? " (mixed with " + N[l.who === "g" ? "s" : "g"] + ")" : "") + ": " : "") + l.x.trim() });
  const sorted = [...segs].sort((p, q) => p.a - q.a);
  for (let i = 1; i < sorted.length; i++) { const gap = sorted[i].a - Math.max(...sorted.slice(0, i).map(x => x.b)); if (gap >= SILENCE_NOTE) items.push({ t: sorted[i].a - gap, k: 4, s: "[" + clockOf(sorted[i].a - gap) + "] (" + Math.round(gap) + "s silence)" }); }
  for (const t of metricsCut) items.push({ t: t + 0.01, k: 2, s: "[" + clockOf(t) + "] (" + N.g + " started while " + N.s + " was still talking)" });
  for (const c of cues) items.push({ t: c.a - 0.02, k: 0, s: "[" + clockOf(c.a) + "–" + clockOf(c.b) + "] (voice: " + N.s + ": " + c.cues.join(", ") + "; often a sign of being upset or crying, sometimes of excitement)" });
  for (const m of marks) items.push({ t: m.t, k: 3, s: "[" + clockOf(m.t) + "] (marked by " + N.g + ": " + m.tag + ")" });
  return items.sort((p, q) => p.t - q.t || p.k - q.k).map(x => x.s).join("\n");
}

// Before the transcript goes to the AI, names become GUIDE and STUDENT (labels, notes and, where it's safe, words).
// The review writes STUDENT back, and the page shows the real name. Common-word names (Will, May, April…) are only
// swapped in labels and notes, never in what was said.
export function pseudonymize(text, names) {
  const g = String(names.g || "").trim(), s = String(names.s || "").trim();
  const re = n => new RegExp("\\b" + n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "g");
  return String(text || "").split("\n").map(line => {
    const m = line.match(/^(\[[^\]]*\]\s*)(.*)$/); if (!m) return line;
    let [, stamp, rest] = m;
    const lab = rest.match(/^([^:(]{1,40}?)(\s*\(mixed with [^)]*\))?:\s/);
    if (lab) {
      const who = lab[1].trim(), tag = who === g ? "GUIDE" : who === s ? "STUDENT" : who;
      rest = tag + (lab[2] ? lab[2].replace(g ? re(g) : /$^/, "GUIDE").replace(s ? re(s) : /$^/, "STUDENT") : "") + ": " + rest.slice(lab[0].length);
    }
    if (/^\(/.test(rest) || lab) {
      const isNote = /^\(/.test(rest);
      for (const [n, tag] of [[s, "STUDENT"], [g, "GUIDE"]]) if (n && n.length >= 2 && (isNote || (n.length >= 3 && !COMMON.has(n.toLowerCase())))) rest = rest.replace(re(n), tag);
    }
    return stamp + rest;
  }).join("\n");
}
// Free text (the guide's notes, last session's plan): swap names wherever they appear, except common-word names.
export function pseudoFree(text, names) {
  let out = String(text || "");
  for (const [n, tag] of [[String(names.s || "").trim(), "STUDENT"], [String(names.g || "").trim(), "GUIDE"]]) if (n.length >= 2 && !COMMON.has(n.toLowerCase())) out = out.replace(new RegExp("\\b" + n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "g"), tag);
  return out;
}
export const depseudo = (x, names) => typeof x === "string" ? x.replace(/\bSTUDENT\b/g, names.s || "the student").replace(/(^|[.!?]\s+|[“"]\s*)GUIDE\b/g, "$1You").replace(/\bGUIDE\b/g, "you") : Array.isArray(x) ? x.map(y => depseudo(y, names)) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, depseudo(v, names)])) : x;

// Commitments, old and new shapes: strings (older reviews) or { text, who, stated }.
export function commitmentsOf(a) {
  return (a && Array.isArray(a.commitments) ? a.commitments : []).map(c => typeof c === "string" ? { text: c, who: "student", stated: true, by: "" } : { text: String(c.text || ""), who: c.who === "guide" ? "guide" : "student", stated: c.stated !== false, by: String(c.by || "") }).filter(c => c.text);
}
