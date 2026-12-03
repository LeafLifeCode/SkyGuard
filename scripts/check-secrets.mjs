#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const FORBIDDEN_FILENAMES = new Set(['.env', 'credentials.json']);

const SECRET_PATTERNS = [
  {
    name: 'OPENSKY_CLIENT_SECRET with value',
    regex: /OPENSKY_CLIENT_SECRET\s*=\s*(?!\[REDACTED\])[^\s#"'`]+/,
  },
  {
    name: 'client_secret with literal value',
    regex: /["']?client_secret["']?\s*[:=]\s*["'](?!\[REDACTED\])[^"'\s]{4,}["']/,
  },
];

export function scanContentForSecrets(content, filePath) {
  const findings = [];
  const base = path.basename(filePath);

  if (
    (FORBIDDEN_FILENAMES.has(base) || /^\.env\./.test(base)) &&
    base !== '.env.example'
  ) {
    findings.push(`Forbidden secret file staged: ${filePath}`);
  }

  const lines = content.split(/\r?\n/);
  lines.forEach((line, idx) => {
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.regex.test(line)) {
        findings.push(`${filePath}:${idx + 1} matches ${pattern.name}`);
      }
    }
  });

  return findings;
}

function getStagedFiles() {
  try {
    const out = execSync('git diff --cached --name-only --diff-filter=ACM', {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return null;
  }
}

function readStagedFile(filePath) {
  try {
    return execSync(`git show :${filePath}`, {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8') : '';
  }
}

function main() {
  const staged = getStagedFiles();
  if (staged === null) {
    console.log('[check-secrets] Not in a git repository with staged changes; skipping staged scan.');
    process.exit(0);
  }

  if (staged.length === 0) {
    console.log('[check-secrets] No staged files to scan.');
    process.exit(0);
  }

  const allFindings = [];
  for (const file of staged) {
    const content = readStagedFile(file);
    allFindings.push(...scanContentForSecrets(content, file));
  }

  if (allFindings.length > 0) {
    console.error('ERROR: Potential secrets detected in staged files. Commit blocked:');
    for (const f of allFindings) {
      console.error(`  - ${f}`);
    }
    console.error('Remove the secret(s), unstage the file(s), and try again.');
    process.exit(1);
  }

  console.log(`[check-secrets] Scanned ${staged.length} staged file(s): no secrets found.`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  main();
}
