import fs from 'node:fs';
import path from 'node:path';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const SECRET_PATTERN = /(key|token|secret|password|authorization|cookie)/i;

/**
 * Structural logger. One JSON object per line so journald / Render / any log drain can index it.
 * Never interpolates raw request bodies or URLs with credentials.
 *
 * Output targets:
 *  - always stdout (info/debug) and stderr (warn/error) — journald captures both on a VPS;
 *  - optionally a file inside `logDirectory` when LOG_DIRECTORY is set. Rotation is delegated to
 *    logrotate (deploy/oracle/logrotate-mediadock), which is how every other long-running service
 *    on the box is rotated; doing it in-process would be a second, conflicting implementation.
 * A file-sink failure disables the sink and keeps the process logging — never the other way round.
 */
export function createLogger({ level = 'info', service = 'mediadock-api', base = {}, logDirectory = null, sink = null } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  const fileSink = sink ?? (logDirectory ? createFileSink(logDirectory) : null);

  const write = (levelName, message, context) => {
    if (LEVELS[levelName] < threshold) return;
    const record = {
      time: new Date().toISOString(),
      level: levelName,
      service,
      msg: message,
      ...base,
      ...redact(context),
    };
    const line = safeStringify(record);
    if (levelName === 'error' || levelName === 'warn') process.stderr.write(`${line}\n`);
    else process.stdout.write(`${line}\n`);
    fileSink?.write(line);
  };

  const logger = {
    level,
    debug: (msg, ctx) => write('debug', msg, ctx),
    info: (msg, ctx) => write('info', msg, ctx),
    warn: (msg, ctx) => write('warn', msg, ctx),
    error: (msg, ctx) => write('error', msg, ctx),
    // Children share the parent's sink: one file, one rotation schedule.
    child: (extra) => createLogger({ level, service, base: { ...base, ...extra }, logDirectory: null, sink: fileSink }),
  };
  return logger;
}

/**
 * Append-only JSONL sink. Returns null (logging to stdout only) when the directory cannot be used —
 * a read-only or missing log directory must never take the API down.
 */
function createFileSink(directory) {
  try {
    fs.mkdirSync(directory, { recursive: true });
    const stream = fs.createWriteStream(path.join(directory, 'mediadock-api.log'), { flags: 'a', mode: 0o640 });
    let disabled = false;
    stream.on('error', () => {
      // Nothing useful can be done here (the sink is best-effort), and throwing inside a logger
      // would turn a logging problem into a request failure.
      disabled = true;
      process.stderr.write(`${JSON.stringify({ level: 'error', msg: 'log file sink disabled', directory })}\n`);
    });
    return {
      write(line) {
        if (disabled || !stream.writable) return;
        try {
          stream.write(`${line}\n`);
        } catch {
          disabled = true;
        }
      },
    };
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ level: 'warn', msg: 'log directory unusable; logging to stdout only', directory, reason: error.code ?? error.message })}\n`);
    return null;
  }
}

function safeStringify(record) {
  try {
    return JSON.stringify(record, (_key, value) => {
      if (value instanceof Error) {
        return { name: value.name, message: value.message, code: value.code, stack: value.stack };
      }
      if (typeof value === 'bigint') return value.toString();
      return value;
    });
  } catch {
    return JSON.stringify({ time: new Date().toISOString(), level: 'error', msg: 'log serialization failed' });
  }
}

function redact(context, depth = 0) {
  if (!context || typeof context !== 'object' || depth > 4) return context;
  if (Array.isArray(context)) return context.map((item) => redact(item, depth + 1));
  const output = {};
  for (const [key, value] of Object.entries(context)) {
    if (SECRET_PATTERN.test(key) && typeof value === 'string') {
      output[key] = '[redacted]';
      continue;
    }
    if (value && typeof value === 'object') {
      output[key] = redact(value, depth + 1);
      continue;
    }
    output[key] = value;
  }
  return output;
}

export const silentLogger = createLogger({ level: 'silent' });
