import React from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import type { DiagnosticsResponse } from '../utils/api';

interface DiagnosticsPanelProps {
  diagnostics: DiagnosticsResponse | null;
  onRefresh: () => void;
  isRefreshing: boolean;
}

function formatTs(ts: number | null): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const DiagnosticsPanel: React.FC<DiagnosticsPanelProps> = ({
  diagnostics,
  onRefresh,
  isRefreshing,
}) => {
  if (!diagnostics) {
    return (
      <div className="sg-panel-scroll">
        <div className="sg-panel-header">
          <div>
            <h2>Poller Diagnostics</h2>
            <p className="sg-muted">Loading server-side poller metrics...</p>
          </div>
          <button
            type="button"
            className="sg-btn sg-btn--ghost sg-btn--sm"
            onClick={onRefresh}
            disabled={isRefreshing}
          >
            <RefreshCw size={14} className={isRefreshing ? 'sg-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>
    );
  }

  const { global: g, country: c, scheduler: s, openSkyAuth } = diagnostics;
  const openSkyProvider = g.providers.find((p) => p.id === 'opensky');
  const authConfigured = openSkyAuth?.configured ?? openSkyProvider?.oauthConfigured ?? false;
  const authLast4 = openSkyAuth?.clientIdLast4 ?? openSkyProvider?.oauthClientIdLast4 ?? null;

  return (
    <div className="sg-panel-scroll">
      <div className="sg-panel-header">
        <div>
          <h2>Quota-Aware Scheduler &amp; Poller Diagnostics</h2>
          <p className="sg-muted">
            Last OpenSky global snapshot: {formatTs(g.lastOpenSkyAt)}
            {s?.degradedBadge ? ` · ${s.degradedBadge}` : ''}
          </p>
        </div>
        <button
          type="button"
          className="sg-btn sg-btn--ghost sg-btn--sm"
          onClick={onRefresh}
          disabled={isRefreshing}
        >
          <RefreshCw size={14} className={isRefreshing ? 'sg-spin' : ''} />
          <span>Refresh</span>
        </button>
      </div>

      <div className="sg-detail-grid" style={{ marginBottom: 16 }}>
        <div className="sg-card">
          <h3>Scheduler Mode &amp; Interval</h3>
          <p style={{ fontSize: 24, fontWeight: 700, margin: '4px 0', textTransform: 'uppercase' }}>
            {s ? s.mode : 'global'} {s?.paused ? '(PAUSED)' : ''}
          </p>
          <span className="sg-muted">
            Current interval: {s ? `${Math.round(s.currentIntervalMs / 1000)}s` : '—'} · Visible clients: {s?.visibleClients ?? 0}
          </span>
        </div>

        <div className="sg-card">
          <h3>OpenSky Credits &amp; Auth</h3>
          <p style={{ fontSize: 24, fontWeight: 700, margin: '4px 0' }}>
            {s?.quota.creditsRemaining ?? openSkyProvider?.creditsRemaining ?? '—'}
            {s ? ` / ${s.quota.dailyBudget}` : ''}
          </p>
          <span className="sg-muted">
            Used: {s?.quota.creditsUsed ?? openSkyProvider?.creditsUsed ?? 0} · Reset:{' '}
            {s ? formatTs(s.quota.resetAt) : '—'}
          </span>
          <div className="sg-muted" style={{ marginTop: 6, fontSize: 12 }}>
            OAuth2 configured: <strong>{authConfigured ? 'yes' : 'no'}</strong>
            {authConfigured && authLast4 ? ` · Client ID: ****${authLast4}` : ' · Anonymous (400 credits/day)'}
          </div>
        </div>

        <div className="sg-card">
          <h3>Global Tracked Aircraft</h3>
          <p style={{ fontSize: 24, fontWeight: 700, margin: '4px 0' }}>
            {g.totalTracked.toLocaleString()}
          </p>
          <span className="sg-muted">
            {g.emergencyCount} active emergencies · {g.stale ? 'Stale snapshot' : 'Fresh'} · Country cache: {c.cachedCountries}
          </span>
        </div>
      </div>

      {s && (
        <div className="sg-card" style={{ marginBottom: 16 }}>
          <h3>
            <Activity size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            Provider Circuit Breakers
          </h3>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid #222' }}>
                  <th style={{ padding: '8px 6px' }}>Provider</th>
                  <th style={{ padding: '8px 6px' }}>Breaker State</th>
                  <th style={{ padding: '8px 6px' }}>Requests</th>
                  <th style={{ padding: '8px 6px' }}>Success</th>
                  <th style={{ padding: '8px 6px' }}>Errors</th>
                  <th style={{ padding: '8px 6px' }}>429 Count</th>
                  <th style={{ padding: '8px 6px' }}>Next Retry</th>
                  <th style={{ padding: '8px 6px' }}>Last Error</th>
                </tr>
              </thead>
              <tbody>
                {s.breakers.map((b) => (
                  <tr key={b.id} style={{ borderBottom: '1px solid #18181b' }}>
                    <td style={{ padding: '8px 6px', fontWeight: 600 }}>{b.name}</td>
                    <td
                      style={{
                        padding: '8px 6px',
                        color:
                          b.state === 'closed'
                            ? '#4ade80'
                            : b.state === 'open'
                              ? '#E10600'
                              : '#F5A623',
                        fontWeight: 600,
                        textTransform: 'uppercase',
                      }}
                    >
                      {b.state}
                    </td>
                    <td style={{ padding: '8px 6px' }}>{b.requestCount}</td>
                    <td style={{ padding: '8px 6px' }}>{b.successCount}</td>
                    <td style={{ padding: '8px 6px' }}>{b.errorCount}</td>
                    <td style={{ padding: '8px 6px' }}>{b.rateLimitCount}</td>
                    <td style={{ padding: '8px 6px' }}>
                      {b.nextRetryAt > Date.now() ? formatTs(b.nextRetryAt) : '—'}
                    </td>
                    <td style={{ padding: '8px 6px', maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {b.lastError ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="sg-card">
        <h3>
          <Activity size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
          Global Provider Status
        </h3>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid #222' }}>
                <th style={{ padding: '8px 6px' }}>Provider</th>
                <th style={{ padding: '8px 6px' }}>Status</th>
                <th style={{ padding: '8px 6px' }}>Requests</th>
                <th style={{ padding: '8px 6px' }}>Success</th>
                <th style={{ padding: '8px 6px' }}>Errors</th>
                <th style={{ padding: '8px 6px' }}>429s</th>
                <th style={{ padding: '8px 6px' }}>Backoff Until</th>
                <th style={{ padding: '8px 6px' }}>Last Error</th>
              </tr>
            </thead>
            <tbody>
              {g.providers.map((p) => (
                <tr key={p.id} style={{ borderBottom: '1px solid #18181b' }}>
                  <td style={{ padding: '8px 6px', fontWeight: 600 }}>{p.name}</td>
                  <td
                    style={{
                      padding: '8px 6px',
                      color:
                        p.status === 'ok'
                          ? '#4ade80'
                          : p.status === 'backoff'
                            ? '#E10600'
                            : '#F5A623',
                      fontWeight: 600,
                      textTransform: 'uppercase',
                    }}
                  >
                    {p.status}
                  </td>
                  <td style={{ padding: '8px 6px' }}>{p.requestCount}</td>
                  <td style={{ padding: '8px 6px' }}>{p.successCount}</td>
                  <td style={{ padding: '8px 6px' }}>{p.errorCount}</td>
                  <td style={{ padding: '8px 6px' }}>{p.rateLimitCount}</td>
                  <td style={{ padding: '8px 6px' }}>
                    {p.backoffUntil > Date.now() ? formatTs(p.backoffUntil) : '—'}
                  </td>
                  <td style={{ padding: '8px 6px', maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {p.lastError ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
