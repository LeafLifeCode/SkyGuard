import React from 'react';
import { BookOpen, FileCode2, KeyRound, ShieldCheck } from 'lucide-react';

export const CredentialsGuidePanel: React.FC = () => {
  return (
    <div className="sg-panel-scroll">
      <div className="sg-panel-header">
        <div>
          <h2>
            <BookOpen size={18} style={{ verticalAlign: 'middle', marginRight: 8 }} />
            OpenSky Credentials Setup Guide
          </h2>
          <p className="sg-muted">
            Step-by-step instructions to switch from Anonymous mode (400 credits/day) to OAuth2 (4,000 credits/day).
          </p>
        </div>
      </div>

      <div className="sg-card" style={{ marginBottom: 16 }}>
        <h3>
          <FileCode2 size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
          File Paths &amp; Where to Edit
        </h3>
        <ul style={{ margin: '8px 0 0', paddingLeft: 20, lineHeight: 1.7 }}>
          <li>
            <strong>Template file (do not delete):</strong> <code>.env.example</code> (in the repository root)
          </li>
          <li>
            <strong>Local credentials file (create/edit here):</strong> <code>.env</code> (in the repository root, e.g.{' '}
            <code>c:\Shell\AeroSafe_Analytics\.env</code>)
          </li>
          <li>
            <strong>Variables to set (lines 21–22 of <code>.env</code>):</strong>{' '}
            <code>OPENSKY_CLIENT_ID</code> and <code>OPENSKY_CLIENT_SECRET</code>
          </li>
          <li>
            <strong>Alternative JSON fallback:</strong> set <code>OPENSKY_CREDENTIALS_FILE</code> in <code>.env</code> to
            the local path of your downloaded <code>credentials.json</code>
          </li>
        </ul>
      </div>

      <div className="sg-card" style={{ marginBottom: 16 }}>
        <h3>Visual Walkthrough (Screenshot)</h3>
        <p className="sg-muted" style={{ marginBottom: 10 }}>
          Create an API client on OpenSky, copy <code>.env.example</code> to <code>.env</code>, and fill in your client ID and secret:
        </p>
        <div style={{ overflowX: 'auto' }}>
          <img
            src="/opensky-credentials-guide.svg"
            alt="Screenshot guide showing OpenSky API client creation and .env configuration"
            style={{
              width: '100%',
              maxWidth: 1040,
              height: 'auto',
              borderRadius: 8,
              border: '1px solid #27272a',
              display: 'block',
            }}
          />
        </div>
      </div>

      <div className="sg-detail-grid">
        <div className="sg-card">
          <h3>
            <KeyRound size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            Step-by-Step Setup
          </h3>
          <ol style={{ margin: '8px 0 0', paddingLeft: 20, lineHeight: 1.7 }}>
            <li>
              Sign in at{' '}
              <a href="https://opensky-network.org" target="_blank" rel="noreferrer">
                opensky-network.org
              </a>{' '}
              and open your <strong>Account</strong> page.
            </li>
            <li>
              Go to <strong>API Clients</strong>, click <strong>Create New API Client</strong>, and download{' '}
              <code>credentials.json</code>.
            </li>
            <li>
              Copy <code>.env.example</code> to <code>.env</code> in the repository root (keep <code>.env.example</code> intact).
            </li>
            <li>
              Paste your <code>client_id</code> into <code>OPENSKY_CLIENT_ID=</code> and <code>client_secret</code> into{' '}
              <code>OPENSKY_CLIENT_SECRET=</code> in <code>.env</code>.
            </li>
            <li>
              Restart SkyGuard (<code>npm run dev</code> or <code>run-skyguard.bat</code>) and check the{' '}
              <strong>Diagnostics</strong> tab to confirm <code>OAuth2 configured: yes</code>.
            </li>
          </ol>
        </div>

        <div className="sg-card">
          <h3>
            <ShieldCheck size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            Secret Safety Rules
          </h3>
          <ul style={{ margin: '8px 0 0', paddingLeft: 20, lineHeight: 1.7 }}>
            <li>
              Never commit <code>.env</code> or <code>credentials.json</code> — both are blocked by <code>.gitignore</code> and
              the backend startup check.
            </li>
            <li>
              Run <code>npm run check-secrets</code> before committing to scan staged files for leaked secrets.
            </li>
            <li>
              If a client secret is ever exposed, immediately <strong>revoke</strong> it on your OpenSky Account page and{' '}
              <strong>recreate</strong> a new client.
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
};
