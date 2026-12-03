# Backend (`backend/`)

Node.js + Express + TypeScript API server for SkyGuard Risk Monitor.

## Key Modules

- `src/index.ts` — Express server, CORS, static frontend serving, and `/api/*` endpoints.
- `src/providers.ts` — Upstream ADS-B data providers (OpenSky Network, adsb.lol, adsb.fi, flyitalyadsb) and hex deduplication/merging.
- `src/openskyAuth.ts` — OAuth2 client-credentials token manager with secret redaction and anonymous fallback.
- `src/quotaScheduler.ts` & `src/quotaGovernor.ts` — Credit-aware polling scheduler that adapts intervals to stay within daily OpenSky / adsb.lol limits.
- `src/globalPoller.ts`, `src/regionPoller.ts`, `src/countryPoller.ts` — Background global, regional, and country-filtered polling loops.
- `src/riskEngine.ts` — 0–100 aviation risk & confidence scoring engine.

## Commands

```bash
npm run dev       # Start with tsx watch (:3001)
npm run build     # Compile TypeScript to dist/
npm run typecheck # Run TypeScript check
```
