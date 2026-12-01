#!/usr/bin/env node
/**
 * Deployment doctor: prints what this machine can and cannot do, before you deploy.
 *
 * Usage:
 *   npm run doctor                      # environment + tooling + capability report
 *   npm run doctor -- --inspect <url>   # additionally run one real inspection end-to-end
 *
 * `--inspect` is the production debugging tool: it uses the exact same code path as
 * POST /api/media/inspect and prints the engine's own diagnostics (exit code, argv, stderr tail)
 * that are deliberately kept out of HTTP responses.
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
const jsRuntimes = engine.available ? await container.ytdlp.probeJsRuntimes().catch(() => []) : [];
if (engine.available) {
  const missing = jsRuntimes.filter((runtime) => !runtime.available);
  line(
    'yt-dlp JS runtime',
    missing.length === 0,
    jsRuntimes.length === 0
      ? 'none configured (YTDLP_JS_RUNTIMES is empty) — YouTube player challenges cannot be solved'
      : jsRuntimes.map((runtime) => (runtime.available ? `${runtime.name} ${runtime.version ?? ''}`.trim() : `${runtime.name} MISSING`)).join(', '),
  );
}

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

/**
 * Prints the engine's own diagnosis. This is the only place raw engine stderr is shown, and it is a
 * server-side command — HTTP responses never carry it.
 */
function printDiagnostics(error) {
  const diagnostics = error?.diagnostics ?? error?.cause?.diagnostics;
  if (!diagnostics) {
    console.log('         (no engine diagnostics: the failure happened before the engine ran)');
    return;
  }
  console.log(`         binary: ${diagnostics.binaryPath} (${diagnostics.platform})`);
  console.log(`         exit: ${diagnostics.exitCode ?? 'n/a'} | signal: ${diagnostics.signal ?? 'n/a'} | timedOut: ${diagnostics.timedOut} | duration: ${diagnostics.durationMs} ms`) ;
  console.log(`         js runtimes: ${(diagnostics.jsRuntimes ?? []).join(', ') || '(none)'}`);
  console.log(`         findings: ${(diagnostics.findings ?? []).join(', ') || '(none)'}`);
  console.log(`         hint: ${diagnostics.hint ?? '(none)'}`);
  console.log(`         argv: ${(diagnostics.args ?? []).join(' ')}`);
  console.log(`         stderr tail:\n${indent(diagnostics.stderrTail || '(empty)', 11)}`);
}

// Optional deep probe: one real inspection through the production code path.
const inspectTarget = readInspectTarget(process.argv.slice(2));
if (inspectTarget) {
  console.log(`\nInspection probe: ${sanitizeForLog(inspectTarget)}`);
  const target = sanitizeForLog(inspectTarget);
  const startedAt = Date.now();
  try {
    const result = await container.metadataService.inspect(target);
    const elapsed = Date.now() - startedAt;
    console.log(`  [OK  ] inspected in ${elapsed} ms — ${result.platform} / ${result.contentId}`);
    console.log(`         title: ${result.title ?? '(none)'}`);
    console.log(`         metadata source: ${result.metadataSource}, duration: ${result.duration ?? '(unknown)'}`);
    console.log(`         formats: ${result.formats.length} video, ${result.audioOptions.length} audio, downloadable: ${result.downloadable}`);
    if (result.discovery) {
      const { status, category, retryAfterSec } = result.discovery;
      console.log(`         discovery: ${status}${category ? ` (${category})` : ''}${retryAfterSec ? ` · retry after ${retryAfterSec}s` : ''}`);
    }
    for (const limitation of result.limitations) console.log(`         · ${limitation}`);
    if (!result.downloadable) {
      process.exitCode = 1;
      // The inspection reports a classified limitation; the raw reason only exists inside the
      // engine call, so run it once more (outside the provider) to show the operator the truth.
      if (engine.available) {
        console.log('         engine diagnostics for the same item:');
        try {
          await container.ytdlp.dumpJson(target, { timeoutMs: config.INSPECT_TIMEOUT_MS });
          console.log('         (the engine answered this time — the failure is intermittent)');
        } catch (error) {
          console.log(`         classified as ${error.code ?? 'UNKNOWN'}: ${error.message}`);
          printDiagnostics(error);
        }
      }
    }
  } catch (error) {
    const elapsed = Date.now() - startedAt;
    console.log(`  [FAIL] inspection failed after ${elapsed} ms — ${error.code ?? 'UNKNOWN'}: ${error.message}`);
    printDiagnostics(error);
    process.exitCode = 1;
  }
}

function readInspectTarget(args) {
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--inspect') return args[index + 1] ?? null;
    if (args[index].startsWith('--inspect=')) return args[index].slice('--inspect='.length) || null;
  }
  return null;
}

/** A bare 11-character video id is expanded to a watch URL so the probe is quick to type. */
function sanitizeForLog(target) {
  const value = String(target).trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(value)) return `https://www.youtube.com/watch?v=${value}`;
  return value.length > 120 ? `${value.slice(0, 120)}…` : value;
}

function indent(text, width) {
  const pad = ' '.repeat(width);
  return String(text).split('\n').map((lineText) => `${pad}${lineText}`).join('\n');
}

// Hard requirements: without these nothing can be processed at all. A metadata-only deployment is
// a *supported* configuration, so it is reported but never fails the check.
const hardFailure = media.ffmpeg.available !== true || media.ffprobe.available !== true || storage.ready !== true;
console.log('');

// The container keeps timers and a worker alive, so exit explicitly once the report is complete.
process.exit(hardFailure || process.exitCode === 1 ? 1 : 0);
