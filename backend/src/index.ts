import dotenv from 'dotenv';
import cors from 'cors';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { AdsbProxyClient } from './adsbProxy.js';
import { CountryPoller } from './countryPoller.js';
import { loadCountriesGeoJson, pointInCountry, resolveDefaultCountriesPath } from './geoCountries.js';
import { GlobalPoller } from './globalPoller.js';
import { GlobalFlightStore, parseBBox } from './globalStore.js';
import { assertGitignoreSafety, loadOpenSkyCredentials, redactSecrets } from './openskyAuth.js';
import { OpenSkyBudgetGovernor } from './quotaGovernor.js';
import { QuotaScheduler } from './quotaScheduler.js';
import {
  AdsbFiAdapter,
  AdsbLolAdapter,
  FlyItalyAdsbAdapter,
  OpenSkyAdapter,
} from './providers.js';
import { RegionPoller, type RegionTilesConfig } from './regionPoller.js';
import { type ProfileId, type RawAircraft, type RiskProfilesConfig } from './riskEngine.js';
import {
  createAllowedOrigins,
  createCorsOptions,
  createRateLimiter,
  resolveBindHost,
  safeFetchJson,
  securityHeadersMiddleware,
  validateAircraftType,
} from './security.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

dotenv.config({ path: path.join(ROOT_DIR, '.env') });
dotenv.config();

try {
  assertGitignoreSafety(ROOT_DIR);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const openSkyCreds = loadOpenSkyCredentials(process.env, ROOT_DIR);
if (!openSkyCreds.configured) {
  console.warn(
    '[OpenSky] OAuth2 credentials not configured; running in anonymous mode (400 credits/day).'
  );
} else {
  console.info(
    `[OpenSky] OAuth2 credentials loaded (source: ${openSkyCreds.source}, client_id: ****${openSkyCreds.clientIdLast4}).`
  );
}

const PORT = Number(process.env.PORT || 3001);
const bindConfig = resolveBindHost(process.env);
if (bindConfig.warning) {
  console.warn(`[Security] ${bindConfig.warning}`);
}
const BIND_HOST = bindConfig.host;
const ADSB_LOL_BASE_URL = process.env.ADSB_LOL_BASE_URL || 'https://api.adsb.lol';
const ADSB_LOL_API_KEY = process.env.ADSB_LOL_API_KEY || '';
const USER_AGENT =
  process.env.USER_AGENT ||
  'SkyGuard-Risk-Monitor/1.0 (https://github.com/skyguard-risk-monitor; open-source-research)';
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 10000);
const GLOBAL_SWEEP_INTERVAL_MS = Number(process.env.GLOBAL_SWEEP_INTERVAL_MS || 30000);

const proxy = new AdsbProxyClient({
  baseUrl: ADSB_LOL_BASE_URL,
  userAgent: USER_AGENT,
  apiKey: ADSB_LOL_API_KEY,
  cacheTtlMs: CACHE_TTL_MS,
});

function loadRiskProfiles(): RiskProfilesConfig | null {
  try {
    const configPath = path.join(ROOT_DIR, 'config', 'risk-profiles.json');
    return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as RiskProfilesConfig;
  } catch {
    return null;
  }
}

function loadRegionTiles(): RegionTilesConfig {
  const configPath = path.join(ROOT_DIR, 'config', 'region-tiles.json');
  return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as RegionTilesConfig;
}

const regionTilesConfig = loadRegionTiles();
const regionPoller = new RegionPoller(regionTilesConfig, [
  new AdsbLolAdapter({
    baseUrl: ADSB_LOL_BASE_URL,
    apiKey: ADSB_LOL_API_KEY,
    userAgent: USER_AGENT,
  }),
  new AdsbFiAdapter({
    baseUrl: process.env.ADSB_FI_BASE_URL || 'https://opendata.adsb.fi/api/v2',
    userAgent: USER_AGENT,
  }),
  new FlyItalyAdsbAdapter({
    baseUrl: process.env.FLYITALYADSB_BASE_URL || 'https://api.flyitalyadsb.com',
    apiKey: process.env.FLYITALYADSB_API_KEY || '',
    userAgent: USER_AGENT,
  }),
  new OpenSkyAdapter({
    baseUrl: process.env.OPENSKY_BASE_URL || 'https://opensky-network.org/api',
    username: process.env.OPENSKY_USERNAME || '',
    password: process.env.OPENSKY_PASSWORD || '',
    getAccessToken: () => globalPoller.getOpenSkyAccessToken(),
    userAgent: USER_AGENT,
  }),
]);

let cachedProfiles: RiskProfilesConfig | null = loadRiskProfiles();
const getProfiles = () => {
  if (!cachedProfiles) cachedProfiles = loadRiskProfiles();
  return cachedProfiles;
};

const globalPoller = new GlobalPoller(getProfiles, {
  userAgent: USER_AGENT,
  openSkyBaseUrl: process.env.OPENSKY_BASE_URL || 'https://opensky-network.org/api',
  openSkyClientId: openSkyCreds.clientId || '',
  openSkyClientSecret: openSkyCreds.clientSecret || '',
  openSkyIntervalMs: Number(process.env.OPENSKY_INTERVAL_MS || 100000),
});

const openSkyConfigured = openSkyCreds.configured;
const anonymousBadge = openSkyConfigured ? null : 'Anonymous: 400 credits/day';
const governor = new OpenSkyBudgetGovernor({
  dailyBudget: Number(process.env.OPENSKY_DAILY_BUDGET || (openSkyConfigured ? 4000 : 400)),
  stateFilePath: path.join(ROOT_DIR, 'data', 'quota-state.json'),
});

const quotaScheduler = new QuotaScheduler(globalPoller, governor, {
  userAgent: USER_AGENT,
  openSkyBaseUrl: process.env.OPENSKY_BASE_URL || 'https://opensky-network.org/api',
  adsbFiBaseUrl: process.env.ADSB_FI_BASE_URL || 'https://opendata.adsb.fi/api/v2',
  airplanesLiveBaseUrl: process.env.AIRPLANES_LIVE_BASE_URL || 'https://api.airplanes.live/v2',
  adsbLolBaseUrl: ADSB_LOL_BASE_URL,
  adsbLolApiKey: ADSB_LOL_API_KEY,
});
quotaScheduler.start();

const countriesList = loadCountriesGeoJson(resolveDefaultCountriesPath(ROOT_DIR));
const countryPoller = new CountryPoller(countriesList, {
  userAgent: USER_AGENT,
  openSkyBaseUrl: process.env.OPENSKY_BASE_URL || 'https://opensky-network.org/api',
  getOpenSkyToken: () => globalPoller.getOpenSkyAccessToken(),
  cacheTtlMs: Number(process.env.CACHE_TTL_MS || 12000),
});

const globalStore = new GlobalFlightStore(proxy, getProfiles);

const weatherCache = new Map<string, { data: unknown; expiresAt: number }>();
const weatherInFlight = new Map<string, Promise<unknown>>();
const WEATHER_ALLOWED_HOSTS = new Set(['api.open-meteo.com']);

const app = express();
app.disable('x-powered-by');
app.use(securityHeadersMiddleware);
app.use(cors(createCorsOptions(createAllowedOrigins(PORT))));
app.use(express.json({ limit: '100kb' }));

const apiGeneralLimiter = createRateLimiter({ windowMs: 60_000, max: 300 });
const apiSensitiveLimiter = createRateLimiter({ windowMs: 60_000, max: 60 });
const staticFileLimiter = createRateLimiter({ windowMs: 60_000, max: 120 });

app.use('/api', apiGeneralLimiter);

function sendCompressedJson(req: Request, res: Response, payload: unknown): void {
  const json = JSON.stringify(payload);
  const acceptEncoding = String(req.headers['accept-encoding'] ?? '');
  if (json.length > 1024 && acceptEncoding.includes('gzip')) {
    zlib.gzip(json, (err, compressed) => {
      if (err) {
        res.type('application/json').send(json);
        return;
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.type('application/json').send(compressed);
    });
    return;
  }
  res.type('application/json').send(json);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'skyguard-backend',
    timestamp: new Date().toISOString(),
    proxy: proxy.getStatus(),
    globalPoller: globalPoller.getDiagnostics(),
    countryPoller: countryPoller.getStats(),
    openSkyAuth: globalPoller.getAuthStatus(),
  });
});

app.get('/api/diagnostics', (_req, res) => {
  res.json({
    global: globalPoller.getDiagnostics(),
    country: countryPoller.getStats(),
    region: regionPoller.getDiagnostics(),
    scheduler: quotaScheduler.getDiagnostics(),
    openSkyAuth: globalPoller.getAuthStatus(),
  });
});

app.post('/api/heartbeat', (req, res) => {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
    clientId?: string;
    visible?: boolean;
    selectedHex?: string | null;
    bbox?: unknown;
  };
  const clientId = typeof body.clientId === 'string' && body.clientId.trim()
    ? body.clientId.trim().slice(0, 64)
    : 'default-client';
  const visible = body.visible !== false;
  const selectedHex = typeof body.selectedHex === 'string' ? body.selectedHex : body.selectedHex === null ? null : undefined;
  const viewportBBox = body.bbox !== undefined ? parseBBox(typeof body.bbox === 'string' ? body.bbox : undefined) : undefined;

  const { resumed } = quotaScheduler.heartbeat({
    clientId,
    visible,
    selectedHex,
    viewportBBox,
  });

  const diag = quotaScheduler.getDiagnostics();
  res.json({
    ok: true,
    resumed,
    mode: diag.mode,
    degradedBadge: diag.degradedBadge,
    anonymousBadge,
    paused: diag.paused,
    currentIntervalMs: diag.currentIntervalMs,
  });
});

app.get('/api/stream', (req, res) => {
  const clientId = typeof req.query.clientId === 'string' && req.query.clientId.trim()
    ? req.query.clientId.trim().slice(0, 64)
    : `sse-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  quotaScheduler.heartbeat({ clientId, visible: true });

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const diag = quotaScheduler.getDiagnostics();
  sendEvent('state', {
    mode: diag.mode,
    degradedBadge: diag.degradedBadge,
    anonymousBadge,
    paused: diag.paused,
    fetchedAt: diag.lastPollAt ?? diag.lastDegradedAt ?? Date.now(),
    stale: diag.mode === 'degraded',
    currentIntervalMs: diag.currentIntervalMs,
  });

  const unsubscribe = quotaScheduler.subscribe((ev) => {
    sendEvent('update', ev);
  });

  const keepalive = setInterval(() => {
    res.write(': keepalive\n\n');
  }, 25_000);

  req.on('close', () => {
    clearInterval(keepalive);
    unsubscribe();
    quotaScheduler.removeClient(clientId);
  });
});

app.get('/api/countries', (_req, res) => {
  res.json({
    defaultCountry: 'IN',
    countries: countryPoller.listCountries(),
  });
});

app.get('/api/region-tiles', (_req, res) => {
  res.json(regionTilesConfig);
});

app.get('/api/flights', (req, res) => {
  const bbox = parseBBox(req.query.bbox);
  const minRisk = clampNumber(req.query.minRisk, 0, 100, 0);
  const minConf = clampNumber(req.query.minConf, 0, 100, 0);
  const hideLowConf = req.query.hideLowConf === '1' || req.query.hideLowConf === 'true';
  const compact = req.query.compact === '1' || req.query.compact === 'true';
  const squawk = typeof req.query.squawk === 'string' ? req.query.squawk : '';
  const profileParam = typeof req.query.profile === 'string' ? req.query.profile : 'all';
  const profile = (['passenger', 'cargo', 'private_ga', 'helicopter', 'military', 'light_piston'].includes(profileParam)
    ? profileParam
    : 'all') as ProfileId | 'all';
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const limit = clampNumber(req.query.limit, 1, 20000, 15000);
  const offset = clampNumber(req.query.offset, 0, 100000, 0);

  const result = globalStore.query({
    bbox,
    minRisk,
    minConf,
    hideLowConf,
    compact,
    squawk,
    profile,
    q,
    limit,
    offset,
  });

  const stats = globalStore.getStats();
  const proxyStatus = proxy.getStatus();
  sendCompressedJson(req, res, {
    flights: result.items,
    totalGlobal: result.totalGlobal,
    totalFiltered: result.totalFiltered,
    meta: {
      compact,
      fetchedAt: stats.lastSweepAt ?? Date.now(),
      backoffActive: Date.now() < proxyStatus.backoffUntil,
      warning: proxyStatus.lastError ? 'Upstream data temporarily unavailable' : null,
      attribution: 'Data © adsb.lol contributors, licensed under ODbL 1.0',
    },
  });
});

app.get('/api/profiles', apiSensitiveLimiter, (_req, res) => {
  const profiles = getProfiles();
  if (!profiles) {
    res.status(500).json({ error: 'Failed to load risk profiles' });
    return;
  }
  res.json(profiles);
});

function buildServerClusters(
  list: Array<RawAircraft & { source_provider?: string }>,
  zoom: number
): Array<{ lat: number; lon: number; count: number; maxEmergency: boolean }> {
  const cellDeg = zoom <= 2 ? 8 : zoom <= 4 ? 4 : 1.5;
  const buckets = new Map<
    string,
    { sumLat: number; sumLon: number; count: number; maxEmergency: boolean }
  >();
  for (const ac of list) {
    if (typeof ac.lat !== 'number' || typeof ac.lon !== 'number') continue;
    const key = `${Math.floor(ac.lat / cellDeg)},${Math.floor(ac.lon / cellDeg)}`;
    const isEm = ac.squawk === '7700' || ac.squawk === '7600' || ac.squawk === '7500';
    const b = buckets.get(key);
    if (!b) {
      buckets.set(key, { sumLat: ac.lat, sumLon: ac.lon, count: 1, maxEmergency: isEm });
    } else {
      b.sumLat += ac.lat;
      b.sumLon += ac.lon;
      b.count += 1;
      if (isEm) b.maxEmergency = true;
    }
  }
  return Array.from(buckets.values()).map((b) => ({
    lat: Number((b.sumLat / b.count).toFixed(3)),
    lon: Number((b.sumLon / b.count).toFixed(3)),
    count: b.count,
    maxEmergency: b.maxEmergency,
  }));
}

app.get('/api/aircraft', (req, res) => {
  const bbox = parseBBox(req.query.bbox);
  const countryParam = typeof req.query.country === 'string' ? req.query.country.trim().toUpperCase() : '';
  const bufferNm = clampNumber(req.query.bufferNm, 0, 100, 0);
  const profileParam = typeof req.query.profile === 'string' ? req.query.profile : 'all';
  const profile = (['passenger', 'cargo', 'private_ga', 'helicopter', 'military', 'light_piston'].includes(profileParam)
    ? profileParam
    : 'all') as ProfileId | 'all';
  const clusterEnabled = req.query.cluster === '1' || req.query.cluster === 'true';
  const zoom = clampNumber(req.query.zoom, 1, 18, 4);
  const limit = clampNumber(req.query.limit, 1, 20000, 15000);

  // Strictly read from the backend cached store (no upstream calls from browser requests)
  const diag = quotaScheduler.getDiagnostics();
  const isDegraded = diag.mode === 'degraded';
  const globalSnap = globalPoller.query({ profile, limit });
  const latestFetchedAt = diag.lastPollAt ?? diag.lastDegradedAt ?? globalSnap.fetchedAt;
  const isStale = isDegraded || latestFetchedAt === null;

  let filtered = globalSnap.ac;
  let countryMeta: { code: string; name: string; bbox: { minLat: number; minLon: number; maxLat: number; maxLon: number } } | null = null;

  if (countryParam && countryParam !== 'GLOBAL') {
    const countryFeature = countryPoller.getCountry(countryParam);
    if (countryFeature) {
      countryMeta = { code: countryFeature.code, name: countryFeature.name, bbox: countryFeature.bbox };
      filtered = filtered.filter((ac) => pointInCountry(ac.lat, ac.lon, countryFeature, bufferNm));
    } else if (bbox) {
      filtered = filtered.filter(
        (ac) =>
          typeof ac.lat === 'number' &&
          typeof ac.lon === 'number' &&
          ac.lat >= bbox.minLat &&
          ac.lat <= bbox.maxLat &&
          ac.lon >= bbox.minLon &&
          ac.lon <= bbox.maxLon
      );
    }
  } else if (bbox) {
    filtered = filtered.filter(
      (ac) =>
        typeof ac.lat === 'number' &&
        typeof ac.lon === 'number' &&
        ac.lat >= bbox.minLat &&
        ac.lat <= bbox.maxLat &&
        ac.lon >= bbox.minLon &&
        ac.lon <= bbox.maxLon
    );
  }

  const emergencyCount = filtered.filter(
    (a) => a.squawk === '7700' || a.squawk === '7600' || a.squawk === '7500'
  ).length;
  const clusters =
    clusterEnabled && zoom < 6 && filtered.length > 1500
      ? buildServerClusters(filtered, zoom)
      : undefined;

  sendCompressedJson(req, res, {
    ac: filtered,
    clusters,
    total: filtered.length,
    totalGlobal: globalSnap.totalGlobal,
    emergencyCount,
    country: countryMeta,
    meta: {
      cached: true,
      stale: isStale,
      fetchedAt: latestFetchedAt,
      mode: countryParam && countryParam !== 'GLOBAL' ? 'country' : 'global',
      schedulerMode: diag.mode,
      degradedBadge: diag.degradedBadge,
      anonymousBadge,
      currentIntervalMs: diag.currentIntervalMs,
      attributions: [
        { id: 'opensky', name: 'OpenSky Network', attribution: 'Data © The OpenSky Network', url: 'https://opensky-network.org' },
      ],
    },
  });
});

app.get('/api/emergency', (_req, res) => {
  const snap = globalPoller.query();
  const emergencies = snap.ac.filter((a) => a.isEmergency);
  res.json({
    ac: emergencies,
    now: Date.now(),
    meta: {
      stale: snap.stale,
      fetchedAt: snap.fetchedAt,
      attribution: 'Data © The OpenSky Network',
    },
  });
});

app.get('/api/flight/:hex', (req, res) => {
  const hex = req.params.hex.replace(/[^a-fA-F0-9]/g, '').slice(0, 8).toLowerCase();
  if (!hex) {
    res.status(400).json({ error: 'Invalid ICAO hex code' });
    return;
  }
  const rec = globalPoller.getByHex(hex);
  const diag = quotaScheduler.getDiagnostics();
  res.json({
    flight: rec?.scored ?? null,
    meta: {
      cached: true,
      fetchedAt: rec?.last_seen ?? diag.lastPollAt,
      schedulerMode: diag.mode,
      degradedBadge: diag.degradedBadge,
    },
  });
});

app.get('/api/hex/:hex', (req, res) => {
  const hex = req.params.hex.replace(/[^a-fA-F0-9]/g, '').slice(0, 8).toLowerCase();
  if (!hex) {
    res.status(400).json({ error: 'Invalid ICAO hex code' });
    return;
  }
  const rec = globalPoller.getByHex(hex);
  res.json({ ac: rec ? [rec.raw] : [] });
});

app.get('/api/callsign/:cs', (req, res) => {
  const cs = req.params.cs.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12);
  if (!cs) {
    res.status(400).json({ error: 'Invalid callsign' });
    return;
  }
  const rec = globalPoller.findByCallsign(cs);
  res.json({ ac: rec ? [rec.raw] : [] });
});

app.get('/api/type/:type', apiSensitiveLimiter, (req, res) => {
  let type: string;
  try {
    type = validateAircraftType(req.params.type);
  } catch {
    res.status(400).json({ error: 'Invalid aircraft type' });
    return;
  }
  const snap = globalPoller.query();
  const target = type.toUpperCase();
  const matches = snap.ac.filter((a) => a.t?.toUpperCase() === target);
  res.json({
    ac: matches,
    meta: {
      cached: true,
      stale: snap.stale,
      fetchedAt: snap.fetchedAt,
    },
  });
});

// Optional weather monitoring endpoint (Open-Meteo, free, no API key required)
app.get('/api/weather', apiSensitiveLimiter, async (req, res) => {
  const lat = clampNumber(req.query.lat, -90, 90, 51.5074).toFixed(2);
  const lon = clampNumber(req.query.lon, -180, 180, -0.1278).toFixed(2);
  const key = `${lat},${lon}`;
  const cached = weatherCache.get(key);
  if (cached && Date.now() < cached.expiresAt) {
    res.json(cached.data);
    return;
  }

  try {
    let pending = weatherInFlight.get(key);
    if (!pending) {
      const url = new URL('/v1/forecast', 'https://api.open-meteo.com');
      url.searchParams.set('latitude', lat);
      url.searchParams.set('longitude', lon);
      url.searchParams.set(
        'current',
        'temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code'
      );
      url.searchParams.set('wind_speed_unit', 'kn');

      pending = safeFetchJson<unknown>(url, {
        headers: { 'User-Agent': USER_AGENT },
        allowedHosts: WEATHER_ALLOWED_HOSTS,
        timeoutMs: 8000,
        maxBytes: 512 * 1024,
      }).finally(() => {
        weatherInFlight.delete(key);
      });
      weatherInFlight.set(key, pending);
    }

    const payload = await pending;
    if (weatherCache.size > 500) {
      const now = Date.now();
      for (const [k, entry] of weatherCache.entries()) {
        if (now >= entry.expiresAt) weatherCache.delete(k);
      }
    }
    weatherCache.set(key, { data: payload, expiresAt: Date.now() + 180_000 });
    res.json(payload);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Upstream error';
    console.warn('[Weather] Upstream fetch failed:', redactSecrets(msg, [ADSB_LOL_API_KEY, openSkyCreds.clientSecret]));
    res.status(502).json({ error: 'Weather service unavailable' });
  }
});

// Serve built frontend in local production mode
const frontendDist = path.join(ROOT_DIR, 'frontend', 'dist');
const frontendHtmlLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 120,
  message: { error: 'Too many frontend requests' },
});
if (fs.existsSync(frontendDist)) {
  app.use(staticFileLimiter, express.static(frontendDist));
  app.get('*', frontendHtmlLimiter, (_req, res) => {
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
}

app.use((err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
  const msg = err instanceof Error ? err.message : 'Unexpected error';
  console.error('[Server] Request error:', redactSecrets(msg, [ADSB_LOL_API_KEY, openSkyCreds.clientSecret]));
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, BIND_HOST, () => {
  console.log(`SkyGuard Risk Monitor backend listening on http://${BIND_HOST}:${PORT}`);
});
