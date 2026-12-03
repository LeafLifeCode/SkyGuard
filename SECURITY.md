# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in SkyGuard Risk Monitor, please **do not** open a public GitHub issue. Instead, report it privately to the repository maintainers via GitHub Security Advisories (or direct maintainer contact) with:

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
