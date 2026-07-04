/* Baby Name Picker — swipe, learn, tournament */
"use strict";

// ---------- Data prep ----------
const POOL = NAMES.filter((e, i, a) => a.findIndex(x => x[0] === e[0]) === i)
  .map(([name, origin, meaning, rank, syl, tags]) => ({
  name, origin, meaning, rank, syl, tags,
  first: name[0].toLowerCase(),
  end2: name.length > 3 ? name.slice(-2).toLowerCase() : name.slice(-1).toLowerCase(),
  endL: name.slice(-1).toLowerCase(),
  popBand: rank === 0 ? "rare" : rank <= 25 ? "top25" : rank <= 100 ? "top100" : rank <= 300 ? "common" : "less-common",
}));
const BY_NAME = Object.fromEntries(POOL.map(n => [n.name, n]));

const STORE_KEY = "babyNamePicker.v1";
const TARGET = 16;
const BATCH_SIZE = 10;

// ---------- State ----------
let state = {
  liked: [],      // names in the order they were liked
  disliked: [],
  queue: [],      // upcoming names to show
  bracket: null,  // tournament state
  screen: "swipe" // swipe | bracket | results
};
let lastAction = null; // {type:'like'|'pass', name}

function save() { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      state = Object.assign(state, s);
      // Drop any names that no longer exist in the dataset
      state.liked = state.liked.filter(n => BY_NAME[n]);
      state.disliked = state.disliked.filter(n => BY_NAME[n]);
      state.queue = (state.queue || []).filter(n => BY_NAME[n]);
    }
  } catch (e) { /* corrupted save — start fresh */ }
}

const judged = () => new Set([...state.liked, ...state.disliked]);

// ---------- Recommendation engine ----------
const CAT_WEIGHT = { tag: 1.0, origin: 0.9, end2: 0.7, endL: 0.35, first: 0.4, syl: 0.5, pop: 0.6 };

function features(n) {
  const f = [];
  n.tags.forEach(t => f.push(["tag", t]));
  f.push(["origin", n.origin]);
  f.push(["end2", n.end2]);
  f.push(["endL", n.endL]);
  f.push(["first", n.first]);
  f.push(["syl", String(n.syl)]);
  f.push(["pop", n.popBand]);
  return f;
}

function buildProfile() {
  const w = {}; // "cat:value" -> weight
  const L = state.liked.length;
  state.liked.forEach((name, i) => {
    const recency = 0.7 + 0.6 * ((i + 1) / Math.max(L, 1)); // newer likes count a bit more
    features(BY_NAME[name]).forEach(([c, v]) => {
      const k = c + ":" + v;
      w[k] = (w[k] || 0) + recency;
    });
  });
  state.disliked.forEach(name => {
    features(BY_NAME[name]).forEach(([c, v]) => {
      const k = c + ":" + v;
      w[k] = (w[k] || 0) - 0.45; // dislikes push away, but softer than likes pull
    });
  });
  return w;
}

function scoreName(n, profile) {
  let s = 0;
  features(n).forEach(([c, v]) => {
    const k = c + ":" + v;
    if (profile[k]) s += profile[k] * CAT_WEIGHT[c];
  });
  return s;
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// A diverse starter batch: spread across styles and popularity so we learn fast
function seedBatch(candidates) {
  const buckets = {};
  candidates.forEach(n => {
    const key = n.tags[0] + "|" + n.popBand;
    (buckets[key] = buckets[key] || []).push(n);
  });
  const keys = shuffle(Object.keys(buckets));
  const picked = [];
  let i = 0;
  while (picked.length < BATCH_SIZE && keys.length) {
    const bucket = buckets[keys[i % keys.length]];
    if (bucket.length) picked.push(bucket.splice(Math.floor(Math.random() * bucket.length), 1)[0]);
    else { keys.splice(i % keys.length, 1); continue; }
    i++;
  }
  return picked.map(n => n.name);
}

function nextBatch() {
  const seen = judged();
  const inQueue = new Set(state.queue);
  const candidates = POOL.filter(n => !seen.has(n.name) && !inQueue.has(n.name));
  if (!candidates.length) return [];

  const decided = state.liked.length + state.disliked.length;
  if (decided < 6) return seedBatch(candidates);

  const profile = buildProfile();
  const scored = candidates
    .map(n => ({ n, s: scoreName(n, profile) + Math.random() * 0.6 })) // jitter breaks ties
    .sort((a, b) => b.s - a.s);

  // Mostly best matches, plus a little exploration so tastes can evolve
  const exploit = Math.min(7, scored.length);
  const picks = scored.slice(0, exploit).map(x => x.n.name);
  const rest = shuffle(scored.slice(exploit));
  for (let i = 0; i < rest.length && picks.length < BATCH_SIZE; i++) picks.push(rest[i].n.name);
  return shuffle(picks);
}

function refillQueue() {
  if (state.queue.length === 0) state.queue = nextBatch();
}

// Why is this name being suggested? Top matching features vs. the liked list.
function reasonsFor(n) {
  if (state.liked.length < 3) return [];
  const profile = buildProfile();
  const contribs = features(n)
    .map(([c, v]) => ({ c, v, s: (profile[c + ":" + v] || 0) * CAT_WEIGHT[c] }))
    .filter(x => x.s > 0.8)
    .sort((a, b) => b.s - a.s);
  const out = [];
  for (const x of contribs) {
    if (out.length >= 2) break;
    let label = null;
    if (x.c === "tag") label = x.v;
    else if (x.c === "origin") label = x.v + " origin";
    else if (x.c === "end2") label = "ends in “" + x.v + "”";
    else if (x.c === "syl") label = x.v + (x.v === "1" ? " syllable" : " syllables");
    else if (x.c === "pop") label = { top25: "very popular", top100: "popular", common: "familiar", "less-common": "less common", rare: "distinctive" }[x.v];
    if (!label) continue;
    // Anchor it to a liked name that shares the feature
    const anchor = [...state.liked].reverse().find(ln =>
      ln !== n.name && features(BY_NAME[ln]).some(([c2, v2]) => c2 === x.c && v2 === x.v));
    out.push(anchor ? label + " · like " + anchor : label);
  }
  return out;
}

function tasteSummary() {
  const decided = state.liked.length + state.disliked.length;
  if (decided < 4) return { into: [], notInto: [] };
  const profile = buildProfile();
  const entries = Object.entries(profile)
    .filter(([k]) => k.startsWith("tag:") || k.startsWith("origin:") || k.startsWith("syl:") || k.startsWith("pop:"))
    .map(([k, v]) => {
      const [c, val] = k.split(":");
      let label = val;
      if (c === "origin") label = val;
      if (c === "syl") label = val + "-syllable";
      if (c === "pop") label = { top25: "very popular", top100: "popular", common: "familiar", "less-common": "less common", rare: "distinctive/rare" }[val];
      return { label, v };
    });
  const into = entries.filter(e => e.v >= 1.6).sort((a, b) => b.v - a.v).slice(0, 6).map(e => e.label);
  const notInto = entries.filter(e => e.v <= -0.85).sort((a, b) => a.v - b.v).slice(0, 5).map(e => e.label);
  return { into, notInto };
}

// ---------- Swipe actions ----------
function currentName() {
  refillQueue();
  return state.queue.length ? BY_NAME[state.queue[0]] : null;
}

function decide(type) {
  const n = currentName();
  if (!n) return;
  state.queue.shift();
  if (type === "like") state.liked.push(n.name); else state.disliked.push(n.name);
  lastAction = { type, name: n.name };
  save();
  animateCard(type === "like" ? "fly-right" : "fly-left", () => render());
}

function undo() {
  if (!lastAction) return;
  const { type, name } = lastAction;
  if (type === "like") state.liked = state.liked.filter(x => x !== name);
  else state.disliked = state.disliked.filter(x => x !== name);
  state.queue.unshift(name);
  lastAction = null;
  save();
  render();
}

function unlike(name) {
  // Back into the pool — it may get recommended again later
  state.liked = state.liked.filter(x => x !== name);
  save();
  render();
}

function reshufflePassed() {
  state.disliked = [];
  state.queue = [];
  save();
  render();
}

function resetAll() {
  if (!confirm("Start completely over? This clears your liked list, passes, and any tournament.")) return;
  state = { liked: [], disliked: [], queue: [], bracket: null, screen: "swipe" };
  lastAction = null;
  save();
  render();
}

// ---------- Tournament ----------
const ROUND_NAMES = ["Round of 16", "Quarterfinals", "Semifinals", "Championship"];

function startTournament(names16) {
  const seeded = shuffle(names16);
  const matches = [];
  for (let i = 0; i < 16; i += 2) matches.push({ a: seeded[i], b: seeded[i + 1], winner: null });
  state.bracket = {
    rounds: [matches],           // rounds[r] = array of matches
    third: null,                 // 3rd-place match between semifinal losers
    fifth: { candidates: [], pick: null }, // pick #5 from quarterfinal losers
    champion: null
  };
  state.screen = "bracket";
  save();
  render();
}

function currentMatch(br) {
  for (let r = 0; r < br.rounds.length; r++) {
    const m = br.rounds[r].find(m => !m.winner);
    if (m) return { round: r, match: m, index: br.rounds[r].indexOf(m), total: br.rounds[r].length };
  }
  return null;
}

function pickWinner(match, winner) {
  match.winner = winner;
  const br = state.bracket;
  const r = br.rounds.length - 1;
  const round = br.rounds[r];
  if (round.every(m => m.winner)) {
    if (round.length > 1) {
      const next = [];
      for (let i = 0; i < round.length; i += 2) next.push({ a: round[i].winner, b: round[i + 1].winner, winner: null });
      br.rounds.push(next);
    } else {
      // Championship decided
      br.champion = round[0].winner;
      const semis = br.rounds[br.rounds.length - 2];
      const semiLosers = semis.map(m => m.a === m.winner ? m.b : m.a);
      br.third = { a: semiLosers[0], b: semiLosers[1], winner: null };
      const qf = br.rounds[br.rounds.length - 3];
      br.fifth.candidates = qf.map(m => m.a === m.winner ? m.b : m.a);
    }
  }
  save();
  render();
}

function pickThird(winner) {
  state.bracket.third.winner = winner;
  save();
  render();
}

function pickFifth(name) {
  state.bracket.fifth.pick = name;
  state.screen = "results";
  save();
  render();
}

function finalTop5() {
  const br = state.bracket;
  const finalMatch = br.rounds[br.rounds.length - 1][0];
  const runnerUp = finalMatch.a === br.champion ? finalMatch.b : finalMatch.a;
  const third = br.third.winner;
  const fourth = br.third.a === third ? br.third.b : br.third.a;
  return [br.champion, runnerUp, third, fourth, br.fifth.pick];
}

// ---------- Rendering ----------
const app = document.getElementById("app");
const esc = s => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function popLabel(n) {
  if (n.rank === 0) return "Distinctive · outside the top 1000";
  if (n.rank <= 10) return "#" + n.rank + " most popular";
  if (n.rank <= 100) return "Top 100 (#" + n.rank + ")";
  if (n.rank <= 300) return "Top 300";
  return "Top 1000";
}

function header() {
  const count = state.liked.length;
  const pct = Math.min(100, Math.round(count / TARGET * 100));
  return `
  <header class="topbar">
    <div class="brand">👶 Name Picker</div>
    <div class="progress-wrap" title="${count} of ${TARGET} liked">
      <div class="progress-label">❤️ ${count}/${TARGET}</div>
      <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
    </div>
    <nav class="nav">
      <button class="btn ghost" data-act="show-liked">Liked (${count})</button>
      <button class="btn ghost" data-act="show-taste">Taste</button>
      <button class="btn ghost danger" data-act="reset">Reset</button>
    </nav>
  </header>`;
}

function swipeScreen() {
  const n = currentName();
  const decided = state.liked.length + state.disliked.length;
  let banner = "";
  if (state.liked.length >= TARGET) {
    banner = `<div class="banner">
      🏆 You have ${state.liked.length} names you like — time for the tournament!
      <button class="btn gold" data-act="setup-tournament">Start the bracket</button>
    </div>`;
  } else if (state.bracket) {
    banner = `<div class="banner">🏆 Tournament in progress.
      <button class="btn gold" data-act="resume-tournament">Resume bracket</button></div>`;
  }

  if (!n) {
    return banner + `<div class="card empty">
      <h2>That's every name! 🎉</h2>
      <p>You've gone through all ${POOL.length} names. You liked ${state.liked.length}.</p>
      ${state.liked.length >= TARGET
        ? `<button class="btn gold big" data-act="setup-tournament">Start the tournament</button>`
        : `<p>Need ${TARGET - state.liked.length} more likes for a bracket. Want another look at the names you passed on?</p>
           <button class="btn like" data-act="reshuffle">Review passed names</button>`}
    </div>`;
  }

  const reasons = reasonsFor(n);
  const hint = decided < 6 ? `<p class="hint">Rate a few names and I'll start learning your taste 🧠</p>` : "";
  return banner + `
  <div class="swipe-area">
    <div class="card name-card" id="nameCard">
      <div class="pop-label">${esc(popLabel(n))}</div>
      <h1 class="the-name">${esc(n.name)}</h1>
      <div class="origin">${esc(n.origin)} · ${n.syl} syllable${n.syl > 1 ? "s" : ""}</div>
      <div class="meaning">“${esc(n.meaning)}”</div>
      ${reasons.length ? `<div class="chips">${reasons.map(r => `<span class="chip">✨ ${esc(r)}</span>`).join("")}</div>` : ""}
    </div>
    <div class="actions">
      <button class="btn round pass" data-act="pass" title="Pass (←)">✕</button>
      <button class="btn round undo" data-act="undo" title="Undo last" ${lastAction ? "" : "disabled"}>↩</button>
      <button class="btn round like" data-act="like" title="Like (→)">♥</button>
    </div>
    <p class="keys">← pass &nbsp;·&nbsp; → like &nbsp;·&nbsp; drag the card</p>
    ${hint}
  </div>`;
}

function likedPanel() {
  const items = state.liked.map((name, i) => {
    const n = BY_NAME[name];
    return `<li>
      <span class="num">${i + 1}</span>
      <span class="liked-name">${esc(name)}</span>
      <span class="liked-meta">${esc(n.origin)} · ${esc(n.meaning)}</span>
      <button class="btn tiny danger" data-act="unlike" data-name="${esc(name)}">remove</button>
    </li>`;
  }).join("");
  return `
  <div class="overlay" data-act="close-panel">
    <div class="panel" data-stop>
      <div class="panel-head"><h2>❤️ Liked names (${state.liked.length})</h2>
        <button class="btn ghost" data-act="close-panel">✕</button></div>
      ${state.liked.length ? `<ol class="liked-list">${items}</ol>` : `<p class="hint">Nothing yet — go like some names!</p>`}
      ${state.liked.length ? `<button class="btn ghost" data-act="copy-liked">📋 Copy list</button>` : ""}
      ${state.liked.length >= TARGET ? `<button class="btn gold" data-act="setup-tournament">🏆 Start tournament</button>` : ""}
    </div>
  </div>`;
}

function tastePanel() {
  const { into, notInto } = tasteSummary();
  return `
  <div class="overlay" data-act="close-panel">
    <div class="panel" data-stop>
      <div class="panel-head"><h2>🧠 Your taste so far</h2>
        <button class="btn ghost" data-act="close-panel">✕</button></div>
      ${into.length || notInto.length ? `
        ${into.length ? `<h3>You're drawn to</h3><div class="chips">${into.map(t => `<span class="chip good">${esc(t)}</span>`).join("")}</div>` : ""}
        ${notInto.length ? `<h3>Not your style</h3><div class="chips">${notInto.map(t => `<span class="chip bad">${esc(t)}</span>`).join("")}</div>` : ""}
        <p class="hint">Recommendations lean toward the first list and away from the second.</p>`
      : `<p class="hint">Rate a few more names and I'll show you the patterns in what you like.</p>`}
    </div>
  </div>`;
}

// Tournament setup: choose exactly 16 if more than 16 liked
let setupSelection = null;
function setupScreen() {
  if (state.liked.length === TARGET) { startTournament(state.liked.slice()); return ""; }
  if (!setupSelection) setupSelection = new Set(state.liked.slice(0, TARGET));
  const items = state.liked.map(name => {
    const sel = setupSelection.has(name);
    return `<button class="pick ${sel ? "on" : ""}" data-act="toggle-pick" data-name="${esc(name)}">${esc(name)}</button>`;
  }).join("");
  return header() + `
  <div class="card setup">
    <h2>Pick your sweet 16</h2>
    <p class="hint">You liked ${state.liked.length} names — choose exactly ${TARGET} for the bracket. (${setupSelection.size}/${TARGET} selected)</p>
    <div class="pick-grid">${items}</div>
    <div class="actions-row">
      <button class="btn ghost" data-act="cancel-setup">Back</button>
      <button class="btn gold" data-act="confirm-setup" ${setupSelection.size === TARGET ? "" : "disabled"}>Start bracket ➜</button>
    </div>
  </div>`;
}

function miniBracket(br) {
  const cols = br.rounds.map((round, r) => {
    const cells = round.map(m => `
      <div class="mini-match">
        <div class="mini-name ${m.winner === m.a ? "w" : m.winner ? "l" : ""}">${esc(m.a)}</div>
        <div class="mini-name ${m.winner === m.b ? "w" : m.winner ? "l" : ""}">${esc(m.b)}</div>
      </div>`).join("");
    return `<div class="mini-col"><div class="mini-round">${ROUND_NAMES[r] || ""}</div>${cells}</div>`;
  }).join("");
  const champ = br.champion ? `<div class="mini-col"><div class="mini-round">Champion</div><div class="mini-match"><div class="mini-name w">🏆 ${esc(br.champion)}</div></div></div>` : "";
  return `<div class="mini-bracket">${cols}${champ}</div>`;
}

function versusCard(name, act) {
  const n = BY_NAME[name];
  return `<button class="vs-card" data-act="${act}" data-name="${esc(name)}">
    <span class="vs-name">${esc(name)}</span>
    <span class="vs-meta">${esc(n.origin)} · “${esc(n.meaning)}”</span>
  </button>`;
}

function bracketScreen() {
  const br = state.bracket;
  const cur = currentMatch(br);
  let stage = "";
  if (cur) {
    stage = `
    <div class="match-stage">
      <div class="round-label">${ROUND_NAMES[cur.round]} · Match ${cur.index + 1} of ${cur.total}</div>
      <div class="versus">
        ${versusCard(cur.match.a, "win")}
        <div class="vs-badge">VS</div>
        ${versusCard(cur.match.b, "win")}
      </div>
      <p class="hint">Tap the name you'd rather give your son.</p>
    </div>`;
  } else if (br.third && !br.third.winner) {
    stage = `
    <div class="match-stage">
      <div class="round-label">🥉 3rd-place match</div>
      <div class="versus">
        ${versusCard(br.third.a, "third")}
        <div class="vs-badge">VS</div>
        ${versusCard(br.third.b, "third")}
      </div>
      <p class="hint">Which one takes 3rd place in your top 5?</p>
    </div>`;
  } else if (!br.fifth.pick) {
    stage = `
    <div class="match-stage">
      <div class="round-label">Final spot — pick #5</div>
      <div class="versus grid4">
        ${br.fifth.candidates.map(c => versusCard(c, "fifth")).join("")}
      </div>
      <p class="hint">These four fell in the quarterfinals. One earns the last spot in your top 5.</p>
    </div>`;
  }
  return header() + `
  <div class="bracket-wrap">
    ${br.champion && cur === null && br.third.winner && br.fifth.pick ? "" : stage}
    ${miniBracket(br)}
    <div class="actions-row">
      <button class="btn ghost" data-act="back-to-swipe">← Back to swiping</button>
      <button class="btn ghost danger" data-act="restart-tournament">Restart bracket</button>
    </div>
  </div>`;
}

function resultsScreen() {
  const top5 = finalTop5();
  const medals = ["🥇", "🥈", "🥉", "4️⃣", "5️⃣"];
  const rows = top5.map((name, i) => {
    const n = BY_NAME[name];
    return `<li class="result-row ${i === 0 ? "champ-row" : ""}">
      <span class="medal">${medals[i]}</span>
      <span class="result-name">${esc(name)}</span>
      <span class="result-meta">${esc(n.origin)} · “${esc(n.meaning)}”</span>
    </li>`;
  }).join("");
  return header() + `
  <div class="card results">
    <div class="confetti">🎉</div>
    <h2>Your champion is</h2>
    <h1 class="champ-name">${esc(top5[0])}</h1>
    <h3>Your Top 5</h3>
    <ol class="top5">${rows}</ol>
    <div class="actions-row">
      <button class="btn ghost" data-act="copy-top5">📋 Copy top 5</button>
      <button class="btn ghost" data-act="view-bracket">View bracket</button>
      <button class="btn ghost danger" data-act="restart-tournament">Run it back</button>
    </div>
  </div>`;
}

let openPanel = null; // 'liked' | 'taste' | null

function render() {
  let html;
  if (state.screen === "setup") html = setupScreen();
  else if (state.screen === "bracket") html = bracketScreen();
  else if (state.screen === "results") html = resultsScreen();
  else html = header() + swipeScreen();
  if (html === "") return; // setupScreen may redirect straight into the bracket
  if (openPanel === "liked") html += likedPanel();
  if (openPanel === "taste") html += tastePanel();
  app.innerHTML = html;
  if (state.screen === "swipe") attachDrag();
}

// ---------- Card animation & drag ----------
function animateCard(cls, done) {
  const card = document.getElementById("nameCard");
  if (!card) { done(); return; }
  card.classList.add(cls);
  setTimeout(done, 220);
}

function attachDrag() {
  const card = document.getElementById("nameCard");
  if (!card) return;
  let startX = null, dx = 0;
  card.addEventListener("pointerdown", e => {
    startX = e.clientX; dx = 0;
    card.setPointerCapture(e.pointerId);
    card.style.transition = "none";
  });
  card.addEventListener("pointermove", e => {
    if (startX === null) return;
    dx = e.clientX - startX;
    card.style.transform = `translateX(${dx}px) rotate(${dx / 20}deg)`;
    card.style.opacity = String(Math.max(0.4, 1 - Math.abs(dx) / 400));
  });
  const release = () => {
    if (startX === null) return;
    startX = null;
    card.style.transition = "";
    if (dx > 90) decide("like");
    else if (dx < -90) decide("pass");
    else { card.style.transform = ""; card.style.opacity = ""; }
  };
  card.addEventListener("pointerup", release);
  card.addEventListener("pointercancel", release);
}

// ---------- Events ----------
document.addEventListener("click", e => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  const act = el.dataset.act;
  const name = el.dataset.name;
  switch (act) {
    case "like": decide("like"); break;
    case "pass": decide("pass"); break;
    case "undo": undo(); break;
    case "unlike": unlike(name); break;
    case "reshuffle": reshufflePassed(); break;
    case "reset": resetAll(); break;
    case "show-liked": openPanel = "liked"; render(); break;
    case "show-taste": openPanel = "taste"; render(); break;
    case "close-panel":
      if (e.target.closest("[data-stop]") && !e.target.closest("button")) return;
      openPanel = null; render(); break;
    case "copy-liked":
      navigator.clipboard.writeText(state.liked.join("\n")).then(() => flash(el, "Copied!"));
      break;
    case "copy-top5":
      navigator.clipboard.writeText(finalTop5().map((n, i) => `${i + 1}. ${n}`).join("\n")).then(() => flash(el, "Copied!"));
      break;
    case "setup-tournament":
      openPanel = null; setupSelection = null;
      if (state.bracket && !confirm("Start a new tournament? The current bracket will be replaced.")) return;
      state.bracket = null;
      if (state.liked.length === TARGET) startTournament(state.liked.slice());
      else { state.screen = "setup"; save(); render(); }
      break;
    case "toggle-pick":
      if (setupSelection.has(name)) setupSelection.delete(name);
      else if (setupSelection.size < TARGET) setupSelection.add(name);
      render(); break;
    case "confirm-setup": startTournament([...setupSelection]); break;
    case "cancel-setup": state.screen = "swipe"; save(); render(); break;
    case "resume-tournament": case "view-bracket": state.screen = "bracket"; save(); render(); break;
    case "back-to-swipe": state.screen = "swipe"; save(); render(); break;
    case "restart-tournament":
      if (!confirm("Restart the tournament with a fresh random bracket?")) return;
      setupSelection = null; state.bracket = null;
      if (state.liked.length === TARGET) startTournament(state.liked.slice());
      else { state.screen = "setup"; save(); render(); }
      break;
    case "win": {
      const cur = currentMatch(state.bracket);
      if (cur) pickWinner(cur.match, name);
      // If the champion was just decided and follow-ups done, check results
      const br = state.bracket;
      if (br.champion && br.third && br.third.winner && br.fifth.pick) { state.screen = "results"; save(); render(); }
      break;
    }
    case "third": pickThird(name); break;
    case "fifth": pickFifth(name); break;
  }
});

document.addEventListener("keydown", e => {
  if (state.screen !== "swipe" || openPanel) return;
  if (e.key === "ArrowRight") decide("like");
  else if (e.key === "ArrowLeft") decide("pass");
  else if (e.key === "z" && (e.ctrlKey || e.metaKey)) undo();
});

function flash(el, msg) {
  const old = el.textContent;
  el.textContent = msg;
  setTimeout(() => { el.textContent = old; }, 1200);
}

// ---------- Boot ----------
load();
// If a finished tournament was saved, land on results; if mid-bracket, land there
if (state.screen === "results" && !(state.bracket && state.bracket.champion && state.bracket.fifth.pick)) state.screen = "swipe";
if (state.screen === "setup") state.screen = "swipe";
render();
