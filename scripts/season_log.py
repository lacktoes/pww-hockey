"""
season_log.py - who did what for whom, every day of the season (for Wrapped).

Keeps cache/log-<season>.json, adding only the days it hasn't got:
    players  {id: {n: name, p: position, img: headshot, t: NHL team}}
    rosters  {date: {team number: {a: [active ids], b: [bench], i: [IR / NA]}}}
    games    {date: {id: [stats]}}   rostered or previously dropped players who played that day
             skaters [G, A, PIM, PPP, SOG, FW, HIT, BLK], goalies [W, SV, SA, SHO]
    loose    {date: [ids]}    players nobody had that day whose stats were looked up anyway
    ranks    {id: Yahoo's season rank}, top RANK_CAP only
    status   {id: IR, DTD...} for early picks, as of the last update
    draft    [[pick, round, team number, id]]
    moves    [[timestamp, type, id, from team or 0, to team or 0, transaction id]]
Only finished days are stored, so the file changes about once a day.
"""
import json
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_data as fd  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
BASE = "https://pub-api-ro.fantasysports.yahoo.com/fantasy/v2/"
SKATER = ["1", "2", "5", "8", "14", "16", "31", "32"]
GOALIE = ["19", "25", "24", "27"]
RANK_CAP = 400
PACIFIC = timezone(timedelta(hours=-8))
GAP = 1.0                 # seconds between requests. Yahoo shuts out anyone who asks too often
_session = requests.Session()
_session.headers["User-Agent"] = "Mozilla/5.0"
_last = [0.0]


class Blocked(RuntimeError):
    """Yahoo said to slow down. Stop asking; the days already saved are kept for next time."""


def get(path):
    err = ""
    for k in range(3):
        time.sleep(max(0.0, _last[0] + GAP - time.monotonic()))
        _last[0] = time.monotonic()
        try:
            r = _session.get(BASE + path, params={"format": "json"}, timeout=60)
            if r.status_code in (429, 999):
                raise Blocked("Yahoo asked us to slow down (HTTP {})".format(r.status_code))
            if r.status_code == 200:
                return r.json()["fantasy_content"]
            err = "HTTP {}".format(r.status_code)
        except (requests.RequestException, ValueError) as exc:
            err = str(exc)
        time.sleep(3 * (k + 1))
    raise RuntimeError("{}: {}".format(path, err))


def tnum(team_key):
    return int(team_key.rsplit(".", 1)[1])


def stat_line(p, position):
    vals = {}
    for x in p[1:]:
        if isinstance(x, dict) and "player_stats" in x:
            vals = {s["stat"]["stat_id"]: s["stat"]["value"] for s in x["player_stats"].get("stats", [])}
    ids = GOALIE if position == "G" else SKATER
    if not vals or all(vals.get(i) in ("-", None, "") for i in ids):
        return None                                      # no game that day
    out = [fd._num(vals.get(i)) for i in ids]
    if position == "G" and not out[1] and not out[2]:
        return None                                      # dressed but never played
    return [int(v) for v in out]


def info(p):
    f = fd._flat(p[0])
    return f["player_id"], {"n": f["name"]["full"], "p": f.get("primary_position") or f.get("display_position", "").split(",")[0],
                            "t": f.get("editorial_team_abbr", ""), "img": f.get("image_url", "")}


def numbered(d):
    return [d[k] for k in sorted((k for k in d if k.isdigit()), key=int)] if isinstance(d, dict) else []


def update(season, league_key, start, today, teams=range(1, 13)):
    path = ROOT / "cache" / "log-{}.json".format(season)
    log = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {
        "players": {}, "rosters": {}, "games": {}, "draft": [], "moves": []}
    days = []
    d = date.fromisoformat(start)
    while d.isoformat() < today:
        days.append(d.isoformat())
        d += timedelta(days=1)
    new = [x for x in days if x not in log["rosters"]]
    if not new and log.get("complete"):
        return log
    log["complete"] = False
    # Yahoo corrects stats for a day or two: read the two days before the new ones again.
    if new and log["rosters"]:
        k = days.index(new[0])
        new = days[max(0, k - 2):k] + new
    game_id = league_key.split(".")[0]

    if not log["draft"]:
        dr = get("league/{}/draftresults".format(league_key))["league"][1]["draft_results"]
        log["draft"] = [[x["draft_result"]["pick"], x["draft_result"]["round"], tnum(x["draft_result"]["team_key"]),
                         x["draft_result"]["player_key"].rsplit(".", 1)[1]] for x in numbered(dr)]
    moves = []
    for x in numbered(get("league/{}/transactions".format(league_key))["league"][1]["transactions"]):
        t = x["transaction"]
        if t[0].get("status") != "successful" or t[0]["type"] == "commish" or len(t) < 2:
            continue
        for q in numbered(t[1].get("players", {})):
            pid, meta = info(q["player"])
            log["players"].setdefault(pid, meta)
            td = q["player"][1]["transaction_data"]
            td = td[0] if isinstance(td, list) else td
            src = tnum(td["source_team_key"]) if td.get("source_team_key") else 0
            dst = tnum(td["destination_team_key"]) if td.get("destination_team_key") else 0
            moves.append([int(t[0]["timestamp"]), td["type"], pid, src, dst, int(t[0]["transaction_id"])])
    log["moves"] = sorted(moves)

    log["ranks"] = {}
    for start_at in range(0, RANK_CAP, 25):
        ps = numbered(get("league/{}/players;start={};count=25;sort=AR".format(league_key, start_at))["league"][1]["players"])
        for k, q in enumerate(ps):
            log["ranks"][fd._flat(q["player"][0])["player_id"]] = start_at + k + 1

    # Who's hurt right now: a pick lost to injury isn't held against anyone
    log["status"] = {}
    for c in chunks([x[3] for x in log["draft"] if x[1] <= 8]):
        for q in numbered(get("league/{}/players;player_keys={}".format(league_key, ",".join("{}.p.{}".format(game_id, i) for i in c)))["league"][1]["players"]):
            f = fd._flat(q["player"][0])
            if f.get("status"):
                log["status"][f["player_id"]] = f["status"]

    def rosters(day):
        """Every team's day in one request: who was in which kind of slot, and what they did."""
        ts = get("league/{}/teams/roster;date={}/players/stats;type=date;date={}".format(league_key, day, day))["league"][1]["teams"]
        ros, lines = {}, {}
        for x in numbered(ts):
            t = tnum(fd._flat(x["team"][0])["team_key"])
            out = {"a": [], "b": [], "i": []}
            for q in numbered(x["team"][1]["roster"]["0"]["players"]):
                pid, meta = info(q["player"])
                extra = {}
                for y in q["player"][1:]:
                    if isinstance(y, dict):
                        extra.update(y)
                slot = fd._flat(extra.get("selected_position", [])).get("position")
                out["b" if slot == "BN" else "i" if slot in fd.BENCH else "a"].append(pid)
                log["players"][pid] = meta
                line = stat_line(q["player"], meta["p"])
                if line:
                    lines[pid] = line
            ros[str(t)] = out
        if len(ros) != len(teams):
            raise RuntimeError("{}: {} teams returned".format(day, len(ros)))
        return ros, lines

    def loose(job):
        """Dropped players nobody had that day (so a drop can be judged by what came after)."""
        day, c = job
        keys = ",".join("{}.p.{}".format(game_id, i) for i in c)
        ps = numbered(get("league/{}/players;player_keys={}/stats;type=date;date={}".format(
            league_key, keys, day))["league"][1]["players"])
        out = {}
        for q in ps:
            pid, meta = info(q["player"])
            line = stat_line(q["player"], meta["p"])
            if line:
                out[pid] = line
        return out

    def save():
        path.parent.mkdir(exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(log, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tmp.replace(path)

    try:
        for n, day in enumerate(new):
            ros, games = rosters(day)
            log["rosters"][day], log["games"][day] = ros, games
            log.setdefault("loose", {}).pop(day, None)

        # Players someone gave up on still need following while nobody has them, or a drop (or an
        # early pick who was cut) couldn't be judged. Only the ones worth judging: ranked players,
        # early picks and anyone traded.
        watch = set(log["ranks"]) | {x[3] for x in log["draft"] if x[1] <= 8} | {m[2] for m in log["moves"] if m[1] == "trade"}
        first = {}
        for m in log["moves"]:
            if m[1] == "drop" and m[2] in watch:
                first.setdefault(m[2], datetime.fromtimestamp(m[0], PACIFIC).date().isoformat())
        for day in days:
            held = {i for r in log["rosters"][day].values() for c in r.values() for i in c}
            done = set(log["loose"].get(day, []))
            for c in chunks(sorted((i for i, d in first.items() if d <= day and i not in held and i not in done), key=int)):
                log["games"][day].update(loose((day, c)))
                log["loose"][day] = sorted(done | set(c), key=int)
                done |= set(c)
        log["complete"] = True
    finally:
        save()                                           # keep whatever was read, even if cut short
    print("season log: {} days ({} read now), {} players, {} moves".format(
        len(log["rosters"]), len(new), len(log["players"]), len(log["moves"])), flush=True)
    return log


def chunks(x, n=25):
    return [x[i:i + n] for i in range(0, len(x), n)]


if __name__ == "__main__":
    s = json.loads((ROOT / "docs" / "seasons.json").read_text(encoding="utf-8"))["current"]
    dd = json.loads((ROOT / "docs" / "data-{}.json".format(s)).read_text(encoding="utf-8"))
    update(s, dd["meta"]["league_key"], dd["weeks"]["1"]["week_start"], fd.yahoo_today().isoformat())
