import type { ScoredAircraft } from '../types/aircraft';

const MAX_EXTRAPOLATION_SEC = 120;

/**
 * Extrapolates an aircraft's lat/lon and altitude client-side between backend updates
 * using ground speed (knots), track (degrees), and vertical rate (fpm).
 */
export function extrapolateAircraft(ac: ScoredAircraft, elapsedSec: number): ScoredAircraft {
  if (
    ac.isOnGround ||
    ac.lat === null ||
    ac.lon === null ||
    ac.gsKnots === null ||
    ac.trackDeg === null ||
    elapsedSec <= 0
  ) {
    return ac;
  }

  const dt = Math.min(MAX_EXTRAPOLATION_SEC, Math.max(0, elapsedSec));
  if (dt <= 0) return ac;

  // 1 knot = 1 NM/hr = 1/3600 NM/s; 1 deg lat ≈ 60 NM
  const distDeg = (ac.gsKnots * dt) / (3600 * 60);
  const rad = (ac.trackDeg * Math.PI) / 180;
  const dLat = distDeg * Math.cos(rad);
  const cosLat = Math.max(0.1, Math.cos((ac.lat * Math.PI) / 180));
  const dLon = (distDeg * Math.sin(rad)) / cosLat;

  const nextLat = Math.max(-90, Math.min(90, ac.lat + dLat));
  const nextLon = ((ac.lon + dLon + 540) % 360) - 180;

  let nextAlt = ac.altitudeFt;
  if (ac.altitudeFt !== null && ac.verticalRateFpm !== null) {
    nextAlt = Math.max(0, Math.round(ac.altitudeFt + (ac.verticalRateFpm * dt) / 60));
  }

  return {
    ...ac,
    lat: nextLat,
    lon: nextLon,
    altitudeFt: nextAlt,
  };
}

export function extrapolateBatch(list: ScoredAircraft[], elapsedSec: number): ScoredAircraft[] {
  if (elapsedSec <= 0.2) return list;
  return list.map((ac) => extrapolateAircraft(ac, elapsedSec));
}
