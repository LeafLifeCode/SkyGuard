import {
  pointInCountry,
  type CountryFeature,
} from './geoCountries.js';
import { parseOpenSkyStates } from './globalPoller.js';
import { redactSecrets } from './openskyAuth.js';
import {
  parseRetryAfterMs,
  ProviderHttpError,
  type BBox,
  type ProviderId,
} from './providers.js';
import { inBBox } from './regionPoller.js';
import type { RawAircraft } from './riskEngine.js';

export type CountryAircraft = RawAircraft & { source_provider: ProviderId };

interface CountryCacheEntry {
  key: string;
  aircraft: CountryAircraft[];
  fetchedAt: number;
  expiresAt: number;
  stale: boolean;
  warning: string | null;
  providerCounts: Record<string, number>;
}

export interface CountryQueryResult {
  ac: CountryAircraft[];
  total: number;
  country: { code: string; name: string; bbox: BBox } | null;
  meta: {
    cached: boolean;
    stale: boolean;
    fetchedAt: number;
    bufferNm: number;
    providerCounts: Record<string, number>;
    warning: string | null;
  };
}

export interface CountryPollerOptions {
  userAgent: string;
  openSkyBaseUrl?: string;
  getOpenSkyToken?: () => Promise<string | null>;
  cacheTtlMs?: number;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  randomFn?: () => number;
}

export class CountryPoller {
  private readonly countriesByCode = new Map<string, CountryFeature>();
  private readonly cache = new Map<string, CountryCacheEntry>();
  private readonly inFlight = new Map<string, Promise<CountryCacheEntry>>();

  private readonly userAgent: string;
  private readonly openSkyBaseUrl: string;
  private readonly getOpenSkyToken?: () => Promise<string | null>;
  private readonly cacheTtlMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => number;
  private readonly randomFn: () => number;

  private openSkyBackoffUntil = 0;
  private openSky429s = 0;
  private openSkyRequests = 0;

  constructor(countries: CountryFeature[], options: CountryPollerOptions) {
    for (const c of countries) {
      this.countriesByCode.set(c.code.toUpperCase(), c);
    }
    this.userAgent = options.userAgent;
    this.openSkyBaseUrl = (options.openSkyBaseUrl ?? 'https://opensky-network.org/api').replace(/\/+$/, '');
    this.getOpenSkyToken = options.getOpenSkyToken;
    this.cacheTtlMs = Math.min(15_000, Math.max(10_000, options.cacheTtlMs ?? 12_000));
    this.fetchFn = options.fetchFn ?? fetch;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.randomFn = options.randomFn ?? (() => Math.random());
  }

  listCountries(): Array<{ code: string; name: string; bbox: BBox }> {
    return Array.from(this.countriesByCode.values()).map((c) => ({
      code: c.code,
      name: c.name,
      bbox: c.bbox,
    }));
  }

  getCountry(code: string): CountryFeature | null {
    return this.countriesByCode.get(code.trim().toUpperCase()) ?? null;
  }

  getStats() {
    return {
      openSkyRequests: this.openSkyRequests,
      openSky429s: this.openSky429s,
      openSkyBackoffUntil: this.openSkyBackoffUntil,
      cachedCountries: this.cache.size,
    };
  }

  private async queryOpenSkyBBox(
    bbox: BBox
  ): Promise<{ list: CountryAircraft[]; error: string | null }> {
    const now = this.nowFn();
    if (now < this.openSkyBackoffUntil) {
      return { list: [], error: 'OpenSky backoff active' };
    }

    this.openSkyRequests += 1;
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'User-Agent': this.userAgent,
      };
      if (this.getOpenSkyToken) {
        const token = await this.getOpenSkyToken().catch(() => null);
        if (token) headers.Authorization = `Bearer ${token}`;
      }

      const url =
        `${this.openSkyBaseUrl}/states/all` +
        `?lamin=${bbox.minLat.toFixed(4)}&lomin=${bbox.minLon.toFixed(4)}` +
        `&lamax=${bbox.maxLat.toFixed(4)}&lomax=${bbox.maxLon.toFixed(4)}`;

      const res = await this.fetchFn(url, { headers });
      if (!res.ok) {
        const retryHdr =
          res.headers.get('retry-after') ?? res.headers.get('x-rate-limit-retry-after-seconds');
        const retryMs = parseRetryAfterMs(retryHdr, this.nowFn());
        if (res.status === 429) {
          this.openSky429s += 1;
          const jitter = Math.round(5000 * this.randomFn());
          this.openSkyBackoffUntil = this.nowFn() + Math.max(20_000 + jitter, retryMs ?? 0);
        }
        throw new ProviderHttpError(`OpenSky HTTP ${res.status}`, res.status, retryMs);
      }

      const json = await res.json();
      const parsed = parseOpenSkyStates(json);
      return { list: parsed.aircraft, error: null };
    } catch (err) {
      return { list: [], error: redactSecrets(err instanceof Error ? err.message : String(err)) };
    }
  }

  async queryCountry(
    countryCode: string,
    options: { bufferNm?: number; customBBox?: BBox | null } = {}
  ): Promise<CountryQueryResult> {
    const bufferNm = Math.max(0, Math.min(100, options.bufferNm ?? 0));
    const isCustom = countryCode.toUpperCase() === 'CUSTOM' && Boolean(options.customBBox);
    const country = isCustom ? null : this.getCountry(countryCode);
    const bbox = isCustom ? options.customBBox! : country?.bbox;

    if (!bbox) {
      throw new Error(`Unknown country code: ${countryCode}`);
    }

    const cacheKey = isCustom
      ? `CUSTOM:${bbox.minLat.toFixed(2)},${bbox.minLon.toFixed(2)},${bbox.maxLat.toFixed(2)},${bbox.maxLon.toFixed(2)}`
      : country!.code;

    const now = this.nowFn();
    const cached = this.cache.get(cacheKey);
    let entry: CountryCacheEntry;
    let fromCache = false;

    if (cached && now < cached.expiresAt) {
      entry = cached;
      fromCache = true;
    } else {
      let pending = this.inFlight.get(cacheKey);
      if (!pending) {
        pending = (async () => {
          const osRes = await this.queryOpenSkyBBox(bbox);
          const failed = osRes.list.length === 0 && Boolean(osRes.error);

          if (failed && cached) {
            return {
              ...cached,
              stale: true,
              warning: osRes.error,
            };
          }

          const doneAt = this.nowFn();
          const nextEntry: CountryCacheEntry = {
            key: cacheKey,
            aircraft: osRes.list,
            fetchedAt: doneAt,
            expiresAt: doneAt + this.cacheTtlMs,
            stale: failed,
            warning: osRes.error,
            providerCounts: { opensky: osRes.list.length },
          };
          this.cache.set(cacheKey, nextEntry);
          return nextEntry;
        })().finally(() => {
          this.inFlight.delete(cacheKey);
        });
        this.inFlight.set(cacheKey, pending);
      }
      entry = await pending;
    }

    const filtered = entry.aircraft.filter((ac) => {
      if (country) {
        return pointInCountry(ac.lat, ac.lon, country, bufferNm);
      }
      return inBBox(ac.lat, ac.lon, bbox);
    });

    return {
      ac: filtered,
      total: filtered.length,
      country: country ? { code: country.code, name: country.name, bbox: country.bbox } : null,
      meta: {
        cached: fromCache,
        stale: entry.stale,
        fetchedAt: entry.fetchedAt,
        bufferNm,
        providerCounts: { opensky: filtered.length },
        warning: entry.warning,
      },
    };
  }
}
