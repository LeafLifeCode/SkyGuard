import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { MapBBox, ScoredAircraft } from '../types/aircraft';

interface LiveMapProps {
  aircraft: ScoredAircraft[];
  centerLat: number;
  centerLon: number;
  radiusMiles: number;
  selectedHex: string | null;
  dimLowConfidence: boolean;
  recenterVersion: number;
  fitBBox?: MapBBox | null;
  fitBBoxVersion?: number;
  focusTarget?: { lat: number; lon: number; version: number } | null;
  statusNote?: string;
  onSelectAircraft: (hex: string) => void;
  onViewportChange?: (bbox: MapBBox, zoom: number) => void;
}

interface HitTarget {
  x: number;
  y: number;
  lat: number;
  lon: number;
  isCluster: boolean;
  count: number;
  aircraft?: ScoredAircraft;
}

interface HoverState {
  x: number;
  y: number;
  target: HitTarget;
}

function riskColor(score: number, squawk: string): string {
  if (squawk === '7700' || squawk === '7600' || squawk === '7500' || score >= 60) {
    return '#E10600';
  }
  if (score >= 35) return '#FF5A36';
  if (score >= 15) return '#F5A623';
  return '#FFFFFF';
}

function drawAircraftShape(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  trackDeg: number | null,
  color: string,
  isSelected: boolean,
  alpha: number
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = alpha;

  if (isSelected) {
    ctx.beginPath();
    ctx.arc(0, 0, 14, 0, Math.PI * 2);
    ctx.strokeStyle = '#E10600';
    ctx.lineWidth = 2.2;
    ctx.fillStyle = 'rgba(225, 6, 0, 0.22)';
    ctx.fill();
    ctx.stroke();
  }

  if (trackDeg === null) {
    // Unknown heading: render neutral dot instead of misleading North (0°) arrow
    ctx.beginPath();
    ctx.arc(0, 0, isSelected ? 5.2 : 4, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.strokeStyle = '#070709';
    ctx.lineWidth = 1.1;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    return;
  }

  ctx.rotate((trackDeg * Math.PI) / 180);
  const scale = isSelected ? 1.15 : 0.92;
  ctx.scale(scale, scale);

  // Crisp directional aircraft silhouette centered at (0,0)
  ctx.beginPath();
  ctx.moveTo(0, -9);
  ctx.lineTo(2.2, -2);
  ctx.lineTo(8.5, 1.5);
  ctx.lineTo(8.5, 3.3);
  ctx.lineTo(2.2, 1.8);
  ctx.lineTo(1.7, 6.5);
  ctx.lineTo(4.2, 8.2);
  ctx.lineTo(4.2, 9.5);
  ctx.lineTo(0, 8.4);
  ctx.lineTo(-4.2, 9.5);
  ctx.lineTo(-4.2, 8.2);
  ctx.lineTo(-1.7, 6.5);
  ctx.lineTo(-2.2, 1.8);
  ctx.lineTo(-8.5, 3.3);
  ctx.lineTo(-8.5, 1.5);
  ctx.lineTo(-2.2, -2);
  ctx.closePath();

  ctx.fillStyle = color;
  ctx.strokeStyle = '#070709';
  ctx.lineWidth = 1.1;
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

export const LiveMap: React.FC<LiveMapProps> = ({
  aircraft,
  centerLat,
  centerLon,
  radiusMiles,
  selectedHex,
  dimLowConfidence,
  recenterVersion,
  fitBBox,
  fitBBoxVersion = 0,
  focusTarget,
  statusNote,
  onSelectAircraft,
  onViewportChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const rangeCircleRef = useRef<L.Circle | null>(null);
  const hitTargetsRef = useRef<HitTarget[]>([]);
  const rafRef = useRef<number | null>(null);

  const aircraftRef = useRef<ScoredAircraft[]>(aircraft);
  const selectedHexRef = useRef<string | null>(selectedHex);
  const dimLowConfRef = useRef<boolean>(dimLowConfidence);
  const onSelectRef = useRef(onSelectAircraft);
  const onViewportRef = useRef(onViewportChange);

  aircraftRef.current = aircraft;
  selectedHexRef.current = selectedHex;
  dimLowConfRef.current = dimLowConfidence;
  onSelectRef.current = onSelectAircraft;
  onViewportRef.current = onViewportChange;

  const [hover, setHover] = useState<HoverState | null>(null);
  const [inViewCount, setInViewCount] = useState<number>(0);

  const scheduleDraw = useRef<() => void>(() => {});

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [centerLat, centerLon],
      zoom: 7,
      zoomControl: true,
      preferCanvas: true,
    });

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
    }).addTo(map);

    const rangeCircle = L.circle([centerLat, centerLon], {
      radius: radiusMiles * 1609.344,
      color: '#E10600',
      weight: 1.25,
      opacity: 0.55,
      fillColor: '#E10600',
      fillOpacity: 0.03,
      dashArray: '6 6',
      interactive: false,
    }).addTo(map);

    mapRef.current = map;
    rangeCircleRef.current = rangeCircle;

    const emitViewport = () => {
      const b = map.getBounds();
      onViewportRef.current?.(
        {
          minLat: b.getSouth(),
          minLon: b.getWest(),
          maxLat: b.getNorth(),
          maxLon: b.getEast(),
        },
        map.getZoom()
      );
    };

    const draw = () => {
      rafRef.current = null;
      const canvas = canvasRef.current;
      if (!canvas || !mapRef.current) return;

      const size = map.getSize();
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.max(1, Math.floor(size.x * dpr));
      const targetH = Math.max(1, Math.floor(size.y * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size.x, size.y);

      const zoom = map.getZoom();
      const list = aircraftRef.current;
      const selHex = selectedHexRef.current;
      const dimLow = dimLowConfRef.current;
      const targets: HitTarget[] = [];

      // Cluster at low zoom (< 6) to keep 10,000+ global flights clean and readable
      if (zoom < 6 && list.length > 180) {
        const cellSize = 42;
        const grid = new Map<
          string,
          {
            sumX: number;
            sumY: number;
            sumLat: number;
            sumLon: number;
            count: number;
            maxRisk: number;
            hasEmergency: boolean;
            sample: ScoredAircraft;
          }
        >();

        for (let i = 0; i < list.length; i += 1) {
          const ac = list[i];
          if (ac.lat === null || ac.lon === null) continue;
          const pt = map.latLngToContainerPoint([ac.lat, ac.lon]);
          if (pt.x < -30 || pt.y < -30 || pt.x > size.x + 30 || pt.y > size.y + 30) continue;

          // Always render selected or emergency aircraft individually
          const isEmerg = ac.squawk === '7700' || ac.squawk === '7600' || ac.squawk === '7500';
          if (ac.hex === selHex || isEmerg) {
            const color = riskColor(ac.riskScore, ac.squawk);
            drawAircraftShape(ctx, pt.x, pt.y, ac.trackDeg, color, ac.hex === selHex, 1);
            targets.push({
              x: pt.x,
              y: pt.y,
              lat: ac.lat,
              lon: ac.lon,
              isCluster: false,
              count: 1,
              aircraft: ac,
            });
            continue;
          }

          const gx = Math.floor(pt.x / cellSize);
          const gy = Math.floor(pt.y / cellSize);
          const key = `${gx},${gy}`;
          const existing = grid.get(key);
          if (!existing) {
            grid.set(key, {
              sumX: pt.x,
              sumY: pt.y,
              sumLat: ac.lat,
              sumLon: ac.lon,
              count: 1,
              maxRisk: ac.riskScore,
              hasEmergency: isEmerg,
              sample: ac,
            });
          } else {
            existing.sumX += pt.x;
            existing.sumY += pt.y;
            existing.sumLat += ac.lat;
            existing.sumLon += ac.lon;
            existing.count += 1;
            if (ac.riskScore > existing.maxRisk) {
              existing.maxRisk = ac.riskScore;
              existing.sample = ac;
            }
          }
        }

        for (const cell of grid.values()) {
          const cx = cell.sumX / cell.count;
          const cy = cell.sumY / cell.count;
          if (cell.count === 1) {
            const ac = cell.sample;
            const alpha =
              dimLow && (ac.confidence.isLowQualitySource || ac.confidence.isStale) ? 0.45 : 0.95;
            drawAircraftShape(
              ctx,
              cx,
              cy,
              ac.trackDeg,
              riskColor(ac.riskScore, ac.squawk),
              false,
              alpha
            );
            targets.push({
              x: cx,
              y: cy,
              lat: cell.sumLat,
              lon: cell.sumLon,
              isCluster: false,
              count: 1,
              aircraft: ac,
            });
          } else {
            const radius = Math.min(22, 11 + Math.log2(cell.count) * 2.2);
            const border = riskColor(cell.maxRisk, cell.hasEmergency ? '7700' : '');
            ctx.beginPath();
            ctx.arc(cx, cy, radius, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(14, 16, 21, 0.88)';
            ctx.fill();
            ctx.lineWidth = cell.maxRisk >= 35 ? 2.2 : 1.5;
            ctx.strokeStyle = border;
            ctx.stroke();

            ctx.fillStyle = '#FFFFFF';
            ctx.font = '600 11px Inter, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(cell.count), cx, cy);

            targets.push({
              x: cx,
              y: cy,
              lat: cell.sumLat / cell.count,
              lon: cell.sumLon / cell.count,
              isCluster: true,
              count: cell.count,
            });
          }
        }
      } else {
        // Draw low-risk first, high-risk & selected on top
        const deferred: Array<{ ac: ScoredAircraft; x: number; y: number }> = [];
        for (let i = 0; i < list.length; i += 1) {
          const ac = list[i];
          if (ac.lat === null || ac.lon === null) continue;
          const pt = map.latLngToContainerPoint([ac.lat, ac.lon]);
          if (pt.x < -20 || pt.y < -20 || pt.x > size.x + 20 || pt.y > size.y + 20) continue;

          const isPriority =
            ac.hex === selHex ||
            ac.riskScore >= 15 ||
            ac.squawk === '7700' ||
            ac.squawk === '7600' ||
            ac.squawk === '7500';
          if (isPriority) {
            deferred.push({ ac, x: pt.x, y: pt.y });
          } else {
            const alpha =
              dimLow && (ac.confidence.isLowQualitySource || ac.confidence.isStale) ? 0.42 : 0.9;
            drawAircraftShape(ctx, pt.x, pt.y, ac.trackDeg, '#FFFFFF', false, alpha);
            targets.push({
              x: pt.x,
              y: pt.y,
              lat: ac.lat,
              lon: ac.lon,
              isCluster: false,
              count: 1,
              aircraft: ac,
            });
          }
        }

        for (let i = 0; i < deferred.length; i += 1) {
          const { ac, x, y } = deferred[i];
          const isSel = ac.hex === selHex;
          const alpha =
            !isSel && dimLow && (ac.confidence.isLowQualitySource || ac.confidence.isStale)
              ? 0.48
              : 1;
          drawAircraftShape(
            ctx,
            x,
            y,
            ac.trackDeg,
            riskColor(ac.riskScore, ac.squawk),
            isSel,
            alpha
          );
          targets.push({
            x,
            y,
            lat: ac.lat!,
            lon: ac.lon!,
            isCluster: false,
            count: 1,
            aircraft: ac,
          });
        }
      }

      hitTargetsRef.current = targets;
      setInViewCount(targets.length);
    };

    const requestDraw = () => {
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(draw);
    };
    scheduleDraw.current = requestDraw;

    map.on('move', requestDraw);
    map.on('zoom', requestDraw);
    map.on('resize', requestDraw);
    map.on('moveend', () => {
      emitViewport();
      requestDraw();
    });
    map.on('zoomend', () => {
      emitViewport();
      requestDraw();
    });

    // Keep map center and canvas flight positions locked when right/bottom toolbars collapse or expand
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && containerRef.current) {
      resizeObserver = new ResizeObserver(() => {
        if (!mapRef.current) return;
        mapRef.current.invalidateSize({ pan: false, animate: false });
        requestDraw();
      });
      resizeObserver.observe(containerRef.current);
    }

    const findNearest = (cx: number, cy: number, maxDist: number): HitTarget | null => {
      const targets = hitTargetsRef.current;
      let best: HitTarget | null = null;
      let bestDistSq = maxDist * maxDist;
      for (let i = targets.length - 1; i >= 0; i -= 1) {
        const t = targets[i];
        const dx = t.x - cx;
        const dy = t.y - cy;
        const dSq = dx * dx + dy * dy;
        if (dSq <= bestDistSq) {
          bestDistSq = dSq;
          best = t;
        }
      }
      return best;
    };

    let moveRaf: number | null = null;
    let lastMouseEvent: L.LeafletMouseEvent | null = null;
    const onMapMouseMove = (ev: L.LeafletMouseEvent) => {
      lastMouseEvent = ev;
      if (moveRaf !== null) return;
      moveRaf = requestAnimationFrame(() => {
        moveRaf = null;
        if (!lastMouseEvent) return;
        const hit = findNearest(lastMouseEvent.containerPoint.x, lastMouseEvent.containerPoint.y, 14);
        if (hit) {
          map.getContainer().style.cursor = 'pointer';
          setHover({
            x: lastMouseEvent.containerPoint.x,
            y: lastMouseEvent.containerPoint.y,
            target: hit,
          });
        } else {
          map.getContainer().style.cursor = '';
          setHover((prev) => (prev === null ? prev : null));
        }
      });
    };

    const onMapClick = (ev: L.LeafletMouseEvent) => {
      const hit = findNearest(ev.containerPoint.x, ev.containerPoint.y, 16);
      if (!hit) return;
      if (hit.isCluster) {
        map.setView([hit.lat, hit.lon], Math.min(10, map.getZoom() + 2), { animate: true });
      } else if (hit.aircraft) {
        onSelectRef.current(hit.aircraft.hex);
      }
    };

    map.on('mousemove', onMapMouseMove);
    map.on('click', onMapClick);

    emitViewport();
    requestDraw();

    return () => {
      resizeObserver?.disconnect();
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      map.remove();
      mapRef.current = null;
      rangeCircleRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!mapRef.current || !rangeCircleRef.current) return;
    rangeCircleRef.current.setLatLng([centerLat, centerLon]);
    rangeCircleRef.current.setRadius(radiusMiles * 1609.344);
  }, [centerLat, centerLon, radiusMiles]);

  useEffect(() => {
    if (!mapRef.current || recenterVersion === 0) return;
    mapRef.current.setView([centerLat, centerLon], Math.max(6, mapRef.current.getZoom()), {
      animate: true,
    });
  }, [recenterVersion, centerLat, centerLon]);

  useEffect(() => {
    if (!mapRef.current || !fitBBox || fitBBoxVersion === 0) return;
    mapRef.current.fitBounds(
      [
        [fitBBox.minLat, fitBBox.minLon],
        [fitBBox.maxLat, fitBBox.maxLon],
      ],
      { padding: [24, 24], maxZoom: 8, animate: true }
    );
  }, [fitBBox, fitBBoxVersion]);

  useEffect(() => {
    if (!mapRef.current || !focusTarget || focusTarget.version === 0) return;
    mapRef.current.setView([focusTarget.lat, focusTarget.lon], Math.max(9, mapRef.current.getZoom()), {
      animate: true,
    });
  }, [focusTarget]);

  useEffect(() => {
    scheduleDraw.current();
  }, [aircraft, selectedHex, dimLowConfidence]);

  return (
    <div className="sg-map-wrapper">
      <div
        ref={containerRef}
        className="sg-map-canvas"
        aria-label="Live global aircraft situational awareness map"
      />
      <canvas ref={canvasRef} className="sg-aircraft-canvas-overlay" />

      {hover && (
        <div
          className="sg-canvas-tooltip"
          style={{
            left: Math.min(hover.x + 14, (containerRef.current?.clientWidth ?? 600) - 210),
            top: Math.max(10, hover.y - 54),
          }}
        >
          {hover.target.isCluster ? (
            <div>
              <strong>{hover.target.count} active flights</strong>
              <div>Click to zoom in</div>
            </div>
          ) : hover.target.aircraft ? (
            <div>
              <strong>{hover.target.aircraft.callsign}</strong>{' '}
              <span>({hover.target.aircraft.aircraftType || 'UNK'})</span>
              <div>
                Risk: {hover.target.aircraft.riskScore}/100 · Conf:{' '}
                {hover.target.aircraft.confidence.score}%
              </div>
              <div>
                Alt: {hover.target.aircraft.isOnGround ? 'GND' : hover.target.aircraft.altitudeFt ?? '—'} ft · VS:{' '}
                {hover.target.aircraft.verticalRateFpm ?? '—'} fpm
              </div>
            </div>
          ) : null}
        </div>
      )}

      <div className="sg-map-legend" aria-label="Risk color legend">
        <span><i style={{ background: '#E10600' }} /> High / Emergency (60+)</span>
        <span><i style={{ background: '#FF5A36' }} /> Elevated (35–59)</span>
        <span><i style={{ background: '#F5A623' }} /> Moderate (15–34)</span>
        <span><i style={{ background: '#FFFFFF' }} /> Low (&lt;15)</span>
      </div>

      {inViewCount === 0 && (
        <div className="sg-map-empty-banner">
          <span>
            {aircraft.length > 0
              ? `0 flights in this view (${aircraft.length} tracked elsewhere).`
              : statusNote || 'No flights reported in this area (rate-limited or no local ADS-B feeders).'}
          </span>
          <button
            type="button"
            className="sg-btn sg-btn--sm sg-btn--ghost"
            onClick={() => mapRef.current?.setView([25, 10], 2, { animate: true })}
          >
            Zoom to Globe
          </button>
        </div>
      )}
    </div>
  );
};
