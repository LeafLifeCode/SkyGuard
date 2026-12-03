# Cloudflare Free Hosting & Streaming Guide

SkyGuard Risk Monitor supports two free Cloudflare deployment modes.

## Option A: Local App + Cloudflare Quick Tunnel (No Account Needed)

1. Build the backend and frontend:
   ```bash
   npm run build
   ```
2. Start the server and Quick Tunnel:
   ```bash
   npm run share
   ```
3. Copy the printed `https://<random>.trycloudflare.com` URL.
   - Note: Quick Tunnel URLs are ephemeral and change on every run.

---

## Option B: Cloudflare Pages (Frontend) + Cloudflare Worker (API Proxy)

### 1. Deploy the Worker (`/worker`)
```bash
cd worker
npm install
npx wrangler login
npx wrangler deploy
```
Note the deployed Worker URL, e.g. `https://skyguard-risk-monitor-api.<subdomain>.workers.dev`.

### 2. Deploy the Frontend (`/frontend`) to Cloudflare Pages
- Build command: `npm run build`
- Build output directory: `dist`
- Root directory: `frontend`
- Environment variable: `VITE_API_BASE_URL=https://skyguard-risk-monitor-api.<subdomain>.workers.dev`

### 3. Free-Tier Limits & How SkyGuard Stays Within Them
- **Cloudflare Workers Free Tier**: 100,000 requests/day, 10 ms CPU time per invocation.
  - SkyGuard caches `adsb.lol` responses in Cloudflare's edge `caches.default` for `8s` (`CACHE_TTL_SECONDS = "8"`, and `12s+` on `/api/flights` global hub batches) and `open-meteo` weather for `180s`.
  - `/api/flights` supports `?bbox=minLat,minLon,maxLat,maxLon&compact=1` to filter by viewport and strip unused telemetry fields, reducing payload size alongside Cloudflare automatic gzip/brotli compression.
  - Short-polling at `8s` keeps a single viewer well under 100,000 requests/day, and edge caching protects `adsb.lol` from duplicate requests across concurrent viewers.
- **Cloudflare Pages Free Tier**: Unlimited static bandwidth, 500 builds/month.
- **adsb.lol Rate Limits**: Unauthenticated requests are rate-limited by IP (500 req/day anonymous, higher with `ADSB_LOL_API_KEY`). Backend/Worker caching + exponential backoff prevents bursts.
