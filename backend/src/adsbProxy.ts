import {
  assertAllowedProviderUrl,
  buildUpstreamProviderUrl,
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
  parseValidatedAdsbPath,
  safeFetchJson,
  type AdsbPathQuery,
} from './security.js';

export interface CacheEntry<T = unknown> {
  data: T;
  fetchedAt: number;
  expiresAt: number;
}

export interface ProxyStatus {
  upstreamBase: string;
  cacheEntries: number;
  backoffUntil: number;
  consecutiveErrors: number;
  lastSuccessAt: number | null;
  lastError: string | null;
}

export interface ProxyResult<T = unknown> {
  data: T;
  cached: boolean;
  stale: boolean;
  fetchedAt: number;
  backoffActive: boolean;
  warning?: string;
}

/**
 * Caching + exponential-backoff proxy for allowlisted ADS-B REST APIs.
 * Deduplicates concurrent requests for the same key and falls back
 * to stale cached responses when upstream is temporarily unavailable.
 */
export class AdsbProxyClient {
  private readonly baseUrl: string;
  private readonly userAgent: string;
  private readonly apiKey?: string;
  private readonly cacheTtlMs: number;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly fetchFn?: typeof fetch;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<ProxyResult>>();

  private consecutiveErrors = 0;
  private backoffUntil = 0;
  private lastSuccessAt: number | null = null;
  private lastError: string | null = null;

  constructor(options?: {
    baseUrl?: string;
    userAgent?: string;
    apiKey?: string;
    cacheTtlMs?: number;
    timeoutMs?: number;
    maxBytes?: number;
    fetchFn?: typeof fetch;
  }) {
    const rawBase = (options?.baseUrl ?? 'https://api.adsb.lol').replace(/\/+$/, '');
    this.baseUrl = assertAllowedProviderUrl(rawBase).origin;
    this.userAgent =
      options?.userAgent ??
      'SkyGuard-Risk-Monitor/1.0 (https://github.com/skyguard-risk-monitor; open-source-research)';
    this.apiKey = options?.apiKey?.trim() || undefined;
    this.cacheTtlMs = options?.cacheTtlMs ?? 7000;
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
    this.maxBytes = options?.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.fetchFn = options?.fetchFn;
  }

  getStatus(): ProxyStatus {
    return {
      upstreamBase: this.baseUrl,
      cacheEntries: this.cache.size,
      backoffUntil: this.backoffUntil,
      consecutiveErrors: this.consecutiveErrors,
      lastSuccessAt: this.lastSuccessAt,
      lastError: this.lastError,
    };
  }

  async fetchJson<T = unknown>(
    pathOrQuery: string | AdsbPathQuery,
    ttlMs = this.cacheTtlMs
  ): Promise<ProxyResult<T>> {
    const query =
      typeof pathOrQuery === 'string' ? parseValidatedAdsbPath(pathOrQuery) : pathOrQuery;
    const targetUrl = buildUpstreamProviderUrl(this.baseUrl, query);
    const cacheKey = targetUrl.pathname;

    const now = Date.now();
    const existing = this.cache.get(cacheKey) as CacheEntry<T> | undefined;

    if (existing && now < existing.expiresAt) {
      return {
        data: existing.data,
        cached: true,
        stale: false,
        fetchedAt: existing.fetchedAt,
        backoffActive: now < this.backoffUntil,
      };
    }

    if (now < this.backoffUntil) {
      if (existing) {
        return {
          data: existing.data,
          cached: true,
          stale: true,
          fetchedAt: existing.fetchedAt,
          backoffActive: true,
          warning: `Upstream backoff active until ${new Date(this.backoffUntil).toISOString()}; serving stale cache.`,
        };
      }
      throw new Error('Upstream backoff active');
    }

    const pending = this.inFlight.get(cacheKey) as Promise<ProxyResult<T>> | undefined;
    if (pending) {
      return pending;
    }

    const requestPromise = this.executeFetch<T>(query, targetUrl, cacheKey, ttlMs, existing);
    this.inFlight.set(cacheKey, requestPromise);

    try {
      return await requestPromise;
    } finally {
      this.inFlight.delete(cacheKey);
    }
  }

  private async executeFetch<T>(
    query: AdsbPathQuery,
    targetUrl: URL,
    cacheKey: string,
    ttlMs: number,
    staleFallback?: CacheEntry<T>
  ): Promise<ProxyResult<T>> {
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'User-Agent': this.userAgent,
      };
      if (this.apiKey) {
        headers['x-api-key'] = this.apiKey;
      }

      const data = await safeFetchJson<T>(targetUrl, {
        headers,
        timeoutMs: this.timeoutMs,
        maxBytes: this.maxBytes,
        fetchFn: this.fetchFn,
      });
      const fetchedAt = Date.now();

      this.consecutiveErrors = 0;
      this.backoffUntil = 0;
      this.lastSuccessAt = fetchedAt;
      this.lastError = null;

      this.pruneCacheIfLarge();
      this.cache.set(cacheKey, {
        data,
        fetchedAt,
        expiresAt: fetchedAt + ttlMs,
      });

      return {
        data,
        cached: false,
        stale: false,
        fetchedAt,
        backoffActive: false,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Upstream request failed';
      this.consecutiveErrors += 1;
      this.lastError = message;

      // Exponential backoff: 5s, 10s, 20s, capped at 60s
      const backoffMs = Math.min(60_000, 5_000 * Math.pow(2, this.consecutiveErrors - 1));
      this.backoffUntil = Date.now() + backoffMs;

      if (staleFallback) {
        return {
          data: staleFallback.data,
          cached: true,
          stale: true,
          fetchedAt: staleFallback.fetchedAt,
          backoffActive: true,
          warning: 'Upstream temporarily unavailable; serving stale cached data.',
        };
      }

      // Fallback to opendata.adsb.fi for validated point/radius queries
      if (query.kind === 'point') {
        try {
          const fiUrl = assertAllowedProviderUrl(
            new URL(
              `/api/v2/lat/${query.lat.toFixed(4)}/lon/${query.lon.toFixed(4)}/dist/${Math.round(query.radiusNm)}`,
              'https://opendata.adsb.fi'
            )
          );
          const fiData = await safeFetchJson<T>(fiUrl, {
            headers: { Accept: 'application/json', 'User-Agent': this.userAgent },
            timeoutMs: this.timeoutMs,
            maxBytes: this.maxBytes,
            fetchFn: this.fetchFn,
          });
          const fetchedAt = Date.now();
          this.cache.set(cacheKey, { data: fiData, fetchedAt, expiresAt: fetchedAt + ttlMs });
          return {
            data: fiData,
            cached: false,
            stale: false,
            fetchedAt,
            backoffActive: true,
            warning: 'Primary upstream unavailable; using opendata.adsb.fi fallback.',
          };
        } catch {
          // ignore fallback error and throw generic error below
        }
      }

      throw new Error(`Upstream fetch failed: ${message}`);
    }
  }

  private pruneCacheIfLarge(): void {
    if (this.cache.size < 200) return;
    const now = Date.now();
    for (const [key, entry] of this.cache.entries()) {
      if (now > entry.expiresAt + 60_000) {
        this.cache.delete(key);
      }
    }
  }
}
