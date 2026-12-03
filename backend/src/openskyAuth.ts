import fs from 'node:fs';
import path from 'node:path';

export const OPENSKY_TOKEN_URL =
  'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token';

export interface OpenSkyCredentials {
  clientId?: string;
  clientSecret?: string;
  configured: boolean;
  clientIdLast4: string | null;
  source: 'env' | 'file' | 'none';
}

export function getClientIdLast4(clientId?: string | null): string | null {
  const trimmed = clientId?.trim();
  if (!trimmed) return null;
  return trimmed.slice(-4);
}

/**
 * Redacts client secrets, access tokens, and bearer credentials from any log or error string.
 */
export function redactSecrets(
  input: string,
  secrets: Array<string | undefined | null> = []
): string {
  let out = input;
  for (const secret of secrets) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 3) {
      out = out.split(trimmed).join('[REDACTED]');
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  out = out.replace(/(client_secret\s*=\s*)[^&\s"']+/gi, '$1[REDACTED]');
  out = out.replace(/("client_secret"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2');
  out = out.replace(/("access_token"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2');
  return out;
}

/**
 * Loads OpenSky OAuth2 client credentials from environment variables first,
 * then falls back to OPENSKY_CREDENTIALS_FILE (OpenSky credentials.json) if set.
 */
export function loadOpenSkyCredentials(
  env: NodeJS.ProcessEnv = process.env,
  rootDir: string = process.cwd()
): OpenSkyCredentials {
  const envClientId = env.OPENSKY_CLIENT_ID?.trim() || undefined;
  const envClientSecret = env.OPENSKY_CLIENT_SECRET?.trim() || undefined;

  if (envClientId && envClientSecret) {
    return {
      clientId: envClientId,
      clientSecret: envClientSecret,
      configured: true,
      clientIdLast4: getClientIdLast4(envClientId),
      source: 'env',
    };
  }

  const credFileEnv = env.OPENSKY_CREDENTIALS_FILE?.trim();
  if (credFileEnv) {
    const resolvedPath = path.isAbsolute(credFileEnv)
      ? credFileEnv
      : path.resolve(rootDir, credFileEnv);
    try {
      const raw = fs.readFileSync(resolvedPath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const fileClientId =
        typeof parsed.client_id === 'string'
          ? parsed.client_id.trim()
          : typeof parsed.clientId === 'string'
            ? parsed.clientId.trim()
            : '';
      const fileClientSecret =
        typeof parsed.client_secret === 'string'
          ? parsed.client_secret.trim()
          : typeof parsed.clientSecret === 'string'
            ? parsed.clientSecret.trim()
            : '';
      if (fileClientId && fileClientSecret) {
        return {
          clientId: fileClientId,
          clientSecret: fileClientSecret,
          configured: true,
          clientIdLast4: getClientIdLast4(fileClientId),
          source: 'file',
        };
      }
      console.warn(
        `[OpenSky] Credentials file "${resolvedPath}" is missing client_id or client_secret; falling back to anonymous mode.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[OpenSky] Failed to load OPENSKY_CREDENTIALS_FILE (${redactSecrets(msg)}); falling back to anonymous mode.`
      );
    }
  }

  return {
    configured: false,
    clientIdLast4: null,
    source: 'none',
  };
}

/**
 * Verifies that .gitignore exists and ignores both .env and credentials.json.
 * Throws an error if either entry is missing so the server refuses to start.
 */
export function assertGitignoreSafety(rootDir: string): void {
  const gitignorePath = path.join(rootDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    throw new Error(
      `SECURITY CHECK FAILED: ".gitignore" is missing in ${rootDir}. ` +
        `Add ".env" and "credentials.json" to .gitignore before starting SkyGuard.`
    );
  }

  const content = fs.readFileSync(gitignorePath, 'utf-8');
  const entries = new Set(
    content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'))
  );

  const missing: string[] = [];
  if (!entries.has('.env') && !entries.has('/.env')) {
    missing.push('.env');
  }
  if (!entries.has('credentials.json') && !entries.has('/credentials.json')) {
    missing.push('credentials.json');
  }

  if (missing.length > 0) {
    throw new Error(
      `SECURITY CHECK FAILED: .gitignore is missing required secret entries: ${missing.join(', ')}. ` +
        `Refusing to start to prevent accidental credential commits.`
    );
  }
}
