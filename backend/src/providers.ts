import type { RawAircraft } from './riskEngine.js';

export type ProviderId = 'adsb_lol' | 'adsb_fi' | 'fly_italy_adsb' | 'opensky';

export interface BBox {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}

export interface NormalizedAircraft extends RawAircraft {
  source_provider: ProviderId;
}

export interface ProviderQuery {
  lat: number;
  lon: number;
  radiusNm: number;
  bbox: BBox;
}

export interface ProviderAttribution {
  id: ProviderId;
  name: string;
  attribution: string;
  url: string;
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  readonly name: string;
  readonly attribution: string;
  readonly attributionUrl: string;
  isConfigured(): boolean;
  fetchTile(query: ProviderQuery, signal: AbortSignal): Promise<NormalizedAircraft[]>;
}

export class ProviderHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;
  readonly isRateLimit: boolean;

  constructor(message: string, status: number, retryAfterMs: number | null = null) {
    super(message);
    this.name = 'ProviderHttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.isRateLimit = status === 429;
  }
}

export function parseRetryAfterMs(headerValue: string | null, now = Date.now()): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }

  const targetMs = Date.parse(trimmed);
  if (Number.isFinite(targetMs)) {
    return Math.max(0, targetMs - now);
  }

  return null;
}

export function tileToBBox(lat: number, lon: number, radiusNm: number): BBox {
  const latDelta = radiusNm / 60;
  const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const lonDelta = radiusNm / (60 * cosLat);
  return {
    minLat: Math.max(-90, lat - latDelta),
    minLon: Math.max(-180, lon - lonDelta),
    maxLat: Math.min(90, lat + latDelta),
    maxLon: Math.min(180, lon + lonDelta),
  };
}

function normalizeV2AircraftList(
  payload: unknown,
  providerId: ProviderId
): NormalizedAircraft[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as { ac?: unknown; aircraft?: unknown };
  const rawList = Array.isArray(obj.ac)
    ? obj.ac
    : Array.isArray(obj.aircraft)
      ? obj.aircraft
      : [];

  const result: NormalizedAircraft[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const ac = item as RawAircraft;
    if (!ac.hex || typeof ac.hex !== 'string') continue;
    result.push({
      ...ac,
      hex: ac.hex.toLowerCase(),
      source_provider: providerId,
    });
  }
  return result;
}

async function fetchJsonWithHeaders(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  providerLabel: string,
  fetchFn: typeof fetch
): Promise<unknown> {
  const res = await fetchFn(url, { headers, signal });
  if (!res.ok) {
    const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
    throw new ProviderHttpError(
      `${providerLabel} HTTP ${res.status} ${res.statusText}`.trim(),
      res.status,
      retryAfterMs
    );
  }
  return res.json();
}

export interface AdapterOptions {
  userAgent: string;
  fetchFn?: typeof fetch;
}

export class AdsbLolAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'adsb_lol';
  readonly name = 'adsb.lol';
  readonly attribution = 'Data © adsb.lol contributors (ODbL 1.0)';
  readonly attributionUrl = 'https://opendatacommons.org/licenses/odbl/1-0/';

  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly userAgent: string;
  private readonly fetchFn: typeof fetch;

  constructor(opts: AdapterOptions & { baseUrl?: string; apiKey?: string }) {
    this.baseUrl = (opts.baseUrl ?? 'https://api.adsb.lol').replace(/\/+$/, '');
    this.apiKey = opts.apiKey?.trim() || undefined;
    this.userAgent = opts.userAgent;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  isConfigured(): boolean {
    return true;
  }

  async fetchTile(query: ProviderQuery, signal: AbortSignal): Promise<NormalizedAircraft[]> {
    const r = Math.min(250, Math.max(1, Math.round(query.radiusNm)));
    const url = `${this.baseUrl}/v2/point/${query.lat.toFixed(4)}/${query.lon.toFixed(4)}/${r}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': this.userAgent,
    };
    if (this.apiKey) headers['x-api-key'] = this.apiKey;
    const data = await fetchJsonWithHeaders(url, headers, signal, this.name, this.fetchFn);
    return normalizeV2AircraftList(data, this.id);
  }
}

export class AdsbFiAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'adsb_fi';
  readonly name = 'adsb.fi';
  readonly attribution = 'Data © adsb.fi contributors (ODbL 1.0)';
  readonly attributionUrl = 'https://opendatacommons.org/licenses/odbl/1-0/';

  private readonly baseUrl: string;
  private readonly userAgent: string;
  private readonly fetchFn: typeof fetch;

  constructor(opts: AdapterOptions & { baseUrl?: string }) {
    this.baseUrl = (opts.baseUrl ?? 'https://opendata.adsb.fi/api/v2').replace(/\/+$/, '');
    this.userAgent = opts.userAgent;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  isConfigured(): boolean {
    return true;
  }

  async fetchTile(query: ProviderQuery, signal: AbortSignal): Promise<NormalizedAircraft[]> {
    const r = Math.min(250, Math.max(1, Math.round(query.radiusNm)));
    const url = `${this.baseUrl}/lat/${query.lat.toFixed(4)}/lon/${query.lon.toFixed(4)}/dist/${r}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': this.userAgent,
    };
    const data = await fetchJsonWithHeaders(url, headers, signal, this.name, this.fetchFn);
    return normalizeV2AircraftList(data, this.id);
  }
}

export class FlyItalyAdsbAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'fly_italy_adsb';
  readonly name = 'FlyItalyADSB';
  readonly attribution = 'Data © FlyItalyADSB';
  readonly attributionUrl = 'https://flyitalyadsb.com';

  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly userAgent: string;
  private readonly fetchFn: typeof fetch;

  constructor(opts: AdapterOptions & { baseUrl?: string; apiKey?: string }) {
    this.baseUrl = (opts.baseUrl ?? 'https://api.flyitalyadsb.com').replace(/\/+$/, '');
    this.apiKey = opts.apiKey?.trim() || undefined;
    this.userAgent = opts.userAgent;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey || this.baseUrl !== 'https://api.flyitalyadsb.com');
  }

  async fetchTile(query: ProviderQuery, signal: AbortSignal): Promise<NormalizedAircraft[]> {
    const r = Math.min(250, Math.max(1, Math.round(query.radiusNm)));
    const url = `${this.baseUrl}/v2/point/${query.lat.toFixed(4)}/${query.lon.toFixed(4)}/${r}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': this.userAgent,
    };
    if (this.apiKey) {
      headers['x-api-key'] = this.apiKey;
    }
    const data = await fetchJsonWithHeaders(url, headers, signal, this.name, this.fetchFn);
    return normalizeV2AircraftList(data, this.id);
  }
}

export class OpenSkyAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'opensky';
  readonly name = 'OpenSky Network';
  readonly attribution = 'Data © The OpenSky Network';
  readonly attributionUrl = 'https://opensky-network.org';

  private readonly baseUrl: string;
  private readonly username?: string;
  private readonly password?: string;
  private readonly getAccessToken?: () => Promise<string | null>;
  private readonly userAgent: string;
  private readonly fetchFn: typeof fetch;

  constructor(
    opts: AdapterOptions & {
      baseUrl?: string;
      username?: string;
      password?: string;
      getAccessToken?: () => Promise<string | null>;
    }
  ) {
    this.baseUrl = (opts.baseUrl ?? 'https://opensky-network.org/api').replace(/\/+$/, '');
    this.username = opts.username?.trim() || undefined;
    this.password = opts.password?.trim() || undefined;
    this.getAccessToken = opts.getAccessToken;
    this.userAgent = opts.userAgent;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  isConfigured(): boolean {
    return true;
  }

  async fetchTile(query: ProviderQuery, signal: AbortSignal): Promise<NormalizedAircraft[]> {
    const { minLat, minLon, maxLat, maxLon } = query.bbox;
    const url =
      `${this.baseUrl}/states/all` +
      `?lamin=${minLat.toFixed(4)}&lomin=${minLon.toFixed(4)}` +
      `&lamax=${maxLat.toFixed(4)}&lomax=${maxLon.toFixed(4)}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': this.userAgent,
    };
    const bearer = this.getAccessToken ? await this.getAccessToken().catch(() => null) : null;
    if (bearer) {
      headers.Authorization = `Bearer ${bearer}`;
    } else if (this.username && this.password) {
      const token = Buffer.from(`${this.username}:${this.password}`).toString('base64');
      headers.Authorization = `Basic ${token}`;
    }

    const data = (await fetchJsonWithHeaders(url, headers, signal, this.name, this.fetchFn)) as {
      time?: number;
      states?: unknown[][];
    };
    if (!data || !Array.isArray(data.states)) return [];

    const nowSec = typeof data.time === 'number' ? data.time : Math.floor(Date.now() / 1000);
    const out: NormalizedAircraft[] = [];
    for (const s of data.states) {
      if (!Array.isArray(s) || typeof s[0] !== 'string') continue;
      const hex = s[0].trim().toLowerCase();
      if (!hex) continue;
      const callsign = typeof s[1] === 'string' ? s[1].trim() : '';
      const timePos = typeof s[3] === 'number' ? s[3] : null;
      const lastContact = typeof s[4] === 'number' ? s[4] : null;
      const lon = typeof s[5] === 'number' ? s[5] : undefined;
      const lat = typeof s[6] === 'number' ? s[6] : undefined;
      const baroAltM = typeof s[7] === 'number' ? s[7] : null;
      const onGround = Boolean(s[8]);
      const velMs = typeof s[9] === 'number' ? s[9] : null;
      const track = typeof s[10] === 'number' ? s[10] : undefined;
      const vrMs = typeof s[11] === 'number' ? s[11] : null;
      const geoAltM = typeof s[13] === 'number' ? s[13] : null;
      const squawk = typeof s[14] === 'string' ? s[14].trim() : undefined;
      const posSource = typeof s[16] === 'number' ? s[16] : 0;

      const seenPos =
        timePos !== null
          ? Math.max(0, nowSec - timePos)
          : lastContact !== null
            ? Math.max(0, nowSec - lastContact)
            : 10;

      out.push({
        hex,
        flight: callsign || undefined,
        lat,
        lon,
        alt_baro: onGround
          ? 'ground'
          : baroAltM !== null
            ? Math.round(baroAltM * 3.28084)
            : undefined,
        alt_geom: geoAltM !== null ? Math.round(geoAltM * 3.28084) : undefined,
        gs: velMs !== null ? Math.round(velMs * 1.94384) : undefined,
        track,
        baro_rate: vrMs !== null ? Math.round(vrMs * 196.8504) : undefined,
        squawk,
        seen_pos: seenPos,
        seen: lastContact !== null ? Math.max(0, nowSec - lastContact) : seenPos,
        type: posSource === 2 ? 'mlat' : 'adsb_icao',
        source_provider: 'opensky',
      });
    }
    return out;
  }
}
