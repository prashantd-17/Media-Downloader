#!/usr/bin/env node
/**
 * Deployment doctor: prints what this machine can and cannot do, before you deploy.
 * Usage: npm run doctor
 */
import 'dotenv/config';
import { loadConfig, describeConfig } from '../src/config/env.js';
import { createLogger } from '../src/config/logger.js';
import { createContainer } from '../src/container.js';

const config = loadConfig(process.env);
const logger = createLogger({ level: 'error' });
const container = await createContainer(config, { logger });

const media = await container.ffmpeg.checkAvailability({ refresh: true });
const storage = await container.files.stats();
const engine = await container.ytdlp.status({ refresh: true });

const line = (label, ok, detail) => {
  const mark = ok === true ? 'OK  ' : ok === false ? 'FAIL' : 'INFO';
  console.log(`[${mark}] ${label}${detail ? ` — ${detail}` : ''}`);
};

console.log('\nMediaDock doctor\n================');
console.log('Configuration:');
for (const [key, value] of Object.entries(describeConfig(config))) {
  console.log(`  ${key}: ${Array.isArray(value) ? value.join(', ') || '(none)' : value}`);
}

console.log('\nTooling:');
line('ffmpeg', media.ffmpeg.available, media.ffmpeg.available ? `${media.ffmpeg.version} (${media.ffmpeg.source})` : media.ffmpeg.reason);
line('ffprobe', media.ffprobe.available, media.ffprobe.available ? `${media.ffprobe.version} (${media.ffprobe.source})` : media.ffprobe.reason);
line('yt-dlp', engine.available, engine.available ? `${engine.version} @ ${config.YTDLP_PATH}` : `${engine.reason} (set ENABLE_YTDLP=true and install yt-dlp to enable stream discovery)`);

console.log('\nStorage:');
line('temp dir writable', storage.ready === true, storage.root);
line('free space', storage.meetsMinimum !== false, `${Math.round((storage.freeBytes ?? 0) / (1024 * 1024))} MB free, minimum ${Math.round(config.STORAGE_MIN_FREE_BYTES / (1024 * 1024))} MB`);

console.log('\nProviders:');
for (const provider of container.registry.capabilities()) {
  console.log(`  ${provider.platform.padEnd(10)} metadata=${provider.metadata ? 'yes' : 'no '} formats=${provider.formatDiscovery ? 'yes' : 'no '} download=${provider.download ? 'yes' : 'no '}`);
  for (const limitation of provider.limitations) console.log(`             · ${limitation}`);
}

const blocking = [];
if (!media.ffmpeg.available || !media.ffprobe.available) blocking.push('FFmpeg/FFprobe missing — jobs cannot be processed');
if (storage.ready !== true) blocking.push('temp storage not writable — jobs cannot be processed');
if (!container.registry.capabilities().some((provider) => provider.download)) {
  blocking.push('no provider can download — the app will run in metadata-only mode');
}

console.log('\nResult:');
if (blocking.length === 0) {
  console.log('  All capabilities are available.');
} else {
  for (const item of blocking) console.log(`  ! ${item}`);
}
console.log('');
process.exit(0);
