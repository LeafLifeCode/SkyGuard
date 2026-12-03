import React, { useState } from 'react';
import { ChevronDown, ChevronUp, CircleDot, Crosshair, Eye, ShieldAlert, Square } from 'lucide-react';
import type { ScoredAircraft } from '../types/aircraft';

interface Top10PanelProps {
  top10: ScoredAircraft[];
  selectedHex: string | null;
  recordingHex: string | null;
  isolatedHex?: string | null;
  onSelectAircraft: (hex: string, openDetail?: boolean) => void;
  onToggleRecord: (ac: ScoredAircraft) => void;
  onZoomAndIsolate?: (ac: ScoredAircraft) => void;
}

export const Top10Panel: React.FC<Top10PanelProps> = ({
  top10,
  selectedHex,
  recordingHex,
  isolatedHex,
  onSelectAircraft,
  onToggleRecord,
  onZoomAndIsolate,
}) => {
  const [expandedHex, setExpandedHex] = useState<string | null>(null);

  if (top10.length === 0) {
    return (
      <div className="sg-empty-state">
        <ShieldAlert size={28} strokeWidth={1.5} />
        <p>No aircraft currently in range or awaiting telemetry from OpenSky Network.</p>
      </div>
    );
  }

  return (
    <div className="sg-panel-scroll">
      <div className="sg-panel-header">
        <div>
          <h2>Top 10 Flights at Risk</h2>
          <p className="sg-muted">
            Live experimental ranking based on active profile weights and telemetry anomalies.
          </p>
        </div>
      </div>

      <div className="sg-top10-list">
        {top10.map((ac, index) => {
          const isExpanded = expandedHex === ac.hex;
          const isSelected = selectedHex === ac.hex;
          const isRec = recordingHex === ac.hex;

          return (
            <div
              key={ac.hex}
              className={`sg-risk-card ${isSelected ? 'sg-risk-card--selected' : ''}`}
            >
              <div className="sg-risk-card-main">
                <div className="sg-risk-rank">#{index + 1}</div>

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
                    <span>Alt: {ac.isOnGround ? 'GND' : ac.altitudeFt !== null ? `${ac.altitudeFt.toLocaleString()} ft` : '—'}</span>
                    <span>VS: {ac.verticalRateFpm !== null ? `${ac.verticalRateFpm > 0 ? '+' : ''}${ac.verticalRateFpm} fpm` : '—'}</span>
                    <span>GS: {ac.gsKnots !== null ? `${Math.round(ac.gsKnots)} kt` : '—'}</span>
                    <span>SQK: {ac.squawk || '—'}</span>
                    <span>Conf: {ac.confidence.score}% ({ac.confidence.label})</span>
                  </div>

                  <div className="sg-reasons-row">
                    {ac.topReasons.length > 0 ? (
                      ac.topReasons.map((reason) => (
                        <span key={reason} className="sg-reason-pill">
                          {reason}
                        </span>
                      ))
                    ) : (
                      <span className="sg-muted-inline">Nominal flight parameters</span>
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
                      title="Open Flight Detail"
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
                  </div>
                </div>
              </div>

              {isExpanded && (
                <div className="sg-breakdown-drawer">
                  <div className="sg-breakdown-col">
                    <h4>Risk Factors</h4>
                    {ac.factors.length === 0 ? (
                      <p className="sg-muted">No elevated risk factors triggered under current profile.</p>
                    ) : (
                      <ul>
                        {ac.factors.map((f) => (
                          <li key={f.id}>
                            <strong>{f.label}</strong> (+{f.points}): {f.detail}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div className="sg-breakdown-col">
                    <h4>Confidence &amp; Data Quality ({ac.confidence.score}%)</h4>
                    <ul>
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
    </div>
  );
};
