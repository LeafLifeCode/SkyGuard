import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleDot,
  Crosshair,
  Eye,
  Filter,
  ShieldAlert,
  Square,
  Trash2,
} from 'lucide-react';
import type { MapBBox, ProfileId, RiskProfilesConfig, ScoredAircraft } from '../types/aircraft';

export interface SquawkTimestampInfo {
  firstSeenAt: number;
  lastSeenAt: number;
}

export interface ActiveFlightFilters {
  searchQuery: string;
  minRisk: number;
  squawkFilter: string;
  profileFilter: ProfileId | 'all';
  confidenceFilter: 'all' | 'High' | 'Medium' | 'Low';
  viewportOnly: boolean;
}

interface ActiveFlightsPanelProps {
  aircraft: ScoredAircraft[];
  config: RiskProfilesConfig;
  viewportBBox: MapBBox | null;
  selectedHex: string | null;
  recordingHex: string | null;
  isolatedHex?: string | null;
  hideLowConfidence: boolean;
  onToggleHideLowConfidence: (val: boolean) => void;
  onSelectAircraft: (hex: string, openDetail?: boolean) => void;
  onToggleRecord: (ac: ScoredAircraft) => void;
  onZoomAndIsolate?: (ac: ScoredAircraft) => void;
  filters?: ActiveFlightFilters;
  onChangeFilters?: (next: ActiveFlightFilters) => void;
  squawkTimestamps?: Record<string, SquawkTimestampInfo>;
  onEraseSquawk?: (hex: string, squawk: string) => void;
  onEraseAllSquawks?: () => void;
  title?: string;
  subtitle?: string;
}

const PAGE_SIZE = 30;

function inViewport(ac: ScoredAircraft, bbox: MapBBox | null): boolean {
  if (!bbox || ac.lat === null || ac.lon === null) return true;
  if (ac.lat < bbox.minLat || ac.lat > bbox.maxLat) return false;
  if (bbox.minLon <= bbox.maxLon) {
    return ac.lon >= bbox.minLon && ac.lon <= bbox.maxLon;
  }
  return ac.lon >= bbox.minLon || ac.lon <= bbox.maxLon;
}

export const ActiveFlightsPanel: React.FC<ActiveFlightsPanelProps> = ({
  aircraft,
  config,
  viewportBBox,
  selectedHex,
  recordingHex,
  isolatedHex,
  hideLowConfidence,
  onToggleHideLowConfidence,
  onSelectAircraft,
  onToggleRecord,
  onZoomAndIsolate,
  filters,
  onChangeFilters,
  squawkTimestamps,
  onEraseSquawk,
  onEraseAllSquawks,
  title = 'Active Flights & Anomaly Feed',
  subtitle = 'Filterable feed scored by aircraft profile with multi-sample persistence.',
}) => {
  const [localFilters, setLocalFilters] = useState<ActiveFlightFilters>({
    searchQuery: '',
    minRisk: 0,
    squawkFilter: 'all',
    profileFilter: 'all',
    confidenceFilter: 'all',
    viewportOnly: false,
  });
  const activeFilters = filters ?? localFilters;
  const updateFilters = (patch: Partial<ActiveFlightFilters>) => {
    const next = { ...activeFilters, ...patch };
    if (onChangeFilters) {
      onChangeFilters(next);
    } else {
      setLocalFilters(next);
    }
  };

  const { searchQuery, minRisk, squawkFilter, profileFilter, confidenceFilter, viewportOnly } =
    activeFilters;
  const setSearchQuery = (v: string) => updateFilters({ searchQuery: v });
  const setMinRisk = (v: number) => updateFilters({ minRisk: v });
  const setSquawkFilter = (v: string) => updateFilters({ squawkFilter: v });
  const setProfileFilter = (v: ProfileId | 'all') => updateFilters({ profileFilter: v });
  const setConfidenceFilter = (v: 'all' | 'High' | 'Medium' | 'Low') =>
    updateFilters({ confidenceFilter: v });
  const setViewportOnly = (v: boolean) => updateFilters({ viewportOnly: v });

  const [page, setPage] = useState<number>(1);
  const [expandedHex, setExpandedHex] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    return aircraft
      .filter((ac) => {
        if (viewportOnly && !inViewport(ac, viewportBBox)) return false;
        if (ac.riskScore < minRisk) return false;
        if (hideLowConfidence && (ac.confidence.isLowQualitySource || ac.confidence.isStale || ac.confidence.label === 'Low')) {
          return false;
        }
        if (confidenceFilter !== 'all' && ac.confidence.label !== confidenceFilter) return false;
        if (profileFilter !== 'all' && ac.suggestedProfile !== profileFilter) return false;
        if (squawkFilter === 'emergency') {
          if (ac.squawk !== '7700' && ac.squawk !== '7600' && ac.squawk !== '7500') return false;
        } else if (squawkFilter !== 'all' && ac.squawk !== squawkFilter) {
          return false;
        }
        if (q) {
          const hay = `${ac.callsign} ${ac.hex.toUpperCase()} ${ac.aircraftType.toUpperCase()} ${ac.registration.toUpperCase()}`;
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (b.riskScore !== a.riskScore) return b.riskScore - a.riskScore;
        if (b.confidence.score !== a.confidence.score) return b.confidence.score - a.confidence.score;
        return a.hex.localeCompare(b.hex);
      });
  }, [
    aircraft,
    viewportOnly,
    viewportBBox,
    minRisk,
    hideLowConfidence,
    confidenceFilter,
    profileFilter,
    squawkFilter,
    searchQuery,
  ]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return (
    <div className="sg-panel-scroll">
      <div className="sg-panel-header">
        <div>
          <h2>{title}</h2>
          <p className="sg-muted">{subtitle}</p>
        </div>
        <div className="sg-row-actions">
          {onEraseAllSquawks && aircraft.length > 0 && (
            <button
              type="button"
              className="sg-btn sg-btn--sm sg-btn--red"
              onClick={onEraseAllSquawks}
              title="Erase all active squawk alerts from this list"
            >
              <Trash2 size={13} />
              <span>Erase All</span>
            </button>
          )}
          <div className="sg-status-pill">
            <Filter size={13} />
            <span>
              {filtered.length.toLocaleString()} of {aircraft.length.toLocaleString()} flights
            </span>
          </div>
        </div>
      </div>

      <div className="sg-filter-bar">
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setPage(1);
          }}
          placeholder="Search callsign, hex, type, reg..."
          aria-label="Filter active flights by text"
        />

        <label className="sg-filter-field">
          <span>Min Risk</span>
          <select
            value={minRisk}
            onChange={(e) => {
              setMinRisk(Number(e.target.value));
              setPage(1);
            }}
          >
            <option value={0}>All (0+)</option>
            <option value={15}>Moderate (15+)</option>
            <option value={35}>Elevated (35+)</option>
            <option value={60}>High (60+)</option>
          </select>
        </label>

        <label className="sg-filter-field">
          <span>Squawk</span>
          <select
            value={squawkFilter}
            onChange={(e) => {
              setSquawkFilter(e.target.value);
              setPage(1);
            }}
          >
            <option value="all">All Squawks</option>
            <option value="emergency">Any Emergency</option>
            <option value="7700">7700 (Emergency)</option>
            <option value="7600">7600 (Comms)</option>
            <option value="7500">7500 (Hijack)</option>
          </select>
        </label>

        <label className="sg-filter-field">
          <span>Class / Profile</span>
          <select
            value={profileFilter}
            onChange={(e) => {
              setProfileFilter(e.target.value as ProfileId | 'all');
              setPage(1);
            }}
          >
            <option value="all">All Classes</option>
            {Object.values(config.profiles).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>

        <label className="sg-filter-field">
          <span>Confidence</span>
          <select
            value={confidenceFilter}
            onChange={(e) => {
              setConfidenceFilter(e.target.value as 'all' | 'High' | 'Medium' | 'Low');
              setPage(1);
            }}
          >
            <option value="all">All</option>
            <option value="High">High (75%+)</option>
            <option value="Medium">Medium (45–74%)</option>
            <option value="Low">Low (&lt;45%)</option>
          </select>
        </label>

        <label className="sg-checkbox-inline">
          <input
            type="checkbox"
            checked={viewportOnly}
            onChange={(e) => {
              setViewportOnly(e.target.checked);
              setPage(1);
            }}
          />
          <span>Map Viewport Only</span>
        </label>

        <label className="sg-checkbox-inline">
          <input
            type="checkbox"
            checked={hideLowConfidence}
            onChange={(e) => {
              onToggleHideLowConfidence(e.target.checked);
              setPage(1);
            }}
          />
          <span>Hide Low-Confidence (MLAT/Stale)</span>
        </label>
      </div>

      {pageItems.length === 0 ? (
        <div className="sg-empty-state">
          <ShieldAlert size={28} strokeWidth={1.5} />
          <p>No active flights match the selected filters.</p>
        </div>
      ) : (
        <>
          <div className="sg-top10-list">
            {pageItems.map((ac, idx) => {
              const rank = (safePage - 1) * PAGE_SIZE + idx + 1;
              const isExpanded = expandedHex === ac.hex;
              const isSelected = selectedHex === ac.hex;
              const isRec = recordingHex === ac.hex;

              return (
                <div
                  key={ac.hex}
                  className={`sg-risk-card ${isSelected ? 'sg-risk-card--selected' : ''}`}
                >
                  <div className="sg-risk-card-main">
                    <div className="sg-risk-rank">#{rank}</div>

                    <div className="sg-risk-identity">
                      <div className="sg-risk-title-row">
                        <button
                          type="button"
                          className="sg-link-btn"
                          onClick={() => onSelectAircraft(ac.hex, true)}
                        >
                          {ac.callsign}
                        </button>
                        <span className="sg-mono sg-tag">{ac.aircraftType || 'UNK'}</span>
                        <span className="sg-tag">{config.profiles[ac.suggestedProfile]?.label}</span>
                        {ac.isPrivate && (
                          <span
                            className="sg-badge sg-badge--private"
                            title="Private flight monitoring: for research only; respect privacy."
                          >
                            PRIVATE
                          </span>
                        )}
                        {(ac.squawk === '7700' || ac.squawk === '7600' || ac.squawk === '7500') && (
                          <span className="sg-badge sg-badge--emergency">SQK {ac.squawk}</span>
                        )}
                        {squawkTimestamps?.[`${ac.hex}:${ac.squawk}`] && (
                          <span
                            className="sg-tag sg-mono"
                            title={`First detected: ${new Date(squawkTimestamps[`${ac.hex}:${ac.squawk}`].firstSeenAt).toISOString()}`}
                          >
                            Detected{' '}
                            {new Date(
                              squawkTimestamps[`${ac.hex}:${ac.squawk}`].firstSeenAt
                            ).toLocaleTimeString([], {
                              hour12: false,
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })}
                          </span>
                        )}
                        {ac.confidence.isLowQualitySource && (
                          <span className="sg-badge sg-badge--warn">
                            {ac.positionSource.toUpperCase()}
                          </span>
                        )}
                        {ac.confidence.isStale && (
                          <span className="sg-badge sg-badge--warn">STALE</span>
                        )}
                      </div>

                      <div className="sg-risk-metrics">
                        <span>
                          Alt:{' '}
                          {ac.isOnGround
                            ? 'GND'
                            : ac.altitudeFt !== null
                              ? `${ac.altitudeFt.toLocaleString()} ft`
                              : '—'}
                        </span>
                        <span>
                          VS:{' '}
                          {ac.verticalRateFpm !== null
                            ? `${ac.verticalRateFpm > 0 ? '+' : ''}${ac.verticalRateFpm} fpm`
                            : '—'}
                        </span>
                        <span>GS: {ac.gsKnots !== null ? `${Math.round(ac.gsKnots)} kt` : '—'}</span>
                        <span>SQK: {ac.squawk || '—'}</span>
                        <span>
                          Conf: {ac.confidence.score}% ({ac.confidence.label})
                        </span>
                      </div>

                      <div className="sg-reasons-row">
                        {ac.topReasons.length > 0 ? (
                          ac.topReasons.map((reason) => (
                            <span key={reason} className="sg-reason-pill">
                              {reason}
                            </span>
                          ))
                        ) : (
                          <span className="sg-muted-inline">
                            {ac.isStabilizedApproach ? 'Stabilized approach' : 'Nominal flight parameters'}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="sg-risk-score-col">
                      <div className="sg-score-value">{ac.riskScore}</div>
                      <div className="sg-score-bar" aria-label={`Risk score ${ac.riskScore} out of 100`}>
                        <div className="sg-score-bar-fill" style={{ width: `${ac.riskScore}%` }} />
                      </div>
                      <div className="sg-row-actions">
                        {onZoomAndIsolate && (
                          <button
                            type="button"
                            className={`sg-btn sg-btn--sm ${isolatedHex === ac.hex ? 'sg-btn--primary' : 'sg-btn--ghost'}`}
                            onClick={() => onZoomAndIsolate(ac)}
                            title={isolatedHex === ac.hex ? 'Exit isolation' : 'Zoom in and isolate this flight on map'}
                          >
                            <Crosshair size={13} />
                            <span>{isolatedHex === ac.hex ? 'Isolated' : 'Isolate'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className={`sg-btn sg-btn--sm ${isRec ? 'sg-btn--red' : 'sg-btn--ghost'}`}
                          onClick={() => onToggleRecord(ac)}
                          title={isRec ? 'Stop recording' : 'Record'}
                        >
                          {isRec ? <Square size={13} /> : <CircleDot size={13} />}
                          <span>{isRec ? 'Stop' : 'Record'}</span>
                        </button>
                        <button
                          type="button"
                          className="sg-btn sg-btn--sm sg-btn--ghost"
                          onClick={() => onSelectAircraft(ac.hex, true)}
                          title="Inspect Flight Detail"
                        >
                          <Eye size={13} />
                          <span>Detail</span>
                        </button>
                        <button
                          type="button"
                          className="sg-btn sg-btn--sm sg-btn--ghost"
                          onClick={() => setExpandedHex(isExpanded ? null : ac.hex)}
                          aria-expanded={isExpanded}
                          title="Toggle risk breakdown"
                        >
                          {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                        </button>
                        {onEraseSquawk && (ac.squawk === '7700' || ac.squawk === '7600' || ac.squawk === '7500') && (
                          <button
                            type="button"
                            className="sg-btn sg-btn--sm sg-btn--ghost"
                            onClick={() => onEraseSquawk(ac.hex, ac.squawk)}
                            title="Erase this squawk alert"
                            aria-label={`Erase squawk ${ac.squawk} for ${ac.callsign}`}
                          >
                            <Trash2 size={13} />
                            <span>Erase</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="sg-breakdown-drawer">
                      <div className="sg-breakdown-col">
                        <h4>Risk Factors</h4>
                        {ac.factors.length === 0 ? (
                          <p className="sg-muted">No elevated risk factors triggered.</p>
                        ) : (
                          <ul className="sg-factor-list">
                            {ac.factors.map((f) => (
                              <li key={f.id}>
                                <div>
                                  <strong>{f.label}</strong>
                                  <p className="sg-muted">{f.detail}</p>
                                </div>
                                <span className="sg-accent-text sg-mono">+{f.points}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <div className="sg-breakdown-col">
                        <h4>Data Confidence</h4>
                        <ul className="sg-bullet-list">
                          {ac.confidence.reasons.map((r) => (
                            <li key={r}>{r}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="sg-pagination">
            <button
              type="button"
              className="sg-btn sg-btn--sm sg-btn--ghost"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft size={14} />
              <span>Previous</span>
            </button>
            <span className="sg-muted">
              Page {safePage} of {totalPages}
            </span>
            <button
              type="button"
              className="sg-btn sg-btn--sm sg-btn--ghost"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              <span>Next</span>
              <ChevronRight size={14} />
            </button>
          </div>
        </>
      )}
    </div>
  );
};
