/**
 * Capability reporting.
 *
 * The original health check answered "is `yt-dlp` on PATH?" and then told the user downloads were
 * available. That is not the same question, and it is how a deployment reported everything green
 * while every job failed. This module reports six independent dimensions with five explicit
 * statuses, and never upgrades "the binary exists" into "this works end to end".
 *
 * Dimensions
 *   toolAvailability        FFmpeg, FFprobe and the media engine are installed and executable
 *   providerConfiguration   the provider has everything it needs to be attempted
 *   formatDiscovery         the provider can enumerate real, downloadable formats
 *   download                bytes can actually be fetched for a chosen format
 *   processing              this server can turn those bytes into the requested file
 *   verification            the result can be probed and proven before it is handed over
 *
 * Statuses
 *   ready                   works now
 *   partially_configured    some capabilities work, others are switched off or not offered
 *   temporarily_unavailable should work, not working right now (missing binary, engine crash)
 *   not_supported           this deployment deliberately does not offer it
 *   configuration_error     configuration points at something that does not work
 */

export const CAPABILITY_STATUS = Object.freeze({
  READY: 'ready',
  PARTIALLY_CONFIGURED: 'partially_configured',
  TEMPORARILY_UNAVAILABLE: 'temporarily_unavailable',
  NOT_SUPPORTED: 'not_supported',
  CONFIGURATION_ERROR: 'configuration_error',
});

export const CAPABILITY_DIMENSIONS = Object.freeze([
  'toolAvailability',
  'providerConfiguration',
  'formatDiscovery',
  'download',
  'processing',
  'verification',
]);

export const CAPABILITY_STATUS_LABELS = Object.freeze({
  [CAPABILITY_STATUS.READY]: 'Ready',
  [CAPABILITY_STATUS.PARTIALLY_CONFIGURED]: 'Partially configured',
  [CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE]: 'Temporarily unavailable',
  [CAPABILITY_STATUS.NOT_SUPPORTED]: 'Not supported',
  [CAPABILITY_STATUS.CONFIGURATION_ERROR]: 'Configuration error',
});

const SEVERITY = {
  [CAPABILITY_STATUS.READY]: 0,
  [CAPABILITY_STATUS.NOT_SUPPORTED]: 1,
  [CAPABILITY_STATUS.PARTIALLY_CONFIGURED]: 2,
  [CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE]: 3,
  [CAPABILITY_STATUS.CONFIGURATION_ERROR]: 4,
};

/** Worst status wins, except "some things work, some do not" is reported as partially configured. */
export function aggregateStatus(statuses) {
  const list = statuses.filter(Boolean);
  if (list.length === 0) return CAPABILITY_STATUS.NOT_SUPPORTED;
  if (list.every((status) => status === CAPABILITY_STATUS.READY)) return CAPABILITY_STATUS.READY;
  const worst = list.reduce((acc, status) => (SEVERITY[status] > SEVERITY[acc] ? status : acc), CAPABILITY_STATUS.READY);
  if (worst === CAPABILITY_STATUS.NOT_SUPPORTED && list.includes(CAPABILITY_STATUS.READY)) {
    return CAPABILITY_STATUS.PARTIALLY_CONFIGURED;
  }
  return worst;
}

/**
 * @param {{ tool: { name: string, available: boolean, version?: string|null, reason?: string|null, configuredPath?: string|null } }} input
 */
function toolStatus({ available, reason = null, configuredPath = null }) {
  if (available) return CAPABILITY_STATUS.READY;
  if (configuredPath) {
    // The operator pointed us at a path; if it does not run, that is a configuration error, not a
    // transient problem.
    return CAPABILITY_STATUS.CONFIGURATION_ERROR;
  }
  if (/disabled/i.test(reason ?? '')) return CAPABILITY_STATUS.NOT_SUPPORTED;
  return CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE;
}

/**
 * Builds the full report. Pure and synchronous so it can be unit tested without tools installed.
 *
 * @param {{
 *   config: any,
 *   media: { ffmpeg: any, ffprobe: any, encoders?: string[] },
 *   engine: { enabled?: boolean, available?: boolean, version?: string|null, reason?: string|null },
 *   providers: any[],
 *   storage?: { ready?: boolean|null, meetsMinimum?: boolean|null, freeBytes?: number|null },
 *   worker?: { healthy?: boolean, active?: number, queued?: number } | null,
 *   now?: Date,
 * }} input
 */
export function buildCapabilityReport({ config, media, engine, providers = [], storage = null, worker = null, now = new Date() }) {
  const ffmpegOk = media?.ffmpeg?.available === true;
  const ffprobeOk = media?.ffprobe?.available === true;
  const engineEnabled = engine?.enabled === true;
  const engineOk = engine?.available === true;

  const tools = [
    {
      name: 'FFmpeg',
      status: toolStatus({ available: ffmpegOk, reason: media?.ffmpeg?.reason, configuredPath: Boolean(config?.FFMPEG_PATH) }),
      version: media?.ffmpeg?.version ?? null,
      detail: ffmpegOk ? 'Installed and executable.' : media?.ffmpeg?.reason ?? 'Not available.',
    },
    {
      name: 'FFprobe',
      status: toolStatus({ available: ffprobeOk, reason: media?.ffprobe?.reason, configuredPath: Boolean(config?.FFPROBE_PATH) }),
      version: media?.ffprobe?.version ?? null,
      detail: ffprobeOk ? 'Installed and executable.' : media?.ffprobe?.reason ?? 'Not available.',
    },
    {
      name: 'Media engine (yt-dlp)',
      status: toolStatus({
        available: engineOk,
        reason: engineEnabled ? engine?.reason : 'Disabled by configuration',
        configuredPath: engineEnabled && Boolean(config?.YTDLP_PATH) && !engineOk,
      }),
      version: engine?.version ?? null,
      detail: engineOk
        ? 'Installed and executable.'
        : engineEnabled
          ? engine?.reason ?? 'Enabled but not runnable.'
          : 'Disabled on this server (ENABLE_YTDLP=false).',
    },
  ];

  const processingStatus = ffmpegOk
    ? CAPABILITY_STATUS.READY
    : toolStatus({ available: false, reason: media?.ffmpeg?.reason, configuredPath: Boolean(config?.FFMPEG_PATH) });
  const verificationStatus = ffprobeOk
    ? CAPABILITY_STATUS.READY
    : toolStatus({ available: false, reason: media?.ffprobe?.reason, configuredPath: Boolean(config?.FFPROBE_PATH) });

  const providerReports = providers.map((provider) => {
    const needsEngine = provider.requiresEngine !== false && provider.platform !== 'fixture';
    const canDiscover = needsEngine ? engineOk && provider.formatDiscovery === true : provider.formatDiscovery === true;
    const metadataOk = provider.metadata === true;

    const providerConfiguration = needsEngine
      ? engineOk
        ? CAPABILITY_STATUS.READY
        : engineEnabled
          ? CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE
          : CAPABILITY_STATUS.NOT_SUPPORTED
      : CAPABILITY_STATUS.READY;

    const formatDiscovery = canDiscover
      ? CAPABILITY_STATUS.READY
      : engineEnabled && needsEngine
        ? CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE
        : CAPABILITY_STATUS.NOT_SUPPORTED;

    let download;
    if (!canDiscover) {
      download = formatDiscovery;
    } else if (processingStatus !== CAPABILITY_STATUS.READY || verificationStatus !== CAPABILITY_STATUS.READY) {
      // Streams can be fetched, but the file cannot be produced or proven — so downloads are not
      // available, and the reason is the missing processing tool, not the provider.
      download = processingStatus === CAPABILITY_STATUS.CONFIGURATION_ERROR
        ? CAPABILITY_STATUS.CONFIGURATION_ERROR
        : CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE;
    } else {
      download = CAPABILITY_STATUS.READY;
    }

    const dimensions = {
      toolAvailability: aggregateStatus([processingStatus, verificationStatus]),
      providerConfiguration,
      formatDiscovery,
      download,
      processing: processingStatus,
      verification: verificationStatus,
    };

    // The provider's own status reflects provider-specific dimensions only; tool/processing and
    // verification are global. A provider that can describe media but not download it is
    // "partially configured", not "ready".
    const ownStatus = aggregateStatus([providerConfiguration, formatDiscovery, download]);
    const status = ownStatus === CAPABILITY_STATUS.NOT_SUPPORTED && metadataOk
      ? CAPABILITY_STATUS.PARTIALLY_CONFIGURED
      : ownStatus;
    const notes = [];
    if (download === CAPABILITY_STATUS.READY) notes.push('Downloads are available for this platform.');
    else if (download === CAPABILITY_STATUS.NOT_SUPPORTED) notes.push('Downloads are not offered for this platform on this deployment.');
    else if (download === CAPABILITY_STATUS.CONFIGURATION_ERROR) notes.push('Downloads fail because the media tooling is misconfigured.');
    else if (download === CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE) notes.push('Downloads are temporarily unavailable.');
    if (metadataOk && download !== CAPABILITY_STATUS.READY) notes.push('Media details can still be read, so the app runs in description-only mode.');
    notes.push(...(provider.limitations ?? []));

    return {
      platform: provider.platform,
      displayName: provider.displayName,
      enabled: provider.enabled !== false,
      status,
      statusLabel: CAPABILITY_STATUS_LABELS[status],
      dimensions,
      dimensionLabels: Object.fromEntries(
        Object.entries(dimensions).map(([key, value]) => [key, CAPABILITY_STATUS_LABELS[value]]),
      ),
      metadata: metadataOk,
      notes,
    };
  });

  const downloadAvailable = providerReports.some((provider) => provider.dimensions.download === CAPABILITY_STATUS.READY);
  const storageReady = storage?.ready === true && storage?.meetsMinimum !== false;
  const workerHealthy = worker ? worker.healthy !== false : true;
  // `running: false` means the worker is intentionally not started (e.g. the doctor script);
  // a running-but-unhealthy worker is a temporary problem.
  const workerNotRunning = worker?.running === false;

  const pipeline = {
    queue: workerNotRunning
      ? CAPABILITY_STATUS.NOT_SUPPORTED
      : workerHealthy
        ? CAPABILITY_STATUS.READY
        : CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE,
    storage: storageReady ? CAPABILITY_STATUS.READY : CAPABILITY_STATUS.CONFIGURATION_ERROR,
    downloadAvailable: downloadAvailable ? CAPABILITY_STATUS.READY : CAPABILITY_STATUS.PARTIALLY_CONFIGURED,
  };

  const overall = aggregateStatus([...Object.values(pipeline), ...providerReports.map((provider) => provider.status)]);
  const summary = !downloadAvailable
    ? 'This server can describe media but cannot download it. Enable the media engine (ENABLE_YTDLP=true) and install yt-dlp to turn downloads on.'
    : overall === CAPABILITY_STATUS.READY
      ? 'All configured capabilities are working.'
      : 'Downloads are available, but some capabilities are limited. See the details below.';

  return {
    checkedAt: now.toISOString(),
    overall,
    overallLabel: CAPABILITY_STATUS_LABELS[overall],
    summary,
    downloadAvailable,
    tools,
    pipeline,
    providers: providerReports,
    encoders: media?.encoders ?? null,
  };
}
