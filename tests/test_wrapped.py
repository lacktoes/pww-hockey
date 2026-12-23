"""python tests/test_wrapped.py - checks the season log, the odds and every Wrapped card."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import fetch_data as fd  # noqa: E402
import odds as od  # noqa: E402
import season_log as sl  # noqa: E402
import wrapped_lines as wl  # noqa: E402

bad = []


def check(ok, what):
    if not ok:
        bad.append(what)


load = lambda p: json.loads((ROOT / p).read_text(encoding="utf-8"))
season = load("docs/seasons.json")["current"]
data, log = load("docs/data-{}.json".format(season)), load("cache/log-{}.json".format(season))
num = {t: v["team_key"].rsplit(".", 1)[1] for t, v in data["teams"].items()}

# The daily log must add up to the weekly totals the site already shows.
n = off = 0
for w, wk in data["weeks"].items():
    days = fd.week_days(wk["week_start"], wk["week_end"])
    if wk.get("is_current") or days[-1] not in log["rosters"]:
        continue
    for t in data["teams"]:
        got = dict.fromkeys(["G", "A", "PIM", "PPP", "SOG", "FW", "HIT", "BLK", "W", "SV", "SA", "SHO"], 0)
        for d in days:
            for i in log["rosters"][d][num[t]]["a"]:
                line = log["games"][d].get(i)
                if line:
                    for k, v in zip(["W", "SV", "SA", "SHO"] if log["players"][i]["p"] == "G" else ["G", "A", "PIM", "PPP", "SOG", "FW", "HIT", "BLK"], line):
                        got[k] += v
        for k in got:
            if k != "SA":
                n += 1
                # The NHL corrects shots, saves and the like after Yahoo has locked the week
                if abs(got[k] - float(wk["stats"][t][k])) > (3 if k in ("SOG", "FW", "HIT", "BLK", "SV") else 0):
                    off += 1
                    print("  week {} {} {}: log {} site {}".format(w, t, k, got[k], wk["stats"][t][k]))
print("log against weekly totals: {} compared, {} differ".format(n, off))
check(n and not off, "the daily log doesn't add up to the weekly totals")

# Odds
o = load("docs/odds-{}.json".format(season))
check(abs(sum(v["playoffs"] for v in o["odds"].values()) - 6) < 0.02, "playoff odds should sum to 6 places")
check(abs(sum(v["title"] for v in o["odds"].values()) - 1) < 0.02, "title odds should sum to 1")
check(all(abs(sum(v["seeds"]) - 1) < 0.02 for v in o["odds"].values()), "each team's finishing places should sum to 1")

# Every joke's blanks must be ones wrapped.py fills
allowed = {"record": {"rank_ord"}, "mvp": {"player"}, "dud": {"player", "gp"}, "steal": {"player", "pick", "round"}, "bust": {"player", "pick", "count"},
           "trade": {"who"}, "pickup": {"player", "date", "adds", "rest"}, "gone": {"player"}, "bench": {"player", "date", "games"}, "goalies": set(), "beat": {"pww_ord"},
           "rival": {"nemesis", "victim"}, "weekly": set(), "highs": {"nth", "week"}, "mvps": {"player", "rank_ord", "top"},
           "core": {"five", "used"}, "stars": {"different", "times", "lead"}, "draft": {"rank_ord", "first", "last"}, "odds": set(), "sheet": set()}
for kind, tiers in wl.LINES.items():
    for lines in tiers.values():
        check(len(set(lines)) == len(lines), kind + " repeats a line")
        for s in lines:
            check(set(p[1] for p in __import__("string").Formatter().parse(s) if p[1]) <= allowed[kind], "unknown blank in: " + s)

# Cards
W = load("docs/" + load("docs/wrapped.json")["file"])
check(len(W["teams"]) == 12, "12 teams")
for kind in wl.LINES:
    said = [v["cards"][kind]["roast"] for v in W["teams"].values() if kind in v["cards"]]
    check(len(set(said)) == len(said), "two teams got the same {} line".format(kind))
types = [v["cards"].get("type", {}).get("name") for v in W["teams"].values()]
check(None not in types and len(set(types)) == 12, "every team needs its own manager type: {}".format(types))
for t, v in W["teams"].items():
    c = v["cards"]
    check("{" not in json.dumps([x.get("roast") for x in c.values()]), t + ": unfilled blank")
    check(c["dud"]["id"] not in (c["bust"]["id"], c["mvp"]["id"]), t + ": dud repeats another card")
    check(c["dud"]["id"] not in [s["id"] for s in c["dud"]["suspects"]] and len(c["dud"]["suspects"]) == 2, t + ": dud suspects")
    check(c["sheet"]["total"] == sum(r[2] for r in c["sheet"]["rows"]), t + ": penalty total")
    check(c["dud"]["per"] < c["dud"]["team_per"], "{}: dud {} beats the team average".format(t, c["dud"]["name"]))
    check(c["mvp"]["pos"] != "G" and c["mvp"]["pts"] == max(x["pts"] for x in c["core"]["top"]), t + ": MVP isn't the top skater")
    check(c["mvps"]["table"][c["mvps"]["rank"] - 1]["team"] == t, t + ": MVP table")
    r = {o: x for o, x in c["rival"]["all"]}
    pc = lambda x: (x[0] + x[2] / 2) / sum(x)
    check(pc(r[c["rival"]["nemesis"]]) == min(map(pc, r.values())) and pc(r[c["rival"]["victim"]]) == max(map(pc, r.values())), t + ": nemesis or victim isn't the extreme")
    check(c["rival"]["nemesis"] not in c["rival"]["others"], t + ": rival options")
    check(c["steal"]["id"] != c["bust"]["id"], t + ": steal is also the bust")

print("FAILED:\n  " + "\n  ".join(bad) if bad else "all checks passed")
sys.exit(bool(bad))
