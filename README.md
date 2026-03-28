# bg-election-dashboard

Crowdsourced integrity-monitoring system for Bulgarian election video streams from [evideo.bg](https://evideo.bg). Built at the **Data Science Society Bulgaria Hackathon — 28 March 2026**.

Volunteers open a browser tab and silently watch multiple polling-station streams in parallel. A backend aggregates their reports and surfaces anomalies on an admin dashboard. A standalone deep-inspection tool lets operators examine any single stream for freeze, black-frame, or camera-cover events.

## Architecture

```
apps/
  coordinator/   Node.js API server + volunteer page + admin dashboard
  scraper/       Playwright CLI — extracts stream URLs from evideo.bg
  detector/      Standalone single-stream freeze/cover detector
```

```mermaid
flowchart TD
    S[scraper\nPlaywright CLI] -->|streams.json| C[coordinator\nNode.js :3000]
    C -->|assigns streams| V[Volunteer page\nbrowser]
    V -->|canvas detection\nevery ~10 s| C
    C -->|flagged streams| A[Admin dashboard]
    V -->|↗ inspect link| D[detector\nbrowser]
    D -->|proxied fetch| P[CORS proxy\n/proxy or :8788]
    P --> E[archive.evideo.bg]
```

## How it works

1. **Scrape** — the scraper visits an evideo.bg election index page (handling Cloudflare JS challenges via a real Chromium browser) and outputs a JSON list of stream URLs.
2. **Distribute** — the coordinator assigns streams to volunteers in round-robin fashion. Each volunteer tab silently loads multiple video streams and runs canvas pixel analysis every second to detect:
   - **Freeze** — frame has not changed for a configurable period
   - **No signal** — average frame luminance below threshold (black frame / camera off)
   - **Camera cover** — majority of 16×9 grid cells show near-zero local variance (lens blocked)
3. **Report** — volunteers POST detection results to the coordinator every ~10 s. The server aggregates reports; streams flagged by ≥2 volunteers in the last 5 minutes surface in the admin view.
4. **Inspect** — any card in the volunteer page has an `↗ inspect` link that opens the standalone detector at the exact stream and video timestamp, showing frame-accurate wall-clock recording time extracted from the filename.

## Quick start

```sh
pnpm install

# 1. Scrape stream URLs for an election
pnpm scrape https://evideo.bg/le20260222/index.html > streams.json

# 2. Start the coordinator server (default port 3000)
pnpm start

# 3. Upload the scraped streams
curl -X POST http://localhost:3000/api/streams \
  -H 'Content-Type: application/json' \
  -d @streams.json

# 4. Open the volunteer page
open http://localhost:3000

# 5. Open the admin dashboard
open http://localhost:3000/admin
```

To use the standalone detector independently:

```sh
cd apps/detector
node proxy.js &        # CORS proxy on port 8788
npx serve -l 8787 .   # serve index.html on port 8787
open http://localhost:8787
```

## Root scripts

| Command | Description |
|---------|-------------|
| `pnpm start` | Start the coordinator server |
| `pnpm test` | Run Playwright tests for the coordinator |
| `pnpm scrape <url>` | Scrape stream URLs from an evideo.bg index page |

## Requirements

- Node.js 22+ (uses `node:sqlite` built-in)
- pnpm 9+
- Playwright browsers: `pnpm --filter scraper exec playwright install chromium`
