import React, { useState } from 'react';
import { CircleDot, Crosshair, Flag, Search, Square } from 'lucide-react';
import type { ProfileSelection, RiskProfilesConfig, ScoredAircraft } from '../types/aircraft';

interface FlightDetailPanelProps {
  aircraft: ScoredAircraft | null;
  activeProfile: ProfileSelection;
  config: RiskProfilesConfig;
  isRecording: boolean;
  isIsolated?: boolean;
  onToggleRecord: (ac: ScoredAircraft) => void;
  onZoomAndIsolate?: (ac: ScoredAircraft) => void;
  onLogEvent: (note: string) => void;
  onSearchHexOrCallsign: (query: string) => Promise<void>;
}

export const FlightDetailPanel: React.FC<FlightDetailPanelProps> = ({
  aircraft,
  activeProfile,
  config,
  isRecording,
  isIsolated = false,
  onToggleRecord,
  onZoomAndIsolate,
  onLogEvent,
  onSearchHexOrCallsign,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [eventNote, setEventNote] = useState('');
  const [searching, setSearching] = useState(false);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      await onSearchHexOrCallsign(searchQuery.trim());
    } finally {
      setSearching(false);
    }
  };

  const handleAddEvent = (note: string) => {
    if (!note.trim()) return;
    onLogEvent(note.trim());
    setEventNote('');
  };

  return (
    <div className="sg-panel-scroll">
      <div className="sg-panel-header">
        <div>
          <h2>Flight Detail</h2>
          <p className="sg-muted">Inspect telemetry, risk factor breakdown, and log CSV samples or events.</p>
        </div>
        <form className="sg-inline-search" onSubmit={handleSearch}>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Lookup hex or callsign (e.g. 4ca87c)"
            aria-label="Lookup aircraft by hex or callsign"
          />
          <button type="submit" className="sg-btn sg-btn--ghost" disabled={searching}>
            <Search size={15} />
            <span>{searching ? 'Searching...' : 'Lookup'}</span>
          </button>
        </form>
      </div>

      {!aircraft ? (
        <div className="sg-empty-state">
          <p>Select an aircraft from the Live Map, Active Flights, or Emergency Squawks tab, or search by hex/callsign above.</p>
        </div>
      ) : (
        <div className="sg-detail-grid">
          <div className="sg-card">
            <div className="sg-detail-top">
              <div>
                <h3>
                  {aircraft.callsign}{' '}
                  <span className="sg-mono sg-muted">({aircraft.hex.toUpperCase()})</span>
                </h3>
                <div className="sg-detail-badges">
                  <span className="sg-tag">{aircraft.aircraftType || 'Unknown Type'}</span>
                  {aircraft.registration && <span className="sg-tag">Reg: {aircraft.registration}</span>}
                  {aircraft.isPrivate && (
                    <span className="sg-badge sg-badge--private">
                      PRIVATE — Research Only; Respect Privacy
                    </span>
                  )}
                  <span className="sg-tag">
                    Suggested: {config.profiles[aircraft.suggestedProfile]?.label}
                  </span>
                </div>
              </div>

              <div className="sg-row-actions">
                {onZoomAndIsolate && (
                  <button
                    type="button"
                    className={`sg-btn ${isIsolated ? 'sg-btn--primary' : 'sg-btn--ghost'}`}
                    onClick={() => onZoomAndIsolate(aircraft)}
                    title={isIsolated ? 'Exit isolation and show all flights' : 'Zoom in and isolate this flight on map'}
                  >
                    <Crosshair size={15} />
                    <span>{isIsolated ? 'Exit Isolate' : 'Zoom & Isolate'}</span>
                  </button>
                )}

                <button
                  type="button"
                  className={`sg-btn ${isRecording ? 'sg-btn--red' : 'sg-btn--primary'}`}
                  onClick={() => onToggleRecord(aircraft)}
                >
                  {isRecording ? <Square size={15} /> : <CircleDot size={15} />}
                  <span>{isRecording ? 'Stop Recording' : 'Record'}</span>
                </button>
              </div>
            </div>

            {aircraft.isPrivate && (
              <p className="sg-privacy-note">
                Private flight monitoring: for research only; respect privacy. Owner details are never fetched or displayed.
              </p>
            )}

            <div className="sg-telemetry-grid">
              <div><span>Baro Alt</span><strong>{aircraft.isOnGround ? 'Ground' : aircraft.altitudeFt !== null ? `${aircraft.altitudeFt.toLocaleString()} ft` : '—'}</strong></div>
              <div><span>Geom Alt</span><strong>{aircraft.altGeomFt !== null ? `${aircraft.altGeomFt.toLocaleString()} ft` : '—'}</strong></div>
              <div><span>Ground Speed</span><strong>{aircraft.gsKnots !== null ? `${Math.round(aircraft.gsKnots)} kt` : '—'}</strong></div>
              <div><span>Vertical Rate</span><strong>{aircraft.verticalRateFpm !== null ? `${aircraft.verticalRateFpm > 0 ? '+' : ''}${aircraft.verticalRateFpm} fpm` : '—'}</strong></div>
              <div><span>Track</span><strong>{aircraft.trackDeg !== null ? `${Math.round(aircraft.trackDeg)}°` : '—'}</strong></div>
              <div><span>Squawk</span><strong>{aircraft.squawk || '—'}</strong></div>
              <div><span>Source</span><strong>{aircraft.positionSource.toUpperCase()}</strong></div>
              <div><span>NIC / NACp / SIL</span><strong>{aircraft.nic ?? '?'} / {aircraft.nacP ?? '?'} / {aircraft.sil ?? '?'}</strong></div>
              <div><span>Seen / Pos Age</span><strong>{aircraft.seenSec?.toFixed(1) ?? '—'}s / {aircraft.seenPosSec?.toFixed(1) ?? '—'}s</strong></div>
              <div><span>Coordinates</span><strong className="sg-mono">{aircraft.lat !== null && aircraft.lon !== null ? `${aircraft.lat.toFixed(4)}, ${aircraft.lon.toFixed(4)}` : '—'}</strong></div>
            </div>
          </div>

          <div className="sg-card">
            <h3>
              Risk Assessment — <span className="sg-accent-text">{aircraft.riskScore}/100</span>{' '}
              <span className="sg-muted">
                (Profile:{' '}
                {activeProfile === 'auto'
                  ? `Auto (${config.profiles[aircraft.activeProfile]?.label})`
                  : config.profiles[activeProfile]?.label}
                )
              </span>
            </h3>
            <div className="sg-score-bar sg-score-bar--lg">
              <div className="sg-score-bar-fill" style={{ width: `${aircraft.riskScore}%` }} />
            </div>

            <div className="sg-breakdown-section">
              <h4>Contributing Factors</h4>
              {aircraft.factors.length === 0 ? (
                <p className="sg-muted">No anomalous factors detected under the selected profile.</p>
              ) : (
                <ul className="sg-factor-list">
                  {aircraft.factors.map((f) => (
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

            <div className="sg-breakdown-section">
              <h4>Data Confidence: {aircraft.confidence.score}% ({aircraft.confidence.label})</h4>
              <ul className="sg-bullet-list">
                {aircraft.confidence.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </div>
          </div>

          <div className="sg-card">
            <h3>Event Marker Logging</h3>
            <p className="sg-muted">
              {isRecording
                ? 'Recording is active. Add a timestamped event marker to the CSV log:'
                : 'Start recording this flight to enable timestamped event markers.'}
            </p>
            <div className="sg-event-controls">
              <input
                type="text"
                value={eventNote}
                onChange={(e) => setEventNote(e.target.value)}
                placeholder="Custom event note (e.g. abrupt turn)"
                disabled={!isRecording}
              />
              <button
                type="button"
                className="sg-btn sg-btn--primary"
                disabled={!isRecording || !eventNote.trim()}
                onClick={() => handleAddEvent(eventNote)}
              >
                <Flag size={14} />
                <span>Log Event</span>
              </button>
            </div>
            <div className="sg-preset-events">
              {['Squawk change', 'Rapid descent detected', 'Erratic track / holding'].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="sg-btn sg-btn--sm sg-btn--ghost"
                  disabled={!isRecording}
                  onClick={() => handleAddEvent(preset)}
                >
                  + {preset}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
