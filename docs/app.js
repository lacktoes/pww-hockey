/* app.js — PWW Hockey Dashboard */

const STAT_LABELS = ["G","A","PIM","PPP","SOG","FW","HIT","BLK","W","SV","SV%","SHO"];
const CAT_WEIGHTS = [100,100,100,100,100,100,100,100,100,100,100,50];

const CAT_COLORS = {};
STAT_LABELS.forEach((s, i) => { CAT_COLORS[s] = `hsl(${i * 30}, 70%, 55%)`; });

let appData       = null;
let selectedWeek  = null;
let availWeeks    = [];
let radarSelected = new Set();
let linesSelected = new Set();
let activeTab     = "weekly";
let manifest      = null;   // docs/seasons.json, or null on a single-season deploy
let curSeason     = null;
let applyingHash  = false;  // guards the hashchange listener against our own writes

// ── Bootstrap ───────────────────────────────────────────────────────────────
// ── Refresh button ──────────────────────────────────────────────────────────
// Asks the Cloudflare Worker (worker/refresh-worker.js) to start an update. The Worker holds
// the GitHub token and the rules: hidden within 30 minutes of the last update or run, and
// when no NHL game is live or has finished since the data was updated (US overnight).
// Empty = no button.
const REFRESH_API = "";
const REFRESH_GAP_MS = 30 * 60 * 1000;
let refreshTimer = null;

function initRefresh() {
  const btn = document.getElementById("refresh-btn");
  if (!btn || !REFRESH_API) return;
  btn.addEventListener("click", requestRefresh);
  checkRefresh();
  setInterval(checkRefresh, 5 * 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkRefresh(); });
}

const manifestUpdated = () => {
  const cur = manifest && manifest.seasons.find(s => s.season === manifest.current);
  return cur && cur.last_updated ? Date.parse(cur.last_updated) : null;
};

async function checkRefresh() {
  const btn = document.getElementById("refresh-btn");
  if (!btn || btn.dataset.state) return;               // busy or waiting on new results
  const asOf = manifestUpdated();
  if (asOf && Date.now() - asOf < REFRESH_GAP_MS) { btn.hidden = true; return; }   // no need to ask
  try {
    const s = await (await fetch(REFRESH_API + "/status")).json();
    btn.hidden = !s.show;
    btn.title = s.reason === "live" ? "A game is on: pull the latest stats from Yahoo"
              : "Games have finished since the last update: pull them from Yahoo";
  } catch (e) {
    btn.hidden = true;
  }
}

async function requestRefresh() {
  const btn = document.getElementById("refresh-btn");
  if (btn.dataset.state === "ready") { location.reload(); return; }
  btn.disabled = true; btn.dataset.state = "busy"; btn.textContent = "Starting…";
  let ok = false;
  try {
    const r = await fetch(REFRESH_API + "/refresh", { method: "POST" });
    ok = r.status === 202;
  } catch (e) { /* treated as not started */ }
  if (!ok) {
    btn.textContent = "↻ Refresh"; btn.disabled = false; delete btn.dataset.state;
    btn.hidden = true; checkRefresh();
    return;
  }
  // The update takes about 2 minutes, then GitHub Pages publishes it. Watch for it.
  btn.textContent = "Updating… ~2 min"; btn.dataset.state = "waiting";
  const before = manifestUpdated(), started = Date.now();
  clearInterval(refreshTimer);
  refreshTimer = setInterval(async () => {
    const m = await loadManifest();
    const cur = m && m.seasons.find(s => s.season === m.current);
    const after = cur && cur.last_updated ? Date.parse(cur.last_updated) : null;
    if (after && after !== before) {
      clearInterval(refreshTimer);
      btn.textContent = "New results: tap to reload"; btn.disabled = false; btn.dataset.state = "ready";
    } else if (Date.now() - started > 8 * 60 * 1000) {
      clearInterval(refreshTimer);
      btn.textContent = "Still updating: reload in a minute"; btn.disabled = true;
    }
  }, 30 * 1000);
}

async function init() {
  try {
    manifest = await loadManifest();
    initRefresh();
    initTabs();
    initAllPlayControls();
    initRaceControls();
    initSeasonPicker();
    const want = parseHash();
    const season = (manifest && manifest.seasons.some(s => s.season === want.season))
      ? want.season
      : (manifest ? manifest.current : null);
    await loadSeason(season, want.week);
  } catch (e) {
    show("error");
  }
}

/**
 * The season manifest is optional. Without it the dashboard falls back to the
 * single data.json it has always read, so the page keeps working on a deploy
 * where the multi-season fetch has not run yet.
 */
async function loadManifest() {
  try {
    const res = await fetch("seasons.json", { cache: "no-cache" });
    if (!res.ok) return null;
    const m = await res.json();
    return (m && Array.isArray(m.seasons) && m.seasons.length) ? m : null;
  } catch (e) {
    return null;
  }
}

async function loadSeason(season, wantWeek) {
  show("loading");

  const entry = manifest && manifest.seasons.find(s => s.season === season);
  const file  = entry ? entry.file : "data.json";

  const res = await fetch(file, { cache: "no-cache" });
  if (!res.ok) throw new Error(res.statusText);

  appData    = await res.json();
  curSeason  = season || (appData.meta && appData.meta.season) || null;
  availWeeks = Object.keys(appData.weeks).map(Number).sort((a, b) => a - b);

  // Highlight selections belong to the season being left behind.
  radarSelected.clear();
  linesSelected.clear();
  raceSelected.clear();

  syncSeasonPicker();

  // Prefer the requested week, else the live week, else the last week with data.
  const startWeek =
    (wantWeek && appData.weeks[String(wantWeek)]) ? wantWeek
    : appData.weeks[String(appData.meta.current_week)] ? appData.meta.current_week
    : availWeeks[availWeeks.length - 1];

  selectWeek(startWeek);
  showTab(activeTab);   // re-assert panel visibility and re-render the season tab
}

// ── Season picker ───────────────────────────────────────────────────────────
function initSeasonPicker() {
  const wrap = document.getElementById("season-picker");
  const sel  = document.getElementById("season-select");
  if (!wrap || !sel || !manifest) return;

  sel.innerHTML = manifest.seasons.map(s => {
    const suffix = s.complete ? "" : " (live)";
    return `<option value="${s.season}">${s.season}${suffix}</option>`;
  }).join("");
  wrap.hidden = false;

  sel.addEventListener("change", async () => {
    try {
      await loadSeason(sel.value, null);
      writeHash();
    } catch (e) {
      show("error");
    }
  });
}

function syncSeasonPicker() {
  const sel = document.getElementById("season-select");
  if (sel && curSeason) sel.value = curSeason;
}

// ── URL hash (shareable links: #season=2024-25&week=12) ─────────────────────
function parseHash() {
  const h = (location.hash || "").replace(/^#/, "");
  const out = { season: null, week: null };
  for (const part of h.split("&")) {
    const [k, v] = part.split("=");
    if (k === "season" && v) out.season = decodeURIComponent(v);
    if (k === "week" && v && !isNaN(Number(v))) out.week = Number(v);
  }
  return out;
}

function writeHash() {
  if (selectedWeek == null) return;
  const parts = [];
  if (curSeason) parts.push("season=" + encodeURIComponent(curSeason));
  parts.push("week=" + selectedWeek);
  const next = "#" + parts.join("&");
  if (location.hash === next) return;
  applyingHash = true;
  history.replaceState(null, "", next);
  applyingHash = false;
}

window.addEventListener("hashchange", async () => {
  if (applyingHash) return;
  const want = parseHash();
  try {
    if (want.season && want.season !== curSeason
        && manifest && manifest.seasons.some(s => s.season === want.season)) {
      await loadSeason(want.season, want.week);
    } else if (want.week && want.week !== selectedWeek && appData.weeks[String(want.week)]) {
      selectWeek(want.week);
    }
  } catch (e) {
    show("error");
  }
});

// ── Tabs ────────────────────────────────────────────────────────────────────
function initTabs() {
  document.getElementById("tab-weekly").addEventListener("click", () => showTab("weekly"));
  document.getElementById("tab-season").addEventListener("click", () => showTab("season"));
}

function showTab(tab) {
  activeTab = tab;
  document.getElementById("tab-weekly").classList.toggle("tab-active", tab === "weekly");
  document.getElementById("tab-season").classList.toggle("tab-active", tab === "season");
  document.getElementById("panel-weekly").hidden = (tab !== "weekly");
  document.getElementById("panel-season").hidden = (tab !== "season");
  document.getElementById("week-nav").hidden     = (tab !== "weekly");
  if (tab === "season") renderSeasonPage();
}

function selectWeek(week) {
  selectedWeek = week;
  radarSelected.clear();
  renderWeek(week);
  updateNav();
  writeHash();
}

// ── Navigation ──────────────────────────────────────────────────────────────
function updateNav() {
  const idx     = availWeeks.indexOf(selectedWeek);
  const prevBtn = document.getElementById("prev-btn");
  const nextBtn = document.getElementById("next-btn");
  prevBtn.disabled = (idx <= 0);
  nextBtn.disabled = (idx >= availWeeks.length - 1);
  prevBtn.onclick  = () => selectWeek(availWeeks[idx - 1]);
  nextBtn.onclick  = () => selectWeek(availWeeks[idx + 1]);
}

document.addEventListener("keydown", e => {
  if (activeTab !== "weekly") return;
  const idx = availWeeks.indexOf(selectedWeek);
  if (e.key === "ArrowLeft"  && idx > 0)                    selectWeek(availWeeks[idx - 1]);
  if (e.key === "ArrowRight" && idx < availWeeks.length - 1) selectWeek(availWeeks[idx + 1]);
});

// ── Render a week ───────────────────────────────────────────────────────────
function renderWeek(week) {
  const wk = appData.weeks[String(week)];

  document.getElementById("week-label").textContent    = "Week " + week;
  document.title = (curSeason ? curSeason + " · " : "") + "Week " + week + " — PWW Hockey";
  document.getElementById("live-badge").hidden         = !wk.is_current;
  document.getElementById("last-updated").textContent  =
    "Updated " + fmtDate(appData.meta.last_updated);

  const catContribs = computeCatContribs(wk);

  document.getElementById("podium-container").innerHTML   = renderPodium(wk);
  renderStackedBars(wk, catContribs);
  document.getElementById("matchups-container").innerHTML = renderMatchups(wk);
  document.getElementById("stats-table").innerHTML        = renderStatsTable(wk, week);
  document.getElementById("leaders-container").innerHTML  = renderLeaders(wk);
  renderRadarChart(wk);

  show("content");
  renderWeekRace(wk);   // after the page is revealed: the chart sizes itself to its box
}

// ── Per-category normalised score breakdown ─────────────────────────────────
function computeCatContribs(wk) {
  const teams  = Object.keys(wk.stats || {});
  const result = {};
  STAT_LABELS.forEach((stat, i) => {
    const vals  = teams.map(t => Number(wk.stats[t][stat]) || 0);
    const min   = Math.min(...vals);
    const max   = Math.max(...vals);
    const range = max - min || 1;
    teams.forEach(t => {
      if (!result[t]) result[t] = {};
      result[t][stat] = ((Number(wk.stats[t][stat]) - min) / range) * CAT_WEIGHTS[i];
    });
  });
  return result;
}

// ── Standings helpers ───────────────────────────────────────────────────────
// Yahoo scores points per CATEGORY: win=2, tie=1, loss=0 (24 pts/matchup, avg 12/team/week)
function computeStandingsThrough(upToWeek) {
  const records = {};
  for (const wk of availWeeks) {
    if (wk > upToWeek) break;
    const weekObj = appData.weeks[String(wk)];
    if (!weekObj || weekObj.is_current) continue;
    for (const m of weekObj.matchups || []) {
      for (const [team, side] of [[m.t1, "1"], [m.t2, "2"]]) {
        if (!records[team]) records[team] = { W: 0, L: 0, T: 0, pts: 0 };
        for (const cat of m.cats) {
          if      (cat === side) { records[team].W++; records[team].pts += 2; }
          else if (cat === "T")  { records[team].T++; records[team].pts += 1; }
          else                   { records[team].L++; }
        }
      }
    }
  }
  return records;
}

function rankTeams(records) {
  const teams = Object.keys(records);
  teams.sort((a, b) => {
    const ra = records[a], rb = records[b];
    if (rb.pts !== ra.pts) return rb.pts - ra.pts;
    return rb.W - ra.W;
  });
  const rank = {};
  teams.forEach((t, i) => { rank[t] = i + 1; });
  return rank;
}

function getWeekMovement(week, isLive) {
  if (isLive) return {};
  const recCurr  = computeStandingsThrough(week);
  const recPrev  = computeStandingsThrough(week - 1);
  const rankCurr = rankTeams(recCurr);
  const rankPrev = rankTeams(recPrev);
  const movement = {};
  for (const team of Object.keys(rankCurr)) {
    const prev = rankPrev[team];
    movement[team] = prev !== undefined ? prev - rankCurr[team] : 0;
  }
  return movement;
}

// ── Hot / Cold streaks ───────────────────────────────────────────────────────
function computeStreaks() {
  const completed = availWeeks.filter(w => !appData.weeks[String(w)].is_current);
  const rankHist  = {};
  completed.slice(-4).forEach(w => {
    (appData.weeks[String(w)].leaderboard || []).forEach((team, idx) => {
      if (!rankHist[team]) rankHist[team] = [];
      rankHist[team].push(idx + 1); // 1 = best rank
    });
  });
  const result = {};
  for (const [team, ranks] of Object.entries(rankHist)) {
    if (ranks.length < 3) continue;
    const r = ranks.slice(-3);
    if (r[0] > r[1] && r[1] > r[2]) result[team] = "🔥"; // rank # falling = improving
    else if (r[0] < r[1] && r[1] < r[2]) result[team] = "🧊"; // rank # rising = declining
  }
  return result;
}

// ── 1. Podium ────────────────────────────────────────────────────────────────
function renderPodium(wk) {
  const board = wk.leaderboard || [];
  if (board.length < 3) return "<p style='color:var(--text-2);text-align:center'>Not enough data</p>";

  const medals   = ["🥇","🥈","🥉"];
  const posClass = ["first","second","third"];
  const order    = [1, 0, 2];
  const streaks  = computeStreaks();

  return order.map(rank => {
    const name   = board[rank];
    const score  = (wk.pww[name] || 0).toFixed(1);
    const pos    = posClass[rank];
    const streak = streaks[name] ? `<span class="streak-badge">${streaks[name]}</span>` : "";

    return `
    <div class="podium-slot podium-${pos}">
      <div class="podium-info">
        ${logoImg(name, "podium-logo", pos === "first" ? 90 : pos === "second" ? 72 : 64)}
        <div class="podium-medal">${medals[rank]}</div>
        <div class="podium-name" title="${name}">${name}${streak}</div>
        <div class="podium-score">${score}</div>
      </div>
      <div class="podium-block podium-block-${pos}">${rank + 1}</div>
    </div>`;
  }).join("");
}

// ── 2. Stacked bar chart ─────────────────────────────────────────────────────
function renderStackedBars(wk, catContribs) {
  const board    = wk.leaderboard || [];
  const maxScore = wk.pww[board[0]] || 1;

  const barsHtml = board.map(name => {
    const total  = wk.pww[name] || 0;
    const frac   = Math.max(0, total / maxScore).toFixed(4);   // bar length as a share of the leader's
    const segs   = STAT_LABELS.map(stat => {
      const contrib = catContribs[name]?.[stat] || 0;
      const pct     = total > 0 ? (contrib / total * 100).toFixed(2) : 0;
      return `<div class="bar-seg" style="width:${pct}%;background:${CAT_COLORS[stat]}"
                   title="${stat}: ${contrib.toFixed(1)}"></div>`;
    }).join("");

    return `
    <div class="bar-row">
      <div class="bar-label">
        ${smLogoImg(name)}
        <span title="${name}">${shortName(name)}</span>
      </div>
      <div class="bar-track">
        <div class="bar-fill" style="--bar-frac:${frac}">${segs}</div>
        <span class="bar-score">${total.toFixed(0)}</span>
      </div>
    </div>`;
  }).join("");

  const legendHtml = STAT_LABELS.map(s =>
    `<span class="legend-item">
       <span class="legend-swatch" style="background:${CAT_COLORS[s]}"></span>${s}
     </span>`
  ).join("");

  document.getElementById("bars-container").innerHTML = barsHtml;
  document.getElementById("bars-legend").innerHTML    = legendHtml;
}

// ── 3. Stats heatmap table — sorted by league standings ──────────────────────
function renderStatsTable(wk, week) {
  const isLive      = wk.is_current;
  const standingsWk = isLive ? Math.max(...availWeeks.filter(w => w < week)) : week;
  const records     = computeStandingsThrough(standingsWk);
  const movement    = getWeekMovement(week, isLive);
  const streaks     = computeStreaks();
  const allTeams    = Object.keys(wk.stats || {});

  const ranked = [...allTeams].sort((a, b) => {
    const ra = records[a], rb = records[b];
    if (!ra && !rb) return 0;
    if (!ra) return 1;
    if (!rb) return -1;
    if (rb.pts !== ra.pts) return rb.pts - ra.pts;
    return rb.W - ra.W;
  });

  const colRange = {};
  STAT_LABELS.forEach(stat => {
    const vals     = ranked.map(t => Number(wk.stats[t]?.[stat]) || 0);
    colRange[stat] = { min: Math.min(...vals), max: Math.max(...vals) };
  });

  const header = `<thead><tr>
    <th class="th-rank">#</th>
    <th class="th-team">Team</th>
    <th class="th-pww">PWW</th>
    ${STAT_LABELS.map(s => `<th>${s}</th>`).join("")}
  </tr></thead>`;

  const rows = ranked.map((name, i) => {
    const pww   = (wk.pww[name] || 0).toFixed(1);
    const delta = movement[name];
    let mvBadge = "";
    if (delta > 0)      mvBadge = `<span class="mv-up">▲${delta}</span>`;
    else if (delta < 0) mvBadge = `<span class="mv-dn">▼${Math.abs(delta)}</span>`;

    const cells = STAT_LABELS.map(stat => {
      const raw          = wk.stats[name]?.[stat];
      const num          = Number(raw) || 0;
      const { min, max } = colRange[stat];
      const t            = (num - min) / (max - min || 1);
      const bg           = `hsl(${(t * 120).toFixed(0)}, 65%, 28%)`;
      return `<td style="background:${bg}">${fmtStat(stat, raw)}</td>`;
    }).join("");

    return `<tr>
      <td class="td-rank">${i + 1}</td>
      <td class="td-team">
        <div class="td-team-inner">
          ${smLogoImg(name)}
          <span title="${name}">${name}</span>
          ${mvBadge}${streaks[name] ? `<span class="streak-badge">${streaks[name]}</span>` : ""}
        </div>
      </td>
      <td class="td-pww">${pww}</td>
      ${cells}
    </tr>`;
  }).join("");

  return header + `<tbody>${rows}</tbody>`;
}

// ── 4. Matchups — head-to-head category score ────────────────────────────────
function renderMatchups(wk) {
  return wk.matchups.map(m => {
    const t1 = m.t1, t2 = m.t2;
    const stats1 = wk.stats[t1] ?? {}, stats2 = wk.stats[t2] ?? {};

    const t1w  = m.cats.filter(c => c === "1").length;
    const t2w  = m.cats.filter(c => c === "2").length;
    const ties = m.cats.filter(c => c === "T").length;
    const s1   = t1w + 0.5 * ties;
    const win1 = s1 > 6;
    const win2 = s1 < 6;

    const scoreLabel = `${t1w}–${t2w}`;
    const p1 = wk.pww?.[t1] || 0, p2 = wk.pww?.[t2] || 0;
    const pwwGap = wk.is_current
      ? `<div class="matchup-pww-gap">${p1.toFixed(1)} <span class="pww-gap-sep">pts vs</span> ${p2.toFixed(1)}</div>`
      : "";

    const pills = m.cats.map((c, i) => {
      const label = STAT_LABELS[i];
      const cls   = c === "1" ? "cat-1" : c === "2" ? "cat-2" : "cat-tie";
      return `<span class="cat-pill ${cls}"
                    title="${label}: ${fmtStat(label, stats1[label])} vs ${fmtStat(label, stats2[label])}">${label}</span>`;
    }).join("");

    return `
    <div class="matchup-card">
      <div class="matchup-teams">
        <div class="team-side ${win1 ? "winning" : ""}">
          ${logoImg(t1, "team-logo", 42)}
          <div class="team-info">
            <div class="team-name" title="${t1}">${t1}</div>
            <div class="team-cat-score">${t1w}</div>
          </div>
        </div>
        <div class="matchup-vs">${scoreLabel}</div>
        <div class="team-side team-side--right ${win2 ? "winning" : ""}">
          <div class="team-info">
            <div class="team-name" title="${t2}">${t2}</div>
            <div class="team-cat-score">${t2w}</div>
          </div>
          ${logoImg(t2, "team-logo", 42)}
        </div>
      </div>
      ${pwwGap}
      <div class="cat-strip">${pills}</div>
    </div>`;
  }).join("");
}

// ── 5. Category leaders ──────────────────────────────────────────────────────
function renderLeaders(wk) {
  return STAT_LABELS.map(stat => {
    const leader = wk.leaders?.[stat];
    if (!leader) return "";
    const val = wk.stats?.[leader]?.[stat];
    return `
    <div class="leader-tile">
      <div class="leader-stat">${stat}</div>
      ${logoImg(leader, "leader-logo", 34)}
      <div class="leader-team" title="${leader}">${shortName(leader)}</div>
      <div class="leader-value">${fmtStat(stat, val)}</div>
    </div>`;
  }).join("");
}

// ── 6. Radar / Spider chart ──────────────────────────────────────────────────
function renderRadarChart(wk) {
  const teams = Object.keys(wk.stats || {});
  if (!teams.length) return;

  const norm = {};
  teams.forEach(t => { norm[t] = {}; });
  STAT_LABELS.forEach(stat => {
    const vals = teams.map(t => Number(wk.stats[t][stat]) || 0);
    const min  = Math.min(...vals);
    const rng  = (Math.max(...vals) - min) || 1;
    teams.forEach(t => { norm[t][stat] = (Number(wk.stats[t][stat]) - min) / rng; });
  });

  const cx = 210, cy = 215, R = 165;
  const N   = STAT_LABELS.length;
  const ang = i => (2 * Math.PI * i / N) - Math.PI / 2;
  const pt  = (i, v) => [cx + v * R * Math.cos(ang(i)), cy + v * R * Math.sin(ang(i))];

  const gridRings = [0.25, 0.5, 0.75, 1.0].map(v => {
    const pts = STAT_LABELS.map((_, i) => pt(i, v).join(",")).join(" ");
    return `<polygon points="${pts}" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>`;
  }).join("");

  const axes = STAT_LABELS.map((s, i) => {
    const [x, y]   = pt(i, 1);
    const [lx, ly] = pt(i, 1.2);
    const cos       = Math.cos(ang(i));
    const anchor    = cos > 0.1 ? "start" : cos < -0.1 ? "end" : "middle";
    return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"
              stroke="rgba(255,255,255,0.12)" stroke-width="1"/>
            <text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}"
              dominant-baseline="central" font-size="11" fill="rgba(255,255,255,0.55)"
              font-family="sans-serif">${s}</text>`;
  }).join("");

  const someSelected = radarSelected.size > 0;
  const sortedTeams  = [...teams].sort();

  const polygons = sortedTeams.map(name => {
    const hue        = teamHue(name);
    const isSelected = radarSelected.has(name);
    const strokeOp   = !someSelected ? 0.65 : isSelected ? 1.0 : 0.1;
    const fillOp     = isSelected ? 0.18 : 0;
    const strokeW    = !someSelected ? 1.5 : isSelected ? 2.5 : 1;

    const pts = STAT_LABELS.map((s, i) => {
      const v = norm[name][s] * 0.92 + 0.04;
      return pt(i, v).map(n => n.toFixed(1)).join(",");
    }).join(" ");

    return `<polygon class="radar-poly" data-team="${name}" points="${pts}"
      fill="hsla(${hue},70%,60%,${fillOp})"
      stroke="hsl(${hue},70%,60%)"
      stroke-width="${strokeW}"
      stroke-opacity="${strokeOp}"
      style="cursor:pointer;transition:stroke-opacity 0.2s"/>`;
  }).join("");

  const legend = sortedTeams.map((name, i) => {
    const hue    = teamHue(name);
    const active = !someSelected || radarSelected.has(name);
    const ly     = 28 + i * 27;
    return `<g class="radar-legend-item" data-team="${name}" style="cursor:pointer">
      <rect x="430" y="${ly}" width="13" height="13" rx="2"
        fill="hsl(${hue},70%,60%)" opacity="${active ? 1 : 0.25}"/>
      <text x="450" y="${ly + 6}" dominant-baseline="central" font-size="12"
        fill="${active ? "#e6edf3" : "#484f58"}"
        font-family="sans-serif">${shortName(name)}</text>
    </g>`;
  }).join("");

  const svgH      = Math.max(440, 28 + sortedTeams.length * 27 + 20);
  const container = document.getElementById("radar-container");
  container.innerHTML = `<svg viewBox="0 0 680 ${svgH}"
    xmlns="http://www.w3.org/2000/svg" style="width:100%;max-height:${svgH}px">
    ${gridRings}${axes}${polygons}${legend}
  </svg>`;

  container.querySelectorAll(".radar-poly, .radar-legend-item").forEach(el => {
    el.addEventListener("click", () => {
      const name = el.dataset.team;
      if (radarSelected.has(name)) radarSelected.delete(name);
      else radarSelected.add(name);
      renderRadarChart(wk);
    });
  });
}

function teamHue(name) {
  let h = 0;
  for (const c of name) h = ((h * 31) + c.charCodeAt(0)) | 0;
  return Math.abs(h) % 360;
}

// ── Season-wide analytics helpers ────────────────────────────────────────────
function computeSOS() {
  const sos = {};
  for (const wk of availWeeks) {
    const weekObj = appData.weeks[String(wk)];
    if (!weekObj || weekObj.is_current) continue;
    for (const m of weekObj.matchups || []) {
      const pww = weekObj.pww || {};
      if (pww[m.t2] !== undefined) {
        if (!sos[m.t1]) sos[m.t1] = { total: 0, n: 0 };
        sos[m.t1].total += pww[m.t2]; sos[m.t1].n++;
      }
      if (pww[m.t1] !== undefined) {
        if (!sos[m.t2]) sos[m.t2] = { total: 0, n: 0 };
        sos[m.t2].total += pww[m.t1]; sos[m.t2].n++;
      }
    }
  }
  const result = {};
  for (const [t, d] of Object.entries(sos)) result[t] = d.n ? d.total / d.n : 0;
  return result;
}

function computeH2H() {
  // Tracks total category wins (not matchup wins) across all meetings
  // e.g. two meetings of 8-4 and 7-5 → 15-9
  const h2h = {};
  for (const wk of availWeeks) {
    const weekObj = appData.weeks[String(wk)];
    if (!weekObj || weekObj.is_current) continue;
    for (const m of weekObj.matchups || []) {
      const { t1, t2, cats } = m;
      [t1, t2].forEach(t => { if (!h2h[t]) h2h[t] = {}; });
      if (!h2h[t1][t2]) h2h[t1][t2] = { W: 0, L: 0 };
      if (!h2h[t2][t1]) h2h[t2][t1] = { W: 0, L: 0 };
      const t1cats = cats.filter(c => c === "1").length;
      const t2cats = cats.filter(c => c === "2").length;
      h2h[t1][t2].W += t1cats; h2h[t1][t2].L += t2cats;
      h2h[t2][t1].W += t2cats; h2h[t2][t1].L += t1cats;
    }
  }
  return h2h;
}

function computeCatWinRates() {
  const rates = {};
  for (const wk of availWeeks) {
    const weekObj = appData.weeks[String(wk)];
    if (!weekObj || weekObj.is_current) continue;
    for (const m of weekObj.matchups || []) {
      const { t1, t2, cats } = m;
      [t1, t2].forEach(t => {
        if (!rates[t]) { rates[t] = {}; STAT_LABELS.forEach(s => { rates[t][s] = { W: 0, L: 0, T: 0 }; }); }
      });
      cats.forEach((r, i) => {
        const s = STAT_LABELS[i];
        if      (r === "1") { rates[t1][s].W++; rates[t2][s].L++; }
        else if (r === "2") { rates[t1][s].L++; rates[t2][s].W++; }
        else                { rates[t1][s].T++; rates[t2][s].T++; }
      });
    }
  }
  return rates;
}

// ── Season page ──────────────────────────────────────────────────────────────
function renderSeasonPage() {
  const completedWeeks = availWeeks.filter(w => !appData.weeks[String(w)].is_current);
  const teamNames      = Object.keys(appData.teams);

  const ss = {};
  teamNames.forEach(name => {
    ss[name] = { first: 0, second: 0, third: 0, totalPww: 0, scores: [],
                 statTotals: {}, statCounts: {} };
    STAT_LABELS.forEach(s => { ss[name].statTotals[s] = 0; ss[name].statCounts[s] = 0; });
  });

  const weeklyResults = completedWeeks.map(w => {
    const wk    = appData.weeks[String(w)];
    const board = wk.leaderboard || [];
    const [first, second, third] = board;
    if (first  && ss[first])  ss[first].first++;
    if (second && ss[second]) ss[second].second++;
    if (third  && ss[third])  ss[third].third++;

    for (const [name, pww] of Object.entries(wk.pww || {})) {
      if (!ss[name]) continue;
      ss[name].totalPww += pww;
      ss[name].scores.push({ week: w, score: pww });
      STAT_LABELS.forEach(s => {
        const v = wk.stats?.[name]?.[s];
        if (v !== undefined) { ss[name].statTotals[s] += Number(v); ss[name].statCounts[s]++; }
      });
    }
    return { week: w, first, second, third };
  });

  const sorted = teamNames
    .filter(n => ss[n].scores.length > 0)
    .sort((a, b) => {
      if (ss[b].first  !== ss[a].first)  return ss[b].first  - ss[a].first;
      if (ss[b].second !== ss[a].second) return ss[b].second - ss[a].second;
      return ss[b].totalPww - ss[a].totalPww;
    });

  // Weekly results — horizontal card per week
  function wkrPlace(medal, team, pwwScore) {
    if (!team) return "";
    const score = pwwScore !== undefined ? `<span class="wkr-score">${fmtNum(pwwScore)}</span>` : "";
    const short  = team.length > 14 ? team.slice(0, 13) + "…" : team;
    return `<div class="wkr-place">
      <span class="wkr-medal">${medal}</span>
      ${smLogoImg(team)}
      <span class="wkr-name" title="${team}">${short}</span>
      ${score}
    </div>`;
  }

  const wkCards = weeklyResults.map(({ week, first, second, third }) => {
    const wkPww = appData.weeks[String(week)]?.pww || {};
    return `<div class="wkr-card">
      <div class="wkr-weeknum">Wk ${week}</div>
      <div class="wkr-places">
        ${wkrPlace("🥇", first,  wkPww[first])}
        ${wkrPlace("🥈", second, wkPww[second])}
        ${wkrPlace("🥉", third,  wkPww[third])}
      </div>
    </div>`;
  }).join("");

  const wkTable = `<div class="wkr-grid">${wkCards}</div>`;

  // Season summary (with SOS column)
  const sos      = computeSOS();
  const sosVals  = Object.values(sos);
  const sosMin   = Math.min(...sosVals), sosMax = Math.max(...sosVals);
  const streaks  = computeStreaks();

  const sumRows = sorted.map(name => {
    const t = ss[name];
    const n = t.scores.length;
    if (!n) return "";
    const best    = t.scores.reduce((a, b) => b.score > a.score ? b : a);
    const worst   = t.scores.reduce((a, b) => b.score < a.score ? b : a);
    const sosVal  = sos[name] || 0;
    const sosT    = (sosVal - sosMin) / (sosMax - sosMin || 1);
    const sosBg   = `hsl(${((1 - sosT) * 120).toFixed(0)}, 60%, 26%)`; // green = easy schedule, red = hard
    const streak  = streaks[name] ? `<span class="streak-badge">${streaks[name]}</span>` : "";
    return `<tr>
      <td class="td-team"><div class="td-team-inner">${smLogoImg(name)}<span title="${name}">${name}</span>${streak}</div></td>
      <td class="sn-medal sn-gold">${t.first}</td>
      <td class="sn-medal sn-silver">${t.second}</td>
      <td class="sn-medal sn-bronze">${t.third}</td>
      <td class="td-pww">${fmtNum(t.totalPww)}</td>
      <td class="td-rank">Wk ${best.week}</td>
      <td class="sn-best">${fmtNum(best.score)}</td>
      <td class="td-rank">Wk ${worst.week}</td>
      <td class="sn-worst">${fmtNum(worst.score)}</td>
      <td>${fmtNum(t.totalPww / n)}</td>
      <td style="background:${sosBg}" title="Avg opponent PWW score — lower means easier schedule">${fmtNum(sosVal)}</td>
    </tr>`;
  }).join("");

  const sumTable = `<table class="stats-table">
    <thead><tr>
      <th class="th-team">Team</th>
      <th title="1st place finishes">1st</th>
      <th title="2nd place finishes">2nd</th>
      <th title="3rd place finishes">3rd</th>
      <th>Total Pts</th>
      <th>Best Wk</th><th>Best Score</th>
      <th>Worst Wk</th><th>Worst Score</th>
      <th>Avg Score</th>
      <th title="Average opponent PWW score — lower = easier schedule (green), higher = harder (red)">Avg Opp</th>
    </tr></thead>
    <tbody>${sumRows}</tbody></table>`;

  // Cumulative stats
  const colRange = {};
  STAT_LABELS.forEach(stat => {
    const vals     = sorted.map(n => ss[n].statCounts[stat] > 0 ? ss[n].statTotals[stat] / ss[n].statCounts[stat] : 0);
    colRange[stat] = { min: Math.min(...vals), max: Math.max(...vals) };
  });

  const csRows = sorted.map(name => {
    const cells = STAT_LABELS.map(stat => {
      const avg          = ss[name].statCounts[stat] > 0 ? ss[name].statTotals[stat] / ss[name].statCounts[stat] : 0;
      const { min, max } = colRange[stat];
      const t            = (avg - min) / (max - min || 1);
      const bg           = `hsl(${(t * 120).toFixed(0)}, 65%, 28%)`;
      return `<td style="background:${bg}">${fmtStat(stat, avg)}</td>`;
    }).join("");
    return `<tr>
      <td class="td-team"><div class="td-team-inner">${smLogoImg(name)}<span title="${name}">${name}</span></div></td>
      ${cells}
    </tr>`;
  }).join("");

  const csTable = `<table class="stats-table">
    <thead><tr>
      <th class="th-team">Team</th>
      ${STAT_LABELS.map(s => `<th>${s}</th>`).join("")}
    </tr></thead>
    <tbody>${csRows}</tbody></table>`;

  // Head-to-head matrix
  const h2h     = computeH2H();
  const h2hRows = sorted.map(rowTeam => {
    const cells = sorted.map(colTeam => {
      if (rowTeam === colTeam) return `<td class="h2h-self">—</td>`;
      const r   = h2h[rowTeam]?.[colTeam];
      if (!r)   return `<td class="h2h-none">–</td>`;
      const cls = r.W > r.L ? "h2h-win" : r.W < r.L ? "h2h-loss" : "h2h-even";
      return `<td class="${cls}" title="${rowTeam} vs ${colTeam}">${r.W}–${r.L}</td>`;
    }).join("");
    return `<tr>
      <td class="td-team h2h-label"><div class="td-team-inner">${smLogoImg(rowTeam)}<span title="${rowTeam}">${shortName(rowTeam)}</span></div></td>
      ${cells}
    </tr>`;
  }).join("");
  const h2hHeaders = sorted.map(n =>
    `<th class="h2h-col-hdr" title="${n}">${smLogoImg(n)}</th>`).join("");
  const h2hTable = `<table class="stats-table h2h-table">
    <thead><tr><th class="th-team"></th>${h2hHeaders}</tr></thead>
    <tbody>${h2hRows}</tbody></table>`;

  // Category win rates heatmap
  const catRates  = computeCatWinRates();
  const cwrRows   = sorted.map(name => {
    const r = catRates[name] || {};
    const cells = STAT_LABELS.map(s => {
      const d = r[s] || { W: 0, L: 0, T: 0 };
      const total = d.W + d.L + d.T;
      if (!total) return `<td>–</td>`;
      const winPct = (d.W + 0.5 * d.T) / total;
      const bg = `hsl(${(winPct * 120).toFixed(0)}, 60%, 26%)`;
      return `<td style="background:${bg}" title="${s}: ${d.W}W-${d.L}L-${d.T}T">${Math.round(winPct * 100)}%</td>`;
    }).join("");
    return `<tr>
      <td class="td-team"><div class="td-team-inner">${smLogoImg(name)}<span title="${name}">${name}</span></div></td>
      ${cells}
    </tr>`;
  }).join("");
  const cwrTable = `<table class="stats-table">
    <thead><tr>
      <th class="th-team">Team</th>
      ${STAT_LABELS.map(s => `<th>${s}</th>`).join("")}
    </tr></thead>
    <tbody>${cwrRows}</tbody></table>`;

  document.getElementById("season-summary").innerHTML          = `<div class="table-wrap">${sumTable}</div>`;
  document.getElementById("season-h2h").innerHTML              = `<div class="table-wrap">${h2hTable}</div>`;
  document.getElementById("season-cat-rates").innerHTML        = `<div class="table-wrap">${cwrTable}</div>`;
  document.getElementById("season-cumulative-stats").innerHTML = `<div class="table-wrap">${csTable}</div>`;
  document.getElementById("season-weekly-results").innerHTML   = wkTable;

  renderLeaguePtsChart();
  renderAllPlay();
  renderOdds();
}

// ── Playoff odds (docs/odds-<season>.json, written by scripts/odds.py) ───────
const oddsCache = {};
const oddsPct = p => p == null ? "–" : p >= 0.9995 ? "100%" : p >= 0.995 ? ">99%" : p <= 0 ? "0%" : p < 0.005 ? "<1%" : Math.round(p * 100) + "%";

async function renderOdds() {
  const card = document.getElementById("odds-card"), season = curSeason;
  card.hidden = true;
  if (!season) return;
  if (!(season in oddsCache)) {
    try {
      const r = await fetch(`odds-${season}.json`, { cache: "no-cache" });
      oddsCache[season] = r.ok ? await r.json() : null;
    } catch (e) { oddsCache[season] = null; }
  }
  const o = oddsCache[season];
  if (!o || season !== curSeason || o.after_week >= o.last_week) return;

  const before = o.history[String(o.live ? o.after_week : o.after_week - 1)];
  const cell = p => p == null ? "–" : `<span class="odds-cell" style="--p:${p}">${oddsPct(p)}</span>`;
  const rows = Object.entries(o.odds)
    .sort((a, b) => b[1].playoffs - a[1].playoffs || a[1].avg_seed - b[1].avg_seed)
    .map(([t, v], i) => {
      const was = before && before[o.teams.indexOf(t)];
      const d = was == null ? 0 : Math.round((v.playoffs - was) * 100);
      return `<tr class="${i === 6 ? "odds-cut" : ""}">
        <td class="td-team"><div class="td-team-inner">${smLogoImg(t)}<span title="${t}">${t}</span></div></td>
        <td><div class="odds-main"><b>${oddsPct(v.playoffs)}</b><span class="odds-track"><i style="width:${v.playoffs * 100}%"></i></span></div></td>
        <td class="${d > 0 ? "odds-up" : d < 0 ? "odds-down" : ""}">${d > 0 ? "▲" + d : d < 0 ? "▼" + -d : "–"}</td>
        <td>${v.avg_seed.toFixed(1)}</td>
        <td>${cell(v.bye)}</td><td>${cell(v.title)}</td>
        <td>${oddsPct(v.if_win)}</td><td>${oddsPct(v.if_lose)}</td>
      </tr>`;
    }).join("");
  document.getElementById("odds-hint").innerHTML =
    `The rest of the season played out 20,000 times on the real schedule, using how each team has scored so far. Top 6 make it, top 2 get a bye. ` +
    `Change is in percentage points since ${o.live ? `the end of week ${o.after_week}` : "a week earlier"}. The last two columns are the playoff chances after a win or a loss in week ${o.week}.`;
  document.getElementById("odds-body").innerHTML = `<div class="table-wrap"><table class="stats-table odds-table">
    <thead><tr><th class="th-team">Team</th><th>Playoffs</th><th>Change</th><th>Avg finish</th><th>Bye</th><th>Title</th><th>Win wk ${o.week}</th><th>Lose wk ${o.week}</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
  card.hidden = false;
}

// ── Link to the newest Wrapped ───────────────────────────────────────────────
fetch("wrapped.json", { cache: "no-cache" }).then(r => r.ok ? r.json() : null).then(w => {
  if (!w) return;
  const a = document.getElementById("wrapped-banner");
  a.innerHTML = `<b>${w.edition === "full" ? "Season Wrapped" : "Half-Season Wrapped"}</b><span>Your team, reviewed by a referee who doesn't like you</span>`;
  a.hidden = false;
}).catch(() => {});

function teamBg(name) {
  if (!name) return "transparent";
  return `hsl(${teamHue(name)}, 30%, 20%)`;
}

// ── League points relative to average chart ──────────────────────────────────
function computeLeaguePtsData() {
  // Category-level points: win=2, tie=1, loss=0. Average = 12 pts/team/week.
  const cumulative = {};
  const data       = {};
  let completedCount = 0;

  for (const wk of availWeeks) {
    const weekObj = appData.weeks[String(wk)];
    if (!weekObj || weekObj.is_current) continue;
    completedCount++;

    for (const m of weekObj.matchups || []) {
      for (const [team, side] of [[m.t1, "1"], [m.t2, "2"]]) {
        if (!cumulative[team]) { cumulative[team] = 0; data[team] = [{ week: 0, relPts: 0 }]; }
        for (const cat of m.cats) {
          if      (cat === side) cumulative[team] += 2;
          else if (cat === "T")  cumulative[team] += 1;
        }
      }
    }

    const avg = completedCount * 12;
    for (const team of Object.keys(cumulative)) {
      data[team].push({ week: wk, relPts: cumulative[team] - avg });
    }
  }
  return data;
}

function spreadLabels(items, minGap, _yMin, yMax) {
  if (!items.length) return [];
  const arr = items.map(it => ({ ...it })).sort((a, b) => a.y - b.y);
  // Push down from top
  for (let i = 1; i < arr.length; i++) {
    if (arr[i].y < arr[i - 1].y + minGap) arr[i].y = arr[i - 1].y + minGap;
  }
  // If bottom overflows, push everything up
  if (arr[arr.length - 1].y > yMax) {
    arr[arr.length - 1].y = yMax;
    for (let i = arr.length - 2; i >= 0; i--) {
      if (arr[i].y > arr[i + 1].y - minGap) arr[i].y = arr[i + 1].y - minGap;
    }
  }
  return arr;
}

function renderLeaguePtsChart() {
  const data  = computeLeaguePtsData();
  const teams = Object.keys(data);
  if (!teams.length) return;

  // Y range
  let minY = 0, maxY = 0;
  for (const pts of Object.values(data))
    for (const p of pts) { minY = Math.min(minY, p.relPts); maxY = Math.max(maxY, p.relPts); }
  minY = Math.floor((minY - 5) / 10) * 10;
  maxY = Math.ceil( (maxY + 5) / 10) * 10;

  const maxWeek = Math.max(...teams.flatMap(t => data[t].map(p => p.week)));

  // Layout
  const vW = 1060;
  const cl = 48, cr = 800, ct = 28, cb = 430;
  const cW = cr - cl, cH = cb - ct;

  const xS = w  => cl + (w  / maxWeek) * cW;
  const yS = r  => cb - ((r - minY) / (maxY - minY)) * cH;

  // Grid + y-axis labels
  let grid = "";
  for (let y = minY; y <= maxY; y += 10) {
    const yp = yS(y).toFixed(1);
    const isZero = y === 0;
    grid += `<line x1="${cl}" y1="${yp}" x2="${cr}" y2="${yp}"
      stroke="${isZero ? "rgba(255,255,255,0.3)" : "rgba(255,255,255,0.06)"}"
      stroke-width="${isZero ? 1.5 : 1}"/>
    <text x="${cl - 5}" y="${yp}" text-anchor="end" dominant-baseline="central"
      font-size="10" fill="rgba(255,255,255,0.4)" font-family="sans-serif">${y}</text>`;
  }

  // X-axis labels
  let xLabels = "";
  for (let w = 1; w <= maxWeek; w++) {
    xLabels += `<text x="${xS(w).toFixed(1)}" y="${cb + 14}" text-anchor="middle"
      font-size="10" fill="rgba(255,255,255,0.4)" font-family="sans-serif">${w}</text>`;
  }

  const someSelected = linesSelected.size > 0;
  const sortedTeams  = [...teams].sort((a, b) => {
    const aLast = data[a][data[a].length - 1].relPts;
    const bLast = data[b][data[b].length - 1].relPts;
    return bLast - aLast;
  });

  // Lines
  const lines = sortedTeams.map(name => {
    const hue        = teamHue(name);
    const isSelected = linesSelected.has(name);
    const opacity    = !someSelected ? 0.7 : isSelected ? 1.0 : 0.07;
    const strokeW    = !someSelected ? 1.8 : isSelected ? 3 : 1;
    const pathD      = data[name].map((p, i) =>
      `${i === 0 ? "M" : "L"}${xS(p.week).toFixed(1)},${yS(p.relPts).toFixed(1)}`
    ).join(" ");
    return `<path class="league-line" data-team="${name}" d="${pathD}"
      fill="none" stroke="hsl(${hue},70%,60%)"
      stroke-width="${strokeW}" stroke-opacity="${opacity}"
      stroke-linejoin="round" stroke-linecap="round"
      style="cursor:pointer;transition:stroke-opacity 0.2s"/>`;
  }).join("");

  // Right-side labels with logos, spread to avoid overlap
  const clipDefs = sortedTeams.map(name => {
    const id = "cp-" + name.replace(/\W/g, "_");
    return `<clipPath id="${id}"><circle cx="11" cy="11" r="10"/></clipPath>`;
  }).join("");

  const desiredLabels = sortedTeams.map(name => {
    const last = data[name][data[name].length - 1];
    return { name, y: yS(last.relPts) };
  });
  const placed = spreadLabels(desiredLabels, 22, ct, cb);

  const rightLabelsHtml = placed.map(({ name, y }) => {
    const hue        = teamHue(name);
    const isSelected = linesSelected.has(name);
    const op         = !someSelected || isSelected ? 1 : 0.2;
    const logoUrl    = appData.teams?.[name]?.logo;
    const id         = "cp-" + name.replace(/\W/g, "_");
    const lastPt     = data[name][data[name].length - 1];
    const lineEndX   = xS(lastPt.week).toFixed(1);
    const lineEndY   = yS(lastPt.relPts).toFixed(1);

    const logoElem = logoUrl
      ? `<image href="${logoUrl}" x="${cr + 5}" y="${y - 11}" width="22" height="22" clip-path="url(#${id})"/>`
      : `<circle cx="${cr + 16}" cy="${y}" r="10" fill="hsl(${hue},70%,60%)"/>`;

    return `<g class="league-legend-item" data-team="${name}"
        style="cursor:pointer;opacity:${op}">
      <line x1="${lineEndX}" y1="${lineEndY}" x2="${cr + 4}" y2="${y.toFixed(1)}"
        stroke="hsl(${hue},70%,60%)" stroke-width="0.8" stroke-opacity="0.35"
        stroke-dasharray="3,2"/>
      ${logoElem}
      <text x="${cr + 30}" y="${y.toFixed(1)}" dominant-baseline="central"
        font-size="10.5" fill="hsl(${hue},75%,72%)"
        font-family="sans-serif" font-weight="600">${shortName(name)}</text>
    </g>`;
  }).join("");

  const svgH = cb + 25;
  const container = document.getElementById("season-lines-chart");
  container.innerHTML = `<svg viewBox="0 0 ${vW} ${svgH}"
    xmlns="http://www.w3.org/2000/svg" style="width:100%;display:block">
    <defs>${clipDefs}</defs>
    <text x="${cl + cW / 2}" y="14" text-anchor="middle" font-size="12"
      fill="rgba(255,255,255,0.45)" font-family="sans-serif">
      Cumulative League Points Relative to Par (avg = 12 pts/week)
    </text>
    ${grid}
    ${xLabels}
    <text x="${cl + cW / 2}" y="${cb + 28}" text-anchor="middle" font-size="11"
      fill="rgba(255,255,255,0.3)" font-family="sans-serif">Week</text>
    ${lines}
    ${rightLabelsHtml}
  </svg>`;

  container.querySelectorAll(".league-line, .league-legend-item").forEach(el => {
    el.addEventListener("click", () => {
      const name = el.dataset.team;
      if (linesSelected.has(name)) linesSelected.delete(name);
      else linesSelected.add(name);
      renderLeaguePtsChart();
    });
  });
}

// ── All-play standings ───────────────────────────────────────────────────────
// Computation lives in allplay.js (shared with tests/allplay.test.js). One card, two measures
// from the same result: matchup level (W-L-T of matchups) and category level (share of the 24
// points per matchup), switched by the Matchups / Categories toggle.
let apView    = "luck";   // "luck" | "schedule"
let apMeasure = "match";  // "match" | "cat"
let apLive    = false;    // include the week in progress
let apLast    = null;

const AP_IDS = { chart: "ap-chart", legend: "ap-legend", table: "ap-table", tip: "ap-tip", clip: "apc" };
const AP_MEASURES = {
  match: {
    all: "allPct", act: "actPct", delta: "delta", opp: "oppAll", recAll: "all", recAct: "actual",
    decimals: 0, zoom: false, deltaFull: 0.35, oppFull: 0.25, deltaHead: "Δ Win%",
    xTitle: "All-play win %", yLuck: "Actual win %", yOpp: "Opp all-play %",
    actualTip: "Real weekly matchup results", allTip: "Every week against all 11 other teams",
    note: "Ranked by all-play %. A matchup is won by winning more categories; ties count as half.",
  },
  cat: {
    all: "allCatPct", act: "actCatPct", delta: "deltaCat", opp: "oppAllCat", recAll: "allCat", recAct: "actCat",
    decimals: 1, zoom: true, deltaFull: 0.10, oppFull: 0.08, deltaHead: "Δ Cat%",
    xTitle: "All-play category share", yLuck: "Actual category share", yOpp: "Opp all-play category share",
    actualTip: "Categories won-lost-tied in your real matchups", allTip: "Categories won-lost-tied against all 11 other teams, every week",
    note: "Ranked by all-play category share: the share of the 24 points on offer in each matchup (2 per category won, 1 per tie), against every team, every week. A 12-0 win counts as 100%, a 5-4 win with 3 ties as 54%.",
  },
};

function initAllPlayControls() {
  const seg = (sel, set) => document.querySelectorAll(sel).forEach(btn => btn.addEventListener("click", () => {
    set(btn.dataset.view);
    document.querySelectorAll(sel).forEach(b => {
      b.classList.toggle("ap-seg-active", b === btn);
      b.setAttribute("aria-pressed", String(b === btn));
    });
    renderAllPlayViews();
  }));
  seg(".ap-seg-btn", v => { apView = v; });
  seg(".ap-meas-btn", v => { apMeasure = v; });
  const live = document.getElementById("ap-live");
  if (live) live.addEventListener("change", () => { apLive = live.checked; renderAllPlay(); });
  let t = null;
  window.addEventListener("resize", () => {
    clearTimeout(t);
    t = setTimeout(() => { if (activeTab === "season" && apLast) renderAllPlayChart(apLast); }, 150);
  });
}

function renderAllPlay() {
  if (typeof AllPlay === "undefined") return;
  const hasLive = availWeeks.some(w => appData.weeks[String(w)].is_current);
  document.getElementById("ap-live-wrap").hidden = !hasLive;
  apLast = AllPlay.compute(appData.weeks, {
    includeCurrent: apLive && hasLive,
    goalieMin: appData.meta && appData.meta.goalie_min,
  });
  renderAllPlayViews();
}

function renderAllPlayViews() {
  renderAllPlayChart(apLast);
  renderAllPlayTable(apLast);
  renderAllPlaySides(apLast);
}

// Luckiest / unluckiest boards either side of the chart. CSS shows them only on screens wide
// enough to fit both beside the chart; phones get the table's Δ column instead.
const AP_SIDE_N = 3;
function renderAllPlaySides(res) {
  const cfg = Object.assign({}, AP_IDS, AP_MEASURES[apMeasure]);
  const lucky = document.getElementById("ap-lucky"), unlucky = document.getElementById("ap-unlucky");
  if (!lucky || !unlucky) return;
  const rows = (res ? apRows(res, cfg) : []).filter(r => r[cfg.delta] != null && r[cfg.act] != null);
  const cats = cfg.recAct === "actCat";
  // Δ as something you can count: wins (matchups) or points of the 24 (categories) above or
  // below the all-play pace, over the weeks played
  const swing = r => {
    const rec = r[cfg.recAct], n = rec.W + rec.L + rec.T;
    return -r[cfg.delta] * (cats ? 2 * n : n);
  };
  const unit = cats ? "pts" : "wins";
  const fmt = v => (v > 0 ? "+" : "−") + Math.abs(v).toFixed(1);
  const entry = (r, i, kind) => {
    const s = swing(r);
    return `<li class="ap-luck-row">
        <span class="ap-luck-rank">${kind === "lucky" ? (i === 0 ? "🍀" : "☘️") : (i === 0 ? "🐈‍⬛" : "🌧️")}</span>
        ${smLogoImg(r.team)}
        <span class="ap-luck-team">
          <span class="ap-luck-name" title="${apEsc(r.team)}">${apEsc(r.team)}</span>
          <small>Actual ${apPct(r[cfg.act], cfg.decimals)} · All-play ${apPct(r[cfg.all], cfg.decimals)}</small>
        </span>
        <span class="ap-luck-swing" title="${kind === "lucky" ? "More" : "Fewer"} ${unit} than the all-play pace">${fmt(s)}<small>${unit}</small></span>
      </li>`;
  };
  const board = (kind, list) => {
    const lk = kind === "lucky";
    const body = list.length
      ? `<ol class="ap-luck-list">${list.map((r, i) => entry(r, i, kind)).join("")}</ol>`
      : `<p class="ap-note">${lk ? "Nobody's riding their luck yet." : "Nobody's been hard done by yet."}</p>`;
    return `<h3 class="ap-luck-title">${lk ? "🍀 Luckiest" : "🐈‍⬛ Unluckiest"}</h3>
      <p class="ap-luck-sub">${lk ? "Winning more than their all-play says they should" : "Doing the work and not getting paid"}</p>
      ${body}`;
  };
  const byDelta = [...rows].sort((a, b) => a[cfg.delta] - b[cfg.delta] || a.team.localeCompare(b.team));
  lucky.innerHTML   = rows.length ? board("lucky",   byDelta.filter(r => r[cfg.delta] < -0.0005).slice(0, AP_SIDE_N)) : "";
  unlucky.innerHTML = rows.length ? board("unlucky", byDelta.reverse().filter(r => r[cfg.delta] > 0.0005).slice(0, AP_SIDE_N)) : "";
}

const apEsc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const apPct = (v, d = 0) => v == null ? "–" : (v * 100).toFixed(d) + "%";
const apRec = r => `${r.W}-${r.L}-${r.T}`;
const apDelta = d => d == null ? "–" : (d > 0 ? "+" : d < 0 ? "−" : "") + Math.abs(d * 100).toFixed(1);
// short chart label: no emoji, at most `max` characters (14 on desktop, 11 on phones)
const apLabel = (name, max = 14) => {
  const s = String(name).replace(/[^\p{L}\p{N}'’ .&-]/gu, "").replace(/\s+/g, " ").trim() || String(name);
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
};
const apInitials = name => apLabel(name).split(" ").filter(Boolean).map(w => w[0]).slice(0, 2).join("").toUpperCase();
// rows ranked by this card's all-play measure
const apRows = (res, cfg) => [...res.rows]
  .filter(r => r[cfg.all] != null)
  .sort((a, b) => (b[cfg.all] - a[cfg.all]) || ((b[cfg.act] ?? 0) - (a[cfg.act] ?? 0)) || a.team.localeCompare(b.team))
  .map((r, i) => Object.assign({}, r, { cardRank: i + 1 }));

function renderAllPlayChart(res) {
  const cfg = Object.assign({}, AP_IDS, AP_MEASURES[apMeasure]);
  const box = document.getElementById(cfg.chart);
  const legend = document.getElementById(cfg.legend);
  if (!box) return;
  const rowsAll = res ? apRows(res, cfg) : [];
  if (!rowsAll.length) {
    box.innerHTML = `<p class="ap-note" style="text-align:center;padding:24px 0">No finished weeks yet. Tick “Include this week so far” to see the week in progress.</p>`;
    legend.innerHTML = "";
    return;
  }

  const luck  = apView === "luck";
  const phone = (box.clientWidth || 600) < 480;
  const yv = r => luck ? r[cfg.act] : r[cfg.opp];
  const rows = rowsAll.filter(r => yv(r) != null);

  // Square plot, same scale on both axes. Matchup level shows 0-100%. Category shares sit
  // close to 50%, so that card zooms to the widest spread from 50% on either axis.
  let half = 0.5;
  if (cfg.zoom) {
    const spread = Math.max(0.05, ...rows.flatMap(r => [Math.abs(r[cfg.all] - 0.5), Math.abs(yv(r) - 0.5)]));
    half = Math.min(0.5, Math.ceil((spread + 0.005) / 0.05) * 0.05);
  }
  const lo = 0.5 - half * 1.12, hi = 0.5 + half * 1.12;
  const P = phone ? 300 : 440, L = phone ? 44 : 54, R = 14, T = 12, B = phone ? 40 : 44;
  const W = L + P + R, H = T + P + B;
  const xs = v => L + (v - lo) / (hi - lo) * P;
  const ys = v => T + P - (v - lo) / (hi - lo) * P;
  const rad = phone ? 9 : 11;
  const fs  = phone ? 9.5 : 10.5;
  const step = half >= 0.4 ? (phone ? 0.2 : 0.1) : half >= 0.2 ? (phone ? 0.1 : 0.05) : (phone ? 0.05 : 0.025);

  // zones
  const x0 = L, x1 = L + P, y0 = T, y1 = T + P;
  const zone = (pts, col) => `<polygon points="${pts.map(p => p.join(",")).join(" ")}" style="fill:var(${col});fill-opacity:0.09"/>`;
  let zones, ref;
  if (luck) {
    // y = x runs corner to corner because both axes share one scale
    zones = zone([[x0, y1], [x0, y0], [x1, y0]], "--win") + zone([[x0, y1], [x1, y1], [x1, y0]], "--loss");
    ref = `<line class="ap-ref" x1="${x0}" y1="${y1}" x2="${x1}" y2="${y0}"/>`;
  } else {
    const y50 = ys(0.5);
    zones = zone([[x0, y0], [x1, y0], [x1, y50], [x0, y50]], "--loss") + zone([[x0, y50], [x1, y50], [x1, y1], [x0, y1]], "--win");
    ref = `<line class="ap-ref" x1="${x0}" y1="${y50}" x2="${x1}" y2="${y50}"/>`;
  }

  // grid and ticks, at multiples of the step inside the range
  let grid = "";
  const tickDec = step < 0.05 ? 1 : 0;
  for (let k = Math.ceil((0.5 - half) / step - 1e-9); k * step <= 0.5 + half + 1e-9; k++) {
    const v = k * step;
    const gx = xs(v).toFixed(1), gy = ys(v).toFixed(1), lab = (v * 100).toFixed(tickDec) + "%";
    grid += `<line class="ap-grid" x1="${gx}" y1="${y0}" x2="${gx}" y2="${y1}"/>
      <line class="ap-grid" x1="${x0}" y1="${gy}" x2="${x1}" y2="${gy}"/>
      <text class="ap-tick" x="${gx}" y="${y1 + 14}" text-anchor="middle">${lab}</text>
      <text class="ap-tick" x="${x0 - 5}" y="${gy}" text-anchor="end" dominant-baseline="central">${lab}</text>`;
  }
  const yTitle = luck ? cfg.yLuck : cfg.yOpp;
  const titles = `<text class="ap-axis-title" x="${L + P / 2}" y="${H - 6}" text-anchor="middle">${cfg.xTitle}</text>
    <text class="ap-axis-title" transform="translate(${phone ? 10 : 12},${T + P / 2}) rotate(-90)" text-anchor="middle">${yTitle}</text>`;

  // points; fan out teams that land on (nearly) the same spot
  const pts = rows.map(r => ({ r, x: xs(r[cfg.all]), y: ys(yv(r)) }));
  const clusters = [];
  for (const p of pts) {
    const c = clusters.find(c => Math.hypot(c.x - p.x, c.y - p.y) < rad * 1.3);
    if (c) c.items.push(p); else clusters.push({ x: p.x, y: p.y, items: [p] });
  }
  for (const c of clusters) {
    const k = c.items.length;
    if (k < 2) continue;
    const d = rad * (k === 2 ? 1.05 : k <= 4 ? 1.35 : 1.7);
    c.items.forEach((p, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / k;
      p.x = Math.min(x1 + rad, Math.max(x0 - rad, c.x + Math.cos(a) * d));
      p.y = Math.min(y1 + rad, Math.max(y0 - rad, c.y + Math.sin(a) * d));
    });
  }

  // labels: right, left, above, below - first spot that is clear; else no label
  const boxes = pts.map(p => [p.x - rad, p.y - rad, p.x + rad, p.y + rad]);
  const hit = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
  const placed = [];
  const labels = pts.map((p, i) => {
    const text = apLabel(p.r.team, phone ? 11 : 14), w = text.length * fs * 0.56, h = fs + 2;
    const opts = [
      [p.x + rad + 3, p.y - h / 2],
      [p.x - rad - 3 - w, p.y - h / 2],
      [p.x - w / 2, p.y - rad - 3 - h],
      [p.x - w / 2, p.y + rad + 3],
    ];
    for (const [lx, ly] of opts) {
      const bx = [lx, ly, lx + w, ly + h];
      if (bx[0] < x0 || bx[2] > x1 + R || bx[1] < y0 - 4 || bx[3] > y1) continue;
      if (placed.some(b => hit(b, bx))) continue;
      if (boxes.some((b, j) => j !== i && hit(b, bx))) continue;
      placed.push(bx);
      return `<text class="ap-label" x="${lx.toFixed(1)}" y="${(ly + h / 2).toFixed(1)}" dominant-baseline="central">${apEsc(text)}</text>`;
    }
    return "";
  }).join("");

  const dec = cfg.decimals;
  const defs = pts.map((p, i) => `<clipPath id="${cfg.clip}-${i}"><circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${rad}"/></clipPath>`).join("");
  const marks = pts.map((p, i) => {
    const r = p.r, logo = appData.teams?.[r.team]?.logo;
    const face = logo
      ? `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${rad}" style="fill:var(--surface-2)"/>
         <image href="${apEsc(logo)}" x="${(p.x - rad).toFixed(1)}" y="${(p.y - rad).toFixed(1)}" width="${rad * 2}" height="${rad * 2}" clip-path="url(#${cfg.clip}-${i})" preserveAspectRatio="xMidYMid slice"/>`
      : `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${rad}" fill="hsl(${teamHue(r.team)},60%,60%)"/>
         <text class="ap-ini" x="${p.x.toFixed(1)}" y="${p.y.toFixed(1)}" text-anchor="middle" dominant-baseline="central">${apEsc(apInitials(r.team))}</text>`;
    const tip = `${r.team}: actual ${apRec(r[cfg.recAct])} (${apPct(r[cfg.act], dec)}), all-play ${apRec(r[cfg.recAll])} (${apPct(r[cfg.all], dec)}), Δ ${apDelta(r[cfg.delta])}, opp all-play ${apPct(r[cfg.opp], dec)}`;
    return `<g class="ap-pt" tabindex="0" data-i="${i}"><title>${apEsc(tip)}</title>${face}<circle class="ap-ring" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${rad}"/></g>`;
  }).join("");

  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img"
      aria-label="${apEsc(cfg.xTitle)} against ${apEsc(yTitle)}">
    <defs>${defs}</defs>${zones}${grid}${ref}${labels}${marks}${titles}</svg>
    <div class="ap-tip" id="${cfg.tip}" hidden></div>`;

  // hover / tap / keyboard: exact numbers
  const tipEl = document.getElementById(cfg.tip);
  const show = g => {
    const p = pts[Number(g.dataset.i)], r = p.r, sc = box.clientWidth / W;
    tipEl.innerHTML = `<b>${apEsc(r.team)}</b>
      Actual <span>${apRec(r[cfg.recAct])} · ${apPct(r[cfg.act], dec)}</span><br>
      All-play <span>${apRec(r[cfg.recAll])} · ${apPct(r[cfg.all], dec)}</span><br>
      ${cfg.deltaHead} <span>${apDelta(r[cfg.delta])}</span> · Opp all-play <span>${apPct(r[cfg.opp], dec)}</span>`;
    tipEl.hidden = false;
    const tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
    let left = p.x * sc + rad * sc + 8, top = p.y * sc - th / 2;
    if (left + tw > box.clientWidth) left = p.x * sc - rad * sc - 8 - tw;
    tipEl.style.left = Math.max(0, left) + "px";
    tipEl.style.top = Math.max(0, Math.min(box.clientHeight - th, top)) + "px";
  };
  const hide = () => { tipEl.hidden = true; };
  box.querySelectorAll(".ap-pt").forEach(g => {
    g.addEventListener("mouseenter", () => show(g));
    g.addEventListener("focus", () => show(g));
    g.addEventListener("click", () => show(g));
    g.addEventListener("mouseleave", hide);
    g.addEventListener("blur", hide);
  });

  legend.innerHTML = luck
    ? `<span><i class="ap-sw" style="background:color-mix(in srgb, var(--win) 22%, transparent)"></i>Lucky: record beats play</span>
       <span><i class="ap-sw" style="background:color-mix(in srgb, var(--loss) 22%, transparent)"></i>Unlucky: record trails play</span>
       <span><i class="ap-sw-line"></i>Record matches play</span>`
    : `<span><i class="ap-sw" style="background:color-mix(in srgb, var(--loss) 22%, transparent)"></i>Tough schedule</span>
       <span><i class="ap-sw" style="background:color-mix(in srgb, var(--win) 22%, transparent)"></i>Soft schedule</span>
       <span><i class="ap-sw-line"></i>50% = average opponent</span>`;
}

function renderAllPlayTable(res) {
  const cfg = Object.assign({}, AP_IDS, AP_MEASURES[apMeasure]);
  const el = document.getElementById(cfg.table);
  if (!el) return;
  const rowsAll = res ? apRows(res, cfg) : [];
  if (!rowsAll.length) { el.innerHTML = ""; return; }
  const dec = cfg.decimals;
  // subtle tint: green = lucky / soft schedule, red = unlucky / tough
  const tint = (v, full) => {
    if (v == null || Math.abs(v) < 0.005) return "";
    const a = Math.round(Math.min(1, Math.abs(v) / full) * 30);
    return `background:color-mix(in srgb, var(${v > 0 ? "--loss" : "--win"}) ${a}%, transparent)`;
  };
  const rows = rowsAll.map(r => `<tr>
      <td class="ap-rank">${r.cardRank}</td>
      <td class="td-team"><div class="td-team-inner">${smLogoImg(r.team)}<span title="${apEsc(r.team)}">${apEsc(r.team)}</span></div></td>
      <td class="ap-num">${r[cfg.act] == null ? "–" : apRec(r[cfg.recAct])}<small>${apPct(r[cfg.act], dec)}</small></td>
      <td class="ap-num">${apRec(r[cfg.recAll])}<small>${apPct(r[cfg.all], dec)}</small></td>
      <td class="ap-num" style="${tint(r[cfg.delta], cfg.deltaFull)}" title="All-play minus actual, in percentage points: positive = unlucky">${apDelta(r[cfg.delta])}</td>
      <td class="ap-num" style="${tint(r[cfg.opp] == null ? null : r[cfg.opp] - 0.5, cfg.oppFull)}" title="Average all-play share of your opponents in the weeks they played you">${apPct(r[cfg.opp], dec)}</td>
    </tr>`).join("");
  const ws = res.weeks, cur = ws.filter(w => appData.weeks[String(w)]?.is_current);
  const span = ws.length ? (ws.length > 1 ? `Weeks ${ws[0]}–${ws[ws.length - 1]}` : `Week ${ws[0]}`) : "";
  el.innerHTML = `<table class="stats-table ap-table">
      <thead><tr>
        <th class="th-rank">#</th><th class="th-team">Team</th>
        <th title="${apEsc(cfg.actualTip)}">Actual</th>
        <th title="${apEsc(cfg.allTip)}">All-play</th>
        <th title="All-play minus actual, in percentage points. Positive = unlucky">${cfg.deltaHead}</th>
        <th title="Strength of schedule: average all-play share of your opponents the week they played you. Above 50% = tough">Opp all-play</th>
      </tr></thead><tbody>${rows}</tbody></table>
    <p class="ap-note">${span}${cur.length ? ` (week ${cur[0]} so far)` : ""}. ${cfg.note}${appData.meta && appData.meta.goalie_min ? ` A team with fewer than ${appData.meta.goalie_min} goalie appearances in a week forfeits the goalie categories, as on Yahoo.` : ""}</p>`;
}

// ── The week's race, day by day (Weekly tab) ────────────────────────────────
// Who led the week's PWW score after each day. Computation lives in daily.js (shared with
// tests/daily.test.js); the last day is the published score, so lines end on the podium.
let raceView     = "score";     // "score" | "rank"
let raceSelected = new Set();
let raceLast     = null;

function initRaceControls() {
  document.querySelectorAll(".race-seg-btn").forEach(btn => btn.addEventListener("click", () => {
    raceView = btn.dataset.view;
    document.querySelectorAll(".race-seg-btn").forEach(b => {
      b.classList.toggle("ap-seg-active", b === btn);
      b.setAttribute("aria-pressed", String(b === btn));
    });
    renderRaceChart();
  }));
  let t = null;
  window.addEventListener("resize", () => {
    clearTimeout(t);
    t = setTimeout(() => { if (activeTab === "weekly" && raceLast) renderRaceChart(); }, 150);
  });
}

function renderWeekRace(wk) {
  const card = document.getElementById("race-card");
  if (!card) return;
  raceLast = (typeof DailyRace !== "undefined") ? DailyRace.compute(wk, { cats: STAT_LABELS, weights: CAT_WEIGHTS }) : null;
  card.hidden = !raceLast;          // seasons fetched before daily totals existed have none
  if (raceLast) renderRaceChart();
}

function renderRaceChart() {
  const box = document.getElementById("race-chart");
  const res = raceLast;
  if (!box || !res) return;
  const days = res.days, teams = res.teams, n = days.length;
  const rankMode = raceView === "rank";
  const phone = (box.clientWidth || window.innerWidth || 800) < 560;

  // layout
  const W = phone ? 420 : 1000, H = phone ? 400 : 440;
  const L = rankMode ? 26 : 38, R = phone ? 34 : 210, T = 16, B = 32;
  const x0 = L + 14, x1 = W - R - 10, y0 = T, y1 = H - B;
  const xs = i => n === 1 ? (x0 + x1) / 2 : x0 + (i / (n - 1)) * (x1 - x0);
  const val = (d, t) => rankMode ? d.rank[t] : d.score[t];

  let ys, grid = "";
  if (rankMode) {
    const yMax = Math.max(2, teams.length);
    ys = v => y0 + 8 + ((v - 1) / (yMax - 1)) * (y1 - y0 - 16);      // 1st at the top
    for (let r = 1; r <= yMax; r++) {
      const y = ys(r).toFixed(1);
      grid += `<line class="race-grid" x1="${x0 - 14}" y1="${y}" x2="${x1 + 10}" y2="${y}"/>
        <text class="race-tick" x="${x0 - 20}" y="${y}" text-anchor="end" dominant-baseline="central">${r}</text>`;
    }
  } else {
    const top = Math.max(200, Math.ceil(Math.max(...days.flatMap(d => teams.map(t => d.score[t]))) / 100) * 100);
    ys = v => y1 - (v / top) * (y1 - y0);
    const step = top <= 600 ? 100 : 200;
    for (let v = 0; v <= top; v += step) {
      const y = ys(v).toFixed(1);
      grid += `<line class="race-grid" x1="${x0 - 14}" y1="${y}" x2="${x1 + 10}" y2="${y}"/>
        <text class="race-tick" x="${x0 - 20}" y="${y}" text-anchor="end" dominant-baseline="central">${v}</text>`;
    }
  }

  const fmtDay = (d, long) => new Date(d.date + "T12:00:00Z").toLocaleDateString("en-AU",
    long ? { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" }
         : { weekday: "short", day: "numeric", timeZone: "UTC" });
  const xLabels = days.map((d, i) =>
    `<text class="race-tick" x="${xs(i).toFixed(1)}" y="${y1 + 16}" text-anchor="middle">${fmtDay(d)}</text>` +
    // the live week's last day is still being played: say so under its date
    (i === n - 1 && !d.final   // final is false only on the live week's last day
      ? `<text class="race-tick race-sofar" x="${xs(i).toFixed(1)}" y="${y1 + 29}" text-anchor="middle">so far</text>` : "")).join("");

  // lines, drawn leader last so it sits on top
  const lastD = days[n - 1];
  const some = raceSelected.size > 0;
  const order = [...teams].sort((a, b) => lastD.rank[a] - lastD.rank[b]);
  const lines = [...order].reverse().map(name => {
    const hue = teamHue(name), on = raceSelected.has(name);
    const op = !some ? 0.9 : on ? 1 : 0.1, sw = !some ? 2.2 : on ? 3.4 : 1.2;
    const pts = days.map((d, i) => [xs(i), ys(val(d, name))]);
    const path = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    const marks = pts.map(p => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="${on ? 3.6 : 2.8}" fill="hsl(${hue},70%,60%)"/>`).join("");
    return `<g class="race-line" data-team="${apEsc(name)}" style="opacity:${op}">
      <title>${apEsc(name)}</title>
      <path d="${path}" fill="none" stroke="hsl(${hue},70%,60%)" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round"/>
      ${marks}</g>`;
  }).join("");

  // end labels: logo, and on wide screens the name and current score, spread so none overlap
  const want = order.map(name => ({ name, y: ys(val(lastD, name)) }));
  const placed = spreadLabels(want, phone ? 19 : 22, y0, y1 + 6);
  const rr = phone ? 9 : 10, cx = x1 + 20 + rr;
  const defs = placed.map(({ y }, i) => `<clipPath id="rcp-${i}"><circle cx="${cx}" cy="${y.toFixed(1)}" r="${rr}"/></clipPath>`).join("");
  const ends = placed.map(({ name, y }, i) => {
    const hue = teamHue(name), on = raceSelected.has(name);
    const op = !some || on ? 1 : 0.25;
    const logo = appData.teams?.[name]?.logo;
    const face = logo
      ? `<circle cx="${cx}" cy="${y.toFixed(1)}" r="${rr}" style="fill:var(--surface-2)"/>
         <image href="${apEsc(logo)}" x="${cx - rr}" y="${(y - rr).toFixed(1)}" width="${rr * 2}" height="${rr * 2}" clip-path="url(#rcp-${i})" preserveAspectRatio="xMidYMid slice"/>`
      : `<circle cx="${cx}" cy="${y.toFixed(1)}" r="${rr}" fill="hsl(${hue},60%,60%)"/>`;
    const txt = phone ? "" : `<text class="race-name" x="${cx + rr + 6}" y="${y.toFixed(1)}" dominant-baseline="central" fill="hsl(${hue},75%,72%)">${apEsc(shortName(name))} <tspan class="race-score">${fmtNum(lastD.score[name])}</tspan></text>`;
    return `<g class="race-end" data-team="${apEsc(name)}" style="opacity:${op}">
      <line x1="${xs(n - 1).toFixed(1)}" y1="${ys(val(lastD, name)).toFixed(1)}" x2="${cx - rr}" y2="${y.toFixed(1)}" stroke="hsl(${hue},70%,60%)" stroke-width="0.8" stroke-opacity="0.4" stroke-dasharray="3 2"/>
      ${face}${txt}</g>`;
  }).join("");

  // one invisible column per day for hover / tap
  const half = n > 1 ? (x1 - x0) / (n - 1) / 2 : 40;
  const hits = days.map((d, i) => `<rect class="race-hit" data-i="${i}" x="${(xs(i) - half).toFixed(1)}" y="${y0}" width="${(half * 2).toFixed(1)}" height="${y1 - y0}"/>`).join("");

  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img"
      aria-label="${rankMode ? "Position in the week's PWW standings after each day" : "PWW score built up through each day of the week"}">
    <defs>${defs}</defs>${grid}${xLabels}
    <line class="race-guide" id="race-guide" x1="0" y1="${y0}" x2="0" y2="${y1}" visibility="hidden"/>
    ${hits}${lines}${ends}</svg>
    <div class="race-tip" id="race-tip" hidden></div>`;

  // highlight on click
  box.querySelectorAll(".race-line, .race-end").forEach(el => el.addEventListener("click", () => {
    const name = el.dataset.team;
    if (raceSelected.has(name)) raceSelected.delete(name); else raceSelected.add(name);
    renderRaceChart();
  }));

  // the day's leaderboard on hover / tap
  const tip = document.getElementById("race-tip"), guide = document.getElementById("race-guide");
  const showDay = i => {
    const d = days[i], before = i ? days[i - 1] : null, sc = box.clientWidth / W;
    const rows = [...teams].sort((a, b) => d.rank[a] - d.rank[b]).map(t => {
      const mv = before ? before.rank[t] - d.rank[t] : 0;
      const arrow = mv > 0 ? `▲${mv}` : mv < 0 ? `▼${-mv}` : "";
      return `<div class="race-row${raceSelected.has(t) ? " race-on" : ""}"><span>${d.rank[t]}</span>${apEsc(shortName(t))}<span>${fmtNum(d.score[t])}</span><span class="${mv > 0 ? "race-up" : mv < 0 ? "race-down" : ""}">${arrow}</span></div>`;
    }).join("");
    const state = i < n - 1 ? "" : d.final ? " · final" : " · so far";
    tip.innerHTML = `<b>After ${fmtDay(d, true)}${state}</b>${rows}`;
    tip.hidden = false;
    guide.setAttribute("x1", xs(i)); guide.setAttribute("x2", xs(i)); guide.setAttribute("visibility", "visible");
    const tw = tip.offsetWidth;
    let left = xs(i) * sc + 14;
    if (left + tw > box.clientWidth) left = xs(i) * sc - 14 - tw;
    tip.style.left = Math.max(0, left) + "px";
    tip.style.top = (y0 * sc) + "px";
  };
  const hideDay = () => { tip.hidden = true; guide.setAttribute("visibility", "hidden"); };
  box.querySelectorAll(".race-hit").forEach(r => {
    r.addEventListener("mouseenter", () => showDay(Number(r.dataset.i)));
    r.addEventListener("click", () => showDay(Number(r.dataset.i)));
  });
  box.querySelector("svg").addEventListener("mouseleave", hideDay);
}

// ── Logo helpers ─────────────────────────────────────────────────────────────
function logoImg(teamName, cls, size) {
  const url = appData.teams?.[teamName]?.logo;
  if (url) {
    return `<img class="${cls}" src="${url}" alt="${teamName}"
              width="${size}" height="${size}"
              onerror="this.style.display='none';this.nextElementSibling.style.display='flex'"
            ><div class="${cls}-ph" style="width:${size}px;height:${size}px;display:none;border-radius:50%;background:var(--surface-2);border:2px solid var(--border);align-items:center;justify-content:center;font-size:${Math.round(size*0.45)}px">🏒</div>`;
  }
  return `<div class="${cls}-ph" style="width:${size}px;height:${size}px;display:flex;border-radius:50%;background:var(--surface-2);border:2px solid var(--border);align-items:center;justify-content:center;font-size:${Math.round(size*0.45)}px">🏒</div>`;
}

function smLogoImg(teamName) {
  const url = appData.teams?.[teamName]?.logo;
  if (url) return `<img class="bar-sm-logo" src="${url}" alt="${teamName}" width="22" height="22">`;
  return `<div class="bar-sm-logo-ph">🏒</div>`;
}

// ── Format helpers ────────────────────────────────────────────────────────────
function fmtStat(label, val) {
  if (val === undefined || val === null) return "-";
  if (label === "SV%") return Number(val).toFixed(3).replace(/^0/, "");
  return Number.isInteger(Number(val)) ? String(Math.round(val)) : Number(val).toFixed(1);
}

function fmtNum(n) {
  return Math.round(n).toLocaleString();
}

function shortName(name) {
  return name.length > 16 ? name.slice(0, 15) + "\u2026" : name;
}

function fmtDate(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-AU", {
    weekday: "short", day: "numeric", month: "short",
    hour: "2-digit", minute: "2-digit", timeZone: "Australia/Brisbane",
  });
}

function show(id) {
  ["loading", "error", "content"].forEach(s => {
    const el = document.getElementById(s);
    if (el) el.hidden = (s !== id);
  });
}

init();
