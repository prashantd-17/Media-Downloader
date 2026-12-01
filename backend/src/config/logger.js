const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const SECRET_PATTERN = /(key|token|secret|password|authorization|cookie)/i;

/**
 * Structural logger. One JSON object per line so Render / any log drain can index it.
 * Never interpolates raw request bodies or URLs with credentials.
 */
export function createLogger({ level = 'info', service = 'mediadock-api', base = {} } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;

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
  };

  const logger = {
    level,
    debug: (msg, ctx) => write('debug', msg, ctx),
    info: (msg, ctx) => write('info', msg, ctx),
    warn: (msg, ctx) => write('warn', msg, ctx),
    error: (msg, ctx) => write('error', msg, ctx),
    child: (extra) => createLogger({ level, service, base: { ...base, ...extra } }),
  };
  return logger;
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
