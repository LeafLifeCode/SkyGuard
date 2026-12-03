#!/usr/bin/env node
/**
 * Download adsb.lol daily global history archive for offline analysis.
 * Data © adsb.lol contributors, licensed under ODbL 1.0.
 *
 * Usage:
 *   node scripts/download-adsblol-history.mjs --date 2025-02-01 --out data/history
 */

import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

function parseArgs(argv) {
  const args = { date: '', out: 'data/history' };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--date' && argv[i + 1]) {
      args.date = argv[++i];
    } else if (argv[i] === '--out' && argv[i + 1]) {
      args.out = argv[++i];
    }
  }
  if (!args.date) {
    const yesterday = new Date(Date.now() - 86_400_000);
    args.date = yesterday.toISOString().slice(0, 10);
  }
  return args;
}

async function main() {
  const { date, out } = parseArgs(process.argv);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) {
    console.error(`Invalid --date "${date}". Expected YYYY-MM-DD.`);
    process.exit(1);
  }
  const [, yyyy, mm, dd] = match;
  const tag = `v${yyyy}.${mm}.${dd}-planes-readsb-prod-0`;
  const fileName = `${tag}.tar`;
  const url = `https://github.com/adsblol/globe_history_${yyyy}/releases/download/${tag}/${fileName}`;

  fs.mkdirSync(out, { recursive: true });
  const destPath = path.join(out, fileName);

  console.log(`Downloading adsb.lol daily archive for ${date}`);
  console.log(`Source: ${url}`);
  console.log(`Destination: ${destPath}`);
  console.log('License: ODbL 1.0 (Data © adsb.lol contributors)');

  const res = await fetch(url, {
    headers: {
      'User-Agent': 'SkyGuard-Risk-Monitor-History-Downloader/1.0',
    },
    redirect: 'follow',
  });

  if (!res.ok || !res.body) {
    console.error(`Download failed: HTTP ${res.status} ${res.statusText}`);
    process.exit(1);
  }

  const nodeStream = Readable.fromWeb(res.body);
  await pipeline(nodeStream, fs.createWriteStream(destPath));
  const stats = fs.statSync(destPath);
  console.log(`Completed: ${destPath} (${(stats.size / (1024 * 1024)).toFixed(2)} MB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
