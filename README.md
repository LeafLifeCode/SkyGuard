# SkyGuard Risk Monitor

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Status: Experimental](https://img.shields.io/badge/Status-Experimental-red.svg)](#limitations--disclaimer)

SkyGuard Risk Monitor is an open-source research tool for aviation accident-prevention analysis. It reads live ADS-B data, scores flights with a transparent, profile-based risk engine (passenger, cargo, private, helicopter, and more), and shows the Top 10 flights at risk on a dark, red-themed live map. Users can pick a country, watch emergency squawks (7700/7600/7500), and record flight timelines to CSV. It is experimental and not certified for operational or emergency use.

---

## Screenshot

![SkyGuard dashboard](docs/screenshots/dashboard.png)

*Dark-theme SkyGuard dashboard showing the live Leaflet flight map, Top 10 experimental risk ranking, and collapsible navigation sidebar.*

---

## Features

- **Live Flight Map**: Dark-theme Leaflet map with smooth linear position extrapolation, airport/region presets, and flight isolation.
- **Top 10 Risk Engine with Aircraft Profiles**: Transparent 0–100 experimental risk scoring across 6 selectable profiles (`Passenger`, `Cargo`, `Private / GA`, `Helicopter`, `Military / Government`, `Light / Small Piston`) plus automatic profile suggestion.
- **Country Selector**: Filter global traffic by country boundary or 50 nm buffer using `data/countries.geojson`.
- **Emergency Squawks**: Dedicated view and instant highlighting for `7700` (general emergency), `7600` (radio/comms failure), and `7500` (unlawful interference).
- **Collapsible Tabs**: Icon-rail sidebar (`Map`, `Top 10`, `Active Flights`, `Emergency`, `Detail`, `Diagnostics`, `System`) with `localStorage` persistence and a collapsible right-hand flight detail drawer.
- **CSV Recording**: On-demand flight telemetry recording with timestamped event markers and ODbL 1.0 attribution headers.
- **Quota-Aware Data Scheduler**: Adapts polling intervals automatically to stay within OpenSky daily credit budgets (4,000/day authenticated, 400/day anonymous fallback) and `adsb.lol` rate limits.

---

## How It Works

```text
  OpenSky Network (OAuth2 / Anonymous) ──┐
  adsb.lol (Public / Sponsor Key)        ├──▶ Backend Providers & Hex Merge
  adsb.fi / flyitalyadsb (Optional)      ┘         │
                                                   ▼
                                         Quota-Aware Scheduler
                                         (global / region / country)
                                                   │
                                                   ▼
                                         Express API (127.0.0.1:3001)
                                                   │
                                                   ▼
                                    React + Leaflet Frontend (:5173)
                                    ├─ Web Worker (batch risk scoring)
                                    └─ Top 10, Squawks & CSV Recorder
```

1. **Data Sources & Hex Merge**: The backend fetches live state vectors from OpenSky Network and `adsb.lol` (plus optional fallbacks), deduplicating and merging records by ICAO24 `hex` address.
2. **Risk Factors**: Six weighted factors—emergency squawk, abnormal vertical rate, low altitude with high descent (suppressed on stabilized airport approaches), sudden trajectory deviation, speed envelope violations, and erratic/circling paths—are evaluated against `config/risk-profiles.json`. See [docs/RISK_MODEL.md](docs/RISK_MODEL.md) and [docs/architecture.md](docs/architecture.md).
3. **Confidence Scoring**: A separate `5–100` confidence score penalizes MLAT/TIS-B sources, stale positions (`seen_pos`), and low ADS-B integrity (`NIC`, `NACp`, `SIL`). Non-emergency risk points are scaled down when confidence drops below `75%`.

---

## Local Use Only

SkyGuard Risk Monitor is built for **local-only** use on your own machine (`127.0.0.1` / `localhost`).

- The backend binds strictly to `127.0.0.1` by default (non-loopback `HOST` overrides are ignored unless `ALLOW_REMOTE=true` is explicitly set, which prints a security warning).
- CORS is restricted to the app's own `localhost` / `127.0.0.1` origins, and the server applies baseline security headers (`X-Content-Type-Options`, `Referrer-Policy`, `Content-Security-Policy`) and per-IP rate limiting.
- **Bring-your-own-key**: Each user must supply their own free [OpenSky Network](https://opensky-network.org/) OAuth2 API client in `.env` (never committed). OpenSky free accounts are for **research and non-commercial use only**. Without credentials, SkyGuard falls back to anonymous mode (`400 credits/day`) and `adsb.lol` / `adsb.fi`.

---

## Quick Start

1. **Download**: Clone or download the ZIP from GitHub and extract it.
2. **Double-click**:
   - **Windows**: Double-click [`install-and-run.bat`](install-and-run.bat) (optional flag: `-Stop` to stop leftover servers).
   - **macOS / Linux**: Run `./start.sh` (optional flag: `--stop`).
3. **Done**: The launcher checks prerequisites (offering official `winget` / `brew` install only if you confirm), caches dependencies, guides `.env` setup, starts SkyGuard on a free `127.0.0.1` port, and opens your browser automatically.

> **Transparency Note:** The launcher scripts only invoke official package managers (`winget`, Homebrew, `npm`) after explicit `Y/N` confirmation and download nothing else.

<details>
<summary>Manual CLI Setup (Developers)</summary>

### Prerequisites

- **Node.js 20+** and **npm**
- *(Optional)* Your own free [OpenSky Network](https://opensky-network.org/) OAuth2 API client for research/non-commercial use (without it, SkyGuard runs in anonymous mode with 400 credits/day and displays an `Anonymous: 400 credits/day` badge)

### Local Setup

```bash
# 1. Install dependencies across root, backend, and frontend
npm run install:all

# 2. Copy the environment template
cp .env.example .env

# 3. (Optional) Add your OpenSky OAuth2 credentials to .env
#    Download credentials.json from your OpenSky Account page and set:
#    OPENSKY_CLIENT_ID=...
#    OPENSKY_CLIENT_SECRET=...
#    (or set OPENSKY_CREDENTIALS_FILE=/path/to/credentials.json)

# 4. Run tests and typechecks
npm test
npm run lint

# 5. Start development servers (backend 127.0.0.1:3001 + Vite :5173)
npm run dev
```

Enable the pre-commit secret scanner before committing:

```bash
git config core.hooksPath .githooks
```

</details>

---

## Configuration

| Variable / File | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Bind address (non-loopback overrides are ignored unless `ALLOW_REMOTE=true`) |
| `ALLOW_REMOTE` | `false` | Must be `true` to allow binding to a non-loopback `HOST` (not recommended) |
| `PORT` | `3001` | Backend Express server port |
| `ADSB_LOL_BASE_URL` | `https://api.adsb.lol` | `adsb.lol` API base URL |
| `ADSB_LOL_API_KEY` | *(empty)* | Optional feeder/sponsor key to raise `adsb.lol` daily limits |
| `CACHE_TTL_MS` | `10000` | Upstream response cache TTL in milliseconds |
| `OPENSKY_BASE_URL` | `https://opensky-network.org/api` | OpenSky Network API base URL |
| `OPENSKY_CLIENT_ID` | *(empty)* | OpenSky OAuth2 client ID (optional; anonymous fallback if unset) |
| `OPENSKY_CLIENT_SECRET` | *(empty)* | OpenSky OAuth2 client secret (never commit) |
| `OPENSKY_CREDENTIALS_FILE` | *(empty)* | Optional path to downloaded OpenSky `credentials.json` |
| `ENABLE_GLOBAL_SWEEP` | `false` | Enables background 20-hub global sweeping (use with sponsor key) |
| `config/risk-profiles.json` | — | Risk weights, speed/vertical-rate envelopes, and confidence penalties |
| `config/region-tiles.json` | — | Regional polling hub coordinates and radii |

Polling intervals can also be adjusted at runtime in the **Settings** tab (global poll interval `10,000–180,000 ms`, local radius `10–280 miles`), while the quota-aware scheduler automatically backs off when credits are low.

---

## Data Attribution

- **adsb.lol**: Live aircraft telemetry © [adsb.lol](https://api.adsb.lol) contributors, licensed under the **Open Database License (ODbL) 1.0** ([opendatacommons.org/licenses/odbl/1-0](https://opendatacommons.org/licenses/odbl/1-0/)). Under ODbL 1.0 share-alike terms, **exported CSV recordings may be derived data under ODbL 1.0** (inheriting share-alike obligations) and **should not be committed** to this repository (`recordings/` and `*.csv` are gitignored).
- **OpenSky Network**: Live state vectors © [The OpenSky Network](https://opensky-network.org/), used under OpenSky's non-commercial research and educational terms (bring-your-own free account).
- **Open-Meteo**: Optional surface wind and temperature context © [Open-Meteo](https://open-meteo.com/), licensed under **CC BY 4.0**.

See [NOTICE](NOTICE) for full data licensing details.

---

## How Risk Scores Are Calculated

SkyGuard computes an experimental `0–100` score per aircraft by evaluating 6 weighted telemetry factors against profile-specific envelopes in `config/risk-profiles.json` (`emergencySquawk`, `abnormalVerticalRate`, `lowAltHighDescent`, `suddenDeviation`, `speedEnvelope`, `erraticPath`). Most non-emergency factors require persistence across 2–4 consecutive samples to reduce single-packet noise, and low-altitude descent alerts are suppressed on stabilized airport approaches. A separate `5–100` confidence score penalizes MLAT/TIS-B sources, stale positions, and low ADS-B integrity (`NIC`/`NACp`/`SIL`); when confidence is below `75%`, non-emergency risk points are scaled down proportionally. See [docs/RISK_MODEL.md](docs/RISK_MODEL.md) for exact formulas.

**Risk scores are experimental research heuristics — not accusations**, and do not imply pilot error, mechanical fault, or regulatory violation.

---

## Limitations & Disclaimer

- **Experimental model**: Risk scores are heuristic and under active development.
- **Incomplete or inaccurate ADS-B data**: Telemetry may be delayed, incomplete, noisy (MLAT/TIS-B), or erroneous; accountability cannot be accurately determined from ADS-B alone, and you should never rely on it for operational decisions.
- **Private flights**: Flights flagged `PRIVATE` are shown strictly for research and situational awareness; owner details are never queried or displayed.
- **Not for operational or emergency use**: SkyGuard is **NOT certified** for air-traffic-control, safety-critical, or emergency-response use, and **cannot contact rescue services**.

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) before opening a pull request or issue.

## License

Source code is licensed under the **MIT License** — see [LICENSE](LICENSE). Data feeds remain subject to their respective licenses in [NOTICE](NOTICE).

## Acknowledgements

- [adsb.lol](https://api.adsb.lol) and its community feeders
- [The OpenSky Network](https://opensky-network.org/)
- [Open-Meteo](https://open-meteo.com/)
- [Leaflet](https://leafletjs.com/) and [Lucide](https://lucide.dev/)
