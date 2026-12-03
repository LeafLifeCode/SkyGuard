import type { MapBBox, ProfileId, RawAircraft, ScoredAircraft } from '../types/aircraft';

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') ?? '';

export interface ProviderAttribution {
  id: string;
  name: string;
  attribution: string;
  url: string;
}

export interface CountrySummary {
  code: string;
  name: string;
  bbox: MapBBox;
}

export interface CountriesResponse {
  defaultCountry: string;
  countries: CountrySummary[];
}

export interface ApiMeta {
  cached?: boolean;
  stale?: boolean;
  fetchedAt?: number | null;
  backoffActive?: boolean;
  mode?: 'region' | 'viewport' | 'country' | 'global';
  schedulerMode?: 'global' | 'single' | 'degraded';
  degradedBadge?: string | null;
  anonymousBadge?: string | null;
  currentIntervalMs?: number;
  region?: string;
  bufferNm?: number;
  circlesQueried?: number;
  providerCounts?: Record<string, number>;
  activeTiles?: string[];
  tileSuccessCount?: number;
  tileTotalCount?: number;
  providersUsed?: string[];
  attributions?: ProviderAttribution[];
  warning?: string | null;
  attribution?: string;
}

export interface GlobalProviderStatus {
  id: 'opensky' | 'adsb_lol';
  name: string;
  status: 'ok' | 'degraded' | 'backoff' | 'idle';
  requestCount: number;
  successCount: number;
  errorCount: number;
  rateLimitCount: number;
  backoffUntil: number;
  lastSuccessAt: number | null;
  lastError: string | null;
  creditsUsed?: number;
  creditsRemaining?: number | null;
  oauthConfigured?: boolean;
  oauthClientIdLast4?: string | null;
  anonymousMode?: boolean;
}

export interface ProviderBreakerDiagnostics {
  id: 'opensky' | 'adsb_fi' | 'airplanes_live' | 'adsb_lol';
  name: string;
  state: 'closed' | 'open' | 'half-open';
  requestCount: number;
  successCount: number;
  errorCount: number;
  rateLimitCount: number;
  consecutiveFailures: number;
  nextRetryAt: number;
  lastSuccessAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
}

export interface SchedulerDiagnostics {
  mode: 'global' | 'single' | 'degraded';
  paused: boolean;
  degradedBadge: string | null;
  currentIntervalMs: number;
  globalIntervalMs: number;
  singleIntervalMs: number;
  activeClients: number;
  visibleClients: number;
  selectedHex: string | null;
  lastPollAt: number | null;
  lastDegradedAt: number | null;
  quota: {
    creditsUsed: number;
    creditsRemaining: number | null;
    dailyBudget: number;
    resetAt: number;
    updatedAt: number;
    budgetMinGlobalMs: number;
    budgetMinSingleMs: number;
    msToReset: number;
  };
  breakers: ProviderBreakerDiagnostics[];
}

export interface DiagnosticsResponse {
  global: {
    totalTracked: number;
    emergencyCount: number;
    lastOpenSkyAt: number | null;
    lastEmergencyAt: number | null;
    lastEnrichAt: number | null;
    stale: boolean;
    providers: GlobalProviderStatus[];
  };
  country: {
    adsbLolRequests: number;
    adsbLol429s: number;
    adsbLolBackoffUntil: number;
    openSkyRequests: number;
    openSky429s: number;
    openSkyBackoffUntil: number;
    cachedCountries: number;
  };
  scheduler?: SchedulerDiagnostics;
  openSkyAuth?: {
    configured: boolean;
    clientIdLast4: string | null;
    anonymousMode: boolean;
  };
}

export interface AircraftApiResponse {
  ac: RawAircraft[];
  now?: number;
  total?: number;
  totalGlobal?: number;
  emergencyCount?: number;
  country?: CountrySummary | null;
  meta?: ApiMeta;
  error?: string;
}

export interface WeatherResponse {
  current?: {
    temperature_2m?: number;
    wind_speed_10m?: number;
    wind_direction_10m?: number;
    wind_gusts_10m?: number;
    weather_code?: number;
  };
  error?: string;
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { Accept: 'application/json' },
    signal,
  });
  const data = (await res.json()) as T & { error?: string; detail?: string };
  if (!res.ok) {
    throw new Error(data.detail || data.error || `HTTP ${res.status}`);
  }
  return data;
}

export interface CompactFlight {
  hex: string;
  callsign: string;
  lat: number | null;
  lon: number | null;
  alt: number | null;
  gnd: boolean;
  gs: number | null;
  trk: number | null;
  vr: number | null;
  sqk: string;
  type: string;
  reg: string;
  src: string;
  risk: number;
  conf: number;
  confLabel: 'High' | 'Medium' | 'Low';
  lowQ: boolean;
  stale: boolean;
  prof: ProfileId;
  priv: boolean;
  reasons: string[];
}

export interface GlobalFlightsResponse {
  flights?: CompactFlight[];
  ac?: RawAircraft[];
  totalGlobal?: number;
  totalFiltered?: number;
  meta?: ApiMeta;
  error?: string;
}

export function compactToScored(c: CompactFlight): ScoredAircraft {
  return {
    hex: c.hex,
    callsign: c.callsign,
    registration: c.reg,
    aircraftType: c.type,
    category: '',
    lat: c.lat,
    lon: c.lon,
    altitudeFt: c.alt,
    altGeomFt: null,
    isOnGround: c.gnd,
    gsKnots: c.gs,
    trackDeg: c.trk,
    verticalRateFpm: c.vr,
    squawk: c.sqk,
    positionSource: c.src,
    nic: null,
    nacP: null,
    sil: null,
    rssi: null,
    seenSec: null,
    seenPosSec: null,
    distanceNm: null,
    suggestedProfile: c.prof,
    activeProfile: c.prof,
    isPrivate: c.priv,
    riskScore: c.risk,
    confidence: {
      score: c.conf,
      label: c.confLabel,
      isLowQualitySource: c.lowQ,
      isStale: c.stale,
      reasons: [],
    },
    factors: [],
    topReasons: c.reasons,
  };
}

export function fetchGlobalFlights(
  options?: {
    bbox?: MapBBox | null;
    minRisk?: number;
    compact?: boolean;
  },
  signal?: AbortSignal
): Promise<GlobalFlightsResponse> {
  const params = new URLSearchParams();
  if (options?.compact !== false) params.set('compact', '1');
  if (options?.bbox) {
    const { minLat, minLon, maxLat, maxLon } = options.bbox;
    params.set('bbox', `${minLat.toFixed(2)},${minLon.toFixed(2)},${maxLat.toFixed(2)},${maxLon.toFixed(2)}`);
  }
  if (options?.minRisk && options.minRisk > 0) {
    params.set('minRisk', String(options.minRisk));
  }
  return getJson<GlobalFlightsResponse>(`/api/flights?${params.toString()}`, signal);
}

export function fetchFlightDetail(
  hex: string,
  _options?: { live?: boolean; profile?: string },
  signal?: AbortSignal
): Promise<{ flight: ScoredAircraft | null; meta?: { fetchedAt?: number; schedulerMode?: string; degradedBadge?: string | null } }> {
  return getJson<{ flight: ScoredAircraft | null; meta?: { fetchedAt?: number; schedulerMode?: string; degradedBadge?: string | null } }>(
    `/api/flight/${encodeURIComponent(hex)}`,
    signal
  );
}

export async function sendHeartbeat(payload: {
  clientId: string;
  visible: boolean;
  selectedHex?: string | null;
  bbox?: MapBBox | null;
}): Promise<{ ok: boolean; mode?: 'global' | 'single' | 'degraded'; degradedBadge?: string | null; anonymousBadge?: string | null; paused?: boolean; currentIntervalMs?: number }> {
  const bboxStr = payload.bbox
    ? `${payload.bbox.minLat.toFixed(4)},${payload.bbox.minLon.toFixed(4)},${payload.bbox.maxLat.toFixed(4)},${payload.bbox.maxLon.toFixed(4)}`
    : undefined;
  const res = await fetch(`${API_BASE}/api/heartbeat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: payload.clientId,
      visible: payload.visible,
      selectedHex: payload.selectedHex,
      bbox: bboxStr,
    }),
  });
  if (!res.ok) throw new Error(`Heartbeat HTTP ${res.status}`);
  return (await res.json()) as { ok: boolean; mode?: 'global' | 'single' | 'degraded'; degradedBadge?: string | null; anonymousBadge?: string | null; paused?: boolean; currentIntervalMs?: number };
}

export function fetchCountries(signal?: AbortSignal): Promise<CountriesResponse> {
  return getJson<CountriesResponse>('/api/countries', signal);
}

export function fetchRegionAircraft(
  options?: {
    country?: string;
    bufferNm?: number;
    profile?: string;
    mode?: 'region' | 'viewport';
    bbox?: MapBBox | null;
    lat?: number;
    lon?: number;
    radiusNm?: number;
    tileId?: string;
    wait?: boolean;
  },
  signal?: AbortSignal
): Promise<AircraftApiResponse> {
  const params = new URLSearchParams();
  if (options?.country) params.set('country', options.country);
  if (typeof options?.bufferNm === 'number' && options.bufferNm > 0) {
    params.set('bufferNm', String(options.bufferNm));
  }
  if (options?.profile) params.set('profile', options.profile);
  if (options?.mode) params.set('mode', options.mode);
  if (options?.bbox) {
    const { minLat, minLon, maxLat, maxLon } = options.bbox;
    params.set('bbox', `${minLat.toFixed(4)},${minLon.toFixed(4)},${maxLat.toFixed(4)},${maxLon.toFixed(4)}`);
  }
  if (typeof options?.lat === 'number' && typeof options?.lon === 'number') {
    params.set('lat', String(options.lat));
    params.set('lon', String(options.lon));
  }
  if (typeof options?.radiusNm === 'number') {
    params.set('radius', String(options.radiusNm));
  }
  if (options?.tileId) params.set('tile', options.tileId);
  if (options?.wait) params.set('wait', '1');
  return getJson<AircraftApiResponse>(`/api/aircraft?${params.toString()}`, signal);
}

export function fetchDiagnostics(signal?: AbortSignal): Promise<DiagnosticsResponse> {
  return getJson<DiagnosticsResponse>('/api/diagnostics', signal);
}

export function fetchAircraftByPoint(
  lat: number,
  lon: number,
  radiusNm: number,
  signal?: AbortSignal
): Promise<AircraftApiResponse> {
  return fetchRegionAircraft({ mode: 'region', lat, lon, radiusNm }, signal);
}

export function fetchEmergencySquawks(signal?: AbortSignal): Promise<AircraftApiResponse> {
  return getJson<AircraftApiResponse>('/api/emergency', signal);
}

export function lookupByHex(hex: string, signal?: AbortSignal): Promise<AircraftApiResponse> {
  return getJson<AircraftApiResponse>(`/api/hex/${encodeURIComponent(hex)}`, signal);
}

export function lookupByCallsign(cs: string, signal?: AbortSignal): Promise<AircraftApiResponse> {
  return getJson<AircraftApiResponse>(`/api/callsign/${encodeURIComponent(cs)}`, signal);
}

export function lookupByType(typeCode: string, signal?: AbortSignal): Promise<AircraftApiResponse> {
  return getJson<AircraftApiResponse>(`/api/type/${encodeURIComponent(typeCode)}`, signal);
}

export function fetchSurfaceWeather(
  lat: number,
  lon: number,
  signal?: AbortSignal
): Promise<WeatherResponse> {
  const params = new URLSearchParams({
    lat: String(lat),
    lon: String(lon),
  });
  return getJson<WeatherResponse>(`/api/weather?${params.toString()}`, signal);
}
