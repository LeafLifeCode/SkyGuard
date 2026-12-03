import type { CorsOptions } from 'cors';
import type { NextFunction, Request, Response as ExpressResponse } from 'express';

/**
 * Exact allowlist of upstream ADS-B provider hostnames.
 */
export const ALLOWED_PROVIDER_HOSTS: ReadonlySet<string> = new Set([
  'api.adsb.lol',
  'opendata.adsb.fi',
  'api.airplanes.live',
  'opensky-network.org',
]);

export const MAX_UPSTREAM_RADIUS_NM = 250;
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 9_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024; // 10 MiB

/**
 * Returns true if the given host string is a loopback address.
 */
export function isLoopbackHost(rawHost: string): boolean {
  const normalized = rawHost.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!normalized) return false;
  if (normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1') {
    return true;
  }
  const match = normalized.match(/^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  return match.slice(1).every((octet) => Number(octet) <= 255);
}

/**
 * Resolves the bind host for the Express server.
 * Defaults to 127.0.0.1 and ignores non-loopback HOST overrides unless ALLOW_REMOTE=true.
 */
export function resolveBindHost(env: NodeJS.ProcessEnv = process.env): {
  host: string;
  allowRemote: boolean;
  warning?: string;
} {
  const rawHost = (env.HOST ?? '').trim();
  const allowRemote = env.ALLOW_REMOTE === 'true';

  if (!rawHost) {
    return { host: '127.0.0.1', allowRemote };
  }

  if (isLoopbackHost(rawHost)) {
    return { host: rawHost, allowRemote };
  }

  if (allowRemote) {
    return {
      host: rawHost,
      allowRemote: true,
      warning:
        `SECURITY WARNING: ALLOW_REMOTE=true is set; SkyGuard is binding to non-loopback host "${rawHost}". ` +
        'This exposes local data and API quotas to the network without authentication.',
    };
  }

  return {
    host: '127.0.0.1',
    allowRemote: false,
    warning:
      `Ignoring non-loopback HOST="${rawHost}" because ALLOW_REMOTE=true is not set; binding to 127.0.0.1.`,
  };
}

/**
 * Builds the exact set of allowed localhost origins for CORS.
 */
export function createAllowedOrigins(port: number): Set<string> {
  return new Set([
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ]);
}

/**
 * Creates strict CORS options allowing only the app's own localhost origins (no wildcard).
 */
export function createCorsOptions(allowedOrigins: Set<string>): CorsOptions {
  return {
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: false,
  };
}

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://*.tile.openstreetmap.org https://tile.openstreetmap.org",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Attaches baseline security headers to all HTTP responses.
 */
export function securityHeadersMiddleware(
  _req: Request,
  res: ExpressResponse,
  next: NextFunction
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  next();
}

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  nowFn?: () => number;
}

/**
 * Lightweight per-IP fixed-window rate limiter middleware.
 */
export function createRateLimiter(options: RateLimiterOptions) {
  const windowMs = Math.max(1000, options.windowMs);
  const max = Math.max(1, options.max);
  const nowFn = options.nowFn ?? Date.now;
  const hits = new Map<string, { count: number; resetAt: number }>();

  return function rateLimitMiddleware(req: Request, res: ExpressResponse, next: NextFunction): void {
    const now = nowFn();
    if (hits.size > 2000) {
      for (const [key, entry] of hits.entries()) {
        if (now >= entry.resetAt) hits.delete(key);
      }
    }

    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const current = hits.get(ip);

    if (!current || now >= current.resetAt) {
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    current.count += 1;
    if (current.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: 'Too many requests' });
      return;
    }

    next();
  };
}

/**
 * Validates that a URL targets an exact allowlisted HTTPS provider host without userinfo.
 */
export function assertAllowedProviderUrl(
  rawUrl: string | URL,
  allowedHosts: ReadonlySet<string> = ALLOWED_PROVIDER_HOSTS
): URL {
  let parsed: URL;
  try {
    parsed = rawUrl instanceof URL ? new URL(rawUrl.toString()) : new URL(rawUrl);
  } catch {
    throw new Error('Invalid upstream URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Disallowed upstream protocol');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Disallowed credentials in upstream URL');
  }
  if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Disallowed upstream host: ${parsed.hostname}`);
  }
  return parsed;
}

function parseFiniteParam(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : NaN;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return NaN;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : NaN;
  }
  return NaN;
}

/**
 * Validates geographic point query parameters (lat -90..90, lon -180..180, radius capped).
 */
export function validatePointParams(
  latInput: unknown,
  lonInput: unknown,
  radiusInput: unknown,
  maxRadiusNm = MAX_UPSTREAM_RADIUS_NM
): { lat: number; lon: number; radiusNm: number } {
  const lat = parseFiniteParam(latInput);
  const lon = parseFiniteParam(lonInput);
  const radiusNm = parseFiniteParam(radiusInput);

  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new Error('Invalid latitude');
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    throw new Error('Invalid longitude');
  }
  if (!Number.isFinite(radiusNm) || radiusNm <= 0 || radiusNm > maxRadiusNm) {
    throw new Error('Invalid radius');
  }

  return { lat, lon, radiusNm };
}

/**
 * Validates a 4-digit octal squawk code (0000-7777).
 */
export function validateSquawk(squawkInput: unknown): string {
  if (typeof squawkInput !== 'string' || !/^[0-7]{4}$/.test(squawkInput)) {
    throw new Error('Invalid squawk code');
  }
  return squawkInput;
}

/**
 * Validates an ICAO aircraft type designator (1-8 alphanumeric chars).
 */
export function validateAircraftType(typeInput: unknown): string {
  if (typeof typeInput !== 'string' || !/^[A-Za-z0-9]{1,8}$/.test(typeInput)) {
    throw new Error('Invalid aircraft type');
  }
  return typeInput;
}

export type AdsbPathQuery =
  | { kind: 'point'; lat: number; lon: number; radiusNm: number }
  | { kind: 'squawk'; squawk: string }
  | { kind: 'type'; aircraftType: string }
  | { kind: 'mil' };

/**
 * Parses and strictly validates an internal ADS-B proxy path into a structured query.
 */
export function parseValidatedAdsbPath(rawPath: string): AdsbPathQuery {
  if (typeof rawPath !== 'string' || !rawPath.startsWith('/')) {
    throw new Error('Invalid upstream path');
  }
  if (rawPath.includes('..') || rawPath.includes('?') || rawPath.includes('#') || rawPath.includes('@')) {
    throw new Error('Invalid upstream path');
  }

  const pointMatch = rawPath.match(/^\/v2\/point\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (pointMatch) {
    const [, latStr, lonStr, radiusStr] = pointMatch;
    const { lat, lon, radiusNm } = validatePointParams(latStr, lonStr, radiusStr);
    return { kind: 'point', lat, lon, radiusNm };
  }

  const sqkMatch = rawPath.match(/^\/v2\/sqk\/([^/]+)$/);
  if (sqkMatch) {
    return { kind: 'squawk', squawk: validateSquawk(sqkMatch[1]) };
  }

  const typeMatch = rawPath.match(/^\/v2\/type\/([^/]+)$/);
  if (typeMatch) {
    return { kind: 'type', aircraftType: validateAircraftType(typeMatch[1]) };
  }

  if (rawPath === '/v2/mil') {
    return { kind: 'mil' };
  }

  throw new Error('Unsupported upstream endpoint');
}

/**
 * Builds an allowlisted upstream URL server-side from validated parameters.
 */
export function buildUpstreamProviderUrl(
  baseUrl: string,
  query: AdsbPathQuery,
  allowedHosts: ReadonlySet<string> = ALLOWED_PROVIDER_HOSTS
): URL {
  const validatedBase = assertAllowedProviderUrl(baseUrl, allowedHosts);
  let pathSegment: string;

  switch (query.kind) {
    case 'point': {
      const { lat, lon, radiusNm } = validatePointParams(query.lat, query.lon, query.radiusNm);
      pathSegment = `/v2/point/${lat.toFixed(4)}/${lon.toFixed(4)}/${Math.round(radiusNm)}`;
      break;
    }
    case 'squawk': {
      const sqk = validateSquawk(query.squawk);
      pathSegment = `/v2/sqk/${sqk}`;
      break;
    }
    case 'type': {
      const aircraftType = validateAircraftType(query.aircraftType);
      pathSegment = `/v2/type/${aircraftType}`;
      break;
    }
    case 'mil':
      pathSegment = '/v2/mil';
      break;
  }

  const target = new URL(pathSegment, validatedBase);
  return assertAllowedProviderUrl(target, allowedHosts);
}

/**
 * Reads a Response body as JSON while enforcing a strict byte-size cap.
 */
export async function readJsonWithSizeCap<T>(
  response: Response,
  maxBytes = DEFAULT_MAX_RESPONSE_BYTES
): Promise<T> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error('Upstream response exceeded size cap');
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error('Upstream response exceeded size cap');
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder().decode(merged);
    return JSON.parse(text) as T;
  }

  const buf = await response.arrayBuffer();
  if (buf.byteLength > maxBytes) {
    throw new Error('Upstream response exceeded size cap');
  }
  const text = new TextDecoder().decode(buf);
  return JSON.parse(text) as T;
}

export interface SafeFetchOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  allowedHosts?: ReadonlySet<string>;
  fetchFn?: typeof fetch;
}

/**
 * Fetches JSON from an allowlisted HTTPS URL with redirect blocking, timeout, and size cap.
 */
export async function safeFetchJson<T>(
  rawUrl: string | URL,
  options: SafeFetchOptions = {}
): Promise<T> {
  const allowedHosts = options.allowedHosts ?? ALLOWED_PROVIDER_HOSTS;
  const validatedUrl = assertAllowedProviderUrl(rawUrl, allowedHosts);
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const fetchFn = options.fetchFn ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchFn(validatedUrl.toString(), {
      headers: options.headers,
      signal: controller.signal,
      redirect: 'manual',
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (location) {
        try {
          const redirectTarget = new URL(location, validatedUrl);
          if (!allowedHosts.has(redirectTarget.hostname.toLowerCase()) || redirectTarget.protocol !== 'https:') {
            throw new Error('Blocked redirect to disallowed host');
          }
        } catch (err) {
          if (err instanceof Error && err.message.startsWith('Blocked redirect')) {
            throw err;
          }
          throw new Error('Blocked redirect to disallowed host');
        }
      }
      throw new Error('Redirects are disabled for upstream requests');
    }

    if (!response.ok) {
      throw new Error(`Upstream HTTP ${response.status}`);
    }

    return await readJsonWithSizeCap<T>(response, maxBytes);
  } finally {
    clearTimeout(timer);
  }
}
