import fs from 'node:fs';
import path from 'node:path';
import type { BBox } from './providers.js';
import { haversineNm } from './regionPoller.js';

export type Ring = Array<[number, number]>; // [lon, lat]
export type PolygonCoords = Ring[]; // [outerRing, ...holeRings]

export interface CountryFeature {
  code: string;
  name: string;
  bbox: BBox;
  polygons: PolygonCoords[];
}

export interface CountrySummary {
  code: string;
  name: string;
  bbox: BBox;
}

export interface CircleTile {
  lat: number;
  lon: number;
  radiusNm: number;
}

interface RawGeoJson {
  features?: Array<{
    properties?: Record<string, unknown>;
    geometry?: {
      type?: string;
      coordinates?: unknown;
    };
  }>;
}

function computeBBox(polygons: PolygonCoords[]): BBox {
  let minLat = 90;
  let maxLat = -90;
  let minLon = 180;
  let maxLon = -180;

  for (const poly of polygons) {
    const outer = poly[0];
    if (!outer) continue;
    for (const [lon, lat] of outer) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
  }

  return { minLat, minLon, maxLat, maxLon };
}

export function loadCountriesGeoJson(filePath: string): CountryFeature[] {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as RawGeoJson;
  const features = Array.isArray(raw.features) ? raw.features : [];
  const countries: CountryFeature[] = [];
  const seenCodes = new Set<string>();

  for (const feat of features) {
    const props = feat.properties ?? {};
    const geom = feat.geometry;
    if (!geom || !geom.coordinates) continue;

    const rawCode =
      (typeof props.ISO_A2_EH === 'string' && props.ISO_A2_EH !== '-99' && props.ISO_A2_EH) ||
      (typeof props.ISO_A2 === 'string' && props.ISO_A2 !== '-99' && props.ISO_A2) ||
      (typeof props.ADM0_ISO === 'string' && props.ADM0_ISO.slice(0, 2)) ||
      '';
    const code = rawCode.trim().toUpperCase();
    const name = String(props.NAME || props.ADMIN || code).trim();
    if (!code || code === '-99' || seenCodes.has(code)) continue;

    let polygons: PolygonCoords[] = [];
    if (geom.type === 'Polygon') {
      polygons = [geom.coordinates as PolygonCoords];
    } else if (geom.type === 'MultiPolygon') {
      polygons = geom.coordinates as PolygonCoords[];
    }
    if (polygons.length === 0) continue;

    seenCodes.add(code);
    countries.push({
      code,
      name,
      bbox: computeBBox(polygons),
      polygons,
    });
  }

  countries.sort((a, b) => a.name.localeCompare(b.name));
  return countries;
}

function pointInRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];

    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygon(lon: number, lat: number, poly: PolygonCoords): boolean {
  if (poly.length === 0 || !pointInRing(lon, lat, poly[0])) return false;
  for (let i = 1; i < poly.length; i += 1) {
    if (pointInRing(lon, lat, poly[i])) return false;
  }
  return true;
}

function distToSegmentNm(
  lat: number,
  lon: number,
  aLon: number,
  aLat: number,
  bLon: number,
  bLat: number
): number {
  const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const px = lon * 60 * cosLat;
  const py = lat * 60;
  const ax = aLon * 60 * cosLat;
  const ay = aLat * 60;
  const bx = bLon * 60 * cosLat;
  const by = bLat * 60;

  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > 0) {
    t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  }
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

export function pointInCountry(
  lat: number | null | undefined,
  lon: number | null | undefined,
  country: CountryFeature,
  bufferNm = 0
): boolean {
  if (typeof lat !== 'number' || typeof lon !== 'number') return false;

  const latPad = bufferNm / 60;
  const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const lonPad = bufferNm / (60 * cosLat);
  const { minLat, minLon, maxLat, maxLon } = country.bbox;
  if (
    lat < minLat - latPad ||
    lat > maxLat + latPad ||
    lon < minLon - lonPad ||
    lon > maxLon + lonPad
  ) {
    return false;
  }

  for (const poly of country.polygons) {
    if (pointInPolygon(lon, lat, poly)) return true;
  }

  if (bufferNm <= 0) return false;

  for (const poly of country.polygons) {
    const outer = poly[0];
    if (!outer) continue;
    for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
      const dist = distToSegmentNm(lat, lon, outer[j][0], outer[j][1], outer[i][0], outer[i][1]);
      if (dist <= bufferNm) return true;
    }
  }
  return false;
}

export function coverBBoxWithCircles(
  bbox: BBox,
  radiusNm = 250,
  country?: CountryFeature,
  maxCircles = 24
): CircleTile[] {
  const clampedRadius = Math.min(250, Math.max(25, Math.round(radiusNm)));
  const latStep = (clampedRadius * 1.45) / 60;
  const tiles: CircleTile[] = [];

  for (let lat = bbox.minLat + latStep / 2; lat <= bbox.maxLat + latStep / 2; lat += latStep) {
    const clampedLat = Math.min(85, Math.max(-85, lat));
    const cosLat = Math.max(0.2, Math.cos((clampedLat * Math.PI) / 180));
    const lonStep = (clampedRadius * 1.45) / (60 * cosLat);

    for (let lon = bbox.minLon + lonStep / 2; lon <= bbox.maxLon + lonStep / 2; lon += lonStep) {
      const normLon = ((lon + 180) % 360 + 360) % 360 - 180;
      if (country && !pointInCountry(clampedLat, normLon, country, clampedRadius)) {
        continue;
      }
      tiles.push({
        lat: Number(clampedLat.toFixed(4)),
        lon: Number(normLon.toFixed(4)),
        radiusNm: clampedRadius,
      });
    }
    if (lat + latStep > bbox.maxLat && tiles.length > 0) break;
  }

  if (tiles.length === 0) {
    const cLat = (bbox.minLat + bbox.maxLat) / 2;
    const cLon = (bbox.minLon + bbox.maxLon) / 2;
    tiles.push({
      lat: Number(cLat.toFixed(4)),
      lon: Number(cLon.toFixed(4)),
      radiusNm: clampedRadius,
    });
  }

  // If a huge country (e.g. Russia/USA/Canada) produces more than maxCircles,
  // subsample evenly around the center so staggered polling completes promptly.
  if (tiles.length > maxCircles) {
    const cLat = (bbox.minLat + bbox.maxLat) / 2;
    const cLon = (bbox.minLon + bbox.maxLon) / 2;
    tiles.sort(
      (a, b) => haversineNm(cLat, cLon, a.lat, a.lon) - haversineNm(cLat, cLon, b.lat, b.lon)
    );
    return tiles.slice(0, maxCircles);
  }

  return tiles;
}

export function resolveDefaultCountriesPath(rootDir: string): string {
  return path.join(rootDir, 'data', 'countries.geojson');
}
