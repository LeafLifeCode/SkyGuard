# Security Policy

## Local-Use-Only Intent

SkyGuard Risk Monitor is designed strictly for **local-only** execution on `127.0.0.1` (`localhost`). By default, the backend binds exclusively to loopback (`127.0.0.1`), restricts CORS to localhost origins, and does not include authentication or multi-tenant access controls. Do not expose SkyGuard to the public internet.

## Research Only & No Warranty

SkyGuard Risk Monitor is **for research and educational use only — not for operational, air-traffic-control, safety-critical, or emergency use**. This software is provided **"AS IS" without warranty of any kind**, express or implied, as stated in the [MIT License](LICENSE).

## Reporting a Vulnerability

If you discover a security vulnerability in SkyGuard Risk Monitor, please **do not** open a public GitHub issue. Instead, report it privately by email to the project maintainers (see repository contact or send to `security@skyguard-risk-monitor.local` / GitHub Private Vulnerability Reporting) with:

- A description of the vulnerability and potential impact
- Steps to reproduce or a minimal proof of concept

## If an API Key or Secret Is Leaked

If you accidentally commit or expose `.env`, `credentials.json`, `OPENSKY_CLIENT_SECRET`, `ADSB_LOL_API_KEY`, or any other credential:

1. **Revoke the credential immediately**:
   - **OpenSky Network**: Log in to [opensky-network.org](https://opensky-network.org/), open your **Account** page, delete/revoke the compromised OAuth2 API client, and create a new client.
   - **adsb.lol / other providers**: Rotate or revoke the compromised API key in your provider dashboard.
2. **Remove the secret from your working tree and git history**:
   - Ensure `.env` and `credentials.json` are listed in `.gitignore` (`git check-ignore -v .env credentials.json`).
   - If the secret was committed to git history, rewrite history (e.g., `git filter-repo` or BFG Repo-Cleaner) before force-pushing, and treat the old credential as permanently compromised.
3. **Verify before committing**:
   ```bash
   git config core.hooksPath .githooks
   npm run check-secrets
   ```
