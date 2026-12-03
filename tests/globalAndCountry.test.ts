import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import configJson from '../config/risk-profiles.json';
import { CountryPoller } from '../backend/src/countryPoller';
import { loadCountriesGeoJson, pointInCountry } from '../backend/src/geoCountries';
import { GlobalPoller } from '../backend/src/globalPoller';
import type { RiskProfilesConfig } from '../backend/src/riskEngine';

const riskConfig = configJson as unknown as RiskProfilesConfig;
const countriesPath = path.resolve(__dirname, '../data/countries.geojson');

describe('GlobalPoller & CountryPoller (OpenSky Only)', () => {
  it('polls OpenSky with OAuth2 client credentials, tracks credits, flags emergencies, and prunes >120s', async () => {
    let now = 1_000_000;
    let openSkyFail = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/protocol/openid-connect/token')) {
        return new Response(JSON.stringify({ access_token: 'tok_123', expires_in: 1800 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/states/all')) {
        if (openSkyFail) {
          return new Response('Rate limited', {
            status: 429,
            headers: { 'Retry-After': '30', 'X-Rate-Limit-Remaining': '0' },
          });
        }
        return new Response(
          JSON.stringify({
            time: 1000,
            states: [
              ['a00001', 'UAL123 ', 'US', 998, 999, -74.0, 40.7, 10000, false, 230, 90, 0, null, 10100, '1200', false, 0, 4],
              ['800002', 'AIC505 ', 'IN', 997, 999, 77.2, 28.6, 9000, false, 210, 180, 0, null, 9100, '7700', false, 0, 4],
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'X-Rate-Limit-Remaining': '3996' },
          }
        );
      }
      return new Response(JSON.stringify({ states: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const poller = new GlobalPoller(() => riskConfig, {
      userAgent: 'SkyGuard-Test/1.0',
      openSkyClientId: 'cid',
      openSkyClientSecret: 'csec',
      fetchFn: fetchMock,
      nowFn: () => now,
      randomFn: () => 0,
    });

    await poller.pollOpenSkyGlobal();

    const snap = poller.query();
    expect(snap.totalGlobal).toBe(2);
    expect(snap.emergencyCount).toBe(1);
    // Emergency squawk 7700 (800002) must appear first
    expect(snap.ac[0]?.hex).toBe('800002');
    expect(snap.ac[0]?.isEmergency).toBe(true);
    expect(snap.ac[0]?.source_provider).toBe('opensky');

    const diag = poller.getDiagnostics();
    expect(diag.providers).toHaveLength(1);
    expect(diag.providers[0]?.id).toBe('opensky');
    expect(diag.providers[0]?.creditsRemaining).toBe(3996);
    expect(diag.providers[0]?.creditsUsed).toBe(4);

    // Simulate OpenSky 429 -> keeps serving last good snapshot with stale flag
    now += 150_000;
    openSkyFail = true;
    await poller.pollOpenSkyGlobal();
    const staleSnap = poller.query();
    expect(staleSnap.totalGlobal).toBe(2);
    expect(staleSnap.stale).toBe(true);

    // Records older than 120s are pruned when pruneOlderThan runs
    poller.pruneOlderThan(120_000);
    expect(poller.query().totalGlobal).toBe(0);
  });

  it('loads Natural Earth countries and filters OpenSky state vectors by polygon', async () => {
    const countries = loadCountriesGeoJson(countriesPath);
    expect(countries.length).toBeGreaterThan(150);

    const india = countries.find((c) => c.code === 'IN');
    const usa = countries.find((c) => c.code === 'US');
    const lux = countries.find((c) => c.code === 'LU');
    expect(india).toBeDefined();
    expect(usa).toBeDefined();
    expect(lux).toBeDefined();

    expect(pointInCountry(28.61, 77.21, india!, 0)).toBe(true);
    expect(pointInCountry(1.35, 103.82, india!, 0)).toBe(false);

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          time: 1000,
          states: [
            ['4d0101', 'LGL101', 'Luxembourg', 990, 995, 6.13, 49.61, 5000, false, 150, 90, 0, null, 5100, '1000', false, 0],
            ['400999', 'BAW999', 'UK', 998, 999, -0.1, 51.5, 6000, false, 180, 180, 0, null, 6100, '2000', false, 0],
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch;

    const countryPoller = new CountryPoller(countries, {
      userAgent: 'SkyGuard-Test/1.0',
      fetchFn: fetchMock,
    });

    const luxRes = await countryPoller.queryCountry('LU');
    expect(luxRes.total).toBe(1);
    expect(luxRes.ac[0]?.hex).toBe('4d0101');
    expect(luxRes.meta.providerCounts).toEqual({ opensky: 1 });
  });
});
