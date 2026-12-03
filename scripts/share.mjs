import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PORT = process.env.PORT || '3001';
const isWin = process.platform === 'win32';

const frontendDist = path.resolve('frontend/dist/index.html');
const backendDist = path.resolve('backend/dist/index.js');

if (!fs.existsSync(frontendDist) || !fs.existsSync(backendDist)) {
  console.error('Build artifacts not found. Run "npm run build" first.');
  process.exit(1);
}

console.log(`Starting SkyGuard Risk Monitor on http://localhost:${PORT} ...`);
const server = spawn(process.execPath, ['backend/dist/index.js'], {
  env: { ...process.env, PORT },
  stdio: 'inherit',
});

const cfBinary = isWin ? 'cloudflared.exe' : 'cloudflared';
const tunnel = spawn(cfBinary, ['tunnel', '--url', `http://localhost:${PORT}`], {
  stdio: ['ignore', 'pipe', 'pipe'],
});

let printedUrl = false;
const urlRegex = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

function handleOutput(chunk) {
  const text = chunk.toString();
  process.stderr.write(text);
  if (!printedUrl) {
    const match = text.match(urlRegex);
    if (match) {
      printedUrl = true;
      console.log('\n============================================================');
      console.log(`PUBLIC CLOUDFLARE TUNNEL URL: ${match[0]}`);
      console.log('Note: Quick Tunnel URLs change on every run.');
      console.log('============================================================\n');
    }
  }
}

tunnel.stdout.on('data', handleOutput);
tunnel.stderr.on('data', handleOutput);

tunnel.on('error', (err) => {
  console.error('Failed to launch cloudflared:', err.message);
  console.error('Install cloudflared: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/');
  server.kill();
  process.exit(1);
});

function shutdown() {
  tunnel.kill();
  server.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
