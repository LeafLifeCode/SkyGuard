# SkyGuard Risk Monitor Architecture

## High-Level Data Flow

```text
  OpenSky Network (OAuth2 / Anonymous) ──┐
  adsb.lol (Public / Sponsor Key)        ├──▶ Backend Providers & Hex Merge
  adsb.fi / flyitalyadsb (Optional)      ┘         │
                                                   ▼
                                         Quota-Aware Scheduler
                                         (global / region / country)
                                                   │
                                                   ▼
                                         Express API (:3001) / Worker
                                                   │
                                                   ▼
                                    React + Leaflet Frontend (:5173)
                                    ├─ Web Worker (batch risk scoring)
                                    ├─ Live Map + Linear Extrapolation
                                    ├─ Top 10 / Active Flights / Squawks
                                    └─ CSV Recorder (ODbL 1.0 headers)
```

## Key Components

1. **Multi-Provider Ingestion & Hex Merging (`backend/src/providers.ts`)**:
   - Polls OpenSky Network and `adsb.lol` (plus optional `adsb.fi` / `flyitalyadsb`).
   - Merges aircraft records by ICAO24 `hex` address, preferring fresher and higher-integrity telemetry.
2. **Quota-Aware Scheduler (`backend/src/quotaScheduler.ts`, `quotaGovernor.ts`)**:
   - Tracks daily OpenSky credits (4,000/day authenticated vs 400/day anonymous) and `adsb.lol` limits.
   - Dynamically adjusts polling intervals and switches between global sweeps and single-region polling to avoid exhausting daily quotas.
   - Persists runtime quota counters to `data/quota-state.json` (gitignored).
3. **Experimental Risk Engine (`backend/src/riskEngine.ts`, `frontend/src/engine/riskEngine.ts`)**:
   - Evaluates 6 telemetry risk factors against [`config/risk-profiles.json`](../config/risk-profiles.json).
   - Offloads batch scoring in the browser to `frontend/src/workers/scoringWorker.ts`.
4. **Optional Edge Deployment (`worker/src/index.ts`)**:
   - Cloudflare Worker proxy with edge caching (`caches.default`) and viewport `bbox` filtering for Cloudflare Pages deployments. See [cloudflare-deployment.md](cloudflare-deployment.md).
