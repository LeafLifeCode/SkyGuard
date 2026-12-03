# Frontend (`frontend/`)

React + TypeScript + Vite web application for SkyGuard Risk Monitor.

## Key Directories

- `src/components/` — Map, Top 10, Active Flights, Flight Detail, Country Selector, Recording, Diagnostics, Credentials Guide, and Error Boundary components.
- `src/engine/` — Client-side risk scoring engine (`riskEngine.ts`) mirroring the backend model.
- `src/workers/` — Web Worker (`scoringWorker.ts`) for off-main-thread batch scoring.
- `src/utils/` — API client, CSV recorder (with ODbL 1.0 headers), and linear position extrapolation.
- `public/` — Static assets (emblem, credentials guide SVG).

## Commands

```bash
npm run dev       # Start Vite dev server (:5173)
npm run build     # Type-check and build to dist/
npm run typecheck # Run TypeScript check
```
