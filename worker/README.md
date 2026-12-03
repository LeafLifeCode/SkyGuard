# Cloudflare Worker (`worker/`)

Optional Cloudflare Worker API proxy for deploying the frontend on Cloudflare Pages without running a local Node backend.

## Files

- `src/index.ts` — Edge-cached proxy for `adsb.lol` and `open-meteo` endpoints with viewport `bbox` filtering.
- `wrangler.toml` — Wrangler deployment configuration and free-tier cache TTL settings.

## Commands

```bash
npm run dev       # Run locally with Wrangler
npm run deploy    # Deploy to Cloudflare Workers
npm run typecheck # Run TypeScript check
```
