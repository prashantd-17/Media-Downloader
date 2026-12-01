#!/usr/bin/env node
/**
 * Deployment doctor: prints what this machine can and cannot do, before you deploy.
 * Usage: npm run doctor
 */
import 'dotenv/config';
import { loadConfig, describeConfig } from '../src/config/env.js';
import { createLogger } from '../src/config/logger.js';
import { createContainer } from '../src/container.js';
import { buildCapabilityReport, CAPABILITY_STATUS_LABELS } from '../src/services/media/capabilities.service.js';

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

const report = buildCapabilityReport({
  config,
  media,
  engine: { enabled: config.ENABLE_YTDLP === true, ...engine },
  providers: container.registry.capabilities(),
  storage,
  worker: container.worker.status(),
});

const MARK = {
  ready: 'OK  ',
  partially_configured: 'PART',
  temporarily_unavailable: 'TEMP',
  not_supported: 'N/A ',
  configuration_error: 'ERR ',
};

console.log('\nProviders (per capability):');
for (const provider of report.providers) {
  console.log(`  ${provider.displayName} — ${CAPABILITY_STATUS_LABELS[provider.status]}`);
  for (const [dimension, status] of Object.entries(provider.dimensions)) {
    console.log(`    [${MARK[status]}] ${dimension}: ${CAPABILITY_STATUS_LABELS[status]}`);
  }
  for (const note of provider.notes.slice(0, 6)) console.log(`           · ${note}`);
}

console.log('\nPipeline:');
for (const [name, status] of Object.entries(report.pipeline)) {
  if (name === 'downloadAvailable') continue;
  console.log(`  [${MARK[status] ?? 'INFO'}] ${name}: ${CAPABILITY_STATUS_LABELS[status]}`);
}

console.log('\nResult:');
console.log(`  ${report.summary}`);
if (!report.downloadAvailable) {
  console.log('  ! downloads are unavailable — the app will run in description-only mode');
  console.log('    · set ENABLE_YTDLP=true and install yt-dlp (or point YTDLP_PATH at a binary) to enable them');
} else if (report.overall === 'ready') {
  console.log('  All configured capabilities are available.');
  console.log('  Note: this checks local tooling and configuration, not live platform access.');
}

// Hard requirements: without these nothing can be processed at all. A metadata-only deployment is
// a *supported* configuration, so it is reported but never fails the check.
const hardFailure = media.ffmpeg.available !== true || media.ffprobe.available !== true || storage.ready !== true;
console.log('');
process.exit(hardFailure ? 1 : 0);
