"""
keep_fresh.py - refresh the site on a Brisbane-time schedule from inside one GitHub run.

GitHub's own schedule trigger runs only about 2 of 7 times a day, hours late. So each run of
the workflow stays up for up to ~5.5 hours, updating at every slot below, and the workflow
then starts its own next run (workflow_dispatch, allowed with the built-in token). The
chain keeps going by itself. If it ever breaks, the next late scheduled run restarts it.

Slots (Brisbane time, NHL season Oct-Apr only):
    Monday           every 15 min, 08:00-16:45   (the week is decided: Sunday's US games)
    Tuesday-Sunday   every 30 min, 09:00-16:30
Nothing after 16:45: Yahoo rolls over to the next day at midnight US Pacific (5-6pm
Brisbane).

    python scripts/keep_fresh.py              # the loop (what the workflow runs)
    python scripts/keep_fresh.py --plan       # print the next slots and exit
    python scripts/keep_fresh.py --in-season  # exit 0 in season, 1 out of it
"""
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone

BNE = timezone(timedelta(hours=10))            # Brisbane has no daylight saving
SEASON_MONTHS = {10, 11, 12, 1, 2, 3, 4}
BUDGET = timedelta(hours=5, minutes=30)        # GitHub stops a job at 6 hours
GRACE = timedelta(minutes=14)                  # a slot counts as "now" for this long

DATA_FILES = "docs/data.json docs/data-*.json docs/seasons.json"
EXTRA_FILES = ("docs/odds-*.json", "docs/wrapped*.json", "cache/log-*.json")


def day_slots(day):
    """The update times (aware datetimes) for one Brisbane calendar date."""
    if day.month not in SEASON_MONTHS:
        return []
    if day.weekday() == 0:                       # Monday
        start, end, step = (8, 0), (16, 45), 15
    else:
        start, end, step = (9, 0), (16, 30), 30
    t = datetime(day.year, day.month, day.day, *start, tzinfo=BNE)
    stop = datetime(day.year, day.month, day.day, *end, tzinfo=BNE)
    out = []
    while t <= stop:
        out.append(t)
        t += timedelta(minutes=step)
    return out


def next_slot(now):
    """First slot strictly after now (searches up to 200 days ahead, covering the off-season)."""
    d = now.astimezone(BNE).date()
    for k in range(200):
        for s in day_slots(d + timedelta(days=k)):
            if s > now:
                return s
    return None


def due(now):
    """Whether now falls on a slot (within GRACE after it)."""
    d = now.astimezone(BNE).date()
    return any(s <= now < s + GRACE for s in day_slots(d))


def in_season(now):
    return now.astimezone(BNE).month in SEASON_MONTHS


def sh(cmd):
    print("$", cmd, flush=True)
    return subprocess.run(cmd, shell=True).returncode


def update():
    """One refresh: fetch, then commit and push the data if it changed."""
    # Start from the latest main: picks up data or code pushed since the last slot.
    if sh("git fetch -q origin main") == 0:
        sh("git reset -q --hard origin/main")
    if sh("python scripts/fetch_data.py") != 0:
        print("fetch failed; trying again at the next slot", flush=True)
        return
    # Extras: the results still go out if one of these fails.
    for script in ("odds.py", "wrapped.py"):
        if sh("python scripts/" + script) != 0:
            print(script + " failed; carrying on without it", flush=True)
    sh("git add " + DATA_FILES)
    for files in EXTRA_FILES:                    # one by one: git add stages nothing if a name is missing
        sh("git add " + files)
    if sh("git diff --staged --quiet") == 0:
        print("no change", flush=True)
        return
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    sh('git commit -q -m "Auto-update: {}"'.format(stamp))
    for _ in range(3):                           # someone else may have pushed meanwhile
        if sh("git pull -q --rebase") == 0 and sh("git push -q") == 0:
            return
        sh("git rebase --abort")                 # a clash on the data files: leave it to the next slot
        time.sleep(20)
    print("push failed; the next slot will carry these changes", flush=True)


def loop():
    start = datetime.now(timezone.utc)
    print("keep_fresh: started", start.astimezone(BNE).strftime("%a %d %b %H:%M Brisbane"), flush=True)
    while True:
        now = datetime.now(timezone.utc)
        if due(now):
            update()
        now = datetime.now(timezone.utc)
        nxt = next_slot(now)
        hand_over = start + BUDGET
        if nxt is None or nxt > hand_over:
            wait = max(0.0, (hand_over - now).total_seconds())
            print("next slot {} is past this run; handing over in {:.0f} min".format(
                nxt.astimezone(BNE).strftime("%a %H:%M") if nxt else "none", wait / 60), flush=True)
            # Off-season, don't sit idle: hand over straight away (the chain stops there).
            if in_season(now):
                time.sleep(wait)
            return 0
        wait = max(0.0, (nxt - now).total_seconds())
        print("sleeping {:.0f} min until {}".format(wait / 60, nxt.astimezone(BNE).strftime("%a %H:%M")), flush=True)
        time.sleep(wait)


def main(argv):
    if "--plan" in argv:
        t = datetime.now(timezone.utc)
        for _ in range(12):
            t = next_slot(t)
            print(t.strftime("%a %d %b %H:%M Brisbane"))
        return 0
    if "--in-season" in argv:
        return 0 if in_season(datetime.now(timezone.utc)) else 1
    return loop()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
