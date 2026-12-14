/**
 * PWW Hockey refresh button: a small Cloudflare Worker (free plan).
 *
 * The site can't hold a GitHub token (it's public), so its "Refresh" button asks this Worker,
 * which holds the token as a secret and starts the update workflow (workflow_dispatch).
 *
 *   GET  /status   -> { show, reason, ... }  the site shows the button only when show is true
 *   POST /refresh  -> starts the update if the same rules still allow it, else 429
 *
 * Rules, checked here on every request so the button can't be spammed:
 *   1. Not within 30 minutes of the last update or the last run (scheduled, cron-job.org or
 *      a click), and never while one is queued or running.
 *   2. Only when a refresh could change something: an NHL game is live, or a game has
 *      finished (start + 3.5 h, allowing for Yahoo's lag) since the data was last updated.
 *      US overnight, with every game final and fetched, the button stays hidden.
 *
 * Secret: GITHUB_TOKEN, a fine-grained token for lacktoes/pww-hockey with
 * Actions: Read and write. Setup steps: worker/README.md.
 */

const REPO = "lacktoes/pww-hockey";
const WORKFLOW = "update-dashboard.yml";
const SITE = "https://lacktoes.github.io/pww-hockey/";
const NHL = "https://api-web.nhle.com/v1/score/";

const MIN_GAP_MS = 30 * 60 * 1000;          // 30 minutes between updates
const SETTLE_MS  = 3.5 * 60 * 60 * 1000;    // puck drop -> final stats on Yahoo
const LIVE_STATES = new Set(["LIVE", "CRIT"]);
const RUNNING = new Set(["queued", "in_progress", "waiting", "requested", "pending"]);

/**
 * Whether the button should show. Pure, so tests/refresh.test.mjs can pin the rules.
 *   now, dataAsOf, lastRunAt: epoch ms (dataAsOf/lastRunAt may be null)
 *   running: a run is queued or in progress
 *   games: [{ start: ms, state: "FUT"|"PRE"|"LIVE"|"CRIT"|"FINAL"|"OFF" }], or null if the
 *          NHL feed couldn't be read (then only the 30-minute rule applies)
 */
function decide({ now, dataAsOf = null, lastRunAt = null, running = false, games = [] }) {
  if (running) return { show: false, reason: "running" };
  const last = Math.max(dataAsOf || 0, lastRunAt || 0);
  if (last && now - last < MIN_GAP_MS) return { show: false, reason: "fresh", until: last + MIN_GAP_MS };
  if (games === null) return { show: true, reason: "unknown-games" };
  const live = games.filter(g => g.start <= now && LIVE_STATES.has(g.state));
  const newSince = games.filter(g => g.start <= now && !LIVE_STATES.has(g.state)
                                  && g.start + SETTLE_MS > (dataAsOf || 0));
  if (live.length) return { show: true, reason: "live", live: live.length };
  if (newSince.length) return { show: true, reason: "finished", finished: newSince.length };
  return { show: false, reason: "no-games" };
}

// For tests/refresh.test.mjs. Cloudflare only allows the handler as an export, so the rules
// are reached this way rather than exported.
globalThis.__pwwRefresh = { decide, MIN_GAP_MS, SETTLE_MS };

// ── Gathering the inputs ─────────────────────────────────────────────────────

const etDate = t => new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date(t));

async function nhlGames(now) {
  // Today's and yesterday's games, by US Eastern date: a late game started yesterday can
  // still be finishing after midnight Eastern.
  const dates = [...new Set([etDate(now - 24 * 3600e3), etDate(now)])];
  try {
    const days = await Promise.all(dates.map(async d => {
      const r = await fetch(NHL + d, { cf: { cacheTtl: 30 } });
      if (!r.ok) throw new Error("nhl " + r.status);
      return (await r.json()).games || [];
    }));
    return days.flat()
      .filter(g => (g.gameScheduleState || "OK") === "OK")
      .map(g => ({ start: Date.parse(g.startTimeUTC), state: g.gameState }));
  } catch (e) {
    return null;
  }
}

async function dataAsOf(now) {
  try {
    const r = await fetch(SITE + "seasons.json?t=" + now, { cf: { cacheTtl: 0 } });
    const m = await r.json();
    const cur = (m.seasons || []).find(s => s.season === m.current);
    return cur && cur.last_updated ? Date.parse(cur.last_updated) : null;
  } catch (e) {
    return null;
  }
}

const gh = (env, path, init = {}) => fetch("https://api.github.com/repos/" + REPO + path, {
  ...init,
  headers: {
    "Authorization": "Bearer " + env.GITHUB_TOKEN,
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "pww-refresh-worker",
    ...(init.body ? { "Content-Type": "application/json" } : {}),
  },
});

async function lastRun(env) {
  if (!env.GITHUB_TOKEN) return { lastRunAt: null, running: false };
  try {
    const r = await gh(env, `/actions/workflows/${WORKFLOW}/runs?per_page=5`);
    const runs = (await r.json()).workflow_runs || [];
    return {
      lastRunAt: runs.length ? Date.parse(runs[0].created_at) : null,
      running: runs.some(x => RUNNING.has(x.status)),
    };
  } catch (e) {
    return { lastRunAt: null, running: false };
  }
}

async function status(env, now) {
  const [asOf, run, games] = await Promise.all([dataAsOf(now), lastRun(env), nhlGames(now)]);
  const d = decide({ now, dataAsOf: asOf, lastRunAt: run.lastRunAt, running: run.running, games });
  return { ...d, dataAsOf: asOf, lastRunAt: run.lastRunAt, checkedAt: now };
}

// ── HTTP ─────────────────────────────────────────────────────────────────────

const allowOrigin = o => (o === "https://lacktoes.github.io" || /^http:\/\/localhost(:\d+)?$/.test(o || "")) ? o : "https://lacktoes.github.io";
const json = (body, code, origin, extra = {}) => new Response(JSON.stringify(body), {
  status: code,
  headers: {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": allowOrigin(origin),
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
    ...extra,
  },
});

const edgeCache = () => (typeof caches !== "undefined" && caches.default) ? caches.default : null;
const DISPATCH_KEY = "https://pww-refresh.internal/last-dispatch";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const now = Date.now();
    if (request.method === "OPTIONS") return json({}, 204, origin);

    if (url.pathname === "/status" && request.method === "GET") {
      // Cached at the edge for a minute so a page full of visitors makes few upstream calls.
      const cache = edgeCache(), key = new Request(url.origin + "/status");
      if (cache) {
        const hit = await cache.match(key);
        if (hit) return json(await hit.json(), 200, origin);
      }
      const s = await status(env, now);
      if (cache) await cache.put(key, new Response(JSON.stringify(s), { headers: { "Cache-Control": "max-age=60" } }));
      return json(s, 200, origin);
    }

    if (url.pathname === "/refresh" && request.method === "POST") {
      if (!env.GITHUB_TOKEN) return json({ ok: false, reason: "not-configured" }, 503, origin);
      const cache = edgeCache();
      // A click in the last 30 minutes (from this edge location) counts even before GitHub
      // lists the new run.
      if (cache && await cache.match(DISPATCH_KEY)) return json({ ok: false, reason: "fresh" }, 429, origin);
      const s = await status(env, now);
      if (!s.show) return json({ ok: false, ...s }, 429, origin);
      const r = await gh(env, `/actions/workflows/${WORKFLOW}/dispatches`, {
        method: "POST", body: JSON.stringify({ ref: "main" }),
      });
      if (r.status !== 204) return json({ ok: false, reason: "github-" + r.status }, 502, origin);
      if (cache) {
        await cache.put(DISPATCH_KEY, new Response("1", { headers: { "Cache-Control": "max-age=1800" } }));
        await cache.delete(new Request(url.origin + "/status"));
      }
      return json({ ok: true, reason: "started" }, 202, origin);
    }

    return json({ ok: false, reason: "not-found" }, 404, origin);
  },
};
