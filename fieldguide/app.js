// Mentor Mindset Field Guide (staff only). Sign-in comes from /auth.js; data lives in Firestore under mentor/{uid}/…
// AI calls go through the relay in /relay/worker.js, whose address an admin saves under Admin.
import { getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, addDoc, query, orderBy, limit, where } from "https://www.gstatic.com/firebasejs/13.3.0/firebase-firestore-lite.js";
import * as D from "./data.js";
import { coachLog, autosaver } from "/guides/log.js";
import { mountQuiz } from "/guides/training/quiz.js";
import { MENTOR } from "/guides/training/banks.js";
import { Voices, listMics, canTwoMics } from "./voices.js";
import * as TL from "./timeline.js";
// Coach's tent conversations and scored practice reps are saved to each guide's private history (/guides/partner/).
const saveLog = autosaver(() => user && db ? coachLog(db, user) : null, () => console.warn("Couldn't save to history"));

const GUESTS = ["ian@silverlineventures.com", "online@bodyform.com", "ian.silverberg@gmail.com", "iansilverberg@gmail.com", "knightcourtney@hotmail.com"];
const ADMINS = ["alex@wilderland.academy", "sarah@wilderland.academy", "shanan@wilderland.academy", "april@wilderland.academy", "scott@wilderland.academy"];
const $ = (s, r) => (r || document).querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function h(tag, attrs, kids) { const e = document.createElement(tag); if (attrs) for (const k in attrs) { if (k === "class") e.className = attrs[k]; else if (k === "text") e.textContent = attrs[k]; else if (k === "html") e.innerHTML = attrs[k]; else if (k.startsWith("on")) e[k] = attrs[k]; else if (attrs[k] !== false && attrs[k] != null) e.setAttribute(k, attrs[k]); } (kids || []).forEach(c => { if (c) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); }); return e; }
const ul = items => h("ul", null, items.map(t => h("li", { text: t })));
const local = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } } };
const app = $("#app");
let fb, db, user = null, isAdmin = false, relay = "", startedFor = null, authSeq = 0;

/* ---------------- sign-in gate ---------------- */
function gate(msg) { startedFor = null; $("#trail").hidden = true; app.innerHTML = ""; app.appendChild(h("section", { class: "view" }, [h("div", { class: "card gate" }, [h("h2", { text: "Wilderland staff area" }), h("p", { class: "dim", text: msg })])])); }
async function onAuth(u) {
  const seq = ++authSeq; user = u;
  if (!u) return gate("Sign in with your Wilderland account, top right, to open the field guide.");
  if (startedFor === u.uid) return;
  const email = (u.email || "").toLowerCase(); isAdmin = ADMINS.includes(email);
  let ok = isAdmin || GUESTS.includes(email);
  if (!ok) { try { ok = (await getDoc(doc(db, "staff", email))).exists(); } catch (e) { ok = false; } }
  if (seq !== authSeq) return;
  if (!ok) return gate("This area is for Wilderland guides and staff. If that's you, ask Alex to add your account.");
  try { const c = await getDoc(doc(db, "mentorConfig", "main")); relay = c.exists() ? (c.data().relay || "") : ""; } catch (e) { relay = ""; }
  if (seq !== authSeq) return;
  startedFor = u.uid; sess = { screen: "list", student: null, session: null, students: null, sessions: null }; buildNav(); $("#trail").hidden = false; route();
}
(async () => {
  while (!window.wlFirebase) await new Promise(r => setTimeout(r, 50));
  fb = window.wlFirebase; db = getFirestore(fb.app);
  document.addEventListener("wl-auth", e => onAuth(e.detail));
  if (fb.auth.authStateReady) { await fb.auth.authStateReady(); onAuth(fb.auth.currentUser); }
})();

/* ---------------- AI through the relay ---------------- */
async function ai(messages, { system = "", tier = "deep", max = 900 } = {}) {
  if (!relay) throw { code: "norelay" };
  const r = await fetch(relay, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + await user.getIdToken() }, body: JSON.stringify({ system, messages, tier, max }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw { code: r.status, message: j.error || "" };
  return j.text || "";
}
const aiErr = e => e && e.code === "norelay" ? "The AI isn't connected yet. An admin adds the relay address under Admin." : e && e.code === 429 ? "The AI is busy. Wait a minute and try again." : e && e.code === 401 || e && e.code === 403 ? "The AI relay didn't recognize your account. Sign out and back in, or ask an admin." : "The AI didn't answer. Try again in a moment.";
function parseJSON(t) { const m = (t || "").match(/\{[\s\S]*\}/); if (!m) throw new Error("format"); return JSON.parse(m[0]); }
const clamp4 = x => Math.max(0, Math.min(4, Math.round(Number(x) || 0)));
const meter = (label, v) => h("div", { class: "score" }, [h("span", { text: label }), h("div", { class: "meter" }, [h("i", { style: "width:" + v * 25 + "%" })]), h("b", { text: v + "/4" })]);

/* ---------------- routing ---------------- */
const STOPS = [["map", "Map", ""], ["start", "Trailhead", "The idea in five minutes"], ["evidence", "The evidence", "What the studies found"], ["spot", "Lookout", "Spot enforcer and protector moves"], ["phrases", "Phrasebook", "Say this instead"], ["moments", "Trail moments", "What to say right now"], ["trust", "Rough terrain", "Jaded and shut-down kids"], ["stories", "Campfire", "Where it worked"], ["practice", "Practice range", "Rehearse and get scored"], ["coach", "Coach's tent", "Ask about a real situation"], ["oneonone", "Summit Sessions", "Run the weekly Summit Session"], ["habits", "Pack list", "How we make it stick"], ["checkpoint", "Checkpoint", "Earn your Mentor Mindset badge"]];
function buildNav() { const nav = $("#nav"); nav.innerHTML = ""; STOPS.concat(isAdmin ? [["admin", "Admin", ""]] : []).forEach(s => nav.appendChild(h("a", { href: "#" + s[0], text: s[1] }))); }
const VIEWS = {};
// Summit Sessions live on each student's page in Students (the Coaching tab, Field Guides only), which shows the
// session room below in a frame: /fieldguide/?embed=1&sid=<lsStudents id>#sessions, opened on that student. Outside
// that frame, old #sessions links go to Students.
const EMBED_SID = window.wlEmbed ? (new URLSearchParams(location.search).get("sid") || "") : "";
// sid=all: the Coaching tab at the top of Students, which shows the whole session room (every student) in the frame.
const EMBED_ALL = EMBED_SID === "all";
function route() {
  if (!startedFor) return;
  if (EMBED_SID) { if (location.hash !== "#sessions") history.replaceState(null, "", "#sessions"); }
  else if (location.hash === "#sessions") { location.replace("/guides/roster/"); return; }
  if (live.on) { if (location.hash !== "#sessions") history.replaceState(null, "", "#sessions"); return; }
  let v = location.hash.slice(1); if (!VIEWS[v] || (v === "admin" && !isAdmin)) v = "map";
  document.querySelectorAll("#nav a").forEach(a => { if (a.getAttribute("href") === "#" + v) { a.setAttribute("aria-current", "page"); a.scrollIntoView && a.scrollIntoView({ block: "nearest", inline: "center" }); } else a.removeAttribute("aria-current"); });
  const sec = h("section", { class: "view" }); app.innerHTML = ""; app.appendChild(sec); VIEWS[v](sec); pager(sec, STOPS.map(s => [s[0], s[1]]), v); window.scrollTo(0, 0);
}
// Previous / next section, at the bottom of every section.
function pager(sec, list, id) {
  const i = list.findIndex(s => s[0] === id); if (i < 0) return;
  const p = list[i - 1], n = list[i + 1];
  if (!p && !n) return;
  const a = (s, dir) => h("a", { class: "pg " + dir, href: "#" + s[0] }, [h("small", { text: dir === "prev" ? "← Previous" : "Next →" }), h("b", { text: s[1] })]);
  sec.appendChild(h("nav", { class: "pager noprint", "aria-label": "More sections" }, [p ? a(p, "prev") : h("span"), n ? a(n, "next") : h("span")]));
}

addEventListener("hashchange", route);
// Framed inside Students (?embed=1), the host page owns the title, so headings here step down a level.
const head = (sec, title, lede) => { sec.appendChild(h(window.wlEmbed ? "h2" : "h1", { html: title })); if (lede) sec.appendChild(h("p", { class: "lede", text: lede })); };
const card = (cls, kids) => h("div", { class: "card " + (cls || "") }, kids);

/* ---------------- map ---------------- */
VIEWS.map = sec => {
  head(sec, "The <span>Mentor Mindset</span> Field Guide", D.WHY.lede);
  sec.appendChild(card("M-edge", [h("h2", { text: D.WHY.title }), ...D.WHY.paras.map(p => h("p", { text: p })), h("p", { html: "<b>Required for every guide.</b> " + esc(D.WHY.expect) })]));
  const pts = [[80, 452], [222, 398], [130, 292], [302, 250], [442, 342], [592, 420], [732, 352], [622, 240], [470, 162], [566, 84], [712, 118], [836, 196], [846, 300]];
  let svg = `<svg viewBox="0 0 900 520" role="img" aria-label="Trail map of the field guide">
  <g filter="url(#wlx-m)"><rect x="-20" y="-20" width="940" height="560" fill="#0d2a22"/><ellipse cx="214.2" cy="108.8" rx="1.2" ry="0.8" fill="#a7c4b4"/><ellipse cx="522.8" cy="121.1" rx="1.7" ry="0.8" fill="#a7c4b4"/><ellipse cx="210.9" cy="199.1" rx="1.3" ry="1" fill="#d5f367"/><ellipse cx="357.4" cy="172.2" rx="1" ry="0.6" fill="#a7c4b4"/><ellipse cx="350.9" cy="3" rx="1.6" ry="0.6" fill="#a7c4b4"/><ellipse cx="38.5" cy="156" rx="1.6" ry="0.6" fill="#a7c4b4"/><ellipse cx="646.9" cy="175.8" rx="1.5" ry="1" fill="#d5f367"/><ellipse cx="655.3" cy="115.4" rx="1.8" ry="0.6" fill="#d5f367"/><ellipse cx="87.7" cy="27.2" rx="1" ry="1.1" fill="#d5f367"/><ellipse cx="701.1" cy="171" rx="1.2" ry="1" fill="#a7c4b4"/><ellipse cx="315.8" cy="117" rx="1.4" ry="1" fill="#a7c4b4"/><ellipse cx="824.2" cy="5.7" rx="1.1" ry="0.8" fill="#a7c4b4"/><ellipse cx="146.8" cy="172.1" rx="1.8" ry="1" fill="#a7c4b4"/><ellipse cx="93.7" cy="131.1" rx="1.4" ry="1.1" fill="#d5f367"/><ellipse cx="256.5" cy="12.7" rx="1.7" ry="1.1" fill="#f6f8ea"/><ellipse cx="309.7" cy="13.3" rx="1.7" ry="0.5" fill="#d5f367"/><ellipse cx="691.9" cy="174.6" rx="0.8" ry="0.8" fill="#f6f8ea"/><ellipse cx="340" cy="117.3" rx="1.4" ry="1" fill="#d5f367"/><ellipse cx="454.9" cy="199.7" rx="1.1" ry="0.5" fill="#a7c4b4"/><ellipse cx="482" cy="189.8" rx="1.8" ry="0.7" fill="#d5f367"/><ellipse cx="140.6" cy="8.5" rx="1.7" ry="0.7" fill="#f6f8ea"/><ellipse cx="807" cy="75.6" rx="1.3" ry="0.8" fill="#a7c4b4"/><ellipse cx="780.1" cy="136.2" rx="0.9" ry="1.1" fill="#a7c4b4"/><ellipse cx="244.2" cy="126.9" rx="1.5" ry="1" fill="#d5f367"/><ellipse cx="880" cy="104.2" rx="1.3" ry="0.5" fill="#d5f367"/><ellipse cx="888.7" cy="63" rx="1.2" ry="0.8" fill="#f6f8ea"/><ellipse cx="54.1" cy="125.5" rx="1.3" ry="0.9" fill="#d5f367"/><ellipse cx="548" cy="55.8" rx="1.3" ry="0.8" fill="#a7c4b4"/><ellipse cx="19.1" cy="73.8" rx="1.4" ry="0.7" fill="#a7c4b4"/><ellipse cx="288" cy="72.8" rx="1.1" ry="0.7" fill="#a7c4b4"/><ellipse cx="237.7" cy="157.5" rx="0.9" ry="1" fill="#a7c4b4"/><ellipse cx="615.4" cy="26.3" rx="1.3" ry="0.9" fill="#d5f367"/><ellipse cx="214.8" cy="37.5" rx="1.2" ry="0.9" fill="#f6f8ea"/><ellipse cx="540.7" cy="189.8" rx="1.5" ry="0.6" fill="#f6f8ea"/><ellipse cx="72" cy="148.4" rx="1" ry="0.8" fill="#d5f367"/><ellipse cx="202.5" cy="24.2" rx="1.3" ry="0.6" fill="#a7c4b4"/><ellipse cx="165.2" cy="55.7" rx="1.6" ry="0.9" fill="#a7c4b4"/><ellipse cx="310.8" cy="25.9" rx="1.1" ry="1" fill="#d5f367"/><ellipse cx="418.2" cy="126.8" rx="1.1" ry="0.8" fill="#f6f8ea"/><ellipse cx="828.6" cy="31.2" rx="0.8" ry="1" fill="#a7c4b4"/><ellipse cx="888.2" cy="86.9" rx="1.8" ry="1" fill="#f6f8ea"/><ellipse cx="29.1" cy="91.3" rx="1.6" ry="0.9" fill="#d5f367"/><ellipse cx="489.5" cy="177.9" rx="1.7" ry="1" fill="#d5f367"/><ellipse cx="108" cy="48.9" rx="0.8" ry="1" fill="#a7c4b4"/><ellipse cx="831.5" cy="179.3" rx="1.7" ry="0.8" fill="#f6f8ea"/><ellipse cx="432.9" cy="24.2" rx="1.3" ry="0.6" fill="#f6f8ea"/><ellipse cx="472.5" cy="82.8" rx="1.7" ry="0.8" fill="#d5f367"/><ellipse cx="112.9" cy="194.4" rx="1.3" ry="1" fill="#f6f8ea"/><ellipse cx="316.7" cy="39.5" rx="1.3" ry="1" fill="#f6f8ea"/><ellipse cx="215.5" cy="54.8" rx="1.7" ry="0.6" fill="#f6f8ea"/><ellipse cx="438.8" cy="114.2" rx="1.2" ry="0.9" fill="#f6f8ea"/><ellipse cx="241.7" cy="105.5" rx="1.2" ry="0.8" fill="#f6f8ea"/><ellipse cx="771.3" cy="155" rx="0.8" ry="0.5" fill="#d5f367"/><ellipse cx="877.2" cy="170.9" rx="0.9" ry="0.8" fill="#d5f367"/><ellipse cx="141.3" cy="14.4" rx="1.2" ry="0.7" fill="#d5f367"/><ellipse cx="324.8" cy="38.2" rx="1.1" ry="0.6" fill="#a7c4b4"/><ellipse cx="3.1" cy="144.6" rx="1.6" ry="0.8" fill="#f6f8ea"/><ellipse cx="335.9" cy="120.9" rx="1.6" ry="0.7" fill="#f6f8ea"/><ellipse cx="560.6" cy="86.3" rx="1.2" ry="0.8" fill="#a7c4b4"/><ellipse cx="283.5" cy="190.1" rx="1.2" ry="0.5" fill="#f6f8ea"/><ellipse cx="482.3" cy="139" rx="0.9" ry="0.7" fill="#d5f367"/><ellipse cx="117.3" cy="5.6" rx="1.1" ry="1.1" fill="#a7c4b4"/><ellipse cx="711.8" cy="52.4" rx="1.3" ry="0.6" fill="#a7c4b4"/><ellipse cx="596.1" cy="177.5" rx="1.6" ry="0.9" fill="#a7c4b4"/><ellipse cx="286.6" cy="106.4" rx="1.6" ry="0.9" fill="#d5f367"/><ellipse cx="129.2" cy="154.9" rx="0.8" ry="0.5" fill="#f6f8ea"/><ellipse cx="593.3" cy="75.2" rx="1.6" ry="0.7" fill="#f6f8ea"/><ellipse cx="22.9" cy="23" rx="1.3" ry="0.9" fill="#d5f367"/><ellipse cx="521.2" cy="159.7" rx="0.8" ry="0.9" fill="#a7c4b4"/><ellipse cx="476.1" cy="47.7" rx="1.4" ry="0.5" fill="#a7c4b4"/><circle cx="770" cy="70" r="40" fill="#d5f367" opacity=".12"/><circle cx="770" cy="70" r="26" fill="#d5f367"/><path d="M769.1 64 C769.2 65.2 768.5 67.1 767.4 67.8 C766.4 68.5 764.2 68.1 762.9 68.1 C761.5 68 760.7 68 759.5 67.6 C758.3 67.3 756.2 66.9 755.6 65.9 C755 65 755.3 63.2 755.8 62.1 C756.4 61 757.6 59.8 758.8 59.4 C760 58.9 761.6 59.2 763 59.5 C764.3 59.7 765.8 59.9 766.8 60.6 C767.8 61.4 769 62.8 769.1 64Z" fill="#c3df58"/><path d="M781.6 78 C781.6 78.6 781.6 79.5 781.1 80 C780.6 80.4 779.5 80.7 778.7 80.8 C777.8 80.9 776.7 81 775.9 80.7 C775.1 80.4 774.2 79.7 774.1 79.1 C773.9 78.5 774.5 77.7 774.9 77.2 C775.3 76.6 775.7 76.3 776.4 75.9 C777 75.5 778.1 74.6 778.8 74.6 C779.5 74.7 780.3 75.7 780.8 76.3 C781.2 76.8 781.5 77.4 781.6 78Z" fill="#c3df58"/><polygon points="-20,330 120,190 230,280 360,130 480,260 600,100 720,240 820,150 920,230 920,540 -20,540" fill="#1b4a39"/><polygon points="120,190 -20,330 15,540 94.8,540" fill="#0f3a2d"/><polygon points="360,130 230,280 262.5,540 336.6,540" fill="#0f3a2d"/><polygon points="600,100 480,260 510,540 578.4,540" fill="#0f3a2d"/><polygon points="820,150 720,240 745,540 802,540" fill="#0f3a2d"/><polygon points="600,100 574,129.9 585.7,124.7 592.2,135.1 600,126" fill="#b9c9bd"/><polygon points="600,100 600,126 609.1,133.8 615.6,123.4 624.7,128.6" fill="#f6f8ea"/><polygon points="360,130 340,153 349,149 354,157 360,150" fill="#b9c9bd"/><polygon points="360,130 360,150 367,156 372,148 379,152" fill="#f6f8ea"/><polygon points="-20,420 150,300 290,400 430,290 560,390 700,280 920,400 920,540 -20,540" fill="#123f30"/><polygon points="150,300 -20,420 22.5,540 119.4,540" fill="#0b2b20"/><polygon points="430,290 290,400 325,540 404.8,540" fill="#0b2b20"/><polygon points="700,280 560,390 595,540 674.8,540" fill="#0b2b20"/><rect x="-11.2" y="495.9" width="2.4" height="4.1" fill="#0a2a1f"/><polygon points="-10,466 -19.6,482.3 -12.9,481.3 -10,483" fill="#0f3a2d"/><polygon points="-10,466 -0.4,482.3 -6.6,481.3 -10,483" fill="#0a2a1f"/><polygon points="-10,475.2 -22.3,490.5 -13.7,489.5 -10,491.2" fill="#0f3a2d"/><polygon points="-10,475.2 2.3,490.5 -5.7,489.5 -10,491.2" fill="#0a2a1f"/><polygon points="-10,484.4 -23.6,498 -14.1,496.9 -10,498.6" fill="#0f3a2d"/><polygon points="-10,484.4 3.6,498 -5.2,496.9 -10,498.6" fill="#0a2a1f"/><rect x="14.5" y="501.8" width="3" height="5.2" fill="#0a2a1f"/><polygon points="16,464 3.4,484.6 12.2,483.3 16,485.5" fill="#0f3a2d"/><polygon points="16,464 28.6,484.6 20.4,483.3 16,485.5" fill="#0a2a1f"/><polygon points="16,475.6 0.5,495 11.3,493.7 16,495.8" fill="#0f3a2d"/><polygon points="16,475.6 31.5,495 21.4,493.7 16,495.8" fill="#0a2a1f"/><polygon points="16,487.2 -3.2,504.4 10.2,503.1 16,505.3" fill="#0f3a2d"/><polygon points="16,487.2 35.2,504.4 22.7,503.1 16,505.3" fill="#0a2a1f"/><rect x="40.7" y="498.4" width="2.7" height="4.6" fill="#0a2a1f"/><polygon points="42,465 29.9,483.2 38.4,482.1 42,484" fill="#0f3a2d"/><polygon points="42,465 54.1,483.2 46.2,482.1 42,484" fill="#0a2a1f"/><polygon points="42,475.3 29.3,492.4 38.2,491.2 42,493.1" fill="#0f3a2d"/><polygon points="42,475.3 54.7,492.4 46.4,491.2 42,493.1" fill="#0a2a1f"/><polygon points="42,485.5 24.5,500.7 36.8,499.6 42,501.5" fill="#0f3a2d"/><polygon points="42,485.5 59.5,500.7 48.1,499.6 42,501.5" fill="#0a2a1f"/><rect x="66.4" y="504.4" width="3.3" height="5.6" fill="#0a2a1f"/><polygon points="68,463 54.3,485.6 63.9,484.1 68,486.5" fill="#0f3a2d"/><polygon points="68,463 81.7,485.6 72.8,484.1 68,486.5" fill="#0a2a1f"/><polygon points="68,475.7 51.9,496.8 63.2,495.4 68,497.8" fill="#0f3a2d"/><polygon points="68,475.7 84.1,496.8 73.6,495.4 68,497.8" fill="#0a2a1f"/><polygon points="68,488.4 46.6,507.2 61.6,505.8 68,508.1" fill="#0f3a2d"/><polygon points="68,488.4 89.4,507.2 75.5,505.8 68,508.1" fill="#0a2a1f"/><rect x="92.5" y="501" width="2.9" height="5" fill="#0a2a1f"/><polygon points="94,464 81.7,484.2 90.3,482.9 94,485" fill="#0f3a2d"/><polygon points="94,464 106.3,484.2 98.3,482.9 94,485" fill="#0a2a1f"/><polygon points="94,475.3 78.6,494.2 89.4,493 94,495.1" fill="#0f3a2d"/><polygon points="94,475.3 109.4,494.2 99.4,493 94,495.1" fill="#0a2a1f"/><polygon points="94,486.7 76.7,503.5 88.8,502.2 94,504.3" fill="#0f3a2d"/><polygon points="94,486.7 111.3,503.5 100.1,502.2 94,504.3" fill="#0a2a1f"/><rect x="118.7" y="497.6" width="2.6" height="4.4" fill="#0a2a1f"/><polygon points="120,465 109.3,482.8 116.8,481.6 120,483.5" fill="#0f3a2d"/><polygon points="120,465 130.7,482.8 123.7,481.6 120,483.5" fill="#0a2a1f"/><polygon points="120,475 107.4,491.6 116.2,490.5 120,492.4" fill="#0f3a2d"/><polygon points="120,475 132.6,491.6 124.4,490.5 120,492.4" fill="#0a2a1f"/><polygon points="120,485 103.4,499.8 115,498.7 120,500.5" fill="#0f3a2d"/><polygon points="120,485 136.6,499.8 125.8,498.7 120,500.5" fill="#0a2a1f"/><rect x="144.4" y="503.5" width="3.2" height="5.5" fill="#0a2a1f"/><polygon points="146,463 133.6,485.1 142.3,483.7 146,486" fill="#0f3a2d"/><polygon points="146,463 158.4,485.1 150.3,483.7 146,486" fill="#0a2a1f"/><polygon points="146,475.4 129.8,496.1 141.1,494.7 146,497" fill="#0f3a2d"/><polygon points="146,475.4 162.2,496.1 151.7,494.7 146,497" fill="#0a2a1f"/><polygon points="146,487.8 127.7,506.2 140.5,504.9 146,507.2" fill="#0f3a2d"/><polygon points="146,487.8 164.3,506.2 152.4,504.9 146,507.2" fill="#0a2a1f"/><rect x="170.6" y="500.1" width="2.9" height="4.9" fill="#0a2a1f"/><polygon points="172,464 161,483.7 168.7,482.4 172,484.5" fill="#0f3a2d"/><polygon points="172,464 183,483.7 175.9,482.4 172,484.5" fill="#0a2a1f"/><polygon points="172,475.1 156.6,493.5 167.4,492.3 172,494.3" fill="#0f3a2d"/><polygon points="172,475.1 187.4,493.5 177.4,492.3 172,494.3" fill="#0a2a1f"/><polygon points="172,486.1 153.2,502.5 166.3,501.3 172,503.4" fill="#0f3a2d"/><polygon points="172,486.1 190.8,502.5 178.6,501.3 172,503.4" fill="#0a2a1f"/><rect x="196.7" y="496.7" width="2.5" height="4.3" fill="#0a2a1f"/><polygon points="198,465 186.9,482.3 194.7,481.2 198,483" fill="#0f3a2d"/><polygon points="198,465 209.1,482.3 201.9,481.2 198,483" fill="#0a2a1f"/><polygon points="198,474.7 184,490.9 193.8,489.8 198,491.6" fill="#0f3a2d"/><polygon points="198,474.7 212,490.9 202.9,489.8 198,491.6" fill="#0a2a1f"/><polygon points="198,484.4 182.1,498.8 193.2,497.8 198,499.6" fill="#0f3a2d"/><polygon points="198,484.4 213.9,498.8 203.6,497.8 198,499.6" fill="#0a2a1f"/><rect x="222.4" y="502.6" width="3.2" height="5.4" fill="#0a2a1f"/><polygon points="224,463 210.3,484.6 219.9,483.2 224,485.5" fill="#0f3a2d"/><polygon points="224,463 237.7,484.6 228.8,483.2 224,485.5" fill="#0a2a1f"/><polygon points="224,475.1 209.2,495.4 219.6,494 224,496.3" fill="#0f3a2d"/><polygon points="224,475.1 238.8,495.4 229.2,494 224,496.3" fill="#0a2a1f"/><polygon points="224,487.3 206.4,505.3 218.7,503.9 224,506.2" fill="#0f3a2d"/><polygon points="224,487.3 241.6,505.3 230.2,503.9 224,506.2" fill="#0a2a1f"/><rect x="248.6" y="499.2" width="2.8" height="4.8" fill="#0a2a1f"/><polygon points="250,464 237.3,483.2 246.2,482 250,484" fill="#0f3a2d"/><polygon points="250,464 262.7,483.2 254.5,482 250,484" fill="#0a2a1f"/><polygon points="250,474.8 236.3,492.8 245.9,491.6 250,493.6" fill="#0f3a2d"/><polygon points="250,474.8 263.7,492.8 254.8,491.6 250,493.6" fill="#0a2a1f"/><polygon points="250,485.6 233.3,501.6 245,500.4 250,502.4" fill="#0f3a2d"/><polygon points="250,485.6 266.7,501.6 255.8,500.4 250,502.4" fill="#0a2a1f"/><rect x="274.8" y="495.8" width="2.5" height="4.2" fill="#0a2a1f"/><polygon points="276,465 266.1,481.8 273,480.8 276,482.5" fill="#0f3a2d"/><polygon points="276,465 285.9,481.8 279.5,480.8 276,482.5" fill="#0a2a1f"/><polygon points="276,474.4 263.2,490.2 272.2,489.1 276,490.9" fill="#0f3a2d"/><polygon points="276,474.4 288.8,490.2 280.5,489.1 276,490.9" fill="#0a2a1f"/><polygon points="276,483.9 262.7,497.9 272,496.8 276,498.6" fill="#0f3a2d"/><polygon points="276,483.9 289.3,497.9 280.6,496.8 276,498.6" fill="#0a2a1f"/><rect x="300.5" y="501.7" width="3.1" height="5.3" fill="#0a2a1f"/><polygon points="302,463 290.2,484.1 298.5,482.8 302,485" fill="#0f3a2d"/><polygon points="302,463 313.8,484.1 306.1,482.8 302,485" fill="#0a2a1f"/><polygon points="302,474.9 286,494.7 297.2,493.4 302,495.6" fill="#0f3a2d"/><polygon points="302,474.9 318,494.7 307.6,493.4 302,495.6" fill="#0a2a1f"/><polygon points="302,486.8 281.7,504.4 295.9,503 302,505.2" fill="#0f3a2d"/><polygon points="302,486.8 322.3,504.4 309.1,503 302,505.2" fill="#0a2a1f"/><rect x="326.6" y="498.3" width="2.7" height="4.7" fill="#0a2a1f"/><polygon points="328,464 317,482.7 324.7,481.6 328,483.5" fill="#0f3a2d"/><polygon points="328,464 339,482.7 331.8,481.6 328,483.5" fill="#0a2a1f"/><polygon points="328,474.5 314.1,492.1 323.8,490.9 328,492.9" fill="#0f3a2d"/><polygon points="328,474.5 341.9,492.1 332.9,490.9 328,492.9" fill="#0a2a1f"/><polygon points="328,485.1 311.4,500.7 323,499.5 328,501.4" fill="#0f3a2d"/><polygon points="328,485.1 344.6,500.7 333.8,499.5 328,501.4" fill="#0a2a1f"/><rect x="352.8" y="505.9" width="2.4" height="4.1" fill="#0a2a1f"/><polygon points="354,476 343.3,492.3 350.8,491.3 354,493" fill="#0f3a2d"/><polygon points="354,476 364.7,492.3 357.8,491.3 354,493" fill="#0a2a1f"/><polygon points="354,485.2 341.8,500.5 350.3,499.5 354,501.2" fill="#0f3a2d"/><polygon points="354,485.2 366.2,500.5 358.3,499.5 354,501.2" fill="#0a2a1f"/><polygon points="354,494.4 340.8,508 350,506.9 354,508.6" fill="#0f3a2d"/><polygon points="354,494.4 367.2,508 358.6,506.9 354,508.6" fill="#0a2a1f"/><rect x="378.5" y="500.8" width="3" height="5.2" fill="#0a2a1f"/><polygon points="380,463 367.5,483.6 376.2,482.3 380,484.5" fill="#0f3a2d"/><polygon points="380,463 392.5,483.6 384.4,482.3 380,484.5" fill="#0a2a1f"/><polygon points="380,474.6 364.8,494 375.5,492.7 380,494.8" fill="#0f3a2d"/><polygon points="380,474.6 395.2,494 385.3,492.7 380,494.8" fill="#0a2a1f"/><polygon points="380,486.2 363.6,503.4 375.1,502.1 380,504.3" fill="#0f3a2d"/><polygon points="380,486.2 396.4,503.4 385.7,502.1 380,504.3" fill="#0a2a1f"/><rect x="404.7" y="497.4" width="2.7" height="4.6" fill="#0a2a1f"/><polygon points="406,464 395.1,482.2 402.7,481.1 406,483" fill="#0f3a2d"/><polygon points="406,464 416.9,482.2 409.8,481.1 406,483" fill="#0a2a1f"/><polygon points="406,474.3 391.2,491.4 401.6,490.2 406,492.1" fill="#0f3a2d"/><polygon points="406,474.3 420.8,491.4 411.2,490.2 406,492.1" fill="#0a2a1f"/><polygon points="406,484.5 391,499.7 401.5,498.6 406,500.5" fill="#0f3a2d"/><polygon points="406,484.5 421,499.7 411.3,498.6 406,500.5" fill="#0a2a1f"/><rect x="430.4" y="503.4" width="3.3" height="5.6" fill="#0a2a1f"/><polygon points="432,462 417.4,484.6 427.6,483.1 432,485.5" fill="#0f3a2d"/><polygon points="432,462 446.6,484.6 437.1,483.1 432,485.5" fill="#0a2a1f"/><polygon points="432,474.7 415.8,495.8 427.1,494.4 432,496.8" fill="#0f3a2d"/><polygon points="432,474.7 448.2,495.8 437.7,494.4 432,496.8" fill="#0a2a1f"/><polygon points="432,487.4 413.3,506.2 426.4,504.8 432,507.1" fill="#0f3a2d"/><polygon points="432,487.4 450.7,506.2 438.6,504.8 432,507.1" fill="#0a2a1f"/><rect x="456.5" y="500" width="2.9" height="5" fill="#0a2a1f"/><polygon points="458,463 444.9,483.2 454.1,481.9 458,484" fill="#0f3a2d"/><polygon points="458,463 471.1,483.2 462.6,481.9 458,484" fill="#0a2a1f"/><polygon points="458,474.3 444.2,493.2 453.9,492 458,494.1" fill="#0f3a2d"/><polygon points="458,474.3 471.8,493.2 462.8,492 458,494.1" fill="#0a2a1f"/><polygon points="458,485.7 438.9,502.5 452.3,501.2 458,503.3" fill="#0f3a2d"/><polygon points="458,485.7 477.1,502.5 464.7,501.2 458,503.3" fill="#0a2a1f"/><rect x="482.7" y="496.6" width="2.6" height="4.4" fill="#0a2a1f"/><polygon points="484,464 473.9,481.8 481,480.6 484,482.5" fill="#0f3a2d"/><polygon points="484,464 494.1,481.8 487.5,480.6 484,482.5" fill="#0a2a1f"/><polygon points="484,474 471.2,490.6 480.2,489.5 484,491.4" fill="#0f3a2d"/><polygon points="484,474 496.8,490.6 488.5,489.5 484,491.4" fill="#0a2a1f"/><polygon points="484,484 469.5,498.8 479.7,497.7 484,499.5" fill="#0f3a2d"/><polygon points="484,484 498.5,498.8 489.1,497.7 484,499.5" fill="#0a2a1f"/><rect x="508.4" y="502.5" width="3.2" height="5.5" fill="#0a2a1f"/><polygon points="510,462 497.1,484.1 506.1,482.7 510,485" fill="#0f3a2d"/><polygon points="510,462 522.9,484.1 514.5,482.7 510,485" fill="#0a2a1f"/><polygon points="510,474.4 493.4,495.1 505,493.7 510,496" fill="#0f3a2d"/><polygon points="510,474.4 526.6,495.1 515.8,493.7 510,496" fill="#0a2a1f"/><polygon points="510,486.8 489.9,505.2 504,503.9 510,506.2" fill="#0f3a2d"/><polygon points="510,486.8 530.1,505.2 517,503.9 510,506.2" fill="#0a2a1f"/><rect x="534.6" y="499.1" width="2.9" height="4.9" fill="#0a2a1f"/><polygon points="536,463 523.9,482.7 532.4,481.4 536,483.5" fill="#0f3a2d"/><polygon points="536,463 548.1,482.7 540.2,481.4 536,483.5" fill="#0a2a1f"/><polygon points="536,474.1 521.5,492.5 531.6,491.3 536,493.3" fill="#0f3a2d"/><polygon points="536,474.1 550.5,492.5 541.1,491.3 536,493.3" fill="#0a2a1f"/><polygon points="536,485.1 518.6,501.5 530.8,500.3 536,502.4" fill="#0f3a2d"/><polygon points="536,485.1 553.4,501.5 542.1,500.3 536,502.4" fill="#0a2a1f"/><rect x="560.7" y="495.7" width="2.5" height="4.3" fill="#0a2a1f"/><polygon points="562,464 552.2,481.3 559.1,480.2 562,482" fill="#0f3a2d"/><polygon points="562,464 571.8,481.3 565.4,480.2 562,482" fill="#0a2a1f"/><polygon points="562,473.7 549.2,489.9 558.2,488.8 562,490.6" fill="#0f3a2d"/><polygon points="562,473.7 574.8,489.9 566.5,488.8 562,490.6" fill="#0a2a1f"/><polygon points="562,483.4 546.9,497.8 557.5,496.8 562,498.6" fill="#0f3a2d"/><polygon points="562,483.4 577.1,497.8 567.3,496.8 562,498.6" fill="#0a2a1f"/><rect x="586.4" y="501.6" width="3.2" height="5.4" fill="#0a2a1f"/><polygon points="588,462 574.8,483.6 584,482.2 588,484.5" fill="#0f3a2d"/><polygon points="588,462 601.2,483.6 592.6,482.2 588,484.5" fill="#0a2a1f"/><polygon points="588,474.1 570.8,494.4 582.8,493 588,495.3" fill="#0f3a2d"/><polygon points="588,474.1 605.2,494.4 594,493 588,495.3" fill="#0a2a1f"/><polygon points="588,486.3 570.7,504.3 582.8,502.9 588,505.2" fill="#0f3a2d"/><polygon points="588,486.3 605.3,504.3 594.1,502.9 588,505.2" fill="#0a2a1f"/><rect x="612.6" y="498.2" width="2.8" height="4.8" fill="#0a2a1f"/><polygon points="614,463 601.7,482.2 610.3,481 614,483" fill="#0f3a2d"/><polygon points="614,463 626.3,482.2 618.3,481 614,483" fill="#0a2a1f"/><polygon points="614,473.8 598.5,491.8 609.4,490.6 614,492.6" fill="#0f3a2d"/><polygon points="614,473.8 629.5,491.8 619.4,490.6 614,492.6" fill="#0a2a1f"/><polygon points="614,484.6 598.8,500.6 609.4,499.4 614,501.4" fill="#0f3a2d"/><polygon points="614,484.6 629.2,500.6 619.3,499.4 614,501.4" fill="#0a2a1f"/><rect x="638.8" y="505.8" width="2.5" height="4.2" fill="#0a2a1f"/><polygon points="640,475 630.3,491.8 637.1,490.8 640,492.5" fill="#0f3a2d"/><polygon points="640,475 649.7,491.8 643.4,490.8 640,492.5" fill="#0a2a1f"/><polygon points="640,484.4 627.2,500.2 636.2,499.1 640,500.9" fill="#0f3a2d"/><polygon points="640,484.4 652.8,500.2 644.5,499.1 640,500.9" fill="#0a2a1f"/><polygon points="640,493.9 626.5,507.9 635.9,506.8 640,508.6" fill="#0f3a2d"/><polygon points="640,493.9 653.5,507.9 644.7,506.8 640,508.6" fill="#0a2a1f"/><rect x="664.5" y="500.7" width="3.1" height="5.3" fill="#0a2a1f"/><polygon points="666,462 652.3,483.1 661.9,481.8 666,484" fill="#0f3a2d"/><polygon points="666,462 679.7,483.1 670.8,481.8 666,484" fill="#0a2a1f"/><polygon points="666,473.9 651.8,493.7 661.7,492.4 666,494.6" fill="#0f3a2d"/><polygon points="666,473.9 680.2,493.7 671,492.4 666,494.6" fill="#0a2a1f"/><polygon points="666,485.8 646.3,503.4 660.1,502 666,504.2" fill="#0f3a2d"/><polygon points="666,485.8 685.7,503.4 672.9,502 666,504.2" fill="#0a2a1f"/><rect x="690.6" y="497.3" width="2.7" height="4.7" fill="#0a2a1f"/><polygon points="692,463 681.3,481.7 688.8,480.6 692,482.5" fill="#0f3a2d"/><polygon points="692,463 702.7,481.7 695.7,480.6 692,482.5" fill="#0a2a1f"/><polygon points="692,473.5 678.9,491.1 688.1,489.9 692,491.9" fill="#0f3a2d"/><polygon points="692,473.5 705.1,491.1 696.6,489.9 692,491.9" fill="#0a2a1f"/><polygon points="692,484.1 674.5,499.7 686.8,498.5 692,500.4" fill="#0f3a2d"/><polygon points="692,484.1 709.5,499.7 698.1,498.5 692,500.4" fill="#0a2a1f"/><rect x="716.8" y="504.9" width="2.4" height="4.1" fill="#0a2a1f"/><polygon points="718,475 708.2,491.3 715.1,490.3 718,492" fill="#0f3a2d"/><polygon points="718,475 727.8,491.3 721.4,490.3 718,492" fill="#0a2a1f"/><polygon points="718,484.2 706.6,499.5 714.6,498.5 718,500.2" fill="#0f3a2d"/><polygon points="718,484.2 729.4,499.5 722,498.5 718,500.2" fill="#0a2a1f"/><polygon points="718,493.4 702.6,507 713.4,505.9 718,507.6" fill="#0f3a2d"/><polygon points="718,493.4 733.4,507 723.4,505.9 718,507.6" fill="#0a2a1f"/><rect x="742.5" y="499.8" width="3" height="5.2" fill="#0a2a1f"/><polygon points="744,462 732.4,482.6 740.5,481.3 744,483.5" fill="#0f3a2d"/><polygon points="744,462 755.6,482.6 748.1,481.3 744,483.5" fill="#0a2a1f"/><polygon points="744,473.6 728.3,493 739.3,491.7 744,493.8" fill="#0f3a2d"/><polygon points="744,473.6 759.7,493 749.5,491.7 744,493.8" fill="#0a2a1f"/><polygon points="744,485.2 724.1,502.4 738,501.1 744,503.3" fill="#0f3a2d"/><polygon points="744,485.2 763.9,502.4 751,501.1 744,503.3" fill="#0a2a1f"/><rect x="768.7" y="496.4" width="2.7" height="4.6" fill="#0a2a1f"/><polygon points="770,463 759.5,481.2 766.8,480.1 770,482" fill="#0f3a2d"/><polygon points="770,463 780.5,481.2 773.7,480.1 770,482" fill="#0a2a1f"/><polygon points="770,473.3 757.5,490.4 766.3,489.2 770,491.1" fill="#0f3a2d"/><polygon points="770,473.3 782.5,490.4 774.4,489.2 770,491.1" fill="#0a2a1f"/><polygon points="770,483.5 753.5,498.7 765.1,497.6 770,499.5" fill="#0f3a2d"/><polygon points="770,483.5 786.5,498.7 775.8,497.6 770,499.5" fill="#0a2a1f"/><rect x="794.4" y="502.4" width="3.3" height="5.6" fill="#0a2a1f"/><polygon points="796,461 783.3,483.6 792.2,482.1 796,484.5" fill="#0f3a2d"/><polygon points="796,461 808.7,483.6 800.4,482.1 796,484.5" fill="#0a2a1f"/><polygon points="796,473.7 780.3,494.8 791.3,493.4 796,495.8" fill="#0f3a2d"/><polygon points="796,473.7 811.7,494.8 801.5,493.4 796,495.8" fill="#0a2a1f"/><polygon points="796,486.4 775.5,505.2 789.9,503.8 796,506.1" fill="#0f3a2d"/><polygon points="796,486.4 816.5,505.2 803.2,503.8 796,506.1" fill="#0a2a1f"/><rect x="820.5" y="499" width="2.9" height="5" fill="#0a2a1f"/><polygon points="822,462 809.8,482.2 818.4,480.9 822,483" fill="#0f3a2d"/><polygon points="822,462 834.2,482.2 826.3,480.9 822,483" fill="#0a2a1f"/><polygon points="822,473.3 806.8,492.2 817.4,491 822,493.1" fill="#0f3a2d"/><polygon points="822,473.3 837.2,492.2 827.3,491 822,493.1" fill="#0a2a1f"/><polygon points="822,484.7 804.2,501.5 816.6,500.2 822,502.3" fill="#0f3a2d"/><polygon points="822,484.7 839.8,501.5 828.2,500.2 822,502.3" fill="#0a2a1f"/><rect x="846.7" y="495.6" width="2.6" height="4.4" fill="#0a2a1f"/><polygon points="848,463 836.2,480.8 844.5,479.6 848,481.5" fill="#0f3a2d"/><polygon points="848,463 859.8,480.8 852.1,479.6 848,481.5" fill="#0a2a1f"/><polygon points="848,473 834.8,489.6 844,488.5 848,490.4" fill="#0f3a2d"/><polygon points="848,473 861.2,489.6 852.6,488.5 848,490.4" fill="#0a2a1f"/><polygon points="848,483 832.3,497.8 843.3,496.7 848,498.5" fill="#0f3a2d"/><polygon points="848,483 863.7,497.8 853.5,496.7 848,498.5" fill="#0a2a1f"/><rect x="872.4" y="501.5" width="3.2" height="5.5" fill="#0a2a1f"/><polygon points="874,461 860.3,483.1 869.9,481.7 874,484" fill="#0f3a2d"/><polygon points="874,461 887.7,483.1 878.8,481.7 874,484" fill="#0a2a1f"/><polygon points="874,473.4 858.8,494.1 869.4,492.7 874,495" fill="#0f3a2d"/><polygon points="874,473.4 889.2,494.1 879.3,492.7 874,495" fill="#0a2a1f"/><polygon points="874,485.8 855.5,504.2 868.5,502.9 874,505.2" fill="#0f3a2d"/><polygon points="874,485.8 892.5,504.2 880.5,502.9 874,505.2" fill="#0a2a1f"/><rect x="898.6" y="498.1" width="2.9" height="4.9" fill="#0a2a1f"/><polygon points="900,462 887.3,481.7 896.2,480.4 900,482.5" fill="#0f3a2d"/><polygon points="900,462 912.7,481.7 904.4,480.4 900,482.5" fill="#0a2a1f"/><polygon points="900,473.1 885.3,491.5 895.6,490.3 900,492.3" fill="#0f3a2d"/><polygon points="900,473.1 914.7,491.5 905.1,490.3 900,492.3" fill="#0a2a1f"/><polygon points="900,484.1 881.1,500.5 894.3,499.3 900,501.4" fill="#0f3a2d"/><polygon points="900,484.1 918.9,500.5 906.6,499.3 900,501.4" fill="#0a2a1f"/><polygon points="36,416 47.7,416 -1,424.8 -4,428" fill="#0b2b20"/><rect x="39.6" y="411.2" width="2.8" height="4.8" fill="#015640"/><polygon points="41,376 29.8,395.2 37.6,394 41,396" fill="#1e5a45"/><polygon points="41,376 52.2,395.2 44.9,394 41,396" fill="#015640"/><polygon points="41,386.8 26.6,404.8 36.7,403.6 41,405.6" fill="#1e5a45"/><polygon points="41,386.8 55.4,404.8 46,403.6 41,405.6" fill="#015640"/><polygon points="41,397.6 23.5,413.6 35.8,412.4 41,414.4" fill="#1e5a45"/><polygon points="41,397.6 58.5,413.6 47.1,412.4 41,414.4" fill="#015640"/><polygon points="296,476 307.7,476 259,484.8 256,488" fill="#0b2b20"/><rect x="299.6" y="471.2" width="2.8" height="4.8" fill="#015640"/><polygon points="301,436 289.2,455.2 297.5,454 301,456" fill="#1e5a45"/><polygon points="301,436 312.8,455.2 305.1,454 301,456" fill="#015640"/><polygon points="301,446.8 286.9,464.8 296.8,463.6 301,465.6" fill="#1e5a45"/><polygon points="301,446.8 315.1,464.8 306,463.6 301,465.6" fill="#015640"/><polygon points="301,457.6 284,473.6 295.9,472.4 301,474.4" fill="#1e5a45"/><polygon points="301,457.6 318,473.6 306.9,472.4 301,474.4" fill="#015640"/><polygon points="516,506 527.7,506 479,514.8 476,518" fill="#0b2b20"/><rect x="519.6" y="501.2" width="2.8" height="4.8" fill="#015640"/><polygon points="521,466 510.1,485.2 517.7,484 521,486" fill="#1e5a45"/><polygon points="521,466 531.9,485.2 524.8,484 521,486" fill="#015640"/><polygon points="521,476.8 506.7,494.8 516.7,493.6 521,495.6" fill="#1e5a45"/><polygon points="521,476.8 535.3,494.8 526,493.6 521,495.6" fill="#015640"/><polygon points="521,487.6 504.2,503.6 516,502.4 521,504.4" fill="#1e5a45"/><polygon points="521,487.6 537.8,503.6 526.9,502.4 521,504.4" fill="#015640"/><polygon points="376,236 387.7,236 339,244.8 336,248" fill="#0b2b20"/><rect x="379.6" y="231.2" width="2.8" height="4.8" fill="#015640"/><polygon points="381,196 369.2,215.2 377.5,214 381,216" fill="#1e5a45"/><polygon points="381,196 392.8,215.2 385.1,214 381,216" fill="#015640"/><polygon points="381,206.8 365.7,224.8 376.4,223.6 381,225.6" fill="#1e5a45"/><polygon points="381,206.8 396.3,224.8 386.4,223.6 381,225.6" fill="#015640"/><polygon points="381,217.6 365.6,233.6 376.4,232.4 381,234.4" fill="#1e5a45"/><polygon points="381,217.6 396.4,233.6 386.4,232.4 381,234.4" fill="#015640"/><polygon points="686,496 697.7,496 649,504.8 646,508" fill="#0b2b20"/><rect x="689.6" y="491.2" width="2.8" height="4.8" fill="#015640"/><polygon points="691,456 678.7,475.2 687.3,474 691,476" fill="#1e5a45"/><polygon points="691,456 703.3,475.2 695.3,474 691,476" fill="#015640"/><polygon points="691,466.8 675.5,484.8 686.4,483.6 691,485.6" fill="#1e5a45"/><polygon points="691,466.8 706.5,484.8 696.4,483.6 691,485.6" fill="#015640"/><polygon points="691,477.6 675.8,493.6 686.4,492.4 691,494.4" fill="#1e5a45"/><polygon points="691,477.6 706.2,493.6 696.3,492.4 691,494.4" fill="#015640"/><polygon points="856,366 867.7,366 819,374.8 816,378" fill="#0b2b20"/><rect x="859.6" y="361.2" width="2.8" height="4.8" fill="#015640"/><polygon points="861,326 849.9,345.2 857.7,344 861,346" fill="#1e5a45"/><polygon points="861,326 872.1,345.2 864.9,344 861,346" fill="#015640"/><polygon points="861,336.8 846.4,354.8 856.6,353.6 861,355.6" fill="#1e5a45"/><polygon points="861,336.8 875.6,354.8 866.1,353.6 861,355.6" fill="#015640"/><polygon points="861,347.6 845.5,363.6 856.4,362.4 861,364.4" fill="#1e5a45"/><polygon points="861,347.6 876.5,363.6 866.4,362.4 861,364.4" fill="#015640"/><polygon points="196,236 207.7,236 159,244.8 156,248" fill="#0b2b20"/><rect x="199.6" y="231.2" width="2.8" height="4.8" fill="#015640"/><polygon points="201,196 188.6,215.2 197.3,214 201,216" fill="#1e5a45"/><polygon points="201,196 213.4,215.2 205.4,214 201,216" fill="#015640"/><polygon points="201,206.8 188.1,224.8 197.1,223.6 201,225.6" fill="#1e5a45"/><polygon points="201,206.8 213.9,224.8 205.5,223.6 201,225.6" fill="#015640"/><polygon points="201,217.6 183.1,233.6 195.6,232.4 201,234.4" fill="#1e5a45"/><polygon points="201,217.6 218.9,233.6 207.3,232.4 201,234.4" fill="#015640"/><polygon points="556,166 567.7,166 519,174.8 516,178" fill="#0b2b20"/><rect x="559.6" y="161.2" width="2.8" height="4.8" fill="#015640"/><polygon points="561,126 550.1,145.2 557.7,144 561,146" fill="#1e5a45"/><polygon points="561,126 571.9,145.2 564.8,144 561,146" fill="#015640"/><polygon points="561,136.8 547.6,154.8 557,153.6 561,155.6" fill="#1e5a45"/><polygon points="561,136.8 574.4,154.8 565.7,153.6 561,155.6" fill="#015640"/><polygon points="561,147.6 543.1,163.6 555.6,162.4 561,164.4" fill="#1e5a45"/><polygon points="561,147.6 578.9,163.6 567.3,162.4 561,164.4" fill="#015640"/></g>
  <polyline points="${pts.slice(0, STOPS.length - 1).map(p => p.join(",")).join(" ")}" fill="none" stroke="#d5f367" stroke-width="4" stroke-dasharray="2 12" stroke-linecap="round" stroke-linejoin="round" opacity=".85"/>`;
  STOPS.slice(1).forEach((s, i) => { const [x, y] = pts[i]; svg += `<a href="#${s[0]}" aria-label="${esc(s[1])}"><circle cx="${x}" cy="${y}" r="18" fill="#d5f367" stroke="#08140f" stroke-width="3"/><text class="n" x="${x}" y="${y + 5}" text-anchor="middle">${i + 1}</text><text class="l" x="${x}" y="${y + 40}" text-anchor="middle">${esc(s[1])}</text></a>`; });
  sec.appendChild(h("div", { class: "map", html: svg + "</svg>" }));
  const g = h("div", { class: "stops" });
  STOPS.slice(1).forEach((s, i) => g.appendChild(h("a", { class: "stop", href: "#" + s[0] }, [h("i", { text: "STOP " + (i + 1) }), h("b", { text: s[1] }), h("span", { text: s[2] })])));
  sec.appendChild(g);
  sec.appendChild(card("M-edge", [h("h3", { text: "In the middle of the day?" }), h("p", { text: "Stop 5 has a line for whatever a student just said to you. Stop 10 is how to run your weekly one-on-ones (Field Guides record them on each student's page in Students, under Coaching)." })]));
  sec.appendChild(card("", [h("h3", { text: "This is the climb" }), h("p", { text: "The Mentor Mindset is how we take children from getting by to excellent, and it's where your daily practice goes. The Behavior Guide holds our policies for keeping every child safe, in school and getting along with others. That's table stakes. It keeps the valley livable; the Mentor Mindset is how children reach the peaks. The more consistently we practice what's here, the less the behavior policies should come up." }), h("a", { class: "chip", style: "align-self:flex-start", href: "/behavior/", text: "Open the Behavior Guide →" })]));
};

/* ---------------- trailhead ---------------- */
const QUAD = { E: ["Enforcer", "High standards, low support", "“I set the bar. Reaching it is your problem.”", "Gets compliance while you're watching. Costs trust, and the student learns that you think little of them."], M: ["Mentor", "High standards, high support", "“The bar is high, I know you can reach it, and I'm in it with you.”", "The student hears respect. Hard feedback lands as a compliment."], A: ["Apathetic", "Low standards, low support", "“Whatever.”", "Checked out. Rare among people who chose this work."], P: ["Protector", "Low standards, high support", "“This is too much for you. Let me take it off your plate.”", "Feels kind in the moment. The student hears that you doubt them, and loses the chance to find out they can." ] };
VIEWS.start = sec => {
  head(sec, "Start at the <span>trailhead</span>", "You became a guide to light kids up. Nobody signed up to nag, threaten or rescue. This is the practical side of David Yeager's 10 to 25: what to say so a middle schooler hears your high standard as respect.");
  const detail = h("div", { class: "card" }); let sel = "M";
  const quad = h("div", { class: "quad" });
  const draw = () => { quad.innerHTML = ""; [["High standards"], "E", "M", ["Low standards"], "A", "P"].forEach(k => Array.isArray(k) ? quad.appendChild(h("div", { class: "ylab", text: k[0] })) : quad.appendChild(h("button", { class: "q" + k, "aria-pressed": String(sel === k), onclick: () => { sel = k; draw(); } }, [h("b", { text: QUAD[k][0] }), h("span", { text: QUAD[k][1] })]))); detail.innerHTML = ""; detail.append(h("span", { class: "tag " + (sel === "A" ? "" : sel), text: QUAD[sel][0] }), h("p", { style: "font:700 20px/1.3 var(--display)", text: QUAD[sel][2] }), h("p", { class: "dim", text: QUAD[sel][3] })); };
  draw();
  sec.appendChild(card("", [h("h2", { text: "Four mindsets. Tap one." }), h("div", { class: "axis" }, [h("span", { text: "Low support" }), h("span", { text: "High support" })]), quad, detail, h("p", { class: "small", text: "Nobody lives in one box. Yeager says even great mentors drift into enforcer or protector under stress. Both come from caring, and both assume young people can't handle much." })]));
  sec.appendChild(h("div", { class: "grid g2" }, [
    card("", [h("h3", { text: "Why middle schoolers react the way they do" }), h("p", { text: "From about age 10, young people become intensely tuned to status and respect. They read between the lines of everything we say, hunting for one answer: does this adult think I'm capable?" }), h("p", { class: "dim", text: "A threat says “I don't respect you.” A rescue says “I don't think you can.” Either one shuts motivation down." })]),
    card("", [h("h3", { text: "The mentor's dilemma" }), h("p", { text: "You feel pulled between being honest about the work and keeping the relationship warm. Wise feedback does both in one breath:" }), h("div", { class: "say", text: "“I'm giving you these comments because I have very high expectations, and I know that you can reach them.”" }), h("p", { class: "small", text: "It only works when specific critique and real help follow. Repeated as a slogan, it goes hollow." })])
  ]));
  const anat = h("div", { class: "anat" });
  [["Why I'm speaking", "“I'm bringing this up because I think you're capable of more than this shows.”"], ["Ask first", "“Show me what you tried, so I can follow your thinking.”"], ["What's right", "“You set this part up correctly, and that was the tricky bit.”"], ["The gap", "One or two specifics about the work. Nothing about the person."], ["Their move", "“What's your plan? What would help?”"]].forEach(a => anat.appendChild(h("div", null, [h("b", { text: a[0] }), h("span", { text: a[1] })])));
  sec.appendChild(card("", [h("h2", { text: "Anatomy of a mentor response" }), anat]));
  sec.appendChild(card("M-edge", [h("h3", { text: "Three checks before you speak" }), h("div", { class: "steps" }, [h("div", null, [h("b", { text: "Standard" }), "Did I keep the real bar, out loud?"]), h("div", null, [h("b", { text: "Support" }), "Did I show belief and offer a concrete way to help?"]), h("div", null, [h("b", { text: "Autonomy" }), "Did I leave the thinking and the next choice with them?"])]), h("p", { class: "small", text: "Miss the first and you're protecting. Miss the second and you're enforcing. Miss the third and even good help feels like control. Autonomy as a third pillar is Wilderland's own addition to Yeager's two." })]));
};

/* ---------------- evidence ---------------- */
VIEWS.evidence = sec => {
  head(sec, "What the <span>studies</span> found", "The numbers behind the practices, with their limits. Each links to its source so you can check it.");
  const g = h("div", { class: "grid g2" });
  D.STATS.forEach(s => {
    const kids = [h("h3", { text: s.title }), h("div", { class: "big", text: s.big })];
    if (s.a) { const bar = (x, hi) => h("div", { class: "bar" + (hi ? " hi" : "") }, [h("span", { text: x[0] }), h("div", { class: "t" }, [h("i", { style: "width:" + (x[1] / s.max * 100) + "%" })]), h("b", { text: s.unit ? x[1] + s.unit : "" })]); kids.push(h("div", { class: "bars" }, [bar(s.a, false), bar(s.b, true)])); if (s.low) kids.push(h("p", { class: "small", text: "Lower is better here." })); }
    kids.push(h("p", { text: s.what }), h("p", { class: "small", text: s.note }), h("a", { class: "small", href: s.src[1], target: "_blank", rel: "noopener", text: "Source: " + s.src[0] }));
    g.appendChild(h("div", { class: "card stat" }, kids));
  });
  sec.appendChild(g);
  sec.appendChild(card("", [h("h3", { text: "Read these honestly" }), ul(["Most of these studies involved older students than ours, and several were small. They show direction more than exact size.", "The book covers ages 10 to 25. Applying it to younger students is a reasonable extension with less of the status sensitivity.", "The scripts on this site are our adaptations of the research. They have not been tested as scripts."])]));
};

/* ---------------- lookout ---------------- */
VIEWS.spot = sec => {
  head(sec, "The <span>lookout</span>", "Enforcer and protector moves rarely feel like mistakes from the inside. They feel like holding the line, or like kindness.");
  // sorter game
  const pool = []; D.PH.forEach(p => { pool.push([p[0], p[1]]); pool.push(["M", p[3]]); });
  const game = card("", []); let cur, streak = 0, best = local.get("fg-streak", 0);
  const next = () => { cur = pool[Math.floor(Math.random() * pool.length)]; game.innerHTML = ""; game.append(h("h2", { text: "Which mindset said it?" }), h("p", { style: "font:700 21px/1.3 var(--display);min-height:2.6em", text: cur[1] }), h("div", { class: "row" }, [["E", "Enforcer"], ["P", "Protector"], ["M", "Mentor"]].map(o => h("button", { class: "btn ghost", text: o[1], onclick: () => answer(o[0]) }))), h("p", { class: "small", text: "Streak " + streak + " · best " + best })); };
  const answer = k => { const right = k === cur[0]; streak = right ? streak + 1 : 0; if (streak > best) { best = streak; local.set("fg-streak", best); } const name = { E: "Enforcer", P: "Protector", M: "Mentor" }[cur[0]]; game.innerHTML = ""; game.append(h("span", { class: "tag " + cur[0], text: name }), h("p", { style: "font:700 21px/1.3 var(--display)", text: cur[1] }), h("p", { class: right ? "" : "dim", text: right ? "Yes." : "That one comes from " + name.toLowerCase() + "." }), h("div", { class: "row" }, [h("button", { class: "btn", text: "Next", onclick: next }), h("span", { class: "small", text: "Streak " + streak + " · best " + best })])); };
  next(); sec.appendChild(game);
  sec.appendChild(h("div", { class: "grid g2" }, [
    card("E-edge", [h("h3", { text: "Enforcer tells" }), ul(["You're talking more than the student.", "Your questions already have a right answer.", "You reach for a consequence before you understand the cause.", "You hear “need to,” “have to” or “should” three times running.", "Underneath: they won't do it unless I make them."])]),
    card("P-edge", [h("h3", { text: "Protector tells" }), ul(["You shrink the task so the feeling goes away.", "You do the hard part “to get them started.”", "You praise work you know missed the bar.", "You avoid naming the gap because the week has been rough.", "Underneath: this is too much for them."])])
  ]));
  let ctx = "acad"; const chips = h("div", { class: "chips" }), out = h("div", { class: "grid g3" });
  const draw = () => { chips.innerHTML = ""; D.CTX.forEach(c => chips.appendChild(h("button", { class: "chip", "aria-pressed": String(c.id === ctx), text: c.name, onclick: () => { ctx = c.id; draw(); } }))); const c = D.CTX.find(x => x.id === ctx); out.innerHTML = ""; [["E", "Enforcer looks like"], ["P", "Protector looks like"], ["M", "Mentor looks like"]].forEach(([k, t]) => out.appendChild(card(k + "-edge", [h("span", { class: "tag " + k, text: t }), ul(c[k])]))); };
  draw(); sec.append(h("h2", { text: "In the four places we work with students" }), chips, out);
  sec.appendChild(card("", [h("h3", { text: "Pitfalls nearly every adult falls into" }), ul(["The compulsion to tell. We see the fix and say it, and the student learns to wait for us.", "Grownsplaining. Explaining what they already know reads as “you think I'm clueless.”", "The compliment sandwich. Kids hear the “but,” discount the praise, and still feel judged.", "Comforting a fixed mindset. “Not everyone is a math person” tells them to stop trying.", "Differentiating the standard. Change the route and the support. Keep the bar.", "Public correction. In front of peers it is a status event first and feedback second.", "Flip-flopping. Protect all week, then enforce when patience runs out.", "Telling them they belong. Belonging comes from contributing and being seen doing it."])]));
};

/* ---------------- phrasebook ---------------- */
VIEWS.phrases = sec => {
  head(sec, "The <span>phrasebook</span>", "Things adults say to young people. Tap a card to turn it over and see the mentor version.");
  let f = "all"; const q = h("input", { type: "search", id: "phq", placeholder: "Search: lazy, easy, good job, calm down", oninput: () => draw() }), chips = h("div", { class: "chips" }), out = h("div", { class: "grid g3" }), count = h("p", { class: "small" });
  const draw = () => { chips.innerHTML = ""; [["all", "All"], ["E", "From enforcer"], ["P", "From protector"]].forEach(([k, t]) => chips.appendChild(h("button", { class: "chip", "aria-pressed": String(f === k), text: t, onclick: () => { f = k; draw(); } }))); const s = q.value.trim().toLowerCase(); out.innerHTML = ""; let n = 0; D.PH.forEach(p => { if (f !== "all" && p[0] !== f) return; if (s && !(p[1] + p[2] + p[3]).toLowerCase().includes(s)) return; n++; const b = h("button", { class: "flip " + p[0], "aria-label": "Phrase card" }); const face = on => { b.classList.toggle("on", on); b.innerHTML = ""; b.appendChild(h("div", { class: "f" }, on ? [h("span", { class: "tag M", text: "Mentor says" }), h("div", { class: "q", text: p[3] }), h("div", { class: "small", text: "Why the other one backfires: " + p[2] })] : [h("span", { class: "tag " + p[0], text: p[0] === "E" ? "Enforcer" : "Protector" }), h("div", { class: "q", text: p[1] }), h("div", { class: "hint", text: "Tap to turn over" })])); }; let on = false; b.onclick = () => { on = !on; face(on); }; face(false); out.appendChild(b); }); count.textContent = n + " of " + D.PH.length + " phrases"; };
  sec.append(card("", [h("label", { for: "phq" }, ["Find a phrase you catch yourself using", q]), chips, count]), out); draw();
  sec.appendChild(card("M-edge", [h("h3", { text: "Small swaps that carry a lot" }), h("div", { class: "scroll", html: "<table><tr><th>Swap this</th><th>For this</th></tr>" + [["You need to / you should", "You might consider / one option is"], ["Why did you…?", "Help me understand what you needed"], ["But", "And"], ["You can't do it", "You can't do it yet"], ["Good job", "Name the specific thing they did"], ["Here's what to do", "What have you tried? What's your plan?"], ["When you grow up", "When you're leading teams someday"]].map(r => "<tr><td>" + esc(r[0]) + "</td><td>" + esc(r[1]) + "</td></tr>").join("") + "</table>" })]));
};

/* ---------------- trail moments ---------------- */
VIEWS.moments = sec => {
  head(sec, "<span>Trail</span> moments", "A line for the thing a student just said, and moves for the pattern you keep seeing.");
  sec.appendChild(h("h2", { text: "When a student says…" }));
  const g = h("div", { class: "grid g2" });
  D.QUICK.forEach(q => g.appendChild(card("", [h("div", { class: "chat" }, [h("div", { class: "bub s" }, [h("small", { text: "Student" }), q[0]]), h("div", { class: "bub g" }, [h("small", { text: "You" }), q[2]])]), h("p", { class: "small", text: "Possibly underneath: " + q[1] }), h("p", { class: "small", text: "Skip: " + q[3] })])));
  sec.appendChild(g);
  sec.appendChild(h("h2", { text: "When a student is…" }));
  const g2 = h("div", { class: "grid g2" });
  D.SCEN.forEach(s => g2.appendChild(h("details", { class: "card" }, [h("summary", { text: s[0] }), h("p", { class: "small", text: s[1] }), ul(s[2])])));
  sec.appendChild(g2);
  sec.appendChild(card("M-edge", [h("h2", { text: "Mid-meltdown: six meaning questions" }), h("p", { class: "dim", text: "Many blowups run on a misreading of what just happened. Ask slowly. Accept every answer." }), h("div", { class: "steps" }, ["What does this mean to you?", "How is that meaning making you feel?", "Is that serving your goals?", "What's something else it could mean?", "How would you feel if you thought that?", "Would that serve your goals?"].map(t => h("div", { text: t }))), h("p", { class: "small", text: "If a student mentions hurting themselves or someone else, or describes being harmed, stop coaching and follow our Mental Health Crisis Policy." })]));
};

/* ---------------- rough terrain ---------------- */
VIEWS.trust = sec => {
  head(sec, "<span>Rough</span> terrain", "Some students arrive sure that adults will either control them or give up on them. They test which one you are. The research offers real hope: wise feedback helped most among students who trusted school least.");
  sec.appendChild(card("M-edge", [h("h3", { text: "Start from this reading" }), h("p", { text: "Disengagement is usually protection. A student who refuses can't fail. Ask whether this is a can't wearing the costume of a won't, then act as if their distrust is reasonable given what they've lived. It often is." })]));
  const g = h("div", { class: "grid g2" }); D.TRUST.forEach(t => g.appendChild(card("", [h("h3", { text: t[0] }), h("p", { class: "dim", text: t[1] })]))); sec.appendChild(g);
  sec.appendChild(card("", [h("h2", { text: "A first two weeks" }), h("div", { class: "steps" }, [["Days 1 to 3", "No agenda. Two minutes a day about anything they care about. Remember one detail and bring it up tomorrow."], ["Day 4", "A private transparency statement: you'll keep expecting a lot, here's why, and they should tell you when you get it wrong."], ["Week 1", "One real question, such as the worst part of their day here. Change one thing because of the answer and tell them."], ["Week 2", "One earned win in public. A real competence, given a real job in front of peers."], ["Throughout", "Keep the bar. Dropping it confirms you've written them off."]].map(s => h("div", null, [h("b", { text: s[0] }), s[1]])))]));
  sec.appendChild(h("div", { class: "grid g2" }, [card("E-edge", [h("h3", { text: "What re-breaks trust" }), ul(["Promising follow-up and forgetting.", "Bringing up last month's behavior today.", "Correcting them in front of peers.", "Asking for their view, then doing what you planned anyway.", "Warmth that switches off when they push back."])]), card("", [h("h3", { text: "When it's beyond this guide" }), h("p", { class: "dim", text: "These moves are for motivation and trust. For trauma, safety concerns or a mental health crisis, follow the Mental Health Crisis Policy. For serious lasting patterns, move to Collaborative and Proactive Solutions and bring in leadership." })])]));
};

/* ---------------- campfire stories ---------------- */
VIEWS.stories = async sec => {
  head(sec, "Around the <span>campfire</span>", "Places the mentor mindset worked, from the book, the research, and our own school.");
  let f = "all"; const chips = h("div", { class: "chips" }), out = h("div", { class: "grid g2" });
  const kinds = [["all", "All"], ["class", "Classrooms"], ["research", "Studies"], ["work", "Work and sport"], ["home", "Home"]];
  const draw = () => { chips.innerHTML = ""; kinds.forEach(([k, t]) => chips.appendChild(h("button", { class: "chip", "aria-pressed": String(f === k), text: t, onclick: () => { f = k; draw(); } }))); out.innerHTML = ""; D.STORIES.filter(s => f === "all" || s.kind === f).forEach(s => out.appendChild(card("", [h("div", { class: "row" }, s.tags.map(t => h("span", { class: "tag M", text: t }))), h("h3", { text: s.title }), h("p", { class: "small", text: s.who + " · " + s.where }), h("p", { text: s.body }), h("div", { class: "say", text: s.take }), h("a", { class: "small", href: s.src[1], target: "_blank", rel: "noopener", text: "Source: " + s.src[0] })]))); };
  draw(); sec.append(chips, out);
  sec.appendChild(h("h2", { html: "<span>Wilderland</span> stories" }));
  const mine = h("div", { class: "grid g2" }); sec.appendChild(mine);
  const load = async () => { mine.innerHTML = ""; try { const snap = await getDocs(query(collection(db, "mentorStories"), orderBy("created", "desc"), limit(60))); if (snap.empty) mine.appendChild(h("p", { class: "dim", text: "None yet. The first one could be yours, including a do-over that went better the second time." })); snap.forEach(d => { const s = d.data(); const c = card("M-edge", [h("h3", { text: s.title }), h("p", { class: "small", text: "Shared by " + (s.name || "a guide") }), h("p", { text: s.body }), s.said ? h("div", { class: "say", text: s.said }) : null]); if (s.by === user.uid || isAdmin) c.appendChild(h("button", { class: "chip", text: "Remove", onclick: async () => { await deleteDoc(doc(db, "mentorStories", d.id)); load(); } })); mine.appendChild(c); }); } catch (e) { mine.appendChild(h("p", { class: "dim", text: "Wilderland stories will appear here once the database rules are updated." })); } };
  load();
  const t = h("input", { type: "text", id: "stT", maxlength: 90 }), b = h("textarea", { id: "stB", maxlength: 1200 }), s = h("input", { type: "text", id: "stS", maxlength: 300 }), note = h("span", { class: "small" });
  sec.appendChild(card("", [h("h3", { text: "Add a story" }), h("p", { class: "small", text: "All staff can read these. Use a first name or initial for the student, or none." }), h("label", { for: "stT" }, ["Title", t]), h("label", { for: "stB" }, ["What happened, and what changed?", b]), h("label", { for: "stS" }, ["The line you said (optional)", s]), h("div", { class: "row" }, [h("button", { class: "btn", text: "Share with staff", onclick: async () => { if (t.value.trim().length < 4 || b.value.trim().length < 30) { note.textContent = "Add a title and a few sentences."; return; } try { await addDoc(collection(db, "mentorStories"), { title: t.value.trim(), body: b.value.trim(), said: s.value.trim(), by: user.uid, name: (user.displayName || "").split(" ")[0] || "A guide", created: Date.now() }); t.value = b.value = s.value = ""; note.textContent = "Shared."; load(); } catch (e) { note.textContent = "Couldn't save. The database rules may need updating."; } } }), note])]));
};

/* ---------------- practice range ---------------- */
VIEWS.practice = sec => {
  head(sec, "The <span>practice</span> range", "Reading changes very little. Saying the words does. Pick a situation, write what you'd say out loud, get scored on the three checks, then take a do-over.");
  let cur = D.TRAIN[0]; const sel = h("select", { id: "scSel" }, D.TRAIN.map(t => h("option", { value: t.id, text: t.ctx + ": " + t.title }))), body = h("div"), resp = h("textarea", { id: "resp", placeholder: "Type what you would say to the student…" }), result = h("div"), reps = h("div");
  const show = () => { body.innerHTML = ""; body.append(h("p", { text: cur.setup }), h("div", { class: "chat", style: "margin-top:10px" }, [h("div", { class: "bub s" }, [h("small", { text: "Student" }), cur.line])])); result.innerHTML = ""; resp.value = ""; };
  sel.onchange = () => { cur = D.TRAIN.find(t => t.id === sel.value); show(); };
  const model = () => card("M-edge", [h("span", { class: "tag M", text: "One mentor response" }), h("p", { text: cur.model }), h("p", { class: "small", text: "One possibility among many. Your own words will sound more like you." })]);
  const log = score => { const r = local.get("fg-reps", {}); const x = r[cur.id] || { n: 0, best: null }; x.n++; if (score !== null && (x.best === null || score > x.best)) x.best = score; r[cur.id] = x; local.set("fg-reps", r); drawReps(); };
  const drawReps = () => { const r = local.get("fg-reps", {}); let n = 0, k = 0; D.TRAIN.forEach(t => { if (r[t.id]) { n += r[t.id].n; k++; } }); reps.innerHTML = ""; reps.append(h("p", { text: n + " reps across " + k + " of " + D.TRAIN.length + " situations." }), ul(D.TRAIN.filter(t => r[t.id]).map(t => t.title + ": " + r[t.id].n + (r[t.id].best !== null ? ", best " + r[t.id].best + "/12" : "")))); };
  const scoreBtn = h("button", { class: "btn", text: "Score my response", onclick: async () => {
    const text = resp.value.trim(); result.innerHTML = ""; if (text.length < 15) { result.appendChild(card("", [h("p", { text: "Write what you would say first. A sentence or two is enough." })])); return; }
    scoreBtn.disabled = true; scoreBtn.textContent = "Scoring…";
    try { const d = parseJSON(await ai([{ role: "user", content: "Setting: " + cur.ctx + "\nSituation: " + cur.setup + "\nStudent says: " + cur.line + "\n\nGuide's response:\n" + text }], { system: D.RUBRIC, max: 700 })); const s = clamp4(d.standards), u = clamp4(d.support), a = clamp4(d.autonomy), tot = s + u + a, mind = String(d.mindset || "mixed").toLowerCase(), tg = { mentor: "M", enforcer: "E", protector: "P" }[mind] || "";
      const c = card("", [h("div", { class: "row" }, [h("span", { class: "total", text: tot + "/12" }), h("span", { class: "tag " + tg, text: "Reads as " + mind }), h("b", { text: tot >= 10 ? "Mentor-aligned" : tot >= 7 ? "Getting there" : "Worth a do-over" })]), meter("Standards", s), meter("Support", u), meter("Autonomy", a)]);
      if (Array.isArray(d.worked) && d.worked.length) c.append(h("h3", { text: "What worked" }), ul(d.worked.map(String)));
      if (d.upgrade) c.append(h("h3", { text: "One upgrade" }), h("p", { text: String(d.upgrade) }));
      if (d.rewrite) c.append(h("h3", { text: "Your response, tuned" }), h("div", { class: "say", text: String(d.rewrite) }));
      c.appendChild(h("p", { class: "small", text: "A second opinion from Claude against our rubric. Edit your response and score again for a do-over. Saved to your private history." })); result.appendChild(c); log(tot);
      saveLog({ id: coachLog(db, user).newId(), site: "mentor", kind: "practice", title: "Practice: " + cur.title + " (" + tot + "/12)", messages: [
        { role: "user", content: "Situation: " + cur.setup + "\nStudent says: " + cur.line + "\n\nMy response:\n" + text },
        { role: "assistant", content: "**" + tot + "/12** (Standards " + s + ", Support " + u + ", Autonomy " + a + "). Reads as " + mind + "." + (Array.isArray(d.worked) && d.worked.length ? "\n\n**What worked**\n" + d.worked.map(x => "- " + x).join("\n") : "") + (d.upgrade ? "\n\n**One upgrade**\n" + d.upgrade : "") + (d.rewrite ? "\n\n**Your response, tuned**\n" + d.rewrite : "") }
      ], meta: { situation: cur.id, score: tot } });
    } catch (e) { result.appendChild(card("", [h("p", { text: e.message === "format" ? "The score came back unreadable. Try again." : aiErr(e) })])); }
    scoreBtn.disabled = false; scoreBtn.textContent = "Score my response";
  } });
  sec.appendChild(card("", [h("label", { for: "scSel" }, ["Situation", sel]), body, h("label", { for: "resp" }, ["What do you say first? Write the actual words.", resp]), h("div", { class: "row" }, [scoreBtn, h("button", { class: "btn ghost", text: "Self-check", onclick: () => { result.innerHTML = ""; result.append(card("", [h("h3", { text: "Self-check" }), ul(["Standard: did I name or keep the real bar?", "Support: did I show belief and offer a concrete way forward, with no shame or labels?", "Autonomy: did I ask a question I don't know the answer to, and leave the next move with the student?", "Did I say “need to,” “have to” or “should”? Did I say “but” where “and” would work?"])]), model()); log(null); } }), h("button", { class: "btn ghost", text: "Show a mentor response", onclick: () => { result.innerHTML = ""; result.appendChild(model()); } })])]));
  sec.append(result, card("", [h("h3", { text: "Your reps" }), h("p", { class: "small", text: "Saved to your account. Nobody else can see your attempts or scores." }), reps]));
  show(); drawReps();
};

/* ---------------- coach's tent ---------------- */
// Band choices start on the guide's own band (from /wlnav.js); admins and guests start on 5 to 8.
const myAge = () => ({ "K–1": "K to 1", "2–4": "Grades 2 to 4", "5–8": "Grades 5 to 8" })[window.wlBand ? window.wlBand() : "5–8"] || "Grades 5 to 8";
VIEWS.coach = sec => {
  head(sec, "The <span>coach's</span> tent", "Describe a real situation. The coach answers with possible reads, exact lines to try, and where the enforcer or protector pull is likely to be.");
  sec.appendChild(card("P-edge", [h("p", { class: "small", text: "Use a first name or initial only. Leave out diagnoses and family details. Conversations are saved to your private history, which only you can see. The coach can be wrong, doesn't know the child, and doesn't replace our policies. Safety concerns go to leadership and the Mental Health Crisis Policy." })]));
  let convo = [], busy = false, convoId = null; const age = h("select", { id: "cAge" }, ["Grades 5 to 8", "Grades 2 to 4", "K to 1"].map(t => h("option", { text: t, selected: t === myAge() ? "" : false }))), ctx = h("select", { id: "cCtx" }, ["Academic coaching or app block", "Behavior problem solving", "Project mentoring", "Life Skills Lab", "Other"].map(t => h("option", { text: t }))), what = h("textarea", { id: "cWhat", placeholder: "Example: J. has done almost no Math Academy for two weeks. When I check in he says he doesn't care and puts his head down." }), tried = h("input", { type: "text", id: "cTried" }), note = h("span", { class: "small" }), thread = h("div", { class: "thread" }), more = h("input", { type: "text", id: "cMore", placeholder: "He said “whatever.” What now?" }), follow = card("", []); follow.hidden = true;
  const ask = async (text, shown) => { if (busy) return; busy = true; thread.appendChild(h("div", { class: "msg u", text: shown })); convo.push({ role: "user", content: text }); const out = h("div", { class: "msg a", text: "Thinking…" }); thread.appendChild(out); try { const t = await ai(convo, { system: D.COACH, max: 900 }); out.textContent = t; convo.push({ role: "assistant", content: t }); follow.hidden = false; if (!convoId) convoId = coachLog(db, user).newId(); saveLog({ id: convoId, site: "mentor", kind: "coach", messages: convo, meta: { age: age.value, setting: ctx.value } }); } catch (e) { convo.pop(); out.textContent = aiErr(e); } busy = false; };
  follow.append(h("label", { for: "cMore" }, ["Follow up", more]), h("div", { class: "row" }, [h("button", { class: "btn", text: "Send", onclick: () => { const t = more.value.trim(); if (t) { more.value = ""; ask(t, t); } } }), h("button", { class: "btn ghost", text: "Start a new situation", onclick: () => { convo = []; convoId = null; thread.innerHTML = ""; follow.hidden = true; what.value = tried.value = ""; } })]));
  sec.append(card("", [h("div", { class: "grid g2" }, [h("label", { for: "cAge" }, ["Age band", age]), h("label", { for: "cCtx" }, ["Setting", ctx])]), h("label", { for: "cWhat" }, ["What's happening?", what]), h("label", { for: "cTried" }, ["What have you tried, and how did it land? (optional)", tried]), h("div", { class: "row" }, [h("button", { class: "btn", text: "Get suggestions", onclick: () => { if (what.value.trim().length < 20) { note.textContent = "Add a little more about what's happening."; return; } note.textContent = ""; const d = "Age band: " + age.value + "\nSetting: " + ctx.value + "\nWhat's happening: " + what.value.trim() + (tried.value.trim() ? "\nWhat I've tried: " + tried.value.trim() : ""); convo = []; convoId = null; thread.innerHTML = ""; ask(d, d); } }), note, h("a", { class: "btn ghost", href: "/guides/partner/#mentor", text: "Past conversations" })])]), thread, follow);
};

/* ---------------- Summit Sessions ---------------- */
// How to run the weekly one-on-one, with this week's count from the session notebook (Coaching, in Students). Sources at the bottom of the view.
// Typed Summit Session notes are a short form (every field optional), saved as labeled lines so the AI review, "Before you sit
// down" and the session list read them like any notes. Recorded and recapped sessions keep one free notes box.
const NOTE_FIELDS = [
  { k: "start", label: "What they brought", hint: "Their topics first, in their words. How did the week go?", rows: 2 },
  { k: "last", label: "Last week's commitment", hint: "What got in the way, or what helped?", choice: ["Done", "Partly", "Not yet", "None set"], rows: 2 },
  { k: "goal", label: "This week's goal", hint: "In their words. They pick it; you hold the bar. What's it for: the life skill it builds, and why it matters to them.", rows: 2 },
  { k: "plan", label: "If-then plan", pair: ["If…", "then I will…"] },
  { k: "help", label: "What I'll do to help", hint: "Your part this week.", rows: 2 },
  { k: "feedback", label: "Feedback I gave", hint: "Anything hard you named, and how they took it.", rows: 2 },
  { k: "watch", label: "Watch for / follow up next week", hint: "Something to check on or ask about.", rows: 2 },
  { k: "next", label: "Check-in", hint: "The day and time they chose for you to check in. For example: Monday at 11, after core skills", input: true },
  { k: "other", label: "Anything else", hint: "Open notes: what they said, how they seemed, ideas, questions for yourself.", rows: 4 }
];
// The form: returns { el, text() } where text() is the labeled notes (empty if nothing was filled in).
function notesForm() {
  const vals = {}, el = h("div", { class: "nform" }, [h("p", { class: "small dim wide", text: "Every field is optional. Fill in what you can during the Summit Session or right after; you can fix it all before saving." })]);
  NOTE_FIELDS.forEach(f => {
    const id = "nf-" + f.k, box = h("div", { class: "nf" + (f.k === "other" ? " wide" : "") });
    box.appendChild(h("label", { for: id, class: "nfl", text: f.label }));
    if (f.choice) {
      const chips = h("div", { class: "chips", role: "group", "aria-label": f.label });
      f.choice.forEach(c => chips.appendChild(h("button", { type: "button", class: "chip", "aria-pressed": "false", text: c, onclick: () => { vals[f.k + "-c"] = vals[f.k + "-c"] === c ? "" : c; chips.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.textContent === vals[f.k + "-c"]))); } })));
      box.appendChild(chips);
    }
    if (f.pair) {
      const a = h("input", { type: "text", id, maxlength: 200, placeholder: "If… (for example: I get stuck on a math problem)" }), b = h("input", { type: "text", id: id + "b", maxlength: 200, placeholder: "then I will… (for example: try one more way, then ask a friend)", "aria-label": "then I will" });
      vals[f.k] = () => { const x = a.value.trim(), y = b.value.trim(); return x || y ? "If " + x.replace(/^if\s+/i, "") + ", then I will " + y.replace(/^then\s+(i\s+will\s+)?/i, "") : ""; };
      box.append(a, b);
    } else {
      const t = f.input ? h("input", { type: "text", id, maxlength: 120, placeholder: f.hint }) : h("textarea", { id, rows: f.rows || 2, maxlength: 3000, placeholder: f.hint });
      if (f.choice) t.setAttribute("aria-label", f.label + ": details");
      vals[f.k] = () => t.value.trim();
      box.appendChild(t);
    }
    el.appendChild(box);
  });
  const text = () => NOTE_FIELDS.map(f => {
    const v = vals[f.k](), c = vals[f.k + "-c"] || "";
    if (!v && !c) return "";
    if (f.k === "other") return f.label + ":\n" + v;
    return f.label + ": " + (c && v ? c + ". " + v.charAt(0).toUpperCase() + v.slice(1) : c || v);
  }).filter(Boolean).join("\n");
  return { el, text };
}
VIEWS.oneonone = async sec => {
  head(sec, "Summit <span>Sessions</span>", "Every student gets a one-on-one Summit Session with their guide every week. It's their meeting: they bring the topics, they do most of the talking, and they leave with a goal and a time you'll check in.");
  const tally = h("div");
  sec.appendChild(card("M-edge", [h("h2", { text: "The standard: every student, every week" }),
    h("p", { text: "A Summit Session is not optional and not only for students who are struggling. Every week, no exceptions. Aim for 10 to 30 minutes: under 10 rarely gets past the surface, and past 30 it starts to wander. K–1 is shorter and more concrete." }),
    h("p", { class: "dim", text: "Why weekly: in the biggest reviews of youth mentoring, programs did better when they set clear expectations for how often mentor and child meet and when the relationship was strong; relationships that fade or end early can leave a child worse off than none. Alpha School holds one-on-ones with every student, every week, from pre-K through high school." }),
    tally, h("div", { class: "row" }, [h("a", { class: "btn", href: "/guides/roster/", text: "Open Students" })]),
    h("p", { class: "small dim", text: "Field Guides record and review Summit Sessions on each student's page in Students, under Coaching." })]));
  (async () => { try { if (sess.students === null) await loadSess(); const k = shownKids(), done = k.filter(x => doneThisWeek(x.id)).length; tally.appendChild(h("p", { class: "say", text: k.length ? `This week: ${done} of ${k.length} ${k.length === 1 ? "student" : "students"} done.` + (done < k.length ? " Students shows who's due." : " Everyone's had theirs.") : "Your students will appear in Students, under Coaching." })); } catch (e) { } })();
  sec.appendChild(card("", [h("h2", { text: "The rules" }), ul([
    "One-on-one. No other student there, and a private conversation, but never behind a closed door: always somewhere other adults can see you.",
    "Their meeting. The student drives: their topics, their goal, most of the talking. Your job is good questions, not a lecture.",
    "Any goal counts. A backflip, a friendship, a song, a test. Take it seriously, then ask what it's for: what life skill it builds.",
    "No shame. Whatever they bring, you're glad they brought it.",
    "It ends with accountability: a goal, a first step and a specific time you'll check in."
  ])]));
  sec.appendChild(card("", [h("h2", { text: "Run it in seven moves" }), h("div", { class: "steps" }, [
    ["Help them prepare", "A day or so before, remind them to add what they want to talk about under “For my next Summit Session” on My goals, and to think about three questions: What do I want? What's in my way? Why does it matter to me? Nobody likes to be put on the spot."],
    ["Read last week first", "Open the student in Students, then Coaching. “Before you sit down” shows their topics for today, what they said they'd do, when you said you'd check in, and your one thing."],
    ["Start with their list", "Their topics come first, even if it isn't academics. Ask how the week went and listen. Follow what they say with a real question, not the next item on your list. Aim for them to talk more than you."],
    ["Check the commitment", "Did they do what they said? Name exactly what went well. If not, get curious: “What got in the way?” Point out a gap softly: “I notice you want to finish by Friday, and the work has stayed closed this week. What do you make of that?” No lecture."],
    ["Find the goal and what it's for", "The student proposes it; you hold the bar. Ask what it builds and why it matters: “What's it for?” “What would it mean to you to be someone who did this?” Frame hard feedback as: “I'm telling you this because I have high standards and I know you can reach them.”"],
    ["Make it small and specific", "Break a big goal into a first step they can take this week. No goal yet? Start with tomorrow: “What could you do tomorrow? What feels impossible?” Then pick a target in between. Finish with an if-then plan: “If ___ happens, then I will ___.”"],
    ["Close with a check-in time", "Ask: “When can I check in on this?” They choose a specific day and time, like Monday at 11, not “next week.” Then a closing question: “What has this taught you about yourself?” Save your notes before the next student."]
  ].map(([b, t]) => h("div", null, [h("b", { text: b }), t]))) ]));
  sec.appendChild(h("div", { class: "grid g2" }, [
    card("", [h("h3", { text: "Questions that go deeper" }), ul([
      "“What's it for? What will it build in you?”",
      "“What would it mean to you to get there?”",
      "“I notice… What do you make of that?”",
      "“How do you think that [thing on the desk, seat, friend] affects your focus?”",
      "“If you were coaching a younger student through this, what would you tell them?”",
      "“What has this taught you about yourself?”",
      "“When can I check in on you next?”"
    ]), h("p", { class: "small dim", text: "Ask, don't tell. When a student spots the distraction and moves it themselves, it sticks; when you take it away, they spend the hour wondering where it went." })]),
    card("", [h("h3", { text: "Keep their hands busy" }), h("p", { class: "dim", text: "Plenty of kids talk more easily side by side than face to face. Pick something that keeps hands moving without taking much thought, and have your topics ready first, since you won't be checking notes." }),
      ul(["K–1: building with blocks or Legos, a card game, drawing", "Any age: a paint-by-numbers, playing catch, a walk on the trail", "Older students: let them run the meeting, with their own list"]),
      h("p", { class: "small dim", text: "Younger students: you'll scaffold more, and topics are often feelings, friendships and safe play. Older students: their goals, habits and what's in the way. The structure is the same; how much they lead grows with age." })])
  ]));
  sec.appendChild(h("div", { class: "grid g2" }, [
    card("", [h("h3", { text: "Record, or take notes" }), h("p", { class: "dim", text: "Recording turns the conversation into text (audio is never saved). It's only allowed once a parent's written consent is marked on the student's page and the student says it's okay that day." }),
      h("p", { class: "dim", text: "No consent, or you'd rather not? Choose “Take notes (no recording)” and fill in a short form as you go, or speak a short recap on your own afterward. Every field is optional:" }),
      ul(NOTE_FIELDS.map(f => f.label))]),
    card("", [h("h3", { text: "Let the AI coach you" }), h("p", { class: "dim", text: "Any session, recorded or typed, can get feedback: a summary, what they committed to, the check-in time, an overall rating (exceeds, meets or below expectations) and scores for standards, support, autonomy, who led, depth and accountability, plus one thing to try next time. A recording also gets a rough read on how much of the talking was yours." }),
      h("p", { class: "dim", text: "Leadership sees your ratings and scores, so they can support you in feedback sessions. They never see your notes, transcripts, what the student said or the student's name." }),
      h("p", { class: "dim", text: "You were in the room. Where the AI's read and yours disagree, trust yours, and say so in your feedback session. If anything suggests a child isn't safe, stop coaching and follow the Mental Health Crisis Policy." })])
  ]));
  sec.appendChild(card("", [h("h3", { text: "Why these moves" }), ul([
    "Weekly, steady contact: DuBois, Holloway, Valentine & Cooper (2002), a meta-analysis of 55 mentoring programs, found larger effects when programs used best practices, including clear expectations for how often mentors and youth meet, and when strong relationships formed. Grossman & Rhodes (2002) found relationships that ended early could harm youth.",
    "High standards plus belief: Yeager et al. (2014). Seventh graders whose critical feedback came with a note saying the teacher had high standards and believed they could meet them were far more likely to revise their essays.",
    "If-then plans: Gollwitzer & Sheeran (2006), 94 tests, a medium-to-large effect (d = .65) on reaching goals. With teenagers, a 30-minute wish-obstacle-plan exercise led to over 60% more practice questions done (Duckworth et al., 2011).",
    "Questions, not lectures: motivational interviewing (Miller & Rollnick) helps people find their own reasons to change. A meta-analysis of 21 studies with adolescents found a small but lasting effect on substance use (Jensen et al., 2011).",
    "Student-led, with a coach who scores the coaching: Alpha School's weekly one-on-ones (Future of Education podcast). Guides' sessions are reviewed by AI for who did the talking and how deep the questions went; their rule is that the guide talks less than the student.",
    "One-on-ones every day: Alpha School's sample schedule (Austin) sets 3:30 to 4:00 for 1:1 meetings."
  ]), h("p", { class: "small" }, [h("a", { href: "https://doi.org/10.1023/A:1014628810714", target: "_blank", rel: "noopener", text: "DuBois et al. 2002" }), " · ", h("a", { href: "https://doi.org/10.1023/A:1014680827552", target: "_blank", rel: "noopener", text: "Grossman & Rhodes 2002" }), " · ", h("a", { href: "https://sparq.stanford.edu/solutions/wise-critiques-help-students-succeed", target: "_blank", rel: "noopener", text: "Yeager et al. 2014" }), " · ", h("a", { href: "https://doi.org/10.1016/S0065-2601(06)38002-1", target: "_blank", rel: "noopener", text: "Gollwitzer & Sheeran 2006" }), " · ", h("a", { href: "https://doi.org/10.1080/01443410.2010.506003", target: "_blank", rel: "noopener", text: "Duckworth et al. 2011" })])]));
};

/* ---------------- session room ---------------- */
const live = { on: false };
let sess = { screen: "list", student: null, session: null, students: null, sessions: null, band: null };
const kidsCol = () => collection(db, "mentor", user.uid, "students"), sessCol = () => collection(db, "mentor", user.uid, "sessions");
// Students come from two places: the Student Roster (lsStudents, so every guide starts with their band's students already
// there: id "ls-<sid>") and anyone a guide adds by hand. Consent and notes stay in the guide's private notebook.
// In a test view (the test guide), the roster is the test band's real students plus the test student.
const BAND_LABEL = { "K–1": "K to 1", "2–4": "Grades 2 to 4", "5–8": "Grades 5 to 8" };
const LABEL_BAND = { "K to 1": "K–1", "Grades 2 to 4": "2–4", "Grades 5 to 8": "5–8" };
const testView = () => window.wlRole && window.wlRole.test || null;
async function loadSess() {
  const a = await getDocs(kidsCol()), b = await getDocs(query(sessCol(), orderBy("at", "desc"), limit(400)));
  const own = {}; a.forEach(d => own[d.id] = { id: d.id, ...d.data() });
  sess.students = [];
  let roster = [];
  try { const r = await getDocs(collection(db, "lsStudents")); r.forEach(d => roster.push({ sid: d.id, ...d.data() })); } catch (e) { roster = null; }
  if (roster) {
    const tv = testView();
    // Someone a guide added by hand before the roster was connected (same band, same name or first name and last
    // initial) stays as they were, so their sessions and consent carry on, instead of showing up twice.
    const keys = n => { const w = String(n || "").toLowerCase().split(/\s+/).filter(Boolean); return w.length ? [w.join(" "), w[0] + " " + (w[1] || "").slice(0, 1)] : []; };
    const byHand = Object.values(own).filter(k => !k.id.startsWith("ls-"));
    roster.filter(x => !x.archived && (tv ? true : !x.test)).forEach(x => {
      const id = "ls-" + x.sid, mine = own[id] || {};
      const dup = !own[id] && byHand.find(k => LABEL_BAND[k.band] === x.band && keys(k.name).some(a => keys(x.name).includes(a)));
      if (dup) { dup.sid = x.sid; return; }
      sess.students.push({ consent: false, ...mine, id, sid: x.sid, name: x.name || "Student", band: BAND_LABEL[x.band] || mine.band || "", bandKey: x.band, roster: true, test: !!x.test });
      delete own[id];
    });
  }
  Object.values(own).forEach(k => sess.students.push({ ...k, bandKey: LABEL_BAND[k.band] || "" }));
  sess.students.sort((x, y) => x.name.localeCompare(y.name));
  sess.rosterOk = !!roster;
  sess.sessions = []; b.forEach(d => sess.sessions.push({ id: d.id, ...d.data() }));
}
// The band the list starts on: the guide's own (a test view's band too); All for admins and guests without one.
const myBandKey = () => { const b = window.wlBand ? window.wlBand({ all: true }) : "All"; return ["K–1", "2–4", "5–8"].includes(b) ? b : "All"; };
const shownKids = () => { const b = sess.band || myBandKey(); return sess.students.filter(k => b === "All" || k.bandKey === b || !k.bandKey); };
const weekStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
const lastOf = id => sess.sessions.find(s => s.studentId === id);
const doneThisWeek = id => { const l = lastOf(id); return !!l && l.at >= weekStart(); };
const fmtDate = ms => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const clock = s => String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
const go = (screen, extra) => { Object.assign(sess, { screen }, extra || {}); route(); };
// Persist a roster student's notebook entry (consent) the first time it changes.
const saveKid = (k, data) => setDoc(doc(kidsCol(), k.id), { name: k.name, band: k.band, created: k.created || Date.now(), ...data }, { merge: true });
// The AI review of one session (recorded, recapped or typed), with last session's plan for context. Names never go to the
// AI: transcript labels and notes become GUIDE and STUDENT, and the review's STUDENT is turned back into the name here.
const namesOf = (s, k) => (s.voice && s.voice.names) || { g: sessNames(k).g, s: String(s.studentName || k.name || "").split(" ")[0] };
function measuredText(m) {
  if (!m) return "";
  const f = x => x == null ? "unknown" : x;
  return "\nMeasured by the two microphones (more reliable than estimates from the text): guide's share of the talking " + f(m.guidePct) + "%; guide questions detected " + m.questions + " (rough, from the text); STUDENT answered " + m.answered + " of them, " + m.gaveSpace + " after a wait of 3 s or more; the guide kept talking within 3 s after asking, with no answer yet, " + m.keptGoing + " times (median " + f(m.medianFill) + " s); median wait before STUDENT answered " + f(m.medianWait) + " s; guide turns with 2 or more questions stacked " + m.stacked + "; times the guide started while STUDENT was still talking " + m.cutIns + "; median pause after STUDENT stopped before the guide spoke " + f(m.waitAfterStudent) + " s; STUDENT's longest stretch of talking " + m.longestStudent + " s; STUDENT's thinking pauses of 2 s or more that the guide waited through " + m.thinking + ".";
}
async function analyze(s, k) {
  const prev = sess.sessions.find(x => x.studentId === k.id && x.analysis && x.id !== s.id && x.at < s.at), names = namesOf(s, k), P = t => TL.pseudoFree(TL.pseudonymize(t, names), names);
  const pc = prev ? TL.commitmentsOf(prev.analysis) : [], pn = prev ? namesOf(prev, k) : names, plain = t => TL.pseudoFree(String(t), pn);
  const v = s.voice || {}, two = v.mode === "dual" || v.mode === "mixed";
  const content = "Student age band: " + (k.band || "") + "\nSession type: " + ({ talk: two ? "live conversation transcript from two microphones, with speaker labels" : "live conversation transcript", recap: "the guide's spoken recap after the session", notes: "the guide's typed notes" }[s.mode] || "the guide's notes")
    + (two ? measuredText(v.metrics) : "")
    + (prev ? "\nLast session's plan: " + (prev.analysis.nextTime || []).map(plain).join("; ") + (pc.filter(c => c.who === "student").length ? "\nWhat STUDENT said last time they would do: " + pc.filter(c => c.who === "student").map(c => plain(c.text)).join("; ") : "") + (pc.filter(c => c.who === "guide").length ? "\nWhat the guide took on last time: " + pc.filter(c => c.who === "guide").map(c => plain(c.text)).join("; ") : "") : "")
    + "\n\nTranscript:\n" + (P(s.transcript) || "(none)") + "\n\nGuide's own notes:\n" + (s.notes ? TL.pseudoFree(s.notes, names) : "(none)");
  const out = TL.depseudo(parseJSON(await ai([{ role: "user", content }], { system: D.SESSION_PROMPT, max: 3000 })), names);
  // Talk share from the mics beats a guess from the words.
  if (two && v.metrics && typeof v.metrics.guidePct === "number") out.talk = v.metrics.guidePct;
  return out;
}
VIEWS.sessions = async sec => {
  if (sess.students === null) { if (!EMBED_SID) head(sec, "The <span>session</span> room"); const p = h("p", { class: "dim", text: "Opening your notebook…" }); sec.appendChild(p); try { await loadSess(); } catch (e) { p.textContent = "Your session notebook isn't available yet. The database rules need updating first (see Admin)."; return; } sec.innerHTML = ""; }
  // Inside a student's Coaching tab: always that student (the list of everyone isn't shown there).
  if (EMBED_SID && !EMBED_ALL && sess.screen === "list") {
    const k = sess.students.find(x => x.sid === EMBED_SID);
    if (!k) { sec.appendChild(h("p", { class: "dim", text: "This student isn't in your session notebook yet. Students come from the Student Roster." })); return; }
    sess.student = k; sess.screen = "student";
  }
  ({ list: sessList, student: sessStudent, live: sessLive, review: sessReview, view: sessView })[sess.screen](sec);
};
function sessList(sec) {
  // In Students' Coaching tab, the tab's own intro says what this is.
  if (!EMBED_SID) head(sec, "The <span>session</span> room", "Your weekly one-on-ones: record or take notes, get feedback, and walk into the next one knowing where you left off.");
  const b = sess.band || myBandKey(), kids = shownKids(), due = kids.filter(k => !doneThisWeek(k.id));
  sec.appendChild(card("M-edge", [h("p", { text: kids.length ? `This week: ${kids.length - due.length} of ${kids.length} done.` + (due.length ? ` Due: ${due.map(k => k.name.split(" ")[0]).slice(0, 12).join(", ")}${due.length > 12 ? "…" : ""}.` : " Everyone's had their Summit Session.") : "No students here yet." }),
    h("p", { class: "small", text: "Every student, every week. " }, [h("a", EMBED_SID ? { href: "/fieldguide/#oneonone", target: "_top", text: "How to run a great Summit Session" } : { href: "#oneonone", text: "How to run a great Summit Session" })])]));
  sec.appendChild(h("div", { class: "chips", role: "group", "aria-label": "Band" }, ["All", "K–1", "2–4", "5–8"].map(x => h("button", { class: "chip", "aria-pressed": String(b === x), text: x === "All" ? "All bands" : x, onclick: () => { sess.band = x; route(); } }))));
  const g = h("div", { class: "grid g3" });
  kids.forEach(k => { const n = sess.sessions.filter(s => s.studentId === k.id), done = doneThisWeek(k.id); g.appendChild(h("button", { class: "kid", onclick: () => { if (EMBED_ALL && k.sid) { window.top.location.href = "/guides/roster/#coach=sid:" + encodeURIComponent(k.sid); return; } go("student", { student: k }); } }, [h("b", { text: k.name }), h("span", { class: "small", text: [k.band, k.test ? "test account" : ""].filter(Boolean).join(" · ") }), h("span", { class: "small" }, [h("span", { class: "dot" + (done ? " ok" : "") }), done ? "Done this week" : "Due this week"]), h("span", { class: "small", text: (k.consent ? "Recording consent on file" : "Notes only (no recording consent)") }), h("span", { class: "small", text: n.length ? n.length + (n.length === 1 ? " session" : " sessions") + " · last " + fmtDate(n[0].at) : "No sessions yet" })])); });
  if (!kids.length) g.appendChild(h("p", { class: "dim", text: sess.rosterOk ? "No students in this band yet. Guides add students on the Student Roster." : "Add the students you coach to begin." }));
  sec.appendChild(g);
  sec.appendChild(card("P-edge", [h("p", { class: "small", text: "Your students come from the Student Roster. Notes, transcripts and the AI's written feedback are private to you: no other guide or admin can open them from this site. Leadership does see each session's rating and scores (not the student's name or anything said), to support you in feedback sessions. Audio is never saved, only text. (The school's Firebase project owner has technical access to the database, as with all school data.)" })]));
  const name = h("input", { type: "text", id: "kName", maxlength: 30, placeholder: "First name or initial" }), band = h("select", { id: "kBand" }, ["Grades 5 to 8", "Grades 2 to 4", "K to 1"].map(t => h("option", { text: t, selected: t === myAge() ? "" : false })));
  sec.appendChild(h("details", { class: "card" }, [h("summary", { text: "Coach someone who isn't on the roster" }), h("div", { class: "grid g2" }, [h("label", { for: "kName" }, ["Name", name]), h("label", { for: "kBand" }, ["Band", band])]), h("div", { class: "row" }, [h("button", { class: "btn", text: "Add", onclick: async () => { const n = name.value.trim(); if (!n) return; const d = { name: n, band: band.value, consent: false, created: Date.now() }; const ref = await addDoc(kidsCol(), d); sess.students.push({ id: ref.id, ...d, bandKey: LABEL_BAND[d.band] || "" }); sess.students.sort((x, y) => x.name.localeCompare(y.name)); route(); } })])]));
}
function sessStudent(sec) {
  const k = sess.student, mine = sess.sessions.filter(s => s.studentId === k.id);
  if (!EMBED_SID || EMBED_ALL) { sec.appendChild(h("button", { class: "chip", text: "← All students", onclick: () => go("list") })); head(sec, esc(k.name), k.band); }
  else sec.appendChild(h("p", { class: "lede", text: "Your private Summit Session notebook for " + k.name.split(" ")[0] + ". Only you can see your notes and transcripts. Leadership sees each session's rating and scores." }));
  const last = mine[0];
  // What the student wants to talk about (they add it on My goals: coachAgenda/{sid}). Shown first: it's their meeting.
  if (k.sid) { const ag = card("P-edge", [h("h2", { text: k.name.split(" ")[0] + "'s topics for today" }), h("p", { class: "small dim", text: "Loading…" })]); sec.appendChild(ag);
    (async () => { let items = [], at = 0; try { const d = await getDoc(doc(db, "coachAgenda", k.sid)); if (d.exists()) { items = (d.data().items || []).map(String).filter(Boolean); at = d.data().at || 0; } } catch (e) { }
      ag.lastChild.remove();
      if (items.length) ag.append(ul(items), h("p", { class: "small dim", text: "Added " + fmtDate(at) + " on My goals. Start here." }));
      else ag.appendChild(h("p", { class: "small dim", text: k.name.split(" ")[0] + " hasn't added anything yet. Remind them they can add topics under “For my next Summit Session” on My goals, or start by asking what they want to talk about." })); })(); }
  sec.appendChild(h("div", { class: "row" }, [h("button", { class: "btn", text: doneThisWeek(k.id) ? "Start another session" : "Start this week's session", onclick: () => go("live") }), h("span", { class: "small", text: doneThisWeek(k.id) ? "This week's Summit Session is done." : last ? "Last Summit Session was " + Math.round((Date.now() - last.at) / 864e5) + " days ago." : "No Summit Sessions yet." })]));
  if (last) {
    const a = last.analysis;
    const box = card("M-edge", [h("h2", { text: "Before you sit down" }), h("p", { class: "small", text: "From your session on " + fmtDate(last.at) + " (" + ({ talk: "recorded", recap: "spoken recap", notes: "typed notes" }[last.mode] || "notes") + ")" })]);
    if (a) {
      if (a.summary) box.appendChild(h("p", { text: String(a.summary) }));
      const cs = TL.commitmentsOf(a), st = cs.filter(c => c.who === "student"), gd = cs.filter(c => c.who === "guide");
      box.append(h("h3", { text: "Follow up: " + k.name.split(" ")[0] + " said they would" }), st.length ? ul(st.map(c => c.text + (c.stated ? "" : " (implied)"))) : h("p", { class: "dim", text: "No commitment last time. End this one with a goal, a first step and a check-in time." }));
      if (gd.length) box.append(h("h3", { text: "You said you would" }), ul(gd.map(c => c.text + (c.stated ? "" : " (implied)"))));
      if (a.checkIn || last.shareCheckIn) box.append(h("h3", { text: "You said you'd check in" }), h("p", { text: String(last.shareCheckIn || a.checkIn) }));
      if (a.nextTime && a.nextTime.length) box.append(h("h3", { text: "For you to do or ask" }), ul(a.nextTime.map(String)));
      if (a.oneThing) box.appendChild(h("div", { class: "say", text: "Your one thing: " + a.oneThing }));
    }
    if (last.notes) box.append(h("h3", { text: "Your notes" }), h("p", { style: "white-space:pre-wrap", text: last.notes.length > 1200 ? last.notes.slice(0, 1200) + "…" : last.notes }));
    if (!a) box.appendChild(h("div", { class: "row" }, [h("button", { class: "btn ghost", text: "Get AI tips for this week", onclick: () => go("view", { session: last, autoTips: true }) })]));
    box.appendChild(h("button", { class: "chip", style: "align-self:flex-start", text: "Open that session", onclick: () => go("view", { session: last }) }));
    sec.appendChild(box);
  }
  const cb = h("input", { type: "checkbox", id: "kc", checked: k.consent ? "" : null });
  cb.onchange = async () => { k.consent = cb.checked; k.consentAt = cb.checked ? Date.now() : null; try { await saveKid(k, { consent: k.consent, consentAt: k.consentAt }); } catch (e) { cb.checked = !cb.checked; k.consent = cb.checked; } route(); };
  sec.appendChild(card("", [h("h3", { text: "Recording consent" }), h("label", { class: "check", for: "kc" }, [cb, h("span", { text: "A parent or guardian has given written consent for " + k.name + "'s Summit Sessions to be recorded as text and reviewed with AI, and it is on file with the school." })]), h("p", { class: "small", text: k.consent ? "Marked on " + fmtDate(k.consentAt || Date.now()) + ". Unticking stops new recordings." : "Until this is ticked, take notes during the session or speak a recap afterward. Both can still get AI feedback." })]));
  sec.appendChild(h("h2", { text: "Sessions" }));
  if (!mine.length) sec.appendChild(h("p", { class: "dim", text: "None yet." }));
  mine.forEach(s => sec.appendChild(h("button", { class: "kid", onclick: () => go("view", { session: s }) }, [h("b", { style: "font-size:17px", text: fmtDate(s.at) + " · " + (s.mins || 0) + " min · " + ({ talk: "Recorded", recap: "Spoken recap", notes: "Typed notes" }[s.mode] || "") }), h("span", { class: "small", text: s.analysis ? s.analysis.summary : (s.notes ? s.notes.split("\n").filter(Boolean).slice(0, 2).join(" · ").slice(0, 160) : "Saved without AI review") })])));
  if (mine.length || !k.roster) sec.appendChild(h("button", { class: "chip", style: "align-self:flex-start;margin-top:20px", text: k.roster ? "Delete all of " + k.name + "'s sessions" : "Remove " + k.name + " and all their sessions", onclick: async e => { if (e.target.dataset.sure !== "1") { e.target.dataset.sure = "1"; e.target.textContent = "Tap again to delete everything for " + k.name; return; } for (const s of mine) await deleteDoc(doc(sessCol(), s.id)); if (!k.roster) { await deleteDoc(doc(kidsCol(), k.id)); sess.students = sess.students.filter(x => x.id !== k.id); } sess.sessions = sess.sessions.filter(x => x.studentId !== k.id); go(k.roster ? "student" : "list"); } }));
}
// First names for speaker labels: the signed-in guide and the student. Never sent to the AI (see analyze()).
const sessNames = k => ({ g: testView() ? "Test Guide" : String(user.displayName || String(user.email || "").split("@")[0].replace(/^./, c => c.toUpperCase())).split(" ")[0], s: String(k.name || "Student").split(" ")[0] });
// The microphone set-up card: one receiver with two mics on its left and right channels (RØDE Split mode), two separate
// mics, or one mic (no speaker labels). Saved on this device as fg-mics.
function micSetup(k, names, onReady) {
  const saved = local.get("fg-mics", { use: "two", mode: "split" });
  const st = { use: saved.use || "two", mode: saved.mode || "split", dev: saved.dev || "", devG: saved.devG || "", devS: saved.devS || "", guideCh: saved.guideCh || 0, x: saved.x || null, checked: false };
  let eng = null, mics = [], raf = 0, lv = { g: -90, s: -90, gOn: false, sOn: false };
  const box = h("div", { class: "mics" }), body = h("div"), msg = h("p", { class: "small" });
  const meters = h("div", { class: "vmeters" }), mG = h("div", { class: "vm" }), mS = h("div", { class: "vm" });
  const bar = (el, label) => { el.innerHTML = ""; el.append(h("span", { text: label }), h("div", { class: "meter" }, [h("i")]), h("b", { class: "dot" })); };
  bar(mG, names.g + "'s mic"); bar(mS, names.s + "'s mic"); meters.append(mG, mS);
  const paint = () => { raf = 0; [[mG, lv.g, lv.gOn], [mS, lv.s, lv.sOn]].forEach(([el, d, on]) => { el.querySelector("i").style.width = Math.max(0, Math.min(100, (d + 70) * 1.6)) + "%"; el.classList.toggle("on", !!on); }); };
  const levels = l => { lv = l; if (!raf) raf = requestAnimationFrame(paint); };
  const save = () => local.set("fg-mics", { use: st.use, mode: st.mode, dev: st.dev, devG: st.devG, devS: st.devS, guideCh: st.guideCh, x: st.x });
  const cfg = () => st.mode === "two" ? { mode: "two", devG: st.devG, devS: st.devS, x: st.x } : { mode: "split", dev: st.dev, guideCh: st.guideCh, x: st.x };
  const pick = (val, set, label) => { const sel = h("select", { "aria-label": label }, [h("option", { value: "", text: mics.length ? "Choose…" : "Tap “Find my mics” first" })].concat(mics.map(m => h("option", { value: m.id, text: m.label, selected: m.id === val ? "" : false })))); sel.onchange = () => { set(sel.value); st.checked = false; close(); draw(); }; return sel; };
  async function close() { if (eng) { const e = eng; eng = null; await e.close(); } }
  async function openEng() {
    await close();
    const v = new Voices({ names, onLevels: levels });
    const r = await v.open(cfg());
    eng = v;
    if (st.mode === "split" && !r.stereo) msg.textContent = "Chrome is getting only one channel from this receiver, so both voices arrive mixed. Speaker labels need the receiver's two channels. Try another USB port or cable, or use two separate mics.";
    return v;
  }
  function draw() {
    body.innerHTML = "";
    const useChips = h("div", { class: "chips" }, [["two", "Two mics: label who's talking"], ["one", "One mic (no labels)"]].map(([u, t]) => h("button", { class: "chip", "aria-pressed": String(st.use === u), text: t, onclick: () => { st.use = u; save(); close(); draw(); onReady(st.use === "one" ? null : st.checked ? eng : false); } })));
    body.appendChild(useChips);
    if (st.use === "one") { body.appendChild(h("p", { class: "small dim", text: "The transcript won't say who said what, and pauses and voice cues aren't measured. The review guesses from the words." })); return; }
    if (!canTwoMics()) { body.appendChild(h("p", { class: "nope", text: "This browser can't run two-mic recording. Use Chrome on a laptop." })); return; }
    const modeChips = h("div", { class: "chips" }, [["split", "One receiver, two mics"], ["two", "Two separate mics"]].map(([m, t]) => h("button", { class: "chip", "aria-pressed": String(st.mode === m), text: t, onclick: () => { st.mode = m; st.checked = false; save(); close(); draw(); } })));
    body.appendChild(modeChips);
    if (st.mode === "split") body.append(h("p", { class: "small dim", text: "For a RØDE Wireless GO II, PRO or ME receiver plugged in by USB. Put the receiver in Split mode first, so each mic has its own channel (on a Wireless GO II: hold both receiver buttons for 3 seconds until the screen shows two meters)." }), h("label", null, ["Receiver", pick(st.dev, v => st.dev = v, "Receiver")]));
    else body.append(h("label", null, [names.g + "'s mic", pick(st.devG, v => st.devG = v, names.g + "'s mic")]), h("label", null, [names.s + "'s mic", pick(st.devS, v => st.devS = v, names.s + "'s mic")]));
    const find = h("button", { class: "btn ghost", text: mics.length ? "Refresh mic list" : "Find my mics", onclick: async () => { try { mics = await listMics(true); const r = mics.find(m => m.rode); if (st.mode === "split" && !st.dev && r) st.dev = r.id; draw(); } catch (e) { msg.textContent = "The microphone is blocked. Allow it in the address bar, then try again."; } } });
    const ready = st.mode === "split" ? !!st.dev : !!(st.devG && st.devS && st.devG !== st.devS);
    const check = h("button", { class: "btn", text: st.checked ? "Check again" : "Check the mics", disabled: ready ? null : "" , onclick: () => runCheck() });
    body.append(h("div", { class: "row" }, [find, check]), meters, msg);
    if (st.mode === "two" && st.devG && st.devG === st.devS) msg.textContent = "Pick two different mics, or use “One receiver, two mics”.";
  }
  async function runCheck() {
    msg.textContent = "Opening the mics…";
    try { await openEng(); } catch (e) { msg.textContent = /NotAllowed|Permission/i.test(e && e.name || "") ? "The microphone is blocked. Allow it in the address bar, then try again." : "Couldn't open that mic. Is it plugged in and turned on?"; return; }
    const step = async (who, label) => { msg.textContent = label + " Listening for 4 seconds…"; await new Promise(r => setTimeout(r, 400)); return eng.measure(4000); };
    const a = await step("g", names.g + ": with the mic clipped on, say a sentence or two in your normal voice.");
    if (!a.ok) { msg.textContent = "I didn't hear anything clear. Check that both mics are on and clipped about a hand's width below the chin, then try again."; return; }
    if (st.mode === "split") { st.guideCh = a.louder; eng.setGuide(a.louder); } else if (a.louder !== 0) { eng.swap(); [st.devG, st.devS] = [st.devS, st.devG]; }
    if (a.diff < 3) { msg.textContent = st.mode === "split" ? "Both channels sound the same, so the receiver is probably in Merged mode. Switch it to Split mode (Wireless GO II: hold both receiver buttons for 3 seconds until you see two meters), then check again." : "Both mics heard you about equally. Move them farther apart, or clip each one closer to its speaker."; return; }
    const b = await step("s", names.s + ": now you say a sentence or two (your name and your favorite animal is fine).");
    if (!b.ok) { msg.textContent = "I didn't hear " + names.s + " clearly. Check their mic is on, then check again."; return; }
    const gRaw = st.mode === "split" ? st.guideCh : 0;
    if (b.louder === gRaw) { msg.textContent = names.s + " came through loudest on " + names.g + "'s mic. Is the right mic on each person? Fix it, then check again."; return; }
    st.x = { g: Math.round(a.diff), s: Math.round(b.diff) }; eng.x = { ...st.x };
    st.checked = true; save(); draw();
    msg.textContent = "Ready. Each bar should light up only when that person talks. If they're swapped, tap Swap.";
    body.appendChild(h("div", { class: "row" }, [h("button", { class: "chip", text: "Swap", onclick: () => { eng.swap(); if (st.mode === "split") st.guideCh = 1 - st.guideCh; else [st.devG, st.devS] = [st.devS, st.devG]; save(); } })]));
    onReady(eng);
  }
  box.append(h("h3", { text: "Microphones" }), body); draw();
  // If the mics were checked on this device before, open them straight away (no check needed) when recording starts.
  const quick = async () => { if (st.use === "one") return null; if (eng) return eng; if (!(st.mode === "split" ? st.dev : st.devG && st.devS) || !st.x) return false; try { return await openEng(); } catch (e) { return false; } };
  return { el: box, close, quick, get engine() { return eng; }, get use() { return st.use; } };
}
function sessLive(sec) {
  const k = sess.student, SR = window.SpeechRecognition || window.webkitSpeechRecognition, names = sessNames(k);
  let mode = k.consent && SR ? "talk" : "notes", rec = null, lines = [], secs = 0, timer = null, recording = false, lastNudge = "", eng = null, marks = [], interims = { g: "", s: "", "": "" };
  const nudges = D.NUDGES.map(n => [new RegExp(n[0], "i"), n[1], n[2]]);
  const leave = () => { live.on = false; mics.close(); };
  sec.appendChild(h("button", { class: "chip", text: "← Back to " + k.name, onclick: () => { if (recording) return; leave(); go("student"); } }));
  head(sec, "Session with " + esc(k.name));
  const modeChips = h("div", { class: "chips" }), gateBox = h("div"), okBox = h("input", { type: "checkbox", id: "okb" }), btn = h("button", { class: "recbtn", text: "Record" }), time = h("div", { class: "clock", text: "00:00" }), liveBox = h("div", { class: "live", "aria-live": "off" }), notes = h("textarea", { id: "snotes", placeholder: "Anything you want to remember that the transcript won't catch." }), form = notesForm(), notesWrap = h("label", { for: "snotes" }, ["Your notes", notes]), status = h("p", { class: "small" }), tipOut = h("div"), nudgeOut = h("div");
  const mics = micSetup(k, names, e => { eng = e || null; drawMode(); });
  addEventListener("hashchange", () => { if (!recording) mics.close(); }, { once: true });
  const markRow = h("div", { class: "chips marks" }, [h("span", { class: "small", text: "Mark this moment:" })].concat(D.MARKS.map(([tag, label]) => h("button", { class: "chip", text: label, onclick: e => { const t = eng && eng.t0 != null ? eng.now() : secs; const x = names.s + " " + tag; if (eng) eng.mark(x); else marks.push({ t, tag: x }); e.target.classList.add("flash"); setTimeout(() => e.target.classList.remove("flash"), 900); status.textContent = "Marked “" + label + "” at " + clock(Math.floor(t)) + "."; } }))));
  const drawMode = () => { modeChips.innerHTML = ""; [["talk", "Record the conversation"], ["recap", "Speak a recap afterward"], ["notes", "Take notes (no recording)"]].forEach(([m, t]) => modeChips.appendChild(h("button", { class: "chip", "aria-pressed": String(mode === m), text: t, onclick: () => { if (recording) return; mode = m; drawMode(); } })));
    gateBox.innerHTML = ""; let can = true;
    if (mode === "talk") { if (!SR) { can = false; gateBox.appendChild(h("p", { class: "nope", text: "This browser can't transcribe speech. Open the site in Chrome, or use typed notes." })); } else if (!k.consent) { can = false; gateBox.appendChild(h("p", { class: "nope", text: "Recording is locked for " + k.name + " until parent consent is marked on their page. You can speak a recap afterward or type notes." })); } else { gateBox.append(h("div", { class: "say", text: "Say something like: “I'd like to record this as text so I can get better at coaching you. It's for me to learn from. It's fine to say no.”" }), h("label", { class: "check", for: "okb", style: "margin-top:10px" }, [okBox, h("span", { text: k.name + " knows I'm recording and said it's okay." })])); can = okBox.checked; } }
    if (mode === "recap") { if (!SR) { can = false; gateBox.appendChild(h("p", { class: "nope", text: "This browser can't transcribe speech. Open the site in Chrome, or type your recap below." })); } else gateBox.appendChild(h("p", { class: "dim", text: "After the session, on your own, talk through what happened for a minute or two: what you discussed, what they committed to, where you got stuck." })); }
    if (mode === "notes") { can = false; gateBox.appendChild(h("p", { class: "dim", text: "Nothing is recorded. Type as you go or right after, then finish. AI feedback works on notes too." })); }
    mics.el.style.display = mode === "talk" && SR && k.consent && !(recording || lines.length || (eng && eng.lines.length)) ? "" : "none";
    markRow.style.display = mode === "talk" ? "" : "none";
    btn.disabled = !can && !recording; btn.style.display = mode === "notes" ? "none" : ""; time.style.display = liveBox.style.display = mode === "notes" ? "none" : ""; notesWrap.style.display = mode === "notes" ? "none" : ""; form.el.style.display = mode === "notes" ? "" : "none"; };
  okBox.onchange = drawMode;
  const N = w => w === "g" ? names.g : w === "s" ? names.s : "";
  const allLines = () => eng ? eng.lines.map(l => ({ who: l.who, x: l.x, mixed: l.mixed })) : lines.map(l => ({ who: "", x: l.x }));
  const drawLive = () => {
    liveBox.innerHTML = "";
    allLines().slice(-8).forEach(l => liveBox.appendChild(h("div", { class: "ln" }, [l.who ? h("b", { class: l.who, text: N(l.who) + (l.mixed ? "?" : "") + ": " }) : null, document.createTextNode(l.x)])));
    Object.entries(interims).forEach(([w, x]) => { if (x) liveBox.appendChild(h("div", { class: "ln" }, [w ? h("b", { class: w, text: N(w) + ": " }) : null, h("em", { text: x })])); });
    liveBox.scrollTop = liveBox.scrollHeight;
  };
  const showNudge = (label, tip) => { nudgeOut.innerHTML = ""; nudgeOut.appendChild(h("div", { class: "nudge" }, [h("b", { text: label + " " }), tip])); };
  const phraseNudge = (x, who) => { if (mode !== "talk" || who === "s") return; for (const n of nudges) if (n[0].test(x) && lastNudge !== n[1]) { lastNudge = n[1]; showNudge("Heard " + n[1] + ".", n[2]); break; } };
  const addLine = x => { if (!x) return; lines.push({ t: secs, x }); phraseNudge(x, ""); };
  // One mic: Chrome's recognizer on the default microphone, as before.
  const startOne = () => { rec = new SR(); rec.continuous = true; rec.interimResults = true; rec.lang = "en-US";
    rec.onresult = e => { let interim = ""; for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) addLine(r[0].transcript.trim()); else interim += r[0].transcript; } interims[""] = interim; drawLive(); };
    rec.onerror = e => { if (e.error === "not-allowed" || e.error === "service-not-allowed") { status.textContent = "The microphone is blocked. Allow it in the address bar, then press Record again."; stop(); } else if (e.error === "network") status.textContent = "Transcription lost its connection. It will keep trying."; };
    rec.onend = () => { if (recording) setTimeout(() => { if (recording) try { rec.start(); } catch (err) { } }, 250); };
    try { rec.start(); } catch (err) { status.textContent = "Couldn't start the microphone."; return false; }
    return true; };
  const begin = () => { recording = true; live.on = true; btn.classList.add("on"); btn.textContent = "Pause"; timer = setInterval(() => { secs = eng ? Math.floor(eng.now()) : secs + 1; time.textContent = clock(secs); }, 1000); drawMode(); };
  const start = async () => {
    if (mode === "talk" && mics.use !== "one") {
      if (!eng) { status.textContent = "Opening the mics…"; eng = await mics.quick(); }
      if (eng) {
        Object.assign(eng, { onLine: l => { interims[l.who] = ""; phraseNudge(l.x, l.who); drawLive(); }, onInterim: (w, x) => { interims[w] = x; drawLive(); }, onNudge: (kind, text) => showNudge({ wait: "Wait time.", stack: "One question at a time.", talk: "Talk share.", upset: "Slow down." }[kind] || "", text),
          onStatus: s => { status.textContent = { blocked: "The microphone or speech service is blocked. Allow it in the address bar, then press Record again.", network: "Transcription lost its connection. It will keep trying.", fallback: "Switched to one shared transcriber; lines are labeled by who was talking at the time.", nostart: "Couldn't start the transcriber." }[s] || ""; } });
        eng.start(); begin();
        status.textContent = (eng.mode === "dual" ? "Listening on both mics. Each line is labeled by whose mic it came from. " : "Listening. Lines are labeled by whose mic was active. ") + "Audio is turned into text by Chrome's speech service and is not saved; pauses and voice cues are measured on this computer.";
        return;
      }
      status.textContent = "The mics aren't set up on this computer yet. Check the mics above, or choose One mic.";
      return;
    }
    if (!startOne()) return;
    begin(); status.textContent = "Listening. Audio is turned into text by Chrome's speech service and is not saved.";
  };
  const stop = () => { recording = false; clearInterval(timer); btn.classList.remove("on"); btn.textContent = (lines.length || (eng && eng.lines.length)) ? "Resume" : "Record"; if (eng) eng.pause(); else try { rec && rec.stop(); } catch (err) { } interims = { g: "", s: "", "": "" }; drawMode(); };
  btn.onclick = () => recording ? (stop(), status.textContent = "Paused.") : start();
  sec.append(card("", [modeChips, gateBox, mics.el, h("div", { class: "rec" }, [btn, time]), liveBox, markRow, status, notesWrap, form.el]));
  // tip dock
  const stuck = h("div", { class: "chips" }), stuckOut = h("div");
  D.STUCK.forEach(s => stuck.appendChild(h("button", { class: "chip", text: s[0], onclick: () => { stuckOut.innerHTML = ""; stuckOut.appendChild(ul(s[1])); } })));
  const recentText = () => eng ? TL.pseudonymize(eng.lines.slice(-14).map(l => "[" + TL.clockOf(l.t) + "] " + (l.who ? N(l.who) + ": " : "") + l.x).join("\n"), names) : lines.map(l => l.x).join("\n");
  const tipBtn = h("button", { class: "btn ghost", text: "Suggest my next line", onclick: async () => { const recent = recentText().slice(-1800); if (recent.length < 80) { tipOut.textContent = "Keep going a little longer first."; return; } tipBtn.disabled = true; tipOut.textContent = "Thinking…"; try { tipOut.textContent = ""; tipOut.appendChild(h("div", { class: "say", style: "white-space:pre-wrap", text: TL.depseudo(await ai([{ role: "user", content: "Student age band: " + (k.band || "") + "\n\nTranscript so far:\n" + recent }], { system: D.TIP_PROMPT, tier: "quick", max: 120 }), names) })); } catch (e) { tipOut.textContent = aiErr(e); } tipBtn.disabled = false; } });
  sec.appendChild(h("div", { class: "tipdock" }, [h("b", { text: "Stuck? Tap one." }), stuck, stuckOut, nudgeOut, h("div", { class: "row" }, [tipBtn]), tipOut]));
  sec.appendChild(h("div", { class: "row" }, [h("button", { class: "btn", text: "Finish session", onclick: () => {
    if (recording) stop(); live.on = false;
    const nt = mode === "notes" ? form.text() : notes.value.trim();
    let text = "", voice = null, mins = Math.max(1, Math.round(secs / 60));
    if (eng && (eng.lines.length || eng.segs.length)) { const r = eng.result(); text = r.text; mins = Math.max(1, Math.round(r.metrics.total / 60)); voice = { mode: r.mode, names, metrics: r.metrics, cues: r.cues, marks: r.marks }; }
    else { text = lines.map(l => "[" + clock(l.t) + "] " + l.x).concat(marks.map(m => "[" + clock(Math.floor(m.t)) + "] (marked by " + names.g + ": " + m.tag + ")")).sort().join("\n"); if (marks.length) voice = { mode: "one", names, marks: marks.map(m => ({ t: Math.round(m.t), tag: m.tag })) }; }
    if (!text && !nt) { status.textContent = "Nothing to save yet. Fill in any field, even just one."; return; }
    mics.close();
    go("review", { session: { studentId: k.id, studentName: k.name, at: Date.now(), mins, mode, transcript: text, notes: nt, ...(voice ? { voice } : {}) } }); } }),
    h("button", { class: "btn ghost", text: "Discard", onclick: () => { if (recording) stop(); leave(); go("student"); } })]));
  drawMode();
}
function sessReview(sec) {
  const s = sess.session, k = sess.student;
  head(sec, "Wrap up with " + esc(k.name), (s.mode === "notes" && !s.transcript ? "Your notes, put together. Fix anything, then save." : "Fix anything the transcript got wrong, then save.") + " Nothing has been stored yet.");
  const tr = h("textarea", { id: "rtr", style: "min-height:220px" }), nt = h("textarea", { id: "rnt" }), status = h("p", { class: "small" }); tr.value = s.transcript; nt.value = s.notes;
  const save = async withAI => { s.transcript = tr.value.trim().slice(0, 60000); s.notes = nt.value.trim().slice(0, 8000); status.textContent = withAI ? "Reviewing the session…" : "Saving…"; btnA.disabled = btnB.disabled = true;
    if (withAI) { try { s.analysis = await analyze(s, k); s.scoresShared = Date.now(); } catch (e) { status.textContent = (e.message === "format" ? "The review came back unreadable." : aiErr(e)) + " You can save without it and review later."; btnA.disabled = btnB.disabled = false; return; } }
    try { const ref = await addDoc(sessCol(), s); sess.sessions.unshift({ id: ref.id, ...s }); if (s.analysis) shareScores(ref.id, s, k); go("view", { session: sess.sessions[0] }); } catch (e) { status.textContent = "Couldn't save. Check your connection and try again."; btnA.disabled = btnB.disabled = false; } };
  const btnA = h("button", { class: "btn", text: "Save and get feedback", onclick: () => save(true) }), btnB = h("button", { class: "btn ghost", text: "Save without AI", onclick: () => save(false) });
  const typed = s.mode === "notes" && !s.transcript; nt.style.minHeight = typed ? "260px" : "";
  sec.append(card("", [typed ? "" : h("label", { for: "rtr" }, ["Transcript (" + (s.mins || 0) + " min)", tr]), h("label", { for: "rnt" }, ["Your notes", nt]), h("p", { class: "small", text: typed ? "Check your notes, then save. The feedback is only as good as what's written here." : s.voice && (s.voice.mode === "dual" || s.voice.mode === "mixed") ? "Speaker labels come from the two mics. Fix any words or labels that are wrong; lines in parentheses are pauses, cut-ins, voice cues and your marks, and you can delete any that are wrong. Names stay on this computer: the AI sees GUIDE and STUDENT." : "The transcript has no speaker labels and will contain mistakes. The feedback is only as good as this text." }), h("div", { class: "row" }, [btnA, btnB, h("button", { class: "btn ghost", text: "Discard", onclick: () => go("student") })]), status]));
}
// Overall rating, like Alpha's: the AI's single read on the session. Shown to the guide and to leadership.
const RATING = { exceeds: "Exceeds expectations", meets: "Meets expectations", below: "Below expectations" };
// Leadership sees each reviewed session's rating and scores, to support guides in feedback sessions: coachScores/{session id}
// = { by, byName, band, mode, mins, at, rating, standards, support, autonomy, studentLed, depth, accountability, talk,
// questions, statements, checkIn: bool, confidence, test? }. No student name, notes, transcript or quotes. Guides read their
// own; admins read all (firestore.rules). Only sessions reviewed from Nov 26, 2026 are shared; earlier ones stay private.
function shareScores(id, s, k) {
  // Talk share and question counts only mean something from a recording, not from notes or a recap.
  const a = s.analysis || {}, n = x => (typeof x === "number" && isFinite(x) ? Math.round(x) : null), rec = s.mode === "talk", vm = s.voice && s.voice.metrics;
  const byName = testView() ? "Test Guide" : String(user.displayName || String(user.email || "").split("@")[0]).split(" ")[0];
  return setDoc(doc(db, "coachScores", id), { by: String(user.email || "").toLowerCase(), byName, band: k.bandKey || "", mode: s.mode || "", mins: n(s.mins) || 0, at: s.at || Date.now(),
    rating: RATING[a.rating] ? a.rating : "", standards: clamp4(a.standards), support: clamp4(a.support), autonomy: clamp4(a.autonomy),
    studentLed: a.studentLed == null ? null : clamp4(a.studentLed), depth: a.depth == null ? null : clamp4(a.depth), accountability: a.accountability == null ? null : clamp4(a.accountability),
    talk: rec ? n(vm && typeof vm.guidePct === "number" ? vm.guidePct : a.talk) : null, questions: rec ? n(a.questions) : null, statements: rec ? n(a.statements) : null, checkIn: !!a.checkIn, confidence: String(a.confidence || ""), ...(testView() ? { test: true } : {}) })
    .catch(e => console.warn("coach scores:", e));
}
// Takeaways for the student (and, if the guide leaves it on, their parents): what you talked about and what they said
// they'd do, edited by the guide before it goes. Firestore coachShare/{session id} = { sid, name, band, family: [student
// and parent emails who may read it], talked: [], actions: [], by, byName, at, sessionAt, test? }. The student sees it on
// My goals (/goals/#oneonone), parents on their child's profile; both get a notification. The notebook stays private.
function shareCard(s, k, a) {
  const first = String(k.name || "the student").split(" ")[0];
  const talked = h("textarea", { rows: 4 }), acts = h("textarea", { rows: 4 }), fam = h("input", { type: "checkbox" }), chk = h("input", { type: "text", maxlength: 80, placeholder: "For example: Monday at 11, after core skills" });
  chk.value = s.shareCheckIn != null ? s.shareCheckIn : (a.checkIn || "");
  talked.value = (s.shareTalked || a.discussed || []).map(String).join("\n");
  acts.value = (s.shareActions || TL.commitmentsOf(a).filter(c => c.who === "student").map(c => c.text)).map(String).join("\n");
  fam.checked = s.shareParents !== false;
  const st = h("p", { class: "small" }), btn = h("button", { class: "btn", text: s.shared ? "Send the changes to " + first : "Send to " + first });
  const lines = t => t.value.split("\n").map(x => x.replace(/^[-•*\s]+/, "").trim()).filter(Boolean).slice(0, 12).map(x => x.slice(0, 300));
  btn.onclick = async () => {
    btn.disabled = true; st.textContent = "Sending…";
    try {
      const rec = await getDoc(doc(db, "lsStudents", k.sid)), r = rec.exists() ? rec.data() : {};
      const email = String(r.email || "").toLowerCase(), parents = (r.parents || []).map(e => String(e).toLowerCase());
      const family = [email].concat(fam.checked ? parents : []).filter(Boolean).slice(0, 8);
      if (!family.length) { st.textContent = first + " doesn't sign in and has no parents linked yet, so there's no one to send this to."; btn.disabled = false; return; }
      const byName = testView() ? "Test Guide" : String(user.displayName || user.email.split("@")[0]).split(" ")[0];
      const T = lines(talked), A = lines(acts), C = chk.value.trim().slice(0, 80);
      const share = { sid: k.sid, name: String(r.name || k.name || "").slice(0, 60), band: r.band || "", family, talked: T, actions: A, checkIn: C, by: String(user.email || "").toLowerCase(), byName, at: Date.now(), sessionAt: s.at || Date.now(), ...(testView() ? { test: true } : {}) };
      // Until the database rules with checkIn are published, send without it rather than not at all.
      try { await setDoc(doc(db, "coachShare", s.id), share); } catch (e) { if (!/permission/i.test(e.message || e.code || "")) throw e; delete share.checkIn; await setDoc(doc(db, "coachShare", s.id), share); }
      const again = !!s.shared;
      Object.assign(s, { shared: Date.now(), shareTalked: T, shareActions: A, shareCheckIn: C, shareParents: fam.checked });
      await updateDoc(doc(sessCol(), s.id), { shared: s.shared, shareTalked: T, shareActions: A, shareCheckIn: C, shareParents: fam.checked });
      if (!again && window.wlNotify) {
        if (email) window.wlNotify([email], { kind: "coach", text: `Your takeaways from your Summit Session with ${byName} are ready`, link: "/goals/#oneonone" });
        if (fam.checked && parents.length) window.wlNotify(parents, { kind: "coach", text: `${first}'s takeaways from their Summit Session with ${byName} are ready`, link: "/parents/lifeskills/#c=" + k.sid });
      }
      st.textContent = again ? "Updated." : "Sent. " + first + (fam.checked && parents.length ? " and their parents" : "") + " will see it.";
      btn.textContent = "Send the changes to " + first; btn.disabled = false;
    } catch (e) { st.textContent = e && /permission/i.test(e.message || e.code || "") ? "Couldn't send: the database rules need publishing first. Tell Alex." : "Couldn't send. Try again."; btn.disabled = false; }
  };
  return card("P-edge", [h("h2", { text: "Share takeaways with " + first }),
    h("p", { class: "small", text: s.shared ? "Sent " + fmtDate(s.shared) + ". Change anything and send again to update it." : "Edit these in " + first + "'s words before you send. Leave out anything they told you in confidence. Your notes, transcript and coaching feedback are never shared." }),
    h("label", null, ["What you talked about (one per line)", talked]), h("label", null, ["What " + first + " said they'd do (one per line)", acts]), h("label", null, ["When you'll check in", chk]),
    h("label", { class: "chk" }, [fam, " Their parents see it too"]), h("div", { class: "row" }, [btn]), st]);
}
// Review blocks shared by the session view. A missing field (older reviews) just leaves its block out.
const STATUS = { used: ["Used", "ok"], missed: ["Missed chance", "miss"], na: ["Not needed this time", "na"] };
function commitBlock(s, a, first) {
  const cs = TL.commitmentsOf(a), st = cs.filter(c => c.who === "student"), gd = cs.filter(c => c.who === "guide");
  const item = c => h("li", null, [document.createTextNode(c.text + " "), h("span", { class: "tag " + (c.stated ? "said" : "implied"), text: c.stated ? "said" : "implied" })]);
  const box = card("P-edge commit", [h("h2", { text: "Commitments" })]);
  box.append(h("h3", { text: first + " will" }), st.length ? h("ul", null, st.map(item)) : h("p", { class: "dim", text: "Nothing " + first + " said or clearly implied they'd do. Next time, close with: “What's one thing you'll do before we meet again?” Let them choose it." }));
  if (gd.length) box.append(h("h3", { text: "You took on" }), h("ul", null, gd.map(item)), h("p", { class: "small dim", text: "When you take a problem on yourself, " + first + " is now waiting on you. Next time, ask what part they could take on." }));
  box.append(h("h3", { text: "Check-in" }), h("p", { class: a.checkIn ? "" : "dim", text: a.checkIn ? String(a.checkIn) : "No check-in time was set. Close by asking " + first + " to name a day and time for you to check in, and write it down together." }));
  box.appendChild(h("p", { class: "small dim", text: "“Said” means it was said out loud. “Implied” is the review's read of what the conversation committed to; confirm it with " + first + "." }));
  return box;
}
function emotionBlock(s, a, first) {
  const em = Array.isArray(a.emotions) ? a.emotions : [], v = s.voice || {}, cues = v.cues || [], marks = v.marks || [];
  if (!em.length && !cues.length && !marks.length) return null;
  const box = card("E-edge", [h("h2", { text: "Emotional moments" })]);
  const src = { words: "from the words", voice: "from the voice", marked: "you marked it", several: "words and voice" };
  em.forEach(e => box.appendChild(h("div", { class: "card emo" }, [h("p", null, [h("b", { text: (e.at ? e.at + " · " : "") + String(e.what || "") }), e.cue ? h("span", { class: "tag", text: src[e.cue] || String(e.cue) }) : null]), e.response ? h("p", { class: "dim", text: "How you responded: " + e.response }) : null, e.tryThis ? h("div", { class: "say", text: String(e.tryThis) }) : null])));
  if (!em.length) box.appendChild(h("p", { class: "dim", text: "The review didn't comment on these, so look at the transcript around them." }));
  const sig = cues.map(c => TL.clockOf(c.a) + "–" + TL.clockOf(c.b) + ": " + first + "'s voice changed (" + c.cues.join(", ") + ")").concat(marks.map(m => TL.clockOf(m.t) + ": you marked “" + m.tag.replace(new RegExp("^" + first + "\\s+"), "") + "”"));
  if (sig.length) box.append(h("h3", { text: "Signals the recording picked up" }), ul(sig), h("p", { class: "small dim", text: "Voice signals compare " + first + "'s pitch, steadiness and loudness with their own voice earlier in this session, measured on your computer. They often go with being upset or crying, but they aren't proof. What you saw in the room counts most: use “Mark this moment” next time." }));
  box.appendChild(h("p", { class: "small" }, [document.createTextNode("When a student is upset: slow down, name it (“This matters to you, I can see that”), give time, then ask what it means to them before any fixing. "), h("a", { href: EMBED_SID ? "/fieldguide/#moments" : "#moments", target: EMBED_SID ? "_top" : null, text: "Trail moments" })]));
  return box;
}
function pacingBlock(s, a, first) {
  const m = s.voice && s.voice.metrics, p = a.pacing || {};
  if (!m && !p.read) return null;
  const box = h("div", { class: "pace" }, [h("h3", { text: "Pacing and wait time" })]);
  if (m) {
    const rows = [];
    if (m.guidePct != null) rows.push(["Your share of the talking", m.guidePct + "%", m.guidePct > 50 ? "Aim for under half: it's their meeting." : "Under half. Good."]);
    if (m.questions) rows.push(["After you asked a question", m.answered + " answered" + (m.medianWait != null ? " (median wait " + m.medianWait + " s)" : ""), m.keptGoing ? "You kept talking before " + first + " answered " + m.keptGoing + (m.keptGoing === 1 ? " time" : " times") + (m.medianFill != null ? ", after about " + m.medianFill + " s" : "") + "." : "You let every question land."]);
    if (m.stacked) rows.push(["Questions stacked in one turn", String(m.stacked), "Ask one, then stop."]);
    rows.push(["You started while " + first + " was talking", String(m.cutIns), m.cutIns ? "Let them finish, then count to three." : "None. Good."]);
    if (m.waitAfterStudent != null) rows.push(["Pause after " + first + " stopped, before you spoke", m.waitAfterStudent + " s (median)", m.waitAfterStudent < D.WAIT_GOAL ? "Try 3 seconds: they often add the most important part." : "Good: that's room to add more."]);
    if (m.longestStudent) rows.push([first + "'s longest stretch of talking", m.longestStudent + " s", ""]);
    box.append(h("p", { class: "small dim", text: "Measured by the two mics (question counts are rough: they come from the words)." }), h("table", { class: "pacet" }, rows.map(r => h("tr", null, [h("td", { text: r[0] }), h("td", null, [h("b", { text: r[1] })]), h("td", { class: "dim", text: r[2] })]))));
  }
  if (p.read) box.appendChild(h("p", { text: String(p.read) }));
  if (p.tryThis) box.appendChild(h("div", { class: "say", text: String(p.tryThis) }));
  const ev = D.PACE_EVIDENCE; box.appendChild(h("p", { class: "small dim" }, [h("b", { text: ev.method + ": " }), document.createTextNode(ev.why + " "), h("a", { href: ev.src[1], target: "_blank", rel: "noopener", text: ev.src[0] })]));
  return box;
}
function skillsBlock(a) {
  const list = Array.isArray(a.skills) ? a.skills : [];
  if (!list.length) return null;
  const by = {}; list.forEach(x => { if (x && x.id) by[x.id] = x; });
  const order = { missed: 0, used: 1, na: 2 }, rows = D.HIGH_SUPPORT.map(t => ({ t, r: by[t.id] || { status: "na" } })).sort((p, q) => (order[p.r.status] ?? 2) - (order[q.r.status] ?? 2));
  const box = h("div", { class: "skills" }, [h("h3", { text: "Mentor Mindset skills" }), h("p", { class: "small dim", text: "All nine, every session. Missed chances first. Each names the method and the research behind it." })]);
  rows.forEach(({ t, r }) => {
    const ev = D.SKILL_EVIDENCE[t.id] || {}, [label, cls] = STATUS[r.status] || STATUS.na;
    const body = [r.note ? h("p", { text: String(r.note) }) : null, r.status === "missed" && r.tryThis ? h("div", { class: "say", text: String(r.tryThis) }) : null,
      ev.why ? h("p", { class: "small dim" }, [h("b", { text: ev.method + ": " }), document.createTextNode(ev.why + " "), h("a", { href: ev.src[1], target: "_blank", rel: "noopener", text: ev.src[0] })]) : null].filter(Boolean);
    box.appendChild(h("details", { class: "sk " + cls, open: r.status === "missed" ? "" : null }, [h("summary", null, [h("span", { class: "st " + cls, text: label }), h("b", { text: t.name }), h("small", { text: ev.method || "" })])].concat(body)));
  });
  return box;
}
function sessView(sec) {
  const s = sess.session, k = sess.students.find(x => x.id === s.studentId) || sess.student, a = s.analysis, first = String(s.studentName || "the student").split(" ")[0];
  sec.appendChild(h("button", { class: "chip", text: "← Back to " + (k ? k.name : "students"), onclick: () => k ? go("student", { student: k }) : go("list") }));
  head(sec, esc(s.studentName) + " · " + fmtDate(s.at));
  if (a) {
    if (a.safety) sec.appendChild(card("E-edge", [h("h3", { text: "Please read first" }), h("p", { text: String(a.safety) })]));
    sec.appendChild(card("", [h("h2", { text: "What happened" }), h("p", { text: String(a.summary || "") }), a.discussed && a.discussed.length ? h("div", null, [h("h3", { text: "Discussed" }), ul(a.discussed.map(String))]) : null, a.lifeSkill ? h("div", null, [h("h3", { text: "The life skill it builds" }), h("p", { text: String(a.lifeSkill) })]) : null]));
    sec.appendChild(commitBlock(s, a, first));
    const emo = emotionBlock(s, a, first); if (emo) sec.appendChild(emo);
    sec.appendChild(card("M-edge", [h("h2", { text: "For next time" }), ul((a.nextTime || []).map(String))]));
    if (k && k.sid) sec.appendChild(shareCard(s, k, a));
    const sc = [clamp4(a.standards), clamp4(a.support), clamp4(a.autonomy)], rt = RATING[a.rating], measured = s.voice && s.voice.metrics && typeof s.voice.metrics.guidePct === "number";
    const fb2 = card("", [h("h2", { text: "Your coaching" }), rt ? h("p", { class: "rating " + a.rating, text: rt }) : null, meter("Standards", sc[0]), meter("Support", sc[1]), meter("Autonomy", sc[2]),
      a.studentLed != null ? meter("Student-led", clamp4(a.studentLed)) : null, a.depth != null ? meter("Depth", clamp4(a.depth)) : null, a.accountability != null ? meter("Accountability", clamp4(a.accountability)) : null]);
    if (!measured && typeof a.talk === "number" && s.mode === "talk") fb2.appendChild(h("p", { class: "small", text: "Rough guess at your share of the talking: " + Math.round(a.talk) + "%" + (a.talk > 50 ? ". Aim for under half: it's their meeting." : ".") + (typeof a.questions === "number" ? " You asked about " + a.questions + " questions" + (typeof a.statements === "number" ? " and made about " + a.statements + " statements." : ".") : "") }));
    const pace = pacingBlock(s, a, first); if (pace) fb2.appendChild(pace);
    if (a.strength) fb2.append(h("h3", { text: "What worked" }), h("p", { text: String(a.strength) }));
    (a.moments || []).forEach(m => fb2.appendChild(h("div", { class: "card", style: "background:var(--shelf2)" }, [h("p", { style: "font-weight:600", text: "“" + String(m.quote || "").replace(/^["“]|["”]$/g, "") + "”" }), h("p", { class: "dim", text: String(m.read || "") }), m.tryThis ? h("div", { class: "say", text: String(m.tryThis) }) : null])));
    const sk = skillsBlock(a); if (sk) fb2.appendChild(sk);
    if (a.oneThing) fb2.append(h("h3", { text: "One thing for next session" }), h("div", { class: "say", text: String(a.oneThing) }));
    fb2.appendChild(h("p", { class: "small", text: "Claude's read of an imperfect transcript (confidence: " + (a.confidence || "unknown") + "). You were in the room. Trust your own judgment over this where they disagree." }));
    fb2.appendChild(h("p", { class: "small dim", text: s.scoresShared ? "Leadership sees this session's rating and scores (not your notes, the transcript or the student's name), to support you in feedback sessions." : "Sessions reviewed before Nov 26, 2026 stay private: leadership sees ratings and scores only from sessions reviewed after that." }));
    sec.appendChild(fb2);
    if (!Array.isArray(a.skills) && k) sec.appendChild(h("div", { class: "row" }, [h("button", { class: "chip", text: "Review again with the new checks (commitments, emotions, pacing, all nine skills)", onclick: async e => { e.target.disabled = true; e.target.textContent = "Reviewing…"; try { const an = await analyze(s, k); await updateDoc(doc(sessCol(), s.id), { analysis: an }); s.analysis = an; route(); } catch (err) { e.target.textContent = (err && err.message === "format" ? "The review came back unreadable." : aiErr(err)) + " Tap to try again."; e.target.disabled = false; } } })]));
  } else {
    const st = h("p", { class: "small" }), btn = h("button", { class: "btn", text: "Get feedback and tips" });
    const run = async () => { if (!k) return; btn.disabled = true; st.textContent = "Reviewing the session…"; try { const an = await analyze(s, k); s.scoresShared = Date.now(); await updateDoc(doc(sessCol(), s.id), { analysis: an, scoresShared: s.scoresShared }); s.analysis = an; shareScores(s.id, s, k); const i = sess.sessions.findIndex(x => x.id === s.id); if (i >= 0) sess.sessions[i] = s; sess.autoTips = false; route(); } catch (e) { st.textContent = (e && e.message === "format" ? "The review came back unreadable." : aiErr(e)) + " Try again in a moment."; btn.disabled = false; } };
    btn.onclick = run;
    sec.appendChild(card("", [h("h2", { text: "No feedback yet" }), h("p", { class: "dim", text: "Get a summary of these notes, what " + first + " committed to, how your coaching scored, and tips for the next session." }), h("div", { class: "row" }, [btn]), st]));
    if (sess.autoTips) { sess.autoTips = false; run(); }
  }
  sec.appendChild(h("details", { class: "card" }, [h("summary", { text: "Transcript and notes" }), h("div", { class: "tx" }, String(s.transcript || "(no transcript)").split("\n").map(line => { const m = line.match(/^(\[[^\]]*\])\s*(?:([^:(]{1,40}?)(\s*\(mixed[^)]*\))?:\s)?(.*)$/); if (!m) return h("p", { text: line }); const nm = s.voice && s.voice.names || {}, who = m[2] === nm.g ? "g" : m[2] === nm.s ? "s" : ""; return h("p", { class: /^\(/.test(m[4]) && !m[2] ? "note" : "" }, [h("span", { class: "ts", text: m[1] + " " }), m[2] ? h("b", { class: who, text: m[2] + (m[3] || "") + ": " }) : null, document.createTextNode(m[4])]); })), s.notes ? h("p", { style: "white-space:pre-wrap", text: "Notes: " + s.notes }) : null]));
  sec.appendChild(h("button", { class: "chip", style: "align-self:flex-start", text: "Delete this session", onclick: async e => { if (e.target.dataset.sure !== "1") { e.target.dataset.sure = "1"; e.target.textContent = "Tap again to delete"; return; } await deleteDoc(doc(sessCol(), s.id)); sess.sessions = sess.sessions.filter(x => x.id !== s.id); k ? go("student", { student: k }) : go("list"); } }));
}
// Admin: every guide's Summit Session ratings and scores (coachScores), last 30 days, for feedback sessions. No student names.
async function coachScoresCard() {
  const box = card("M-edge", [h("h2", { text: "Summit Session scores" }), h("p", { class: "small", text: "The AI's rating and scores for each reviewed Summit Session in the last 30 days, by guide. Use them to start a conversation, not to settle one: the guide was in the room, and typed notes give the AI much less to go on than a recording." })]);
  let rows = [];
  try { const since = Date.now() - 30 * 864e5; const snap = await getDocs(query(collection(db, "coachScores"), where("at", ">=", since), orderBy("at", "desc"), limit(1000))); snap.forEach(d => rows.push(d.data())); }
  catch (e) { box.appendChild(h("p", { class: "nope", text: /permission/i.test(e.message || e.code || "") ? "Scores need the updated database rules published first." : "Couldn't load scores." })); return box; }
  rows = rows.filter(r => !!r.test === !!testView());
  if (!rows.length) { box.appendChild(h("p", { class: "dim", text: "No reviewed Summit Sessions in the last 30 days yet. Scores appear once guides save a session with AI feedback." })); return box; }
  const by = {}; rows.forEach(r => (by[r.by] = by[r.by] || []).push(r));
  const avg = (xs, k) => { const v = xs.map(x => x[k]).filter(x => typeof x === "number"); return v.length ? v.reduce((p, q) => p + q, 0) / v.length : null; };
  const f1 = x => x == null ? "–" : x.toFixed(1), tbl = h("table", { class: "scores" });
  tbl.appendChild(h("tr", null, ["Guide", "Summit Sessions", "Exceeds / meets / below", "Student-led", "Depth", "Account­ability", "Standards", "Support", "Autonomy", "Guide talk", "Check-in set"].map(t => h("th", { text: t }))));
  Object.entries(by).sort((x, y) => y[1].length - x[1].length).forEach(([em, xs]) => {
    const c = k => xs.filter(x => x.rating === k).length, t = avg(xs, "talk");
    tbl.appendChild(h("tr", null, [xs[0].byName || em.split("@")[0], String(xs.length), c("exceeds") + " / " + c("meets") + " / " + c("below"), f1(avg(xs, "studentLed")), f1(avg(xs, "depth")), f1(avg(xs, "accountability")), f1(avg(xs, "standards")), f1(avg(xs, "support")), f1(avg(xs, "autonomy")), t == null ? "–" : Math.round(t) + "%", Math.round(100 * xs.filter(x => x.checkIn).length / xs.length) + "%"].map(v => h("td", { text: v }))));
  });
  box.append(h("div", { style: "overflow-x:auto" }, [tbl]), h("p", { class: "small dim", text: "Scores are 0 to 4 (averages). Guide talk is the AI's rough guess from recordings only. Sessions reviewed before Nov 26, 2026 aren't included." }));
  return box;
}
addEventListener("beforeunload", e => { if (live.on) { e.preventDefault(); e.returnValue = ""; } });

/* ---------------- pack list (habits) ---------------- */
// The Mentor Mindset checkpoint: three sets of questions that take turns (/guides/training/), part of guide onboarding.
VIEWS.checkpoint = sec => {
  head(sec, "The <span>checkpoint</span>", "Eight questions on the moves in this guide. Pass to earn your Mentor Mindset badge, one step of guide onboarding.");
  const box = card("", []); sec.appendChild(box); mountQuiz(box, MENTOR);
  sec.appendChild(card("", [h("p", { class: "small" }, ["Part of ", h("a", { href: "/guides/onboarding/", text: "guide onboarding" }), ". If you don't pass, the next try uses a different set of questions."])]));
};
VIEWS.habits = sec => {
  head(sec, "The <span>pack</span> list", "We're learning a new professional skill together, on the same three pillars we use with students.");
  sec.appendChild(h("div", { class: "grid g3" }, [card("M-edge", [h("h3", { text: "High standard" }), h("p", { class: "dim", text: "Every guide uses mentor responses consistently, including on hard days with hard kids." })]), card("M-edge", [h("h3", { text: "High support" }), h("p", { class: "dim", text: "Short rehearsals, a partner, this guide, the coach, and leadership practicing and getting it wrong in front of you." })]), card("M-edge", [h("h3", { text: "High autonomy" }), h("p", { class: "dim", text: "You choose the skill, the student and your own words. The scripts here are starting points." })])]));
  sec.appendChild(card("", [h("h2", { text: "The rhythm" }), h("div", { class: "steps" }, [["Weekly, together", "Ten minutes at team meeting. One real situation, two people rehearse it out loud."], ["Weekly, solo", "Two reps on the practice range and one if-then plan."], ["Every two weeks", "Pick one of the nine support skills as your focus. Tell your partner."], ["Monthly", "Rate yourself below. Bring one do-over story to the campfire."], ["Any time", "A do-over with a student: “I didn't handle that the way I want to. Can I try again?”"]].map(s => h("div", null, [h("b", { text: s[0] }), s[1]])))]));
  const list = h("ul"), i1 = h("input", { type: "text", id: "ifIn", placeholder: "says “I don't care” during math" }), i2 = h("input", { type: "text", id: "thenIn", placeholder: "“Okay. Sometimes that means ‘I don't think I can.’ Is any of that true?”" });
  const drawIf = () => { const items = local.get("fg-ifthen", []); list.innerHTML = ""; items.forEach((it, i) => list.appendChild(h("li", null, [h("span", { text: "If a student " + it.i + ", then I will say " + it.t + " " }), h("button", { class: "chip", text: "Remove", onclick: () => { items.splice(i, 1); local.set("fg-ifthen", items); drawIf(); } })]))); };
  sec.appendChild(card("", [h("h3", { text: "My if-then plan" }), h("p", { class: "small", text: "Deciding in advance what you'll say makes it far more likely you'll say it. Saved to your account." }), h("label", { for: "ifIn" }, ["If a student…", i1]), h("label", { for: "thenIn" }, ["Then I will say…", i2]), h("div", { class: "row" }, [h("button", { class: "btn", text: "Save plan", onclick: () => { if (!i1.value.trim() || !i2.value.trim()) return; const items = local.get("fg-ifthen", []); items.push({ i: i1.value.trim(), t: i2.value.trim() }); local.set("fg-ifthen", items); i1.value = i2.value = ""; drawIf(); } })]), list])); drawIf();
  const sk = h("div"); const drawSk = () => { const v = local.get("fg-skills", {}); sk.innerHTML = ""; D.SKILLS.forEach((s, i) => { const r = h("div", { class: "rate", role: "group", "aria-label": s }); for (let n = 1; n <= 5; n++) r.appendChild(h("button", { text: String(n), "aria-pressed": String(v[i] === n), onclick: () => { v[i] = n; local.set("fg-skills", v); drawSk(); } })); sk.appendChild(h("div", { class: "skill" }, [h("span", { text: (i + 1) + ". " + s }), r])); }); };
  sec.appendChild(card("", [h("h3", { text: "Monthly self-check: the nine support skills" }), h("p", { class: "small", text: "1 not yet consistent · 2 occasionally · 3 mostly · 4 strongly · 5 masterful and adaptive. Saved to your account." }), sk])); drawSk();
};

/* ---------------- admin ---------------- */
VIEWS.admin = async sec => {
  head(sec, "Admin");
  const url = h("input", { type: "url", id: "rUrl", placeholder: "https://mentor-relay.YOURNAME.workers.dev" }), note = h("p", { class: "small" }); url.value = relay;
  sec.appendChild(card("", [h("h3", { text: "AI relay" }), h("p", { class: "small", text: "Paste the address of the Cloudflare Worker (setup steps are in /relay/README.md in the site's repository). Until this is set, scoring, the coach, live tips and session reviews stay off." }), h("label", { for: "rUrl" }, ["Relay address", url]), h("div", { class: "row" }, [h("button", { class: "btn", text: "Save", onclick: async () => { try { await setDoc(doc(db, "mentorConfig", "main"), { relay: url.value.trim() }); relay = url.value.trim(); note.textContent = "Saved."; } catch (e) { note.textContent = "Couldn't save. Update the database rules first."; } } }), h("button", { class: "btn ghost", text: "Test", onclick: async () => { relay = url.value.trim(); note.textContent = "Testing…"; try { note.textContent = "Relay answered: " + (await ai([{ role: "user", content: "Reply with the single word: ready" }], { tier: "quick", max: 20 })); } catch (e) { note.textContent = "No luck (" + (e.code || "network") + "). " + (e.message || ""); } } })]), note]));
  const list = h("div"), em = h("input", { type: "email", id: "stE", placeholder: "name@wilderland.academy" }), n2 = h("p", { class: "small" });
  const load = async () => { list.innerHTML = ""; list.appendChild(ul(ADMINS.map(a => a + " (admin)").concat(GUESTS.map(g => g + " (guest)")))); try { const snap = await getDocs(collection(db, "staff")); snap.forEach(d => list.appendChild(h("div", { class: "row", style: "padding:6px 0" }, [h("span", { text: d.id }), h("button", { class: "chip", text: "Remove", onclick: async () => { await deleteDoc(doc(db, "staff", d.id)); load(); } })]))); } catch (e) { n2.textContent = "Update the database rules to manage the staff list."; } };
  sec.appendChild(card("", [h("h3", { text: "Who can open this site" }), list, h("label", { for: "stE" }, ["Add a staff account", em]), h("div", { class: "row" }, [h("button", { class: "btn", text: "Add", onclick: async () => { const e = em.value.trim().toLowerCase(); if (!e.endsWith("@wilderland.academy")) { n2.textContent = "Use a @wilderland.academy address."; return; } try { await setDoc(doc(db, "staff", e), { added: Date.now(), by: user.email }); em.value = ""; n2.textContent = "Added."; load(); } catch (err) { n2.textContent = "Couldn't add. Update the database rules first."; } } })]), n2])); load();
  sec.appendChild(card("", [h("h3", { text: "What admins can and can't see" }), ul(["Admins manage the staff list and the relay address.", "Admins see each guide's Summit Session ratings and scores (below), for feedback sessions. Guides are told this on the Summit Sessions page and on every session.", "Admins cannot open any guide's notes, transcripts, the AI's written feedback or which student a session was with.", "The page's text and scripts are public files, like the rest of Explore. Student data is what sign-in protects."])]));
  sec.appendChild(await coachScoresCard());
};
