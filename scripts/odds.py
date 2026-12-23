"""
odds.py - playoff odds, by playing out the rest of the season many times.

    python scripts/odds.py              # write docs/odds-<season>.json for the live season
    python scripts/odds.py --backtest   # how well the method does on weeks already played

Method. A team's expected week is its average so far, pulled toward the league average (the
fewer weeks played, the harder the pull: SHRINK). Each simulated week adds a real week's worth
of luck: the 12 categories' deviations of some actual team-week, taken together so linked
categories (goals and power-play points, wins and saves) move together. The two teams are then
compared category by category on Yahoo's real remaining schedule. The league's standings count
categories, so that is what is added up. Top 6 qualify, top 2 get the bye; ties are broken at
random. The live week keeps what has been scored and simulates only the days left.
"""
import json
import sys
from datetime import date
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_data as fd  # noqa: E402

DOCS = Path(__file__).resolve().parent.parent / "docs"
CATS = fd.STAT_LABELS
SVP = CATS.index("SV%")
SHRINK = 4.0          # weeks of league-average form added to every team (set by --backtest)
SIMS = 20000
PLAYOFF_TEAMS, BYES = 6, 2


def week_matrix(week, teams):
    out = []
    for t in teams:
        s = week["stats"][t]
        out.append([float(s[c]) for c in CATS] if isinstance(s, dict) else [float(x) for x in s])
    return np.array(out)


def form(mats, shrink=SHRINK):
    """(expected week per team, pool of residual vectors) from the finished weeks' matrices."""
    x = np.stack(mats)                                   # weeks x teams x cats
    n = len(mats)
    lg = x.mean(axis=(0, 1))
    raw = x.mean(axis=0)
    mu = lg + (raw - lg) * n / (n + shrink)
    res = (x - x.mean(axis=1, keepdims=True)) - (raw - lg)   # week effect and team level removed
    return mu, res.reshape(-1, x.shape[2]) * np.sqrt(n / max(n - 1, 1))


def draw(mu, res, rng, sims, have=None, left=1.0):
    """sims x cats: one team's simulated week (have = scored so far, left = share still to play)."""
    r = res[rng.integers(len(res), size=sims)]
    v = mu * left + r * np.sqrt(left)
    if have is not None:
        v = v + have
        v[:, SVP] = have[SVP] * (1 - left) + mu[SVP] * left + r[:, SVP] * np.sqrt(left)
    out = np.maximum(np.round(v), 0 if have is None else np.floor(have))
    out[:, SVP] = np.round(v[:, SVP], 3)
    return out


def play(a, b, mu, res, rng, sims, have=None, left=1.0):
    """(points to a, points to b) per simulation; a category is 1, a tie half."""
    ha, hb = (None, None) if have is None else (have[a], have[b])
    d = np.sign(draw(mu[a], res, rng, sims, ha, left) - draw(mu[b], res, rng, sims, hb, left))
    w = (d > 0).sum(1) + 0.5 * (d == 0).sum(1)
    return w, len(CATS) - w


def cat_points(week, idx):
    pts = np.zeros(len(idx))
    for m in week["matchups"]:
        a, b, t = (m["cats"].count(k) for k in "12T")
        pts[idx[m["t1"]]] += a + t / 2
        pts[idx[m["t2"]]] += b + t / 2
    return pts


def simulate(points, mu, res, schedule, live=None, sims=SIMS, seed=1):
    """points: category points banked. schedule: list of weeks, each [(i, j)]. live: {pairs, have,
    left} or None. Returns a dict of per-team arrays."""
    rng = np.random.default_rng(seed)
    n = len(points)
    tot = np.tile(points.astype(float), (sims, 1))
    now = {}
    if live:
        for a, b in live["pairs"]:
            wa, wb = play(a, b, mu, res, rng, sims, live["have"], live["left"])
            tot[:, a] += wa
            tot[:, b] += wb
            now[a], now[b] = wa > wb, wb > wa
    for k, wk in enumerate(schedule):
        for a, b in wk:
            wa, wb = play(a, b, mu, res, rng, sims)
            tot[:, a] += wa
            tot[:, b] += wb
            if k == 0 and not live:
                now[a], now[b] = wa > wb, wb > wa
    order = np.argsort(-(tot + rng.random(tot.shape) * 0.01), axis=1)
    seed_of = np.argsort(order, axis=1)                  # 0 = first
    made = seed_of < PLAYOFF_TEAMS

    # Playoffs: 3v6 and 4v5, then the top seed meets the lowest left. A drawn matchup goes to
    # the higher seed.
    dr = lambda: np.stack([draw(mu[t], res, rng, sims) for t in range(n)], axis=1)
    rows = np.arange(sims)

    def winner(x, hi, lo):
        d = np.sign(x[rows, hi] - x[rows, lo]).sum(1)
        return np.where(d >= 0, hi, lo)
    s = [order[:, i] for i in range(PLAYOFF_TEAMS)]
    x = dr()
    q1, q2 = winner(x, s[2], s[5]), winner(x, s[3], s[4])
    lo = np.where(seed_of[rows, q1] > seed_of[rows, q2], q1, q2)
    hi = np.where(lo == q1, q2, q1)
    x = dr()
    f1, f2 = winner(x, s[0], lo), winner(x, s[1], hi)
    x = dr()
    top = np.where(seed_of[rows, f1] < seed_of[rows, f2], f1, f2)
    champ = winner(x, top, np.where(top == f1, f2, f1))
    return {
        "playoffs": made.mean(0), "bye": (seed_of < BYES).mean(0),
        "title": np.bincount(champ, minlength=n) / sims,
        "seeds": np.stack([(seed_of == k).mean(0) for k in range(n)], axis=1),
        "avg_seed": seed_of.mean(0) + 1,
        "if_win": np.array([made[now[t], t].mean() if t in now and now[t].sum() > 50 else np.nan for t in range(n)]),
        "if_lose": np.array([made[~now[t], t].mean() if t in now and (~now[t]).sum() > 50 else np.nan for t in range(n)]),
        "win_now": np.array([now[t].mean() if t in now else np.nan for t in range(n)]),
    }


def finished(data):
    return [k for k in sorted(data["weeks"], key=int) if not data["weeks"][k].get("is_current")]


def fetch_schedule(league_key, first, last):
    """{week: [[team_key, team_key], ...]} from Yahoo's scoreboard."""
    out = {}
    for w in range(first, last + 1):
        j = fd.api_get("https://fantasysports.yahooapis.com/fantasy/v2/league/{}/scoreboard;week={}".format(league_key, w), {})
        ms = j["fantasy_content"]["league"][1]["scoreboard"]["0"]["matchups"]
        out[str(w)] = [[fd._flat(ms[k]["matchup"]["0"]["teams"][s]["team"][0])["team_key"] for s in "01"]
                       for k in ms if k.isdigit() and str(ms[k]["matchup"].get("is_playoffs", "0")) != "1"]
    return out


def live_state(week, teams, idx, today):
    """What the live week has so far, and the share of it left (today counts as half)."""
    left = 0.0
    for d in fd.week_days(week["week_start"], week["week_end"]):
        left += 1 if d > today else 0.5 if d == today else 0
    total = len(fd.week_days(week["week_start"], week["week_end"]))
    return {"pairs": [(idx[m["t1"]], idx[m["t2"]]) for m in week["matchups"]],
            "have": week_matrix(week, teams), "left": max(left / total, 0.01)}


def build(season):
    data = json.loads((DOCS / "data-{}.json".format(season)).read_text(encoding="utf-8"))
    path = DOCS / "odds-{}.json".format(season)
    old = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    teams = list(data["teams"])
    idx = {t: i for i, t in enumerate(teams)}
    key = {v["team_key"]: idx[t] for t, v in data["teams"].items()}
    done = finished(data)
    if not old.get("last_week"):
        s = fd.api_get("https://fantasysports.yahooapis.com/fantasy/v2/league/{}/settings".format(data["meta"]["league_key"]), {})
        old["last_week"] = int(s["fantasy_content"]["league"][1]["settings"][0]["playoff_start_week"]) - 1
    last = old["last_week"]
    sched = old.get("schedule") or fetch_schedule(data["meta"]["league_key"], 1, last)
    if not done or int(done[-1]) > last:
        print("odds: regular season not under way or over; nothing to do")
        return
    pairs = lambda w: [(key[a], key[b]) for a, b in sched[str(w)]]

    # The odds after each finished week, for the trend. Past weeks are kept once worked out.
    history = {k: v for k, v in (old.get("history") or {}).items() if k in done}
    for w in done:
        if w in history or int(w) < 2:
            continue
        upto = [k for k in done if int(k) <= int(w)]
        mu, res = form([week_matrix(data["weeks"][k], teams) for k in upto])
        pts = sum(cat_points(data["weeks"][k], idx) for k in upto)
        r = simulate(pts, mu, res, [pairs(k) for k in range(int(w) + 1, last + 1)])
        history[w] = [round(float(x), 3) for x in r["playoffs"]]

    mu, res = form([week_matrix(data["weeks"][k], teams) for k in done])
    pts = sum(cat_points(data["weeks"][k], idx) for k in done)
    nxt = int(done[-1]) + 1
    cur = data["weeks"].get(str(nxt))
    live = live_state(cur, teams, idx, fd.yahoo_today().isoformat()) if cur and nxt <= last else None
    r = simulate(pts, mu, res, [pairs(k) for k in range(nxt + (1 if live else 0), last + 1)], live)

    f = lambda x: None if np.isnan(x) else round(float(x), 3)
    opp = {}
    if nxt <= last:
        for a, b in pairs(nxt):
            opp[a], opp[b] = teams[b], teams[a]
    out = {
        "season": season, "last_week": last, "schedule": sched, "week": nxt, "live": bool(live),
        "after_week": int(done[-1]), "teams": teams, "history": history,
        "odds": {t: {"playoffs": f(r["playoffs"][i]), "bye": f(r["bye"][i]), "title": f(r["title"][i]),
                     "avg_seed": round(float(r["avg_seed"][i]), 1), "seeds": [f(x) for x in r["seeds"][i]],
                     "if_win": f(r["if_win"][i]), "if_lose": f(r["if_lose"][i]), "win_now": f(r["win_now"][i]),
                     "opp": opp.get(i), "points": float(pts[i])} for t, i in idx.items()},
    }
    path.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print("odds: week {}{} -> {}".format(nxt, " (live)" if live else "", path.name))


def backtest():
    """Each week from 4 on, predict that week's matchups from the weeks before it."""
    for shrink in (0, 2, 4, 6, 9, 14, 25, 1000):
        err, hit, n, base, cal = 0.0, 0, 0, 0.0, []
        for season in ("2025-26", "2026-27"):
            data = json.loads((DOCS / "data-{}.json".format(season)).read_text(encoding="utf-8"))
            teams = list(data["teams"]); idx = {t: i for i, t in enumerate(teams)}
            done = finished(data)
            for j, w in enumerate(done):
                if j < 4:
                    continue
                mu, res = form([week_matrix(data["weeks"][k], teams) for k in done[:j]], shrink)
                rng = np.random.default_rng(int(w))
                for m in data["weeks"][w]["matchups"]:
                    a, b, t = (m["cats"].count(k) for k in "12T")
                    real = a + t / 2
                    wa, _ = play(idx[m["t1"]], idx[m["t2"]], mu, res, rng, 1500)
                    err += (wa.mean() - real) ** 2; base += (6 - real) ** 2; n += 1
                    cal.append(((wa > 6).mean() + 0.5 * (wa == 6).mean(), 1.0 if real > 6 else 0.5 if real == 6 else 0.0))
        p = np.array(cal)
        hi = np.maximum(p[:, 0], 1 - p[:, 0]); got = np.where(p[:, 0] >= 0.5, p[:, 1], 1 - p[:, 1])
        bins = " ".join("{:.0%}->{:.0%}(n{})".format(hi[s].mean(), got[s].mean(), s.sum())
                        for s in ((hi < .6), (hi >= .6) & (hi < .7), (hi >= .7)) if s.any())
        print("shrink {:>4}: category-points error {:.3f} (coin flip {:.3f}), Brier {:.4f}, favourite calibration {}".format(
            shrink, err / n, base / n, ((p[:, 0] - p[:, 1]) ** 2).mean(), bins))
    # Season level: after weeks 8/12/16 of last season, who made the top 6 by the last week?
    data = json.loads((DOCS / "data-2025-26.json").read_text(encoding="utf-8"))
    teams = list(data["teams"]); idx = {t: i for i, t in enumerate(teams)}
    done = [w for w in finished(data) if len(data["weeks"][w]["matchups"]) == 6]
    pts = {w: cat_points(data["weeks"][w], idx) for w in done}
    final = sum(pts.values()); top = set(np.argsort(-final)[:PLAYOFF_TEAMS])
    for w in (6, 8, 10, 12, 14, 16):
        k = done[:w]
        mu, res = form([week_matrix(data["weeks"][x], teams) for x in k])
        rest = [[(idx[m["t1"]], idx[m["t2"]]) for m in data["weeks"][x]["matchups"]] for x in done[w:]]
        r = simulate(sum(pts[x] for x in k), mu, res, rest, sims=4000)["playoffs"]
        y = np.array([i in top for i in range(len(teams))], float)
        print("2025-26 after week {:>2}: Brier {:.3f} (0.25 = no idea) | made it: {} | missed: {}".format(
            w, ((r - y) ** 2).mean(), sorted((round(float(r[i]), 2) for i in top), reverse=True),
            sorted((round(float(r[i]), 2) for i in range(len(teams)) if i not in top), reverse=True)))


if __name__ == "__main__":
    if "--backtest" in sys.argv:
        backtest()
    else:
        build(json.loads((DOCS / "seasons.json").read_text(encoding="utf-8"))["current"])
