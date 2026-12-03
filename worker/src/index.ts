export interface Env {
  ADSB_LOL_BASE_URL: string;
  USER_AGENT: string;
  CACHE_TTL_SECONDS: string;
  ALLOWED_ORIGIN: string;
}

function corsHeaders(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  });
}

function clamp(val: string | null, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseBBox(raw: string | null): [number, number, number, number] | null {
  if (!raw) return null;
  const parts = raw.split(',').map((p) => Number(p.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  return [parts[0], parts[1], parts[2], parts[3]];
}

function inBBox(lat: unknown, lon: unknown, bbox: [number, number, number, number]): boolean {
  if (typeof lat !== 'number' || typeof lon !== 'number') return false;
  const [minLat, minLon, maxLat, maxLon] = bbox;
  if (lat < minLat || lat > maxLat) return false;
  if (minLon <= maxLon) return lon >= minLon && lon <= maxLon;
  return lon >= minLon || lon <= maxLon;
}

function projectCompactRaw(ac: Record<string, unknown>): Record<string, unknown> {
  return {
    hex: ac.hex,
    flight: ac.flight ?? ac.callsign,
    lat: ac.lat,
    lon: ac.lon,
    alt_baro: ac.alt_baro,
    alt_geom: ac.alt_geom,
    gs: ac.gs,
    track: ac.track,
    baro_rate: ac.baro_rate ?? ac.geom_rate,
    squawk: ac.squawk,
    t: ac.t,
    r: ac.r,
    category: ac.category,
    type: ac.type,
    nic: ac.nic,
    nac_p: ac.nac_p,
    sil: ac.sil,
    seen_pos: ac.seen_pos ?? ac.seen,
  };
}

async function fetchWithCache(
  request: Request,
  upstreamUrl: string,
  env: Env,
  ttlSeconds: number,
  ctx: ExecutionContext
): Promise<{ data: Record<string, unknown>; cached: boolean }> {
  const cache = caches.default;
  const cacheKey = new Request(upstreamUrl, { method: 'GET' });
  const cachedRes = await cache.match(cacheKey);

  if (cachedRes) {
    const data = (await cachedRes.json()) as Record<string, unknown>;
    return { data, cached: true };
  }

  const upstreamRes = await fetch(upstreamUrl, {
    headers: {
      Accept: 'application/json',
      'User-Agent': env.USER_AGENT || 'SkyGuard-Risk-Monitor-Worker/1.0',
    },
  });

  if (!upstreamRes.ok) {
    throw new Error(`adsb.lol HTTP ${upstreamRes.status}`);
  }

  const data = (await upstreamRes.json()) as Record<string, unknown>;
  const toCache = new Response(JSON.stringify(data), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': `public, max-age=${ttlSeconds}`,
    },
  });
  ctx.waitUntil(cache.put(cacheKey, toCache));
  return { data, cached: false };
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const headers = corsHeaders(env.ALLOWED_ORIGIN);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }
    if (request.method !== 'GET') {
      return jsonResponse({ error: 'Method not allowed' }, 405, headers);
    }

    const url = new URL(request.url);
    const base = (env.ADSB_LOL_BASE_URL || 'https://api.adsb.lol').replace(/\/+$/, '');
    const ttl = Math.max(5, Number(env.CACHE_TTL_SECONDS || 8));

    try {
      if (url.pathname === '/api/health') {
        return jsonResponse(
          {
            ok: true,
            service: 'skyguard-worker',
            timestamp: new Date().toISOString(),
          },
          200,
          headers
        );
      }

      if (url.pathname === '/api/flights' || (url.pathname === '/api/aircraft' && url.searchParams.has('bbox'))) {
        const bbox = parseBBox(url.searchParams.get('bbox'));
        const compact = url.searchParams.get('compact') === '1' || url.searchParams.get('compact') === 'true';
        const hubs = [
          '/v2/point/51.5/-0.1/250',
          '/v2/point/40.7/-74.0/250',
          '/v2/point/33.9/-118.4/250',
          '/v2/point/50.0/8.6/250',
          '/v2/point/35.5/139.8/250',
          '/v2/point/25.2/55.3/250',
          '/v2/mil',
          '/v2/sqk/7700',
        ];
        const results = await Promise.allSettled(
          hubs.map((path) => fetchWithCache(request, `${base}${path}`, env, Math.max(12, ttl), ctx))
        );
        const merged: Record<string, unknown>[] = [];
        const seen = new Set<string>();
        for (const item of results) {
          if (item.status === 'fulfilled') {
            const list = (item.value.data.ac as Record<string, unknown>[]) ?? [];
            for (const ac of list) {
              const hex = String(ac.hex ?? '').toLowerCase();
              if (!hex || seen.has(hex)) continue;
              if (bbox && !inBBox(ac.lat, ac.lon, bbox)) continue;
              seen.add(hex);
              merged.push(compact ? projectCompactRaw(ac) : ac);
            }
          }
        }
        return jsonResponse(
          {
            ac: merged,
            total: merged.length,
            meta: {
              cached: true,
              stale: false,
              compact,
              fetchedAt: Date.now(),
              backoffActive: false,
              attribution: 'Data © adsb.lol contributors, licensed under ODbL 1.0',
            },
          },
          200,
          { ...headers, 'Cache-Control': `public, max-age=${Math.max(12, ttl)}` }
        );
      }

      if (url.pathname === '/api/aircraft') {
        const lat = clamp(url.searchParams.get('lat'), -90, 90, 51.5074);
        const lon = clamp(url.searchParams.get('lon'), -180, 180, -0.1278);
        const radius = clamp(url.searchParams.get('radius'), 5, 250, 150);
        const { data, cached } = await fetchWithCache(
          request,
          `${base}/v2/point/${lat.toFixed(4)}/${lon.toFixed(4)}/${Math.round(radius)}`,
          env,
          ttl,
          ctx
        );
        return jsonResponse(
          {
            ...data,
            meta: {
              cached,
              stale: false,
              fetchedAt: Date.now(),
              backoffActive: false,
              attribution: 'Data © adsb.lol contributors, licensed under ODbL 1.0',
            },
          },
          200,
          { ...headers, 'Cache-Control': `public, max-age=${ttl}` }
        );
      }

      if (url.pathname === '/api/emergency') {
        const squawks = ['7700', '7600', '7500'];
        const results = await Promise.allSettled(
          squawks.map((sqk) => fetchWithCache(request, `${base}/v2/sqk/${sqk}`, env, ttl, ctx))
        );
        const merged: Record<string, unknown>[] = [];
        const seen = new Set<string>();
        results.forEach((item, idx) => {
          if (item.status === 'fulfilled') {
            const list = (item.value.data.ac as Record<string, unknown>[]) ?? [];
            for (const ac of list) {
              const hex = String(ac.hex ?? '');
              if (hex && !seen.has(hex)) {
                seen.add(hex);
                merged.push({ ...ac, squawk: ac.squawk ?? squawks[idx] });
              }
            }
          }
        });
        return jsonResponse(
          {
            ac: merged,
            now: Date.now(),
            meta: {
              stale: false,
              fetchedAt: Date.now(),
              attribution: 'Data © adsb.lol contributors, licensed under ODbL 1.0',
            },
          },
          200,
          { ...headers, 'Cache-Control': `public, max-age=${ttl}` }
        );
      }

      const hexMatch = url.pathname.match(/^\/api\/hex\/([a-fA-F0-9]{1,8})$/);
      if (hexMatch) {
        const { data } = await fetchWithCache(request, `${base}/v2/hex/${hexMatch[1]}`, env, 5, ctx);
        return jsonResponse(data, 200, headers);
      }

      const csMatch = url.pathname.match(/^\/api\/callsign\/([a-zA-Z0-9_-]{1,12})$/);
      if (csMatch) {
        const { data } = await fetchWithCache(request, `${base}/v2/callsign/${csMatch[1]}`, env, 5, ctx);
        return jsonResponse(data, 200, headers);
      }

      const typeMatch = url.pathname.match(/^\/api\/type\/([a-zA-Z0-9]{1,8})$/);
      if (typeMatch) {
        const { data } = await fetchWithCache(request, `${base}/v2/type/${typeMatch[1]}`, env, 8, ctx);
        return jsonResponse(data, 200, headers);
      }

      if (url.pathname === '/api/weather') {
        const lat = clamp(url.searchParams.get('lat'), -90, 90, 51.5074).toFixed(2);
        const lon = clamp(url.searchParams.get('lon'), -180, 180, -0.1278).toFixed(2);
        const { data } = await fetchWithCache(
          request,
          `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code&wind_speed_unit=kn`,
          env,
          180,
          ctx
        );
        return jsonResponse(data, 200, headers);
      }

      return jsonResponse({ error: 'Not found' }, 404, headers);
    } catch (err) {
      return jsonResponse(
        {
          error: 'Upstream proxy error',
          detail: err instanceof Error ? err.message : String(err),
          ac: [],
        },
        502,
        headers
      );
    }
  },
};
