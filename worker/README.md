# Refresh button Worker

The site's **↻ Refresh** button (top right, beside "Updated …") asks this Cloudflare Worker to
start the update workflow. The page is public, so it can't hold a GitHub token. The Worker
holds it as a secret and enforces the rules on every request:

- **30-minute limit.** It's hidden within 30 minutes of the last update or the last run
  (scheduled, cron-job.org or a click), and while a run is queued or in progress.
- **Only when it can change something.** That means an NHL game is live, or a game has
  finished since the data was last updated (start + 3.5 h, allowing for Yahoo's lag). US
  overnight, once every game is final and fetched, the button stays hidden.

Games come from the NHL's public scores feed (`api-web.nhle.com/v1/score/<date>`). The data's
age comes from the site's `seasons.json`. The rules are pinned in
`tests/refresh.test.mjs` (`node tests/refresh.test.mjs`).

## Setup (once, about 5 minutes, free plan)

1. Sign up at https://dash.cloudflare.com/sign-up (free).
2. **Workers & Pages** → **Create** → **Create Worker**. Name it `pww-refresh` and
   **Deploy**. That creates a hello-world Worker.
3. **Edit code**: replace everything with the contents of `worker/refresh-worker.js`, then
   **Deploy**.
4. Open the Worker's **Settings** → **Variables and Secrets** → **Add**. Choose type
   **Secret**, name `GITHUB_TOKEN`, value: the same fine-grained token as cron-job.org
   (lacktoes/pww-hockey only, Actions: Read and write). Save. A new token works too.
5. Copy the Worker's address, e.g. `https://pww-refresh.<your-subdomain>.workers.dev`.
   Opening `<address>/status` in a browser should show JSON such as
   `{"show":false,"reason":"no-games",...}`.
6. Put that address in `docs/app.js` (`const REFRESH_API = "…"`, no trailing slash), run
   `python scripts/stamp_assets.py`, then commit and push. The button stays hidden while
   it's empty.

## Changing the code later

Edit `worker/refresh-worker.js` here, run the test, then paste it into the Worker's editor
again and deploy. The Worker doesn't deploy from GitHub by itself.

Free-plan limits: 100,000 requests a day. `/status` is cached at the edge for a minute, so a
league's worth of visitors uses a tiny fraction.
