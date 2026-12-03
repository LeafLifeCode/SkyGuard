# Scripts (`scripts/`)

Utility and developer workflow scripts.

- `launcher.ps1` — PowerShell one-click installer/launcher invoked by root `install-and-run.bat` (prerequisites, lockfile-cached `npm ci`, interactive `.env` setup, free-port selection, health check, browser launch, optional `-Stop` / `-NoBrowser`).
- `dev.mjs` — Launches backend (`:3001`) and frontend (`:5173`) concurrently for local development.
- `check-secrets.mjs` — Pre-commit / manual scanner that blocks `.env`, `credentials.json`, and literal `client_secret` values from being committed.
- `download-adsblol-history.mjs` — Optional helper to download historical `adsb.lol` snapshots for offline testing.
- `run-skyguard.bat` — Windows interactive launcher for dev, production, and test/lint modes.
