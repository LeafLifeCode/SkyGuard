import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import configJson from '../config/risk-profiles.json';
import { GlobalPoller } from '../backend/src/globalPoller';
import {
  assertGitignoreSafety,
  loadOpenSkyCredentials,
  OPENSKY_TOKEN_URL,
  redactSecrets,
} from '../backend/src/openskyAuth';
import type { RiskProfilesConfig } from '../backend/src/riskEngine';
// @ts-expect-error ESM script without .d.ts
import { scanContentForSecrets } from '../scripts/check-secrets.mjs';

const riskConfig = configJson as unknown as RiskProfilesConfig;

describe('OpenSky OAuth2 credential handling & security', () => {
  it('falls back to anonymous mode when credentials are missing and never sends Authorization header', async () => {
    const creds = loadOpenSkyCredentials({}, process.cwd());
    expect(creds.configured).toBe(false);
    expect(creds.clientIdLast4).toBeNull();
    expect(creds.source).toBe('none');

    let capturedHeaders: Record<string, string> | undefined;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedHeaders = init?.headers as Record<string, string>;
      return new Response(JSON.stringify({ time: 1000, states: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const poller = new GlobalPoller(() => riskConfig, {
      userAgent: 'SkyGuard-Test/1.0',
      fetchFn: fetchMock,
    });

    expect(poller.isAnonymousMode()).toBe(true);
    expect(poller.getDiagnostics().providers[0]?.creditsRemaining).toBe(400);
    expect(poller.getAuthStatus()).toEqual({
      configured: false,
      clientIdLast4: null,
      anonymousMode: true,
    });

    await poller.pollOpenSkyGlobal();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capturedHeaders?.Authorization).toBeUndefined();

    const diag = poller.getDiagnostics();
    expect(diag.providers[0]?.oauthConfigured).toBe(false);
    expect(diag.providers[0]?.anonymousMode).toBe(true);
    expect(diag.providers[0]?.creditsRemaining).toBe(396);
  });

  it('loads credentials from OPENSKY_CREDENTIALS_FILE fallback when env vars are unset', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyguard-creds-'));
    try {
      const credPath = path.join(tmpDir, 'credentials.json');
      fs.writeFileSync(
        credPath,
        JSON.stringify({
          client_id: 'opensky-client-abcd1234',
          client_secret: 'super-secret-value-xyz',
        })
      );

      const creds = loadOpenSkyCredentials({ OPENSKY_CREDENTIALS_FILE: credPath }, tmpDir);
      expect(creds.configured).toBe(true);
      expect(creds.source).toBe('file');
      expect(creds.clientId).toBe('opensky-client-abcd1234');
      expect(creds.clientSecret).toBe('super-secret-value-xyz');
      expect(creds.clientIdLast4).toBe('1234');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('never leaks client_secret or access_token in diagnostics, auth status, or error logs', async () => {
    const secret = 'my-ultra-secret-9999';
    const leakedToken = 'eyJhbGciOiJIUzI1NiJ9.secretpayload.sig';

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === OPENSKY_TOKEN_URL) {
        return new Response(JSON.stringify({ access_token: leakedToken, expires_in: 1800 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Request failed with Bearer ${leakedToken} and client_secret=${secret}`);
    }) as unknown as typeof fetch;

    const poller = new GlobalPoller(() => riskConfig, {
      userAgent: 'SkyGuard-Test/1.0',
      openSkyClientId: 'my-client-id-5678',
      openSkyClientSecret: secret,
      fetchFn: fetchMock,
    });

    await poller.pollOpenSkyGlobal();

    const diagJson = JSON.stringify(poller.getDiagnostics());
    const authJson = JSON.stringify(poller.getAuthStatus());

    expect(diagJson).not.toContain(secret);
    expect(diagJson).not.toContain(leakedToken);
    expect(diagJson).not.toContain('my-client-id-5678');
    expect(authJson).not.toContain(secret);
    expect(authJson).not.toContain(leakedToken);
    expect(authJson).not.toContain('my-client-id-5678');
    expect(poller.getAuthStatus()).toEqual({
      configured: true,
      clientIdLast4: '5678',
      anonymousMode: false,
    });
    expect(poller.getDiagnostics().providers[0]?.lastError).toContain('[REDACTED]');

    const redacted = redactSecrets(
      `client_secret=${secret} Bearer ${leakedToken} {"access_token":"${leakedToken}"}`,
      [secret, leakedToken]
    );
    expect(redacted).not.toContain(secret);
    expect(redacted).not.toContain(leakedToken);
  });

  it('caches OAuth2 token in memory and refreshes ~60s before expiry', async () => {
    let now = 1_000_000;
    let tokenCounter = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === OPENSKY_TOKEN_URL) {
        tokenCounter += 1;
        return new Response(
          JSON.stringify({ access_token: `tok_${tokenCounter}`, expires_in: 1800 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ time: 1000, states: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const poller = new GlobalPoller(() => riskConfig, {
      userAgent: 'SkyGuard-Test/1.0',
      openSkyClientId: 'client-1234',
      openSkyClientSecret: 'secret-value',
      fetchFn: fetchMock,
      nowFn: () => now,
    });

    const t1 = await poller.getOpenSkyAccessToken();
    expect(t1).toBe('tok_1');
    expect(tokenCounter).toBe(1);

    // 1700s later (100s before expiry): still cached
    now += 1_700_000;
    const t2 = await poller.getOpenSkyAccessToken();
    expect(t2).toBe('tok_1');
    expect(tokenCounter).toBe(1);

    // 45s more (55s before expiry, inside 60s refresh window): must refresh
    now += 45_000;
    const t3 = await poller.getOpenSkyAccessToken();
    expect(t3).toBe('tok_2');
    expect(tokenCounter).toBe(2);
  });

  it('enforces .gitignore safety check at startup', () => {
    const repoRoot = path.resolve(__dirname, '..');
    expect(() => assertGitignoreSafety(repoRoot)).not.toThrow();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyguard-gitignore-'));
    try {
      expect(() => assertGitignoreSafety(tmpDir)).toThrow(/\.gitignore.*missing/i);
      fs.writeFileSync(path.join(tmpDir, '.gitignore'), '.env\n');
      expect(() => assertGitignoreSafety(tmpDir)).toThrow(/credentials\.json/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('detects secrets in check-secrets scanner while allowing empty placeholders', () => {
    expect(
      scanContentForSecrets('OPENSKY_CLIENT_ID=\nOPENSKY_CLIENT_SECRET=\n', '.env.example')
    ).toEqual([]);

    const badEnv = scanContentForSecrets('OPENSKY_CLIENT_SECRET=real_secret_123\n', 'config.txt');
    expect(badEnv.length).toBeGreaterThan(0);

    const badJson = scanContentForSecrets('{"client_secret": "real_secret_123"}', 'foo.json');
    expect(badJson.length).toBeGreaterThan(0);
  });
});
