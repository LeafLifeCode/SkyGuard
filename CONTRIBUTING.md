# Contributing to SkyGuard Risk Monitor

Thank you for your interest in contributing!

## Development Setup

1. Ensure **Node.js 20+** and **npm** are installed.
2. Install all workspace dependencies:
   ```bash
   npm run install:all
   ```
3. Copy `.env.example` to `.env` (no credentials are required for anonymous mode).
4. Enable the pre-commit secret scanner:
   ```bash
   git config core.hooksPath .githooks
   ```

## Before Submitting a Pull Request

1. Run the unit test suite:
   ```bash
   npm test
   ```
2. Run type-checks and lint across backend, frontend, and worker:
   ```bash
   npm run lint
   ```
3. Verify the production build succeeds:
   ```bash
   npm run build
   ```
4. Check for accidentally staged secrets:
   ```bash
   npm run check-secrets
   ```

## Guidelines

- Keep changes focused and well-tested; add Vitest unit tests in `tests/` for new backend or risk-engine logic.
- Never commit `.env`, `credentials.json`, API keys, or real tokens.
- Keep `backend/src/riskEngine.ts` and `frontend/src/engine/riskEngine.ts` aligned when modifying scoring rules, and update `docs/RISK_MODEL.md` if weights or factors change.
- Preserve all experimental disclaimers, privacy notices, and ODbL 1.0 / OpenSky attributions.
