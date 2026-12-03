import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));
export const BACKEND_ROOT = path.resolve(here, '..', '..');

const booleanish = z
  .union([z.boolean(), z.string()])
  .transform((value) => {
    if (typeof value === 'boolean') return value;
    const normalized = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
    if (['0', 'false', 'no', 'off', ''].includes(normalized)) return false;
    return value;
  })
  .pipe(z.boolean());

const int = (min, max, fallback) =>
  z
    .union([z.number(), z.string()])
    .optional()
    .transform((value) => {
      if (value === undefined || value === '') return fallback;
      const parsed = Number(value);
      return Number.isFinite(parsed) ? Math.trunc(parsed) : Number.NaN;
    })
    .pipe(z.number().int().min(min).max(max));

const csv = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

/**
 * Environment schema. Anything that can silently break a deployment (ports, storage,
 * credentials, limits) is validated here so the process fails fast and loudly instead of
 * misbehaving at request time.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(1, 65535, 8080),
  HOST: z.string().default('0.0.0.0'),

  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  SERVICE_VERSION: z.string().default('2.0.0'),

  // Browser origins allowed to call the API (comma separated).
  CORS_ORIGINS: csv.default('http://localhost:4200,http://127.0.0.1:4200'),
  // Convenience alias used by VPS deployments: a single public frontend origin. It is *merged*
  // into CORS_ORIGINS (which stays authoritative), so adding it can never silently open the API to
  // a second origin the operator did not list.
  FRONTEND_URL: z
    .string()
    .trim()
    .optional()
    .refine((value) => !value || /^https?:\/\/[^/\s]+$/.test(value), {
      // A browser Origin is scheme + host (+ port) and nothing else. A value with a path would be
      // added to CORS_ORIGINS and then never match, which is a silent misconfiguration.
      message: 'FRONTEND_URL must be an origin like https://mediadock.example.com (scheme and host, no path)',
    }),

  // Storage
  TEMP_DIR: z.string().optional(),
  // Persistent, non-media state (currently the job snapshot). Kept out of TEMP_DIR on purpose:
  // TEMP_DIR is swept aggressively, this directory must survive cleans and reboots.
  STATE_DIR: z.string().optional(),
  // Optional file sink; stdout/journald remains the primary log target.
  LOG_DIRECTORY: z.string().optional(),
  STORAGE_MIN_FREE_BYTES: int(0, Number.MAX_SAFE_INTEGER, 200 * 1024 * 1024),
  MAX_FILE_SIZE_BYTES: int(1024, 4 * 1024 * 1024 * 1024, 512 * 1024 * 1024),

  // Job lifecycle
  // Production default is 1: two simultaneous extractions of the same platform from one IP is how
  // a soft rate limit becomes a hard one. Raise it only on a self-hosted box with a dedicated egress.
  JOB_CONCURRENCY: int(1, 16, 1),
  JOB_TTL_MS: int(60_000, 24 * 60 * 60 * 1000, 30 * 60 * 1000),
  MAX_JOB_DURATION_MS: int(30_000, 60 * 60 * 1000, 15 * 60 * 1000),
  JOB_MAX_ATTEMPTS: int(1, 5, 2),
  WORKER_HEARTBEAT_MS: int(500, 60_000, 5_000),
  CLEANUP_INTERVAL_MS: int(5_000, 60 * 60 * 1000, 60_000),
  // Durable job snapshot so a restart does not lose the queue. On by default: it costs one small
  // JSON file and removes a class of "the server restarted and my download vanished" reports.
  JOB_PERSISTENCE: booleanish.default(true),
  // Re-queue jobs that were still `queued` at restart (they never started, so nothing is duplicated).
  // Interrupted jobs are always failed with WORKER_RESTARTED — never silently resumed.
  JOB_RESUME_QUEUED: booleanish.default(true),
  // Resource ceilings. 0 disables a ceiling; defaults are disabled so behaviour is unchanged unless
  // an operator opts in (deploy/oracle/.env.example sets values that suit 2 OCPU / 12 GB / 200 GB).
  MAX_TEMP_USAGE_BYTES: int(0, Number.MAX_SAFE_INTEGER, 0),
  WORKER_MEMORY_LIMIT_BYTES: int(0, Number.MAX_SAFE_INTEGER, 0),

  // Networking
  DOWNLOAD_TIMEOUT_MS: int(5_000, 60 * 60 * 1000, 10 * 60 * 1000),
  INSPECT_TIMEOUT_MS: int(2_000, 5 * 60 * 1000, 45_000),
  // Inspection cache: one successful discovery per platform+contentId, reused for a short window so
  // inspect → create-job → retry does not become three platform requests. 0 disables caching.
  INSPECT_CACHE_TTL_MS: int(0, 15 * 60 * 1000, 120_000),
  INSPECT_CACHE_MAX_ENTRIES: int(0, 5_000, 200),
  MAX_REDIRECTS: int(0, 10, 3),
  // Test/self-host escape hatch for LAN sources. Rejected in production.
  ALLOW_PRIVATE_DESTINATIONS: booleanish.default(false),

  // Rate limiting (per IP, per minute)
  RATE_LIMIT_INSPECT: int(1, 10_000, 30),
  RATE_LIMIT_JOBS: int(1, 10_000, 10),
  RATE_LIMIT_DOWNLOAD: int(1, 10_000, 60),
  RATE_LIMIT_GENERAL: int(1, 10_000, 120),
  TRUST_PROXY: z.string().default('1'),

  // Media tooling
  FFMPEG_PATH: z.string().optional(),
  FFPROBE_PATH: z.string().optional(),
  FFMPEG_THREADS: int(1, 32, 2),
  YTDLP_PATH: z.string().default('yt-dlp'),
  ENABLE_YTDLP: booleanish.default(false),
  // JavaScript runtimes handed to yt-dlp (`--js-runtimes`). Modern yt-dlp solves YouTube's
  // player challenges in JS and only enables `deno` by default; `node` is always present here.
  // Comma-separated; set it to an empty string only to deliberately disable challenge solving.
  YTDLP_JS_RUNTIMES: z.string().default('node'),
  // yt-dlp's own extractor retries are capped low: they hide the first failure, consume the whole
  // request budget and make our own backoff invisible. Bounded retries live in YtDlpService.
  YTDLP_EXTRACTOR_RETRIES: int(0, 5, 1),
  YTDLP_MAX_ATTEMPTS: int(1, 5, 2),
  YTDLP_RETRY_BASE_MS: int(0, 60_000, 1_500),
  YTDLP_RETRY_MAX_MS: int(0, 120_000, 15_000),
  // Audio deliverables the catalogue may offer (filtered again by the encoders FFmpeg has).
  AUDIO_OUTPUT_FORMATS: z.string().default('m4a,mp3'),

  // Providers
  YOUTUBE_API_KEY: z.string().optional(),
  INSTAGRAM_OEMBED_TOKEN: z.string().optional(),
  ENABLE_FIXTURE_PROVIDER: booleanish.default(false),
  FIXTURE_DIR: z.string().optional(),
});

/** @typedef {z.infer<typeof envSchema>} Env */

function withDerivedDefaults(raw) {
  const tempDir = raw.TEMP_DIR && raw.TEMP_DIR.trim() !== ''
    ? path.resolve(raw.TEMP_DIR)
    : path.join(BACKEND_ROOT, 'temp');
  const fixtureDir = raw.FIXTURE_DIR && raw.FIXTURE_DIR.trim() !== ''
    ? path.resolve(raw.FIXTURE_DIR)
    : path.join(BACKEND_ROOT, 'tests', 'fixtures');
  const stateDir = raw.STATE_DIR && raw.STATE_DIR.trim() !== ''
    ? path.resolve(raw.STATE_DIR)
    : path.join(BACKEND_ROOT, 'state');
  const logDirectory = raw.LOG_DIRECTORY && raw.LOG_DIRECTORY.trim() !== ''
    ? path.resolve(raw.LOG_DIRECTORY)
    : null;
  const trustProxy = Number(raw.TRUST_PROXY);
  const audioOutputs = String(raw.AUDIO_OUTPUT_FORMATS ?? '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter((value) => ['m4a', 'mp3'].includes(value));
  const frontendUrl = typeof raw.FRONTEND_URL === 'string' ? raw.FRONTEND_URL.trim().replace(/\/+$/, '') : '';
  const corsOrigins = frontendUrl && !raw.CORS_ORIGINS.includes(frontendUrl)
    ? [...raw.CORS_ORIGINS, frontendUrl]
    : raw.CORS_ORIGINS;
  return {
    ...raw,
    CORS_ORIGINS: corsOrigins,
    TEMP_DIR: tempDir,
    STATE_DIR: stateDir,
    JOB_STATE_FILE: path.join(stateDir, 'jobs.json'),
    LOG_DIRECTORY: logDirectory,
    FIXTURE_DIR: fixtureDir,
    AUDIO_OUTPUT_FORMATS: audioOutputs.length > 0 ? [...new Set(audioOutputs)] : ['m4a'],
    TRUST_PROXY: Number.isFinite(trustProxy) ? trustProxy : 1,
  };
}

/**
 * Validate and normalize configuration. Throws an aggregated, secret-free message on failure.
 * @param {NodeJS.ProcessEnv} [source]
 */
export function loadConfig(source = process.env) {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    const error = new Error(`Invalid environment configuration:\n${problems}`);
    error.name = 'ConfigurationError';
    throw error;
  }

  const raw = withDerivedDefaults(parsed.data);
  const isProduction = raw.NODE_ENV === 'production';

  if (isProduction && raw.ENABLE_FIXTURE_PROVIDER) {
    throw Object.assign(
      new Error('ENABLE_FIXTURE_PROVIDER must not be enabled when NODE_ENV=production.'),
      { name: 'ConfigurationError' },
    );
  }
  if (isProduction && raw.ALLOW_PRIVATE_DESTINATIONS) {
    throw Object.assign(
      new Error('ALLOW_PRIVATE_DESTINATIONS must not be enabled when NODE_ENV=production (SSRF protection).'),
      { name: 'ConfigurationError' },
    );
  }
  if (isProduction && raw.CORS_ORIGINS.length === 0) {
    throw Object.assign(
      new Error('CORS_ORIGINS must list at least one allowed origin when NODE_ENV=production.'),
      { name: 'ConfigurationError' },
    );
  }

  return deepFreeze({
    ...raw,
    IS_PRODUCTION: isProduction,
    IS_TEST: raw.NODE_ENV === 'test',
  });
}

function deepFreeze(value) {
  Object.values(value).forEach((item) => {
    if (item && typeof item === 'object') deepFreeze(item);
  });
  return Object.freeze(value);
}

/** Redacts configured secrets for logging / health output. */
export function describeConfig(config) {
  return {
    nodeEnv: config.NODE_ENV,
    port: config.PORT,
    tempDir: config.TEMP_DIR,
    stateDir: config.STATE_DIR,
    logDirectory: config.LOG_DIRECTORY ?? '(stdout/journald)',
    jobPersistence: config.JOB_PERSISTENCE,
    concurrency: config.JOB_CONCURRENCY,
    jobTtlMs: config.JOB_TTL_MS,
    maxFileSizeBytes: config.MAX_FILE_SIZE_BYTES,
    ytdlpEnabled: config.ENABLE_YTDLP,
    ytdlpJsRuntimes: config.YTDLP_JS_RUNTIMES || '(disabled)',
    ytdlpMaxAttempts: config.YTDLP_MAX_ATTEMPTS,
    inspectCacheTtlMs: config.INSPECT_CACHE_TTL_MS,
    youtubeApiKey: config.YOUTUBE_API_KEY ? 'configured' : 'absent',
    instagramToken: config.INSTAGRAM_OEMBED_TOKEN ? 'configured' : 'absent',
    audioOutputs: config.AUDIO_OUTPUT_FORMATS,
    fixtureProvider: config.ENABLE_FIXTURE_PROVIDER,
    allowPrivateDestinations: config.ALLOW_PRIVATE_DESTINATIONS,
    corsOrigins: config.CORS_ORIGINS,
  };
}
