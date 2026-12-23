"""
wrapped.py - builds each team's Wrapped (docs/wrapped-<season>-<half|full>.json).

    python scripts/wrapped.py           # what the hourly refresh runs; does nothing when nothing is due
    python scripts/wrapped.py --force   # rebuild even a finished edition
    python scripts/wrapped.py --full    # try out the full-season edition on the weeks so far (writes nothing)

Two editions, no upkeep. "half" follows the season until the middle week is over, then is
frozen. "full" is built once, when the last week is finished. The page shows the newest.

Every number comes from the season log (who did what for whom, each day), Yahoo's season ranks,
the draft, the transactions and the weekly results. The jokes are in wrapped_lines.py.

Points: a player's share of the weekly winner (PWW) score. In a given week a category is worth
100 across the gap between the best and worst team, so a goal is worth 100 / (most goals - fewest
goals) that week, and so on. Added up over a team's lineup, that gives back the team's weekly score
(less the bottom team's share). Save percentage is shared out by shots faced. Goalies own four
categories between two or three of them and so outscore every skater: MVP is a skater's award.
"""
import json
import math
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_data as fd  # noqa: E402
import season_log as sl  # noqa: E402
from wrapped_lines import LINES, TYPES  # noqa: E402

DOCS = Path(__file__).resolve().parent.parent / "docs"
SK = ["G", "A", "PIM", "PPP", "SOG", "FW", "HIT", "BLK"]
GL = ["W", "SV", "SA", "SHO"]
PACIFIC, RANK_CAP = sl.PACIFIC, sl.RANK_CAP


def ordinal(n):
    return "{}{}".format(n, "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th"))


def f_games(n):
    return "{} game{}".format(n, "" if n == 1 else "s")


def nice_date(d):
    x = date.fromisoformat(d)
    return "{} {}".format(x.strftime("%B"), x.day)


def day_of(ts):
    return datetime.fromtimestamp(ts, PACIFIC).date().isoformat()


def ranks_from(values, high_is_first=True):
    """{key: 1..n}, ties broken by key so it never changes between runs."""
    o = sorted(values, key=lambda k: ((-values[k] if high_is_first else values[k]), str(k)))
    return {k: i + 1 for i, k in enumerate(o)}


class Season:
    def __init__(self, data, log, prev, through):
        self.data, self.prev, self.through = data, prev, through
        self.weeks = [str(w) for w in range(1, through + 1)]
        self.end = data["weeks"][self.weeks[-1]]["week_end"]
        self.log = log
        self.days = sorted(d for d in log["rosters"] if data["weeks"]["1"]["week_start"] <= d <= self.end)
        self.num = {t: int(v["team_key"].rsplit(".", 1)[1]) for t, v in data["teams"].items()}
        self.name = {n: t for t, n in self.num.items()}
        self.P = log["players"]
        self.moves = [m for m in log["moves"] if day_of(m[0]) <= self.end]
        self.active = defaultdict(lambda: defaultdict(lambda: [0, None, 0.0]))    # team -> pid -> [gp, totals, points]
        self.benched = defaultdict(list)                                     # team -> [(day, pid, line)]
        self.last_roster = {n: {i for c in log["rosters"][self.days[-1]][str(n)].values() for i in c} for n in self.name}
        self.nights = defaultdict(lambda: defaultdict(lambda: defaultdict(float)))    # team -> week -> pid -> points
        self._points()
        for d in self.days:
            g = log["games"][d]
            for n in self.name:
                r = log["rosters"][d][str(n)]
                for i in r["a"]:
                    if i in g:
                        self._add(self.active[n][i], g[i], self.pts[d][i])
                        self.nights[n][self.week[d]][i] += self.pts[d][i]
                for i in r["b"] + r["i"]:                # benched, or fit again but still in the injured slot
                    if i in g:
                        self.benched[n].append((d, i, g[i]))
        self._scale()

    @staticmethod
    def _add(slot, line, pts):
        slot[0] += 1
        slot[1] = [a + b for a, b in zip(slot[1], line)] if slot[1] else list(line)
        slot[2] += pts

    def goalie(self, pid):
        return self.P[pid]["p"] == "G"

    def total(self, pid, since="", until="9999"):
        slot = [0, None, 0.0]
        for d in self.days:
            if since <= d <= until and pid in self.log["games"][d]:
                self._add(slot, self.log["games"][d][pid], self.pts[d][pid])
        return slot

    def _points(self):
        """pts[day][player]: what that night was worth in weekly winner points."""
        lab = fd.STAT_LABELS
        sk, (w, sv, svp, sho) = [lab.index(c) for c in SK], [lab.index(c) for c in ("W", "SV", "SV%", "SHO")]
        self.pts, self.week = {}, {}
        for k in self.weeks:
            wk = self.data["weeks"][k]
            x = np.array([vals(wk, t) for t in wk["stats"]])
            lo, gap = x.min(0), x.max(0) - x.min(0)
            q = np.array(fd.CAT_SCORES, float) / np.where(gap > 0, gap, 1)
            days = [d for d in fd.week_days(wk["week_start"], wk["week_end"]) if d in self.log["games"]]
            faced = sum(self.log["games"][d][i][2] for d in days for n in self.name
                        for i in self.log["rosters"][d][str(n)]["a"] if i in self.log["games"][d] and self.goalie(i)) / len(self.name)
            for d in days:
                self.week[d] = k
                self.pts[d] = {i: float(g[0] * q[w] + g[1] * q[sv] + g[3] * q[sho] + (g[1] - lo[svp] * g[2]) / max(faced, 1) * q[svp])
                               if self.goalie(i) else float(np.dot(g, q[sk])) for i, g in self.log["games"][d].items()}

    def _scale(self):
        reg = [(self.goalie(i), self.total(i)) for i in {i for n in self.active for i in self.active[n]}]
        sk = [t for g, t in reg if not g and t[0] >= 0.5 * len(self.weeks) * 3.3]
        go = [t for g, t in reg if g and t[0] >= 0.2 * len(self.weeks) * 3.3]
        self.sk_sd = np.array([t[1] for t in sk], float).std(0)
        self.floor = {False: float(np.percentile([t[2] / t[0] for t in sk], 25)), True: float(np.percentile([t[2] / t[0] for t in go], 25))}

    def value(self, pid, slot):
        """Points beyond what a poor regular would have given in as many games (for trades)."""
        return slot[2] - slot[0] * self.floor[self.goalie(pid)]

    def line(self, pid, slot, best=True):
        """The stats worth quoting: [["12", "goals"], ...]."""
        gp, t = slot[:2]
        if not gp:
            return []
        if self.goalie(pid):
            return [[str(t[0]), "win" if t[0] == 1 else "wins"], [("{:.3f}".format(t[1] / t[2]) if t[2] else "0").lstrip("0"), "save %"],
                    [str(t[1]), "saves"]]
        names = {"G": ("goal", "goals"), "A": ("assist", "assists"), "PIM": ("penalty min", "penalty mins"),
                 "PPP": ("power-play pt", "power-play pts"), "SOG": ("shot", "shots"), "FW": ("faceoff won", "faceoffs won"),
                 "HIT": ("hit", "hits"), "BLK": ("block", "blocks")}
        out = [[str(t[k]), names[SK[k]][t[k] != 1]] for k in (0, 1)]
        z = [t[k] / self.sk_sd[k] / gp for k in range(8)]
        rest = [k for k in range(2, 8)]
        k = max(rest, key=lambda k: z[k]) if best else SK.index("SOG")
        return out + [[str(t[k]), names[SK[k]][t[k] != 1]]]

    def card(self, pid):
        p = self.P[pid]
        return {"id": pid, "name": p["n"], "pos": p["p"], "nhl": p["t"], "img": p["img"]}


def add_headshots(out):
    """Swap Yahoo's thumbnail for the NHL's headshot wherever the name matches."""
    import unicodedata
    plain = lambda n: "".join(c for c in unicodedata.normalize("NFD", n.lower()) if c.isalpha())
    used, stack = {}, [out["teams"]]
    while stack:
        x = stack.pop()
        if isinstance(x, dict):
            if "nhl" in x and "img" in x:
                used.setdefault((plain(x["name"]), x["name"]), []).append(x)
            stack.extend(x.values())
        elif isinstance(x, list):
            stack.extend(x)
    start = int(out["season"][:4])
    sid, mugs = "{}{}".format(start, start + 1), {}
    http = sl.requests.Session()
    try:
        clubs = [t["teamAbbrev"]["default"] for t in http.get("https://api-web.nhle.com/v1/standings/now", timeout=20).json()["standings"]]
        for c in clubs:
            r = http.get("https://api-web.nhle.com/v1/roster/{}/{}".format(c, sid), timeout=20).json()
            for g in ("forwards", "defensemen", "goalies"):
                for q in r.get(g, []):
                    mugs[plain(q["firstName"]["default"] + q["lastName"]["default"])] = q["headshot"]
        for key, name in used:
            if key not in mugs:                          # nickname, or hurt / sent down
                r = http.get("https://search.d3.nhle.com/api/v1/search/player", timeout=20,
                             params={"culture": "en-us", "limit": 3, "q": name.split()[-1] if len(name.split()) < 2 else name}).json()
                if r and (r[0].get("teamAbbrev") or r[0].get("lastTeamAbbrev")):
                    mugs[key] = "https://assets.nhle.com/mugs/nhl/{}/{}/{}.png".format(sid, r[0].get("teamAbbrev") or r[0]["lastTeamAbbrev"], r[0]["playerId"])
    except Exception as exc:                             # photos are a nicety: keep Yahoo's
        print("headshots: {}".format(exc))
    for (key, name), xs in used.items():
        for x in xs:
            x["img"] = mugs.get(key, x["img"])
    print("headshots: {} of {} players".format(sum(k in mugs for k, _ in used), len(used)))


# ── Results ──────────────────────────────────────────────────────────────────

def vals(week, t):
    s = week["stats"][t]
    return [float(s[c]) for c in fd.STAT_LABELS] if isinstance(s, dict) else [float(x) for x in s]


def meetings(S):
    """Every finished matchup from each side: (team, opponent, for, against, tied, week, season)."""
    out = []
    seasons = [(S.data["meta"]["season"], S.data, S.weeks)]
    if S.prev:
        seasons.append((S.prev["meta"]["season"], S.prev, sorted(S.prev["weeks"], key=int)))
    for name, d, wks in seasons:
        for w in wks:
            for m in d["weeks"][w]["matchups"]:
                a, b, t = (m["cats"].count(k) for k in "12T")
                out.append((m["t1"], m["t2"], a, b, t, int(w), name))
                out.append((m["t2"], m["t1"], b, a, t, int(w), name))
    return out


def all_play(S):
    """Category points per matchup if everyone had played everyone, every week."""
    pts = defaultdict(float)
    for w in S.weeks:
        wk = S.data["weeks"][w]
        ts, gp = list(wk["stats"]), wk.get("goalie_gp") or {}
        for i, a in enumerate(ts):
            for b in ts[i + 1:]:
                c = fd.rule_cats(vals(wk, a), vals(wk, b), gp.get(a), gp.get(b))
                x = c.count("1") + c.count("T") / 2
                pts[a] += x
                pts[b] += 12 - x
    return {t: v / (len(S.weeks) * (len(pts) - 1)) for t, v in pts.items()}


# ── Penalties ────────────────────────────────────────────────────────────────

def minutes(rank):
    """Worst in the league 10, next two 5, next five 2, the rest walk free."""
    return 10 if rank == 1 else 5 if rank <= 3 else 2 if rank <= 8 else 0


def weekly_rank(wrank, t, weeks):
    return [wrank[w][t] for w in weeks if t in wrank[w]] or [6.5]


def assign(cards, kind, order, facts):
    """Give each team in `order` (best first) its own line for this card."""
    n = len(order)
    for tier, chunk in zip(("good", "mid", "bad"), (order[:n // 3], order[n // 3:2 * n // 3], order[2 * n // 3:])):
        for k, t in enumerate(chunk):
            pool = LINES[kind][tier]
            cards[t][kind]["roast"] = pool[k % len(pool)].format(**facts[t])


# ── Building ─────────────────────────────────────────────────────────────────

def build(data, log, prev, odds, through, edition, finish=None):
    S = Season(data, log, prev, through)
    teams = list(data["teams"])
    C = {t: {} for t in teams}
    met = meetings(S)
    this = [m for m in met if m[6] == data["meta"]["season"]]
    last_reg = (odds or {}).get("last_week", 23)

    # Record
    cat, mu = {t: [0, 0, 0] for t in teams}, {t: [0, 0, 0] for t in teams}
    for t, _, f, a, d, w, _ in this:
        if w <= last_reg:
            cat[t][0] += f; cat[t][1] += a; cat[t][2] += d
            mu[t][0 if f > a else 1 if a > f else 2] += 1
    share = {t: (cat[t][0] + cat[t][2] / 2) / sum(cat[t]) for t in teams}
    place = finish or ranks_from(share)
    ap = all_play(S)
    ap_rank = ranks_from(ap)
    luck = {t: share[t] * 12 - ap[t] for t in teams}
    f = {}
    weekly = {t: [data["weeks"][w]["pww"].get(t) for w in S.weeks] for t in teams}
    avg = {t: float(np.mean([x for x in weekly[t] if x is not None])) for t in teams}
    adds = {t: sum(1 for m in S.moves if m[1] == "add" and m[4] == S.num[t]) for t in teams}
    out_of_12 = {"Weekly score": ranks_from(avg), "Luck": ranks_from(luck), "Pickups": ranks_from(adds),
                 "Consistency": ranks_from({t: float(np.std([x for x in weekly[t] if x is not None])) for t in teams}, False)}
    for t in teams:
        C[t]["record"] = {"ranks": [[k, v[t]] for k, v in out_of_12.items()], "rank": place[t], "cats": cat[t], "matchups": mu[t], "all_play": ap_rank[t]}
        f[t] = {"rank_ord": ordinal(place[t])}
    assign(C, "record", sorted(teams, key=place.get), f)

    # Weekly results: score, place and matchup result each week, and which way it's going
    wrank = {w: ranks_from(data["weeks"][w]["pww"]) for w in S.weeks}
    res = {(t, w): "W" if a > b else "L" if b > a else "T" for t, _, a, b, _, w, _ in this}
    half = max(3, min(4, through // 3))
    trend = {t: float(np.mean(weekly_rank(wrank, t, S.weeks[-half:])) - np.mean(weekly_rank(wrank, t, S.weeks[:-half]))) for t in teams}
    n = defaultdict(int)
    for t in sorted(teams, key=lambda t: trend[t]):
        k = "up" if trend[t] <= -1 else "down" if trend[t] >= 1 else "flat"
        places = [wrank[w].get(t) for w in S.weeks]
        C[t]["weekly"] = {"weeks": [[int(w), None if x is None else round(x), wrank[w].get(t), res.get((t, int(w)))] for w, x in zip(S.weeks, weekly[t])],
                          "firsts": places.count(1), "podiums": sum(1 for x in places if x and x <= 3), "lasts": places.count(len(teams)),
                          "way": k, "span": half, "now": round(float(np.mean(weekly_rank(wrank, t, S.weeks[-half:]))), 1),
                          "before": round(float(np.mean(weekly_rank(wrank, t, S.weeks[:-half]))), 1),
                          "roast": LINES["weekly"][k][n[k] % len(LINES["weekly"][k])]}
        n[k] += 1

    best = sorted(((x, t, int(w)) for t in teams for w, x in zip(S.weeks, weekly[t]) if x is not None), reverse=True)
    n = defaultdict(int)
    for t in sorted(teams, key=lambda t: next(i for i, x in enumerate(best) if x[1] == t)):
        i = next(i for i, x in enumerate(best) if x[1] == t)
        k = "in" if i < 5 else "out"
        C[t]["highs"] = {"top": [[round(x), q, w] for x, q, w in best[:5]], "low": [round(best[-1][0]), best[-1][1], best[-1][2]],
                         "mine": sum(1 for x in best[:5] if x[1] == t), "my_best": [round(best[i][0]), best[i][2], i + 1],
                         "roast": LINES["highs"][k][n[k] % len(LINES["highs"][k])].format(nth=ordinal(i + 1), week=best[i][2])}
        n[k] += 1

    # MVP: the skater worth most points in this team's active lineup
    acc = {t: {p: (x[2], x) for p, x in S.active[S.num[t]].items()} for t in teams}
    need = 0.5 * through * 3.3
    f, worth, stars_n = {}, {}, {}
    for t in teams:
        sk = {p: x for p, x in acc[t].items() if not S.goalie(p)}
        go = {p: x for p, x in acc[t].items() if S.goalie(p)}
        p = max(sk, key=lambda p: sk[p][0])
        worth[t], x = sk[p]
        nights = S.nights[S.num[t]]
        top = max(nights, key=lambda w: nights[w].get(p, 0))
        C[t]["mvp"] = dict(S.card(p), gp=x[0], line=S.line(p, x), pts=round(worth[t]), per=round(worth[t] / x[0], 1),
                           best=[round(nights[top][p]), int(top)])
        f[t] = {"player": S.P[p]["n"]}

        # Core: the five biggest skaters, the goalies and everyone else, as shares of the points
        allp = sum(x[0] for x in acc[t].values())
        five = sorted(sk, key=lambda p: -sk[p][0])[:5]
        g = max(go, key=lambda p: go[p][0]) if go else None
        C[t]["core"] = {"top": [dict(S.card(p), pts=round(sk[p][0]), share=round(100 * sk[p][0] / allp, 1)) for p in five],
                        "five": round(100 * sum(sk[p][0] for p in five) / allp), "goalies": round(100 * sum(x[0] for x in go.values()) / allp),
                        "goalie": dict(S.card(g), pts=round(go[g][0])) if g else None, "skaters": len(sk)}

        # Top skater every week
        rows = []
        for w in S.weeks:
            z = {p: v for p, v in nights[w].items() if not S.goalie(p)}
            if z:
                p = max(z, key=z.get)
                rows.append(dict(S.card(p), week=int(w), pts=round(z[p]), res=res.get((t, int(w)))))
        names = [x["name"] for x in rows]
        lead = max(sorted(set(names)), key=names.count)
        stars_n[t] = names.count(lead)
        C[t]["stars"] = {"rows": rows, "lead": lead, "times": stars_n[t], "different": len(set(names)), "top": max(x["pts"] for x in rows)}
        f[t].update(five=C[t]["core"]["five"], used=len(sk), different=len(set(names)), times=stars_n[t], lead=lead)
    assign(C, "mvp", sorted(teams, key=lambda t: -worth[t]), f)
    mvp_rank = ranks_from(worth)
    table = [[C[t]["mvp"]["pts"], C[t]["mvp"]["name"], t, C[t]["mvp"]["img"], C[t]["mvp"]["pos"]] for t in sorted(teams, key=mvp_rank.get)]
    for t in teams:
        C[t]["mvps"] = {"rank": mvp_rank[t], "table": [dict(name=x[1], img=x[3], nhl="", team=x[2], pts=x[0], pos=x[4]) for x in table]}
    assign(C, "mvps", sorted(teams, key=mvp_rank.get), {t: {"rank_ord": ordinal(mvp_rank[t]), "player": C[t]["mvp"]["name"], "top": table[0][1]} for t in teams})
    assign(C, "core", sorted(teams, key=lambda t: C[t]["core"]["five"]), f)
    assign(C, "stars", sorted(teams, key=lambda t: (stars_n[t], t)), f)

    # Draft: pick against Yahoo's rank. log() so that 5th -> 60th hurts more than 150th -> 205th
    drafted = defaultdict(list)
    for pick, rnd, n, pid in log["draft"]:
        drafted[S.name[n]].append((pick, rnd, pid))
    yr = log["ranks"]
    rank = lambda pid: yr.get(pid, RANK_CAP)
    gap = lambda pick, pid: math.log((rank(pid) + 12) / (pick + 12))
    season_games = max(S.total(x[3])[0] for x in log["draft"] if not S.goalie(x[3]))
    fs, fb, sv, bv = {}, {}, {}, {}
    for t in teams:
        n = S.num[t]
        def entry(x):
            pick, rnd, pid = x
            tot = S.total(pid)
            r = yr.get(pid)
            return dict(S.card(pid), pick=pick, round=rnd, yrank=r, cap=RANK_CAP, gp=tot[0], line=S.line(pid, tot, gap(pick, pid) < 0),
                        kept=pid in S.last_roster[n],
                        hurt=bool(not S.goalie(pid) and tot[0] < 0.75 * season_games))
        steal = min(drafted[t], key=lambda x: gap(x[0], x[2]))
        # A pick lost to injury is bad luck, not a bad pick, unless there's nothing else to blame.
        early = [x for x in drafted[t] if x[1] <= 8]
        ir = lambda pid: str(log.get("status", {}).get(pid, "")).startswith(("IR", "O")) or \
            sum(pid in log["rosters"][d][str(n)]["i"] for d in S.days) > 0.2 * len(S.days)
        fit = [x for x in early if (not ir(x[2]) if S.goalie(x[2]) else S.total(x[2])[0] >= 0.75 * season_games)]
        bust = max(fit or early, key=lambda x: gap(x[0], x[2]))
        C[t]["steal"], C[t]["bust"] = entry(steal), entry(bust)
        sv[t], bv[t] = gap(steal[0], steal[2]), gap(bust[0], bust[2])
        fs[t] = {"player": S.P[steal[2]]["n"], "pick": steal[0], "round": steal[1]}
        fb[t] = {"player": S.P[bust[2]]["n"], "pick": bust[0], "count": "{}{}".format(rank(bust[2]) - 1, "+" if bust[2] not in yr else "")}
    n = {"all": 0, "gone": 0}
    for t in sorted(teams, key=sv.get):                  # every team's best value pick is a good one
        k = "all" if C[t]["steal"]["kept"] else "gone"
        C[t]["steal"]["roast"] = LINES["steal"][k][n[k] % len(LINES["steal"][k])].format(**fs[t])
        n[k] += 1
    assign(C, "bust", sorted(teams, key=bv.get), fb)

    # Draft class: points from everyone you picked, whoever has them now, against what those picks
    # usually bring (a line through all 204 picks)
    got = {x[3]: S.total(x[3])[2] if x[3] in S.P else 0.0 for x in log["draft"]}
    fit = np.polyfit([math.log(x[0] + 6) for x in log["draft"]], [got[x[3]] for x in log["draft"]], 1)
    over = {t: sum(got[p] - np.polyval(fit, math.log(k + 6)) for k, _, p in drafted[t]) for t in teams}
    dr = ranks_from(over)
    grades = ["A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D", "D-", "F"]
    table = [[t, grades[dr[t] - 1], round(over[t])] for t in sorted(teams, key=dr.get)]
    for t in teams:
        C[t]["draft"] = {"rank": dr[t], "grade": grades[dr[t] - 1], "table": table}
    assign(C, "draft", sorted(teams, key=dr.get), {t: {"first": table[0][0], "last": table[-1][0], "rank_ord": ordinal(dr[t])} for t in teams})

    # Dud: worst of the players started all the time (not the bust again)
    f, low = {}, {}
    for t in teams:
        reg = {p: x for p, x in acc[t].items() if x[1][0] >= need and not S.goalie(p) and p != C[t]["bust"]["id"]}
        # Someone who scores isn't the dud, however little else he does
        ppg = lambda p: (reg[p][1][1][0] + reg[p][1][1][1]) / reg[p][1][0]
        every = [x for q, x in acc[t].items() if not S.goalie(q)]
        usual = sum(x[0] for x in every) / sum(x[1][0] for x in every)
        quiet = [p for p in reg if ppg(p) < (0.45 if S.P[p]["p"] == "D" else 0.65) and reg[p][0] / reg[p][1][0] < 0.95 * usual]
        p = min(quiet or reg, key=lambda p: reg[p][0] / reg[p][1][0])
        v, s = reg[p]
        low[t] = v / s[0]
        others = sorted((q for q in reg if q not in (p, C[t]["mvp"]["id"])), key=lambda q: reg[q][0] / reg[q][1][0])
        mid = others[len(others) // 3:]
        pick = [mid[0], mid[len(mid) // 2]] if len(mid) > 2 else others[:2]
        C[t]["dud"] = dict(S.card(p), gp=s[0], line=S.line(p, s, False), suspects=[S.card(q) for q in pick], per=round(low[t], 1),
                           team_per=round(usual, 1),
                           also=[[S.P[q]["n"], round(reg[q][0] / reg[q][1][0], 1)] for q in others if q not in pick and q in quiet][:2])
        f[t] = {"player": S.P[p]["n"], "gp": s[0]}
    assign(C, "dud", sorted(teams, key=lambda t: -low[t]), f)

    # Pickups and goodbyes
    f, best = {}, {}
    for t in teams:
        n = S.num[t]
        mine = {x[2] for x in drafted[t]}
        got = {}
        for ts, kind, pid, src, dst, _ in S.moves:
            if dst == n and kind == "add" and pid not in mine and pid not in got:
                got[pid] = day_of(ts)
        traded = {m[2] for m in S.moves if m[1] == "trade" and m[4] == n}
        opts = {p: (S.value(p, acc[t][p][1]), acc[t][p][1]) for p in got if p in acc[t] and p not in traded}
        if not opts:
            continue
        p = max(opts, key=lambda p: opts[p][0])
        best[t] = opts[p][0]
        C[t]["pickup"] = dict(S.card(p), gp=opts[p][1][0], pts=round(opts[p][1][2]), line=S.line(p, opts[p][1]), date=nice_date(got[p]), kept=p in S.last_roster[n],
                              adds=adds[t])
        f[t] = {"player": S.P[p]["n"], "date": nice_date(got[p]), "adds": adds[t], "rest": adds[t] - 1}
    assign(C, "pickup", sorted(best, key=lambda t: -best[t]), f)

    f, hurt = {}, {}
    for t in teams:
        n, found = S.num[t], {}
        mv = [(day_of(m[0]), m) for m in S.moves]
        for d, m in mv:
            if m[1] != "drop" or m[3] != n or m[2] not in yr:
                continue
            back = min((x for x, q in mv if q[2] == m[2] and q[4] == n and q[0] > m[0]), default=None)
            start = (date.fromisoformat(d) + timedelta(days=1)).isoformat()
            # the day he came back belongs to him being back
            tot = S.total(m[2], start, back or "9999")
            v = S.value(m[2], tot)
            if tot[0] and (m[2] not in found or v > found[m[2]][0]):
                found[m[2]] = (v, d, tot, back)
        if not found:
            continue
        p = max(found, key=lambda p: found[p][0])
        v, d, tot, back = found[p]
        now = S.name.get(max(m for m in log["moves"] if m[2] == p)[4])    # as of today, not the last week shown
        hurt[t] = v
        C[t]["gone"] = dict(S.card(p), gp=tot[0], pts=round(tot[2]), line=S.line(p, tot), date=nice_date(d), now=now, back=nice_date(back) if back else None)
        f[t] = {"player": S.P[p]["n"]}
    n = defaultdict(int)
    for k, t in enumerate(sorted(hurt, key=lambda t: -hurt[t])):
        g = C[t]["gone"]
        pts = sum(int(x[0]) for x in g["line"][:2]) if g["pos"] != "G" else 99
        tier = "bad" if k < 4 else "good" if pts < 0.45 * g["gp"] else "mid"
        g["roast"] = LINES["gone"][tier][n[tier] % len(LINES["gone"][tier])].format(**f[t])
        n[tier] += 1

    # Trades: what each side has had since, whoever he plays for now
    deals = defaultdict(list)
    for ts, kind, pid, src, dst, tid in S.moves:
        if kind == "trade":
            deals[tid].append((ts, pid, src, dst))
    trade = {}
    for tid, xs in deals.items():
        start = (date.fromisoformat(day_of(xs[0][0])) + timedelta(days=1)).isoformat()
        sides = {n for x in xs for n in x[2:4]}
        if len(sides) != 2 or start > S.end:
            continue
        got = {n: [x[1] for x in xs if x[3] == n] for n in sides}
        v = {n: sum(S.value(p, S.total(p, start)) for p in got[n]) for n in sides}
        gp = {n: sum(S.total(p, start)[0] for p in got[n]) for n in sides}
        a, b = sides
        if min(gp.values()) < 5:
            continue                                     # too soon to call
        for n, o in ((a, b), (b, a)):
            diff = v[n] - v[o]
            t = S.name[n]
            if t not in trade or abs(diff) > abs(trade[t][0]):
                trade[t] = (diff, {"with": S.name[o], "date": nice_date(day_of(xs[0][0])),
                                   "got": [dict(S.card(p), line=S.line(p, S.total(p, start))[:2]) for p in got[n]],
                                   "gave": [dict(S.card(p), line=S.line(p, S.total(p, start))[:2]) for p in got[o]]})
    n = defaultdict(int)
    for t, (diff, d) in sorted(trade.items()):
        d["won"] = 0 if abs(diff) < 60 else 1 if diff > 0 else -1
        d["diff"] = round(abs(diff))
        if not d["won"]:
            continue                                     # nobody wants a card about a fair trade
        k = {1: "won", -1: "lost", 0: "even"}[d["won"]]
        d["roast"] = LINES["trade"][k][n[k] % len(LINES["trade"][k])].format(who=d["with"])
        n[k] += 1
        C[t]["trade"] = d

    # Bench
    f, wasted, bstat = {}, {}, {}
    for t in teams:
        b = S.benched[S.num[t]]
        sk = [x for x in b if not S.goalie(x[1])]
        tot = np.sum([x[2] for x in sk], axis=0) if sk else np.zeros(8, int)
        if not sk:
            continue
        one = lambda x: S.pts[x[0]][x[1]]
        night = max(sk, key=one)
        wasted[t] = sum(one(x) for x in sk)
        # Weeks a benched skater's stats, added to the total, would have changed a result
        flips = 0
        for w in S.weeks:
            wk = data["weeks"][w]
            m = next((m for m in wk["matchups"] if t in (m["t1"], m["t2"])), None)
            if not m:
                continue
            o = m["t2"] if m["t1"] == t else m["t1"]
            extra = np.sum([x[2] for x in sk if wk["week_start"] <= x[0] <= wk["week_end"]] or [np.zeros(8, int)], axis=0)
            me, you = vals(wk, t)[:8], vals(wk, o)[:8]
            cats = [c if m["t1"] == t else {"1": "2", "2": "1", "T": "T"}[c] for c in m["cats"]]
            now = cats.count("1") - cats.count("2")
            then = now + sum(int(np.sign(a + e - y) - np.sign(a - y)) for a, e, y in zip(me, extra, you))
            flips += now <= 0 < then
        inj = sum(1 for x in sk if x[1] in log["rosters"][x[0]][str(S.num[t])]["i"])
        C[t]["bench"] = {"games": len(sk), "injured": inj, "goals": int(tot[0]), "assists": int(tot[1]), "shots": int(tot[4]), "hits": int(tot[6]), "flips": flips,
                         "night": dict(S.card(night[1]), date=nice_date(night[0]), line=[x for x in S.line(night[1], [1, night[2]]) if x[0] != "0"])}
        f[t] = {"player": S.P[night[1]]["n"], "date": nice_date(night[0]), "games": f_games(len(sk))}
    assign(C, "bench", sorted(wasted, key=wasted.get), f)

    # Goalie minimum: weeks under it hand over W, SV, SV% and SHO
    gmin = data["meta"].get("goalie_min") or 3
    short = {t: [w for w in S.weeks if (data["weeks"][w].get("goalie_gp") or {}).get(t, 99) < gmin] for t in teams}
    for k, t in enumerate(sorted((t for t in teams if short[t]), key=lambda t: (-len(short[t]), t))):
        cost = 0
        for w in short[t]:
            wk = data["weeks"][w]
            m = next((m for m in wk["matchups"] if t in (m["t1"], m["t2"])), None)
            if not m:
                continue
            o = m["t2"] if m["t1"] == t else m["t1"]
            if wk["goalie_gp"].get(o, 99) < gmin:
                continue
            c = fd.compare_cats(vals(wk, t), vals(wk, o))
            cost += sum(1 for lab, x in zip(fd.STAT_LABELS, c) if lab in fd.GOALIE_CATS and x != "2")
        C[t]["goalies"] = {"weeks": [int(w) for w in short[t]], "min": gmin, "cost": cost,
                           "roast": LINES["goalies"]["bad"][k % len(LINES["goalies"]["bad"])]}

    close_g = {t: [sum(1 for tt, _, a, b, _, _, _ in this if tt == t and a - b == 1), sum(1 for tt, _, a, b, _, _, _ in this if tt == t and b - a == 1)] for t in teams}

    # Worst beat: the best week (PWW rank) that still ended in a loss, then the closest
    pick = {}
    for t in teams:
        lost = []
        for tt, o, a, b, d, w, _ in this:
            if tt == t and b > a:
                pr = ranks_from(data["weeks"][str(w)]["pww"])
                lost.append((pr[t], b - a, w, o, a, b, d, pr[o]))
        if lost:
            pick[t] = min(lost)
    n = defaultdict(int)
    for t in sorted(pick, key=lambda t: (pick[t][0], pick[t][1], t)):
        pr, _, w, o, a, b, d, opr = pick[t]
        wk = data["weeks"][str(w)]
        close = []
        gp = wk.get("goalie_gp") or {}
        forfeit = gp.get(t, 99) < gmin
        for lab, x, y in zip(fd.STAT_LABELS, vals(wk, t), vals(wk, o)):
            if x < y and lab != "SV%" and not (forfeit and lab in fd.GOALIE_CATS):
                close.append(((y - x) / max(np.std([vals(wk, q)[fd.STAT_LABELS.index(lab)] for q in teams]), 1e-9), lab, int(x), int(y)))
        close.sort()
        C[t]["beat"] = {"by_one": close_g[t], "scores": [round(wk["pww"][t]), round(wk["pww"][o])], "week": w, "opp": o, "score": [a, b, d], "pww_rank": pr, "opp_rank": opr, "close": [c[1:] for c in close[:3] if c[0] < 0.6]}
        k = "top" if pr <= 3 else "good" if pr <= 5 else "poor"
        C[t]["beat"]["roast"] = LINES["beat"][k][n[k] % len(LINES["beat"][k])].format(pww_ord=ordinal(pr))
        n[k] += 1

    # Nemesis and victim, over both seasons
    for k, t in enumerate(sorted(teams)):
        h = {}
        for tt, o, a, b, d, w, _ in met:
            if tt == t and o in data["teams"]:
                x = h.setdefault(o, [0, 0, 0, 0, 0, 0])
                x[0 if a > b else 1 if b > a else 2] += 1
                x[3] += a; x[4] += b; x[5] += d
        h = {o: x for o, x in h.items() if sum(x[:3]) >= 2}
        # Worst record first: share of matchups won, then the longer run of it, then categories
        cs = lambda o: ((h[o][0] + h[o][2] / 2) / sum(h[o][:3]), h[o][0] - h[o][1], (h[o][3] + h[o][5] / 2) / sum(h[o][3:]))
        nem, vic = min(h, key=cs), max(h, key=cs)
        C[t]["rival"] = {"all": [[o, h[o][:3]] for o in sorted(h, key=lambda o: (-(h[o][0] - h[o][1]), o))], "nemesis": nem, "n_rec": h[nem], "victim": vic, "v_rec": h[vic],
                         "others": [o for o in sorted(h, key=cs) if o not in (nem, vic)][2:4],
                         "roast": LINES["rival"]["all"][k % 12].format(nemesis=nem, victim=vic)}

    # Manager type: the trait that sets this team apart most, no type used twice
    tr = {t: {} for t in teams}
    for t in teams:
        n = S.num[t]
        tot = np.sum([s[1] for p, (_, s) in acc[t].items() if not S.goalie(p)], axis=0)
        played = [data["weeks"][w]["pww"] for w in S.weeks if t in data["weeks"][w]["pww"]]
        wr = [ranks_from(x)[t] for x in played]
        tr[t] = {"adds": adds[t], "goalie_gp": sum(s[0] for p, (_, s) in acc[t].items() if S.goalie(p)),
                 "rough": int(tot[6] + tot[2]), "swing": float(np.std([x[t] for x in played])), "luck": luck[t] * through,
                 "kept": sum(1 for x in drafted[t] if x[2] in S.last_roster[n]), "faceoffs": int(tot[5]), "shots": int(tot[4]),
                 "best": min(wr), "worst": max(wr)}
    zs = {k: (np.mean([tr[t][k] for t in teams]), np.std([tr[t][k] for t in teams]) or 1) for k in tr[teams[0]]}
    opts = sorted(((abs(tr[t][k] - zs[k][0]) / zs[k][1], t, k, 1 if tr[t][k] > zs[k][0] else -1) for t in teams for k in zs), reverse=True)
    used = set()
    for z, t, k, sign in opts:
        if "type" in C[t] or (k, sign) in used or (k, sign) not in TYPES:
            continue
        used.add((k, sign))
        name, short, text = TYPES[k, sign]
        x = dict(tr[t], weeks=through, drafted=len(drafted[t]), best_ord=ordinal(tr[t]["best"]), worst_ord=ordinal(tr[t]["worst"]),
                 luck_pts="{:.0f}".format(abs(tr[t]["luck"])))
        C[t]["type"] = {"name": name, "short": short.format(**x), "roast": text.format(**x)}

    book = [[t, C[t]["type"]["name"], C[t]["type"]["short"]] for t in sorted(teams, key=place.get) if "type" in C[t]]
    for t in teams:
        C[t]["yearbook"] = {"rows": book}

    # Playoff odds (not once the season is over)
    if odds and edition == "half":
        o = odds["odds"]
        at = odds["history"].get(str(through))
        prob = dict(zip(odds["teams"], at)) if at else {t: o[t]["playoffs"] for t in teams}
        n = defaultdict(int)
        for t in sorted(teams, key=lambda t: -prob[t]):
            tier = "lock" if prob[t] >= .8 else "live" if prob[t] >= .3 else "slim" if prob[t] >= .03 else "dead"
            C[t]["odds"] = {"playoffs": prob[t], "roast": LINES["odds"][tier][n[tier] % len(LINES["odds"][tier])]}
            n[tier] += 1

    # Penalty sheet
    worst = {"dud": ranks_from(low, False), "bust": ranks_from(bv), "gone": ranks_from(hurt), "bench": ranks_from(wasted)}
    calls = {"dud": "Interference", "bust": "Charging", "gone": "Giveaway", "bench": "Too many men on the bench"}
    detail = {"dud": lambda c: "{}, {} starts".format(c["name"], c["gp"]), "bust": lambda c: "{} at pick {}".format(c["name"], c["pick"]),
              "gone": lambda c: "Dropped {}".format(c["name"]), "bench": lambda c: "{} left sitting".format(f_games(c["games"]))}
    pim = {}
    for t in teams:
        rows = []
        for k in (k for k in calls if k in C[t]):
            C[t][k]["call"], C[t][k]["min"], C[t][k]["worst"] = calls[k], minutes(worst[k][t]), worst[k][t]
            rows.append([calls[k], detail[k](C[t][k]), C[t][k]["min"]])
        if "goalies" in C[t]:
            g = C[t]["goalies"]
            g["call"], g["min"] = "Goaltender interference", 2 * len(g["weeks"]) if len(g["weeks"]) < 3 else 10
            rows.append([g["call"], "Week{} {}".format("s" if len(g["weeks"]) > 1 else "", ", ".join(map(str, g["weeks"]))), g["min"]])
        if C[t].get("trade", {}).get("won") == -1:
            C[t]["trade"]["call"], C[t]["trade"]["min"] = "Being robbed", 5
            rows.append(["Being robbed", "Trade with {}".format(C[t]["trade"]["with"]), 5])
        pim[t] = sum(r[2] for r in rows)
        C[t]["sheet"] = {"rows": sorted(rows, key=lambda r: -r[2]), "total": pim[t]}
    pr = ranks_from(pim)
    for t in teams:
        C[t]["sheet"]["rank"] = pr[t]
    assign(C, "sheet", sorted(teams, key=lambda t: -pr[t]), {t: {} for t in teams})

    return {"season": data["meta"]["season"], "edition": edition, "through": through, "end": S.end,
            "teams": {t: {"num": S.num[t], "logo": data["teams"][t]["logo"], "cards": C[t]} for t in teams}}


def main(argv):
    seasons = json.loads((DOCS / "seasons.json").read_text(encoding="utf-8"))
    season = seasons["current"]
    data = json.loads((DOCS / "data-{}.json".format(season)).read_text(encoding="utf-8"))
    lkey = data["meta"].get("league_key")
    if not lkey or "week_start" not in data["weeks"].get("1", {}):
        return 0
    now = fd.yahoo_today().isoformat()                   # Yahoo can leave the last week marked live
    done = [int(w) for w, v in data["weeks"].items() if not v.get("is_current") or v["week_end"] < now]
    if not done:
        return 0
    done = max(done)
    path = lambda e: DOCS / "wrapped-{}-{}.json".format(season, e)
    old = {e: json.loads(path(e).read_text(encoding="utf-8")) for e in ("half", "full") if path(e).exists()}
    plan = old.get("half", {}).get("plan")
    if not plan:
        m = sl.get("league/{}".format(lkey))["league"][0]
        plan = {"end": int(m["end_week"])}
    middle = plan["end"] // 2
    edition = "full" if done >= plan["end"] or "--full" in argv else "half"
    through = done if edition == "full" else min(done, middle)
    force = "--force" in argv or "--full" in argv
    lp = sl.ROOT / "cache" / "log-{}.json".format(season)
    if not force and (old.get(edition, {}).get("through") == through or through < 6):
        # Nothing to publish. Top the log up weekly, so the final edition isn't one huge download.
        last = max(json.loads(lp.read_text(encoding="utf-8"))["rosters"], default="") if lp.exists() else ""
        if edition == "half" and (not last or (fd.yahoo_today() - date.fromisoformat(last)).days > 8):
            sl.update(season, lkey, data["weeks"]["1"]["week_start"], fd.yahoo_today().isoformat())
        return 0
    # Wait two days after the last week shown so late stat corrections are in.
    end = data["weeks"][str(through)]["week_end"]
    today = fd.yahoo_today()
    if not force and (old.get(edition) or edition == "full") and today < date.fromisoformat(end) + timedelta(days=2):
        return 0
    log = sl.update(season, lkey, data["weeks"]["1"]["week_start"], today.isoformat())
    prevs = [s["season"] for s in seasons["seasons"] if s["season"] < season]
    prev = json.loads((DOCS / "data-{}.json".format(max(prevs))).read_text(encoding="utf-8")) if prevs else None
    op = DOCS / "odds-{}.json".format(season)
    odds = json.loads(op.read_text(encoding="utf-8")) if op.exists() else None
    finish = None
    if edition == "full" and done >= plan["end"]:
        st = sl.numbered(sl.get("league/{}/standings".format(lkey))["league"][1]["standings"][0]["teams"])
        num = {v["team_key"]: t for t, v in data["teams"].items()}
        finish = {}
        for x in st:
            extra = {}
            for y in x["team"][1:]:
                if isinstance(y, dict):
                    extra.update(y)
            finish[num[fd._flat(x["team"][0])["team_key"]]] = int(extra["team_standings"]["rank"])
    out = build(data, log, prev, odds, through, edition, finish)
    add_headshots(out)
    out["plan"] = plan
    out["final"] = edition == "full" or through == middle
    if "--full" in argv:
        print("full edition builds:", len(out["teams"]), "teams")
        return 0
    path(edition).write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (DOCS / "wrapped.json").write_text(json.dumps({"season": season, "edition": edition, "file": path(edition).name,
                                                   "through": through, "final": out["final"]}), encoding="utf-8")
    print("wrapped: {} edition through week {}{}".format(edition, through, " (final)" if out["final"] else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
