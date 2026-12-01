/**
 * Classification of media-engine failures.
 *
 * One place that turns yt-dlp's stderr into a *category*, an honest user-facing sentence and the
 * evidence an operator needs. The categories are deliberately coarse: a frontend can act on nine
 * outcomes, and a log reader can tell "the platform throttled us" from "our extractor is too old"
 * without reading stderr.
 *
 * Rules of the house:
 *  - Never claim RATE_LIMITED without evidence (an HTTP 429, an explicit throttling message).
 *  - Warnings must never outrank the terminal `ERROR:` line (a "no JavaScript runtime" warning can
 *    accompany a private-video error).
 *  - Messages are safe to show to a user: no paths, no argv, no stderr, no internals.
 */

/** The nine engine outcome categories (plus operability codes handled elsewhere). */
export const ENGINE_CATEGORIES = Object.freeze({
  RATE_LIMITED: 'RATE_LIMITED',
  NETWORK_ERROR: 'NETWORK_ERROR',
  EXTRACTION_FAILED: 'EXTRACTION_FAILED',
  PLAYER_CHALLENGE_FAILED: 'PLAYER_CHALLENGE_FAILED',
  VIDEO_UNAVAILABLE: 'VIDEO_UNAVAILABLE',
  UNSUPPORTED_CONTENT: 'UNSUPPORTED_CONTENT',
  EXTRACTION_TIMEOUT: 'EXTRACTION_TIMEOUT',
  EMPTY_FORMATS: 'EMPTY_FORMATS',
  PROCESS_FAILED: 'PROCESS_FAILED',
});

/**
 * Categories that may be retried automatically.
 *
 * Deliberately narrow: a 429 or a dropped connection can succeed a second later; a private video,
 * a DRM-protected stream or an extractor that cannot parse the page will not. Retrying those would
 * multiply load on a platform that is already unhappy with us.
 */
export const AUTO_RETRY_CATEGORIES = new Set([
  ENGINE_CATEGORIES.RATE_LIMITED,
  ENGINE_CATEGORIES.NETWORK_ERROR,
]);

const MESSAGES = {
  RATE_LIMITED: 'The media platform is temporarily limiting requests from this server. Please try again shortly.',
  NETWORK_ERROR: 'The server could not reach the media platform. Please try again.',
  EXTRACTION_FAILED: 'The platform returned data the media engine could not read. Please try again later.',
  PLAYER_CHALLENGE_FAILED: 'This platform\'s player could not be decoded on the server, so stream details are unavailable. Please try again shortly.',
  VIDEO_UNAVAILABLE: 'This media is not available to the server: it may be private, removed, region-locked or restricted.',
  UNSUPPORTED_CONTENT: 'This content cannot be processed by MediaDock.',
  EXTRACTION_TIMEOUT: 'Reading this media took too long on the server. Please try again.',
  EMPTY_FORMATS: 'No compatible downloadable formats were found for this media.',
  PROCESS_FAILED: 'The media engine failed to run on this server. Please try again shortly.',
};

/**
 * Ordered rules, most specific first. `reason` is the machine-readable sub-cause used in logs and
 * in `details.reason` (a short token, never stderr).
 */
const RULES = [
  {
    reason: 'http-429',
    pattern: /http error 429|http 429|too many requests|status(?: code)?[:=]?\s*429/i,
    category: ENGINE_CATEGORIES.RATE_LIMITED,
    hint: 'The platform answered HTTP 429. Back off (respect Retry-After) before trying again.',
  },
  {
    reason: 'session-throttled',
    pattern: /rate.?limit(?:ed|ing)?(?: by (?:youtube|instagram|the platform))?|this content isn'?t available, try again later|this content is not available, try again later/i,
    category: ENGINE_CATEGORIES.RATE_LIMITED,
    hint: 'The platform reported a temporary rate limit for this session/IP. Waiting is the only fix.',
  },
  {
    reason: 'http-403',
    pattern: /http error 403|http 403|forbidden/i,
    category: ENGINE_CATEGORIES.EXTRACTION_FAILED,
    message: 'The platform refused this request from the server. Please try again shortly.',
    hint: 'HTTP 403: the platform rejected the request (IP reputation, an expired player, or a stale extractor).',
  },
  {
    reason: 'bot-check',
    pattern: /sign in to confirm you.?re not a bot|confirm you.?re not a bot|captcha/i,
    category: ENGINE_CATEGORIES.PLAYER_CHALLENGE_FAILED,
    hint: 'The platform is challenging this server\'s IP. MediaDock does not bypass bot checks or use cookies.',
  },
  {
    reason: 'js-runtime',
    pattern: /no supported javascript runtime|javascript runtime could be found/i,
    category: ENGINE_CATEGORIES.PLAYER_CHALLENGE_FAILED,
    hint: 'yt-dlp has no JavaScript runtime. Ensure Node is on PATH or set YTDLP_JS_RUNTIMES.',
  },
  {
    reason: 'player-challenge',
    pattern: /n challenge|signature solving|nsig|unable to extract (?:nsig|sig)|failed to extract signature|player challenge/i,
    category: ENGINE_CATEGORIES.PLAYER_CHALLENGE_FAILED,
    hint: 'Player signature/n-challenge solving failed: check the JS runtime and the yt-dlp version.',
  },
  {
    reason: 'age-restricted',
    pattern: /age[- ]restricted|confirm your age|inappropriate for some users/i,
    category: ENGINE_CATEGORIES.VIDEO_UNAVAILABLE,
    message: 'This content is age-restricted and cannot be processed without authentication.',
    hint: 'Age-restricted media requires cookies, which MediaDock does not collect.',
  },
  {
    reason: 'member-only',
    pattern: /members[- ]only|join this channel|premium members?|channel subscription/i,
    category: ENGINE_CATEGORIES.VIDEO_UNAVAILABLE,
    message: 'This content is restricted to channel members.',
  },
  {
    reason: 'private',
    pattern: /private video|this video is private|login required|sign in to view/i,
    category: ENGINE_CATEGORIES.VIDEO_UNAVAILABLE,
    message: 'This media is private, so the server cannot access it.',
    hint: 'Private media requires authentication, which MediaDock does not perform.',
  },
  {
    reason: 'geo-blocked',
    pattern: /available in your country|geo.?restrict|has not made this video available|not available in your country/i,
    category: ENGINE_CATEGORIES.VIDEO_UNAVAILABLE,
    message: 'This content is not available in the server\'s region.',
  },
  {
    reason: 'removed',
    pattern: /video unavailable|does not exist|removed by the uploader|has been removed|no longer available|account (?:has been )?(?:terminated|closed)/i,
    category: ENGINE_CATEGORIES.VIDEO_UNAVAILABLE,
    message: 'This media is unavailable: it was removed or never existed.',
  },
  {
    reason: 'drm',
    pattern: /this video is drm protected|protected by drm|drm protected|\bdrm\b/i,
    category: ENGINE_CATEGORIES.UNSUPPORTED_CONTENT,
    message: 'This content is DRM-protected and cannot be processed.',
  },
  {
    reason: 'live',
    pattern: /is a live stream|live event will begin|premieres in|is currently live/i,
    category: ENGINE_CATEGORIES.UNSUPPORTED_CONTENT,
    message: 'Live streams are not supported. Only completed broadcasts can be processed.',
  },
  {
    reason: 'format-unavailable',
    pattern: /requested format is not available/i,
    category: ENGINE_CATEGORIES.UNSUPPORTED_CONTENT,
    message: 'The selected format is no longer offered for this media. Refresh and choose another format.',
  },
  {
    reason: 'unsupported-url',
    pattern: /unsupported url/i,
    category: ENGINE_CATEGORIES.UNSUPPORTED_CONTENT,
    message: 'That link is not supported by the media engine.',
  },
  {
    reason: 'no-formats',
    pattern: /no video formats found|no formats found|only images are available|no downloadable formats/i,
    category: ENGINE_CATEGORIES.EMPTY_FORMATS,
    hint: 'The extractor answered but exposed no streams (player challenges, stale yt-dlp, or throttling).',
  },
  {
    reason: 'ffmpeg-missing',
    pattern: /ffmpeg (?:is )?not (?:found|installed)|ffprobe (?:is )?not (?:found|installed)|ffmpeg-location/i,
    category: 'FFMPEG_UNAVAILABLE',
  },
  {
    reason: 'disk-full',
    pattern: /no space left on device/i,
    category: 'STORAGE_UNAVAILABLE',
  },
  {
    reason: 'network',
    pattern: /unable to download webpage|unable to download api page|failed to resolve|temporary failure in name resolution|name or service not known|connection reset|connection refused|connection aborted|network is unreachable|remote end closed|broken pipe|\beof\b|ssl|handshake|timed out|timeout/i,
    category: ENGINE_CATEGORIES.NETWORK_ERROR,
    hint: 'Egress from the API process to the platform failed.',
  },
  {
    reason: 'extraction',
    pattern: /unable to extract|unable to parse|failed to parse|extractor error|could not find|no video id|invalid json|parse error/i,
    category: ENGINE_CATEGORIES.EXTRACTION_FAILED,
    hint: 'The extractor could not read the page: usually an outdated yt-dlp for this platform.',
  },
];

/**
 * Pulls machine evidence out of stderr. These values are what make a rate-limit claim checkable
 * after the fact, so they are logged with every failure.
 *
 * @param {string} text
 */
export function extractEngineEvidence(text) {
  const source = String(text ?? '');
  // yt-dlp prints either "HTTP Error 429: Too Many Requests" or a bare "<status> <reason>".
  const statusMatch = source.match(/http error (\d{3})|http (\d{3})|\b(\d{3})\s+(?:too many requests|forbidden|unauthorized|not found|service unavailable)\b/i);
  const httpStatus = statusMatch
    ? Number(statusMatch[1] ?? statusMatch[2] ?? statusMatch[3])
    : null;
  const retryAfterMatch = source.match(/retry-after[:=]?\s*(\d+)/i);
  const retryAfterSec = retryAfterMatch ? Number(retryAfterMatch[1]) : null;
  return { httpStatus: Number.isFinite(httpStatus) ? httpStatus : null, retryAfterSec: Number.isFinite(retryAfterSec) ? retryAfterSec : null };
}

/** The last `ERROR:` line yt-dlp printed, which is its actual verdict. */
export function terminalErrorLine(text) {
  const lines = String(text ?? '').split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (/^\s*ERROR:/i.test(lines[index])) return lines[index].trim();
  }
  return '';
}

/**
 * @param {string} stderr
 * @param {{ exitCode?: number|null, timedOut?: boolean, malformedJson?: boolean, spawnFailed?: boolean }} [options]
 * @returns {{ category: string, message: string, retryable: boolean, hint: string|null,
 *             reason: string, evidence: { httpStatus: number|null, retryAfterSec: number|null, matched: string|null } }}
 */
export function classifyEngineFailure(stderr, { exitCode = null, timedOut = false, malformedJson = false, spawnFailed = false } = {}) {
  const text = String(stderr ?? '');
  const evidence = extractEngineEvidence(text);
  const errorLine = terminalErrorLine(text);

  if (spawnFailed) {
    return build(ENGINE_CATEGORIES.PROCESS_FAILED, {
      reason: 'spawn-failed',
      hint: 'The engine executable could not be started: check YTDLP_PATH and permissions.',
      evidence,
    });
  }

  if (timedOut) {
    return build(ENGINE_CATEGORIES.EXTRACTION_TIMEOUT, {
      reason: 'timeout',
      hint: 'The engine exceeded the configured discovery budget. Slow egress or a hostile IP looks like this.',
      evidence,
    });
  }

  // A bare 429 is the strongest possible evidence: classify it before any text rules.
  if (evidence.httpStatus === 429) {
    return build(ENGINE_CATEGORIES.RATE_LIMITED, { reason: 'http-429', evidence, hint: RULES[0].hint });
  }

  // The terminal ERROR line decides; warnings only break ties when there is no ERROR line at all.
  const scopes = [errorLine, text].filter(Boolean);
  for (const scope of scopes) {
    for (const rule of RULES) {
      if (!rule.pattern.test(scope)) continue;
      return escalateForRuntime(rule, { text, evidence, matched: scope.slice(0, 160) });
    }
  }

  if (malformedJson) {
    return build(ENGINE_CATEGORIES.PROCESS_FAILED, {
      reason: 'malformed-json',
      hint: 'The engine exited 0 but its payload was not valid JSON.',
      evidence,
    });
  }

  if (exitCode === 0) {
    return build(ENGINE_CATEGORIES.EMPTY_FORMATS, { reason: 'empty-formats', evidence, matched: errorLine || null });
  }

  return build(ENGINE_CATEGORIES.EXTRACTION_FAILED, {
    reason: 'unclassified',
    hint: 'Unrecognised engine failure — the stderr tail in the log record is the only source of truth.',
    evidence,
    matched: errorLine ? errorLine.slice(0, 160) : null,
  });
}

/**
 * "No video formats found" is a *symptom*. When the engine also reported that it has no JavaScript
 * runtime, that warning is the cause and is what the operator must be told — a missing runtime means
 * yt-dlp degraded to a JS-less player client, which is a configuration problem, not a platform one.
 */
function escalateForRuntime(rule, { text, evidence, matched }) {
  const symptomCategories = [
    ENGINE_CATEGORIES.EMPTY_FORMATS,
    ENGINE_CATEGORIES.PLAYER_CHALLENGE_FAILED,
    ENGINE_CATEGORIES.EXTRACTION_FAILED,
    ENGINE_CATEGORIES.PROCESS_FAILED,
  ];
  const runtimeMissing = /no supported javascript runtime|javascript runtime could be found/i.test(text);
  if (symptomCategories.includes(rule.category)) {
    if (runtimeMissing) {
      return build(ENGINE_CATEGORIES.PLAYER_CHALLENGE_FAILED, {
        reason: 'js-runtime',
        hint: 'Ensure a JavaScript runtime is installed and enabled (YTDLP_JS_RUNTIMES, default "node").',
        evidence,
        matched,
      });
    }
    // A bot check is likewise the cause behind an empty catalogue: saying "no formats" would send
    // the operator hunting for a format bug that does not exist.
    if (/sign in to confirm you.?re not a bot|confirm you.?re not a bot|captcha/i.test(text)) {
      return build(ENGINE_CATEGORIES.PLAYER_CHALLENGE_FAILED, {
        reason: 'bot-check',
        hint: RULES[2].hint,
        evidence,
        matched,
      });
    }
  }
  return build(rule.category, { reason: rule.reason, message: rule.message, hint: rule.hint, evidence, matched });
}

function build(category, { reason, message, hint = null, evidence, matched = null }) {
  return {
    category,
    reason,
    message: message ?? MESSAGES[category] ?? MESSAGES.EXTRACTION_FAILED,
    // Only transient, evidence-backed categories are worth another attempt.
    retryable: AUTO_RETRY_CATEGORIES.has(category),
    hint,
    evidence: { httpStatus: evidence?.httpStatus ?? null, retryAfterSec: evidence?.retryAfterSec ?? null, matched },
  };
}

/** Human-readable wait hint appended to a rate-limit message when the platform told us a delay. */
export function describeRetryAfter(retryAfterSec) {
  if (!Number.isFinite(retryAfterSec) || retryAfterSec <= 0) return '';
  if (retryAfterSec < 60) return ` Try again in about ${Math.ceil(retryAfterSec)} seconds.`;
  const minutes = Math.ceil(retryAfterSec / 60);
  return ` Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}
