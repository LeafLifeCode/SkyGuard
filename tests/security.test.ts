import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { AdsbProxyClient } from '../backend/src/adsbProxy';
import {
  assertAllowedProviderUrl,
  buildUpstreamProviderUrl,
  createAllowedOrigins,
  createCorsOptions,
  createRateLimiter,
  parseValidatedAdsbPath,
  resolveBindHost,
  safeFetchJson,
  validatePointParams,
  validateSquawk,
} from '../backend/src/security';

describe('Local-Only Binding & CORS', () => {
  it('binds to 127.0.0.1 by default and ignores non-loopback HOST without ALLOW_REMOTE=true', () => {
    expect(resolveBindHost({})).toEqual({ host: '127.0.0.1', allowRemote: false });

    const ignored = resolveBindHost({ HOST: '0.0.0.0' });
    expect(ignored.host).toBe('127.0.0.1');
    expect(ignored.allowRemote).toBe(false);
    expect(ignored.warning).toContain('Ignoring non-loopback HOST');

    const ignoredLan = resolveBindHost({ HOST: '192.168.1.50', ALLOW_REMOTE: 'false' });
    expect(ignoredLan.host).toBe('127.0.0.1');
    expect(ignoredLan.allowRemote).toBe(false);

    const loopback = resolveBindHost({ HOST: '::1' });
    expect(loopback.host).toBe('::1');
    expect(loopback.warning).toBeUndefined();

    const remoteAllowed = resolveBindHost({ HOST: '0.0.0.0', ALLOW_REMOTE: 'true' });
    expect(remoteAllowed.host).toBe('0.0.0.0');
    expect(remoteAllowed.allowRemote).toBe(true);
    expect(remoteAllowed.warning).toContain('SECURITY WARNING');
  });

  it('restricts CORS to localhost/127.0.0.1 origins with no wildcard', () => {
    const allowed = createAllowedOrigins(3001);
    const corsOptions = createCorsOptions(allowed);
    const originFn = corsOptions.origin as (
      origin: string | undefined,
      cb: (err: Error | null, allow?: boolean) => void
    ) => void;

    const checkOrigin = (origin?: string) =>
      new Promise<boolean | undefined>((resolve) => {
        originFn(origin, (_err, allow) => resolve(allow));
      });

    return expect(
      Promise.all([
        checkOrigin('http://localhost:3001'),
        checkOrigin('http://127.0.0.1:3001'),
        checkOrigin('http://localhost:5173'),
        checkOrigin('https://evil.example.com'),
        checkOrigin('*'),
      ])
    ).resolves.toEqual([true, true, true, false, false]);
  });
});

describe('SSRF Protection', () => {
  it('rejects non-allowlisted hosts, non-https protocols, and userinfo URLs', () => {
    expect(() => assertAllowedProviderUrl('https://api.adsb.lol/v2/mil')).not.toThrow();
    expect(() => assertAllowedProviderUrl('https://opendata.adsb.fi/api/v2/lat/0/lon/0/dist/10')).not.toThrow();
    expect(() => assertAllowedProviderUrl('https://api.airplanes.live/v2/point/0/0/10')).not.toThrow();
    expect(() => assertAllowedProviderUrl('https://opensky-network.org/api/states/all')).not.toThrow();

    expect(() => assertAllowedProviderUrl('http://169.254.169.254/latest/meta-data')).toThrow();
    expect(() => assertAllowedProviderUrl('https://evil.example.com/v2/mil')).toThrow();
    expect(() => assertAllowedProviderUrl('http://api.adsb.lol/v2/mil')).toThrow();
    expect(() => assertAllowedProviderUrl('https://api.adsb.lol@evil.example.com/v2/mil')).toThrow();
    expect(() => new AdsbProxyClient({ baseUrl: 'https://evil.example.com' })).toThrow();
  });

  it('rejects redirects to a disallowed host', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(null, {
        status: 302,
        headers: { Location: 'http://127.0.0.1:8080/internal-admin' },
      });
    }) as unknown as typeof fetch;

    await expect(
      safeFetchJson('https://api.adsb.lol/v2/mil', { fetchFn: fetchMock })
    ).rejects.toThrow(/Blocked redirect to disallowed host/);
  });

  it('rejects malformed lat, lon, radius, and squawk parameters', () => {
    expect(() => validatePointParams(91, 0, 50)).toThrow();
    expect(() => validatePointParams(-91, 0, 50)).toThrow();
    expect(() => validatePointParams(0, 181, 50)).toThrow();
    expect(() => validatePointParams(0, -181, 50)).toThrow();
    expect(() => validatePointParams(0, 0, 0)).toThrow();
    expect(() => validatePointParams(0, 0, 251)).toThrow();
    expect(() => validatePointParams(NaN, 0, 50)).toThrow();
    expect(() => validatePointParams('abc', 0, 50)).toThrow();

    expect(() => validateSquawk('7700')).not.toThrow();
    expect(() => validateSquawk('7708')).toThrow(); // 8 is not octal
    expect(() => validateSquawk('123')).toThrow();
    expect(() => validateSquawk('7700/../../etc')).toThrow();

    expect(() => parseValidatedAdsbPath('/v2/point/28.6/77.2/100')).not.toThrow();
    expect(() => parseValidatedAdsbPath('/v2/point/28.6/77.2/999')).toThrow();
    expect(() => parseValidatedAdsbPath('/v2/point/95/77.2/50')).toThrow();
    expect(() => parseValidatedAdsbPath('/v2/sqk/7700?evil=1')).toThrow();
    expect(() => parseValidatedAdsbPath('/v2/unknown')).toThrow();

    const built = buildUpstreamProviderUrl('https://api.adsb.lol', {
      kind: 'point',
      lat: 28.6,
      lon: 77.2,
      radiusNm: 100,
    });
    expect(built.toString()).toBe('https://api.adsb.lol/v2/point/28.6000/77.2000/100');
  });

  it('enforces response size cap', async () => {
    const oversized = new Response('x'.repeat(2048), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    const fetchMock = vi.fn(async () => oversized) as unknown as typeof fetch;

    await expect(
      safeFetchJson('https://api.adsb.lol/v2/mil', { fetchFn: fetchMock, maxBytes: 512 })
    ).rejects.toThrow(/size cap/);
  });
});

describe('Per-IP Rate Limiting', () => {
  it('returns 429 on the N+1th request within the window', () => {
    let now = 1_000_000;
    const limiter = createRateLimiter({ windowMs: 60_000, max: 3, nowFn: () => now });

    const invoke = (ip: string) => {
      const headers: Record<string, string> = {};
      let statusCode = 200;
      let body: unknown = null;
      let nextCalled = false;

      const req = { ip, socket: { remoteAddress: ip } } as unknown as Request;
      const res = {
        setHeader(k: string, v: string) {
          headers[k] = v;
        },
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(payload: unknown) {
          body = payload;
          return this;
        },
      } as unknown as Response;
      const next: NextFunction = () => {
        nextCalled = true;
      };

      limiter(req, res, next);
      return { statusCode, body, nextCalled, headers };
    };

    expect(invoke('127.0.0.1').nextCalled).toBe(true);
    expect(invoke('127.0.0.1').nextCalled).toBe(true);
    expect(invoke('127.0.0.1').nextCalled).toBe(true);

    // N+1th request within window -> 429
    const fourth = invoke('127.0.0.1');
    expect(fourth.nextCalled).toBe(false);
    expect(fourth.statusCode).toBe(429);
    expect(fourth.body).toEqual({ error: 'Too many requests' });
    expect(fourth.headers['Retry-After']).toBeDefined();

    // Different IP is unaffected
    expect(invoke('127.0.0.2').nextCalled).toBe(true);

    // After window expires, requests are allowed again
    now += 61_000;
    expect(invoke('127.0.0.1').nextCalled).toBe(true);
  });
});
