# PWW Hockey — data pipeline

The dashboard reads one JSON file per season plus a manifest, so the site can
show any season the account has data for.

## Data source (since Oct 2026): public feed, no login

Yahoo closed the official Fantasy API to legacy apps on 22 Jul 2026. The league
is **publicly viewable**, and Yahoo's own site reads public leagues through
`https://pub-api-ro.fantasysports.yahoo.com/fantasy/v2`, which returns the
**same v2 JSON**. `fetch_data.py` rewrites every official URL onto that host, so
nothing downstream changed. OAuth, secrets and `yahoo.env` aren't needed.

- To go back to OAuth (if Yahoo ever re-approves the app), set
  `YAHOO_BASE=https://fantasysports.yahooapis.com/fantasy/v2`.
- **Risks:** the host is undocumented, and it only works while the league stays
  public.
- 2026-27 league key: `477.l.1809`, set in `docs/league_keys.json`.
  `discover_leagues.py` needs OAuth, so add each new season's key by hand. Find
  it in the league URL (`hockey.fantasysports.yahoo.com/hockey/<id>`) plus
  `game/nhl` → `game_key`.
- In season, only weeks up to the live week are fetched. Live-week stats with no
  data yet (`None`, e.g. SV% before a team's goalie has played) count as 0.

## Files

| File | Written by | Purpose |
|---|---|---|
| `docs/league_keys.json` | `discover_leagues.py` | season → Yahoo league key (fetch config) |
| `docs/data-<season>.json` | `fetch_data.py` | one season of results |
| `docs/seasons.json` | `fetch_data.py` | manifest the front end reads to build the season selector |
| `docs/data.json` | `fetch_data.py` | copy of the current season, kept for backwards compatibility |
| `docs/matchup_overrides.json` | hand-edited | manual matchup pairings, keyed `{season: {week: [[t1, t2], ...]}}` |

Yahoo issues a **new game key every season**, and renewed leagues also get a
**new league ID**, so the whole league key (`{game_key}.l.{league_id}`) changes
every year. That is why discovery exists rather than a hardcoded key.

Discovery tries two routes:

1. `/users;use_login=1/games;game_codes=nhl/leagues` — lists every league the
   account has joined. Some apps get **HTTP 403** on this collection even with
   working credentials, because it reads the user record rather than a league.
2. **Renew chain** (automatic fallback) — follows each league's `renew` field
   back through history using only league-scoped reads.

A 403 is not a credentials problem. If the token refresh printed no error, auth
is fine — some apps are restricted to league-scoped endpoints and are refused on
anything that reads a user or a game.

The chain needs a league key to start from, resolved cheapest-first:

1. `--start-key 449.l.1809`
2. `$YAHOO_LEAGUE_KEY` — the key a working Yahoo tool already uses
3. `/game/nhl` + `--league <id>`
4. probing game keys against `--league <id>` (slow, last resort)

If everything but league reads is refused, pass a key you know works:

```bash
python scripts/discover_leagues.py --start-key 449.l.1809
```

## First-time setup

```bash
# 1. Find every season this account has played, and write the fetch config
python scripts/discover_leagues.py --league 1809

# 2. See what is configured and what has already been fetched
python scripts/fetch_data.py --list

# 3. Pull the full history (slow -- see below)
python scripts/fetch_data.py --backfill --skip-complete
```

## Routine use

```bash
python scripts/fetch_data.py                    # current season (what the Action runs)
python scripts/fetch_data.py --season 2024-25   # one season
python scripts/fetch_data.py --refetch-all --season 2025-26   # ignore the week cache
```

Completed weeks are cached and skipped. Only the live week and the one before it
are refetched, since Yahoo backdates stat corrections.

## Refresh schedule

`scripts/keep_fresh.py` refreshes on Brisbane time, October to April:

- **Monday:** every 15 minutes, 8am to 4:45pm, when Sunday's US games decide the week.
- **Other days:** every 30 minutes, 9am to 4:30pm.

**Why it works this way.** GitHub's own `schedule:` trigger only ran about 2 of 7 daily
times in Nov-Dec 2026, hours late.

**How it works.** Each workflow run stays up for up to about 5.5 hours. It updates at every
slot, then starts the next run itself (`workflow_dispatch` with the built-in token).
Overnight, a run just waits and hands over. The chain needs no outside service or secret.

**If the chain breaks:**

- The three crons in the workflow restart it.
- Pushing a change to the workflow or to `keep_fresh.py` also starts it.
- Out of season the chain stops, and the October crons start it again.

To see the timetable:

```bash
python scripts/keep_fresh.py --plan
```

The site's **↻ Refresh** button (`worker/`) is built but switched off (`REFRESH_API` is
empty). If it's ever switched on, note that a click is queued behind the running chain.

## Backfilling

A season is roughly `weeks × teams × 2` Yahoo calls — about 500 per season, so a
twelve-year backfill is upwards of 6,000 requests. Run it **locally, not in the
Action**, and expect it to take a while.

It is resumable. If it is interrupted or throttled, rerun the same command:
`--skip-complete` skips any season whose file is already marked complete, and
within a season completed weeks are already cached.

Tune the pacing with `YAHOO_CALL_DELAY` (seconds between calls, default `0.12`):

```bash
YAHOO_CALL_DELAY=0.3 python scripts/fetch_data.py --backfill --skip-complete
```

## Notes

- **Finished seasons have no live week.** `is_finished` is read from the league
  endpoint; without it Yahoo's still-advancing `current_week` would mark the last
  week of every historical season as in progress and drop it from the standings.
- **Teams are keyed by display name**, which managers change between seasons.
  Manager `guid` and `team_key` are captured into each season's `teams` block so
  cross-season aggregation can key on the manager instead. Per-season views are
  unaffected.
- **League size can change between seasons.** `num_teams` from the manifest wins
  over the `TOTAL_TEAMS` environment variable.

## All-play standings (Season tab)

`docs/allplay.js` computes all-play records, luck (Δ win %) and strength of schedule from the
weekly stats and matchups already in each season file; `docs/app.js` draws the scatter and
table. A **Matchups / Categories** toggle switches the measure: matchups won (ties half), or
the share of the 24 points on offer per matchup (2 per category won, 1 per tie), so a 12-0
win counts for more than a 5-4. The categories view zooms in around 50%, where those shares
sit; the actual side counts Yahoo's official category results, the basis of the standings. The calculation has a small hand-made test:

```bash
node tests/allplay.test.js
```

## Matchup results come from Yahoo, with an audit

Each matchup's per-category result (`cats`) is Yahoo's official `stat_winners`, not a
recomputation from the totals. The two differ when a rule the totals can't show applies.
This league's is the **goalie minimum**: a team with fewer than 3 goalie appearances in a
week forfeits W, SV, SV% and SHO to its opponent. That's why slap and tickle beat the Beezus
Christs 7-4 in week 1 of 2026-27, not 5-4-3. Yahoo's API doesn't publish the minimum, so it's
set in `fetch_data.py` (`GOALIE_MIN`, or the `GOALIE_MIN_GP` environment variable).

- `goalie_gp` per week: each team's goalie appearances, counted day by day from active G slots
  (summed shots against match Yahoo's weekly SA exactly). All-play standings use it to apply
  the same forfeit.
- `audit` per week: every finished matchup is also recomputed from the totals with the
  goalie rule. Anything that still disagrees with Yahoo is printed during the fetch and
  stored here, so a new rule or a data error shows up instead of passing silently.
- Seasons before 2026-27 were scored by recomputation and aren't public on Yahoo, so they
  can't be re-checked. Weeks where a team missed the goalie minimum may be wrong there.

## The week, day by day (Weekly tab)

`fetch_data.py` stores each team's totals for every day (`daily` in each week: active-slot
player stats summed per date, plus goalie appearances). A day is re-read only while it can
still change (the last two days); older days are reused, and a finished week's days are
checked against Yahoo's weekly totals.

`docs/daily.js` rebuilds the week's PWW score on the totals up to each day, so the Weekly
tab can show who led the week after each day's games (position or score). The last day is
the published score, so the lines end on the podium. `docs/app.js` draws the chart; the card
hides for weeks without daily totals (seasons before 2026-27).

```bash
node tests/daily.test.js
```

## Playoff odds (Season tab)

`odds.py` runs after every refresh and writes `docs/odds-<season>.json`. It plays the rest of the
regular season 20,000 times on Yahoo's real schedule. Each team's expected week is its average so
far, pulled part of the way to the league average (`SHRINK`); each simulated week adds the swings of
a real team-week, all 12 categories together. Check it, and the choice of `SHRINK`, against last
season with `python scripts/odds.py --backtest`.

## Wrapped

`docs/wrapped.html` shows each team its season as a run of cards. There is nothing to maintain:

- `season_log.py` keeps `cache/log-<season>.json`: every team's lineup and every player's stats, day
  by day. It asks Yahoo about once a second and stops if told to slow down; the next refresh carries on.
- `wrapped.py` works out the cards. The half-season edition updates two days after each week ends,
  then freezes at the middle week (13 of 26). The full edition is built once, when the last week is over.
- Players are compared by points: their share of the team's weekly winner score, from the same
  category values the site already uses. Nothing else about player value goes in or is shown.
- `wrapped_lines.py` holds the jokes. Edit freely; `tests/test_wrapped.py` catches a blank that
  can't be filled.

The refresh runs both, and still publishes the results if either fails. To rebuild by hand:
`python scripts/wrapped.py --force`, then `python tests/test_wrapped.py`.

## After changing the page's CSS or JS

```bash
python scripts/stamp_assets.py
```

It versions the `<link>` / `<script>` addresses in `docs/index.html` from each file's
contents (`app.js?v=<hash>`). GitHub Pages lets browsers keep files for 10 minutes and phones
often keep them longer, so without it a phone can pair a new page with an old stylesheet or
script (unstyled, dead buttons). Run it before committing any change to `docs/*.js` or
`docs/*.css`.
