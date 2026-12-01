# API contract

Base path: `/api`. Every JSON response uses one envelope.

```json
{ "success": true,  "data": { } }
{ "success": false, "error": { "code": "INVALID_URL", "message": "…", "details": {}, "requestId": "…" } }
```

`x-request-id` is accepted on requests (the SPA sends one) and echoed on responses; it is also
included in error payloads, so a user-visible error maps to exactly one log line.

Status codes are meaningful, not decorative: `400` malformed input (including a missing or
malformed token, reported as a field error), `403` token present but not this job's, `404` unknown job
or route, `409` state conflict (not ready / not cancellable), `410 JOB_EXPIRED`, `413` payload too
large, `422` semantically rejected (unknown format, unsupported capability), `429 RATE_LIMITED`
(with `Retry-After`), `503` not ready (FFmpeg/storage/worker unavailable).

## Discovery

### `GET /api`

Service metadata and the route list.

### `GET /api/health`

Liveness plus a full capability report. Always `200` while the process is alive.

```json
{
  "success": true,
  "data": {
    "status": "ok",
    "service": "mediadock-api",
    "version": "2.0.0",
    "environment": "production",
    "uptimeSeconds": 128,
    "checks": {
      "api":     { "status": "ok" },
      "worker":  { "running": true, "healthy": true, "queue": { "driver": "memory", "concurrency": 2, "active": 0, "queued": 0, "completed": 3, "failed": 0 }, "cleanup": { "running": true, "lastRunAt": "…" } },
      "ffmpeg":  { "available": true, "version": "ffmpeg version 6.1" },
      "ffprobe": { "available": true, "version": "ffprobe version 6.1" },
      "storage": { "ready": true, "freeBytes": 12000000000, "minFreeBytes": 209715200, "meetsMinimum": true },
      "mediaEngine": { "enabled": true, "available": true, "version": "2026.11.23", "reason": null }
    },
    "providers": [
      {
        "platform": "youtube", "displayName": "YouTube", "enabled": true,
        "metadata": true, "metadataSource": "youtube-oembed",
        "formatDiscovery": true, "download": true, "audioOnly": true, "merge": true,
        "limitations": ["DRM-protected content is never accessed."]
      }
    ],
    "capabilities": {
      "overall": "ready", "overallLabel": "Ready",
      "summary": "All configured capabilities are working.",
      "downloadAvailable": true,
      "tools": [
        { "name": "FFmpeg", "status": "ready", "version": "6.1", "detail": "Installed and executable." },
        { "name": "FFprobe", "status": "ready", "version": "6.1", "detail": "Installed and executable." },
        { "name": "Media engine (yt-dlp)", "status": "ready", "version": "2026.11.23", "detail": "Installed and executable." }
      ],
      "pipeline": { "queue": "ready", "storage": "ready", "downloadAvailable": "ready" },
      "providers": [
        {
          "platform": "youtube", "displayName": "YouTube", "enabled": true,
          "status": "ready", "statusLabel": "Ready",
          "dimensions": {
            "toolAvailability": "ready", "providerConfiguration": "ready", "formatDiscovery": "ready",
            "download": "ready", "processing": "ready", "verification": "ready"
          },
          "metadata": true, "notes": ["Downloads are available for this platform."]
        }
      ],
      "encoders": ["aac", "libmp3lame", "libopus", "libvorbis", "libx264", "libvpx-vp9"]
    },
    "downloadAvailable": true,
    "limits": { "maxFileSizeBytes": 536870912, "maxJobDurationMs": 900000, "jobTtlMs": 1800000, "concurrency": 2 },
    "jobs": { "total": 3, "byStatus": { "completed": 3 } }
  }
}
```

**The UI derives every capability badge from this endpoint.** If `download` is `false`, the
interface says so — it does not offer a button that would fail.

The `capabilities` block exists because "the binary is installed" is not the same claim as "a
download will succeed". Six dimensions are reported independently, each with one of five statuses:

| Dimension | Question it answers |
| --- | --- |
| `toolAvailability` | Are FFmpeg, FFprobe and the media engine installed *and runnable*? |
| `providerConfiguration` | Does the provider have everything it needs to be attempted? |
| `formatDiscovery` | Can real, downloadable formats be enumerated right now? |
| `download` | Can bytes actually be fetched for a chosen format? |
| `processing` | Can this server turn those bytes into the requested file? |
| `verification` | Can the result be probed and proven before it is handed over? |

Statuses: `ready`, `partially_configured`, `temporarily_unavailable`, `not_supported`,
`configuration_error`. A metadata-only deployment therefore reports `download: not_supported`,
`processing: ready` and `downloadAvailable: false` — instead of claiming everything is fine.

### `GET /api/health/ready`

`200` when the service can accept jobs, `503` with the failing checks otherwise. Use this for
orchestrator readiness probes; use `/api/health` for liveness.

## Inspection

### `POST /api/media/inspect`

```json
{ "url": "https://www.youtube.com/watch?v=aqz-KE-bpKQ" }
```

Returns what the source actually exposes — never a client-side quality ladder:

```json
{
  "success": true,
  "data": {
    "platform": "youtube", "platformLabel": "YouTube", "contentId": "aqz-KE-bpKQ",
    "kind": "video", "canonicalUrl": "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    "title": "…", "author": "…", "thumbnail": "https://…", "duration": 372,
    "metadataSource": "youtube-oembed",
    "formats": [
      {
        "id": "yt:137+140", "kind": "video+audio",
        "container": "mp4", "extension": "mp4", "sourceContainer": "webm",
        "label": "1080p · MP4 · Video + sound", "qualityLabel": "1080p",
        "resolution": { "width": 1920, "height": 1080, "label": "1080p" },
        "videoCodec": "h264", "audioCodec": "opus", "fps": 30, "bitrateKbps": 2500,
        "fileSizeBytes": 104857600, "fileSizeIsEstimate": false,
        "hasAudio": true, "videoOnly": false, "downloadable": true, "requiresMux": true,
        "audioTranscode": true, "audioTarget": "aac",
        "streams": { "video": "137", "audio": "251" },
        "audioOutput": null, "qualityRank": 1080000,
        "notes": ["Picture and sound are combined when the file is ready — the picture is never re-encoded.", "Sound is prepared on the server so the file plays everywhere."]
      }
    ],
    "audioOptions": [
      { "id": "yt:140", "kind": "audio", "container": "m4a", "extension": "m4a", "audioOutput": "m4a", "audioTranscode": false, "…": "…" },
      { "id": "yt:140|mp3", "kind": "audio", "container": "mp3", "extension": "mp3", "audioOutput": "mp3", "audioTranscode": true, "audioTarget": "mp3", "…": "…" }
    ],
    "formatSummary": { "videoCount": 5, "audioCount": 2, "hasDownloadable": true, "maxHeight": 1080, "audioOnlyAvailable": true },
    "capabilities": { "platform": "youtube", "…": "…", "canCreateJob": true },
    "limitations": ["…"],
    "downloadable": true,
    "discovery": { "status": "ok", "category": null, "retryable": false, "retryAfterSec": null },
    "cached": false,
    "cacheAgeMs": 0,
    "metadataError": null,
    "inspectedAt": "2026-01-01T00:00:00.000Z"
  }
}
```

Rules the backend enforces and the UI depends on:

* `null` means "the source did not tell us" — duration, size, codecs and resolutions are never
  guessed.
* `downloadable: false` is a first-class answer, not an error. A platform with no authorized
  download path on this deployment returns `422 UNSUPPORTED_CAPABILITY` with
  `details.capabilities.download === false` and a `limitations` entry explaining why.
* `container` is the container the finished file will have, decided from the **real codecs**
  (`media-plan`): H.264 + Opus → MP4 with the audio converted (`audioTranscode: true`,
  `audioTarget: "aac"`); VP9 + Opus → WebM untouched. `sourceContainer` says where the streams
  actually came from. Nothing ever relies on `-strict -2` to force an illegal codec/container pair.
* `streams` lists the exact source selectors. Video and audio are downloaded separately and merged
  by the server whenever `requiresMux` is true, so an audio-only intermediate can never be promoted
  to the final file (that failure surfaces as `SOURCE_NO_VIDEO`).
* `UNSUPPORTED_URL` (unknown host) and `UNSUPPORTED_PROVIDER` (known but disabled) are distinct
  codes so the UI can explain the difference.
* `discovery` is the machine-readable outcome of stream discovery. `status: "failed"` means the
  catalogue could not be built and `category` says why — one of `RATE_LIMITED`, `NETWORK_ERROR`,
  `EXTRACTION_FAILED`, `PLAYER_CHALLENGE_FAILED`, `VIDEO_UNAVAILABLE`, `UNSUPPORTED_CONTENT`,
  `EXTRACTION_TIMEOUT`, `EMPTY_FORMATS`, `PROCESS_FAILED`. It is never cached, so a retry re-asks the
  platform. `retryAfterSec` is present only when the platform stated a wait.
* `cached` / `cacheAgeMs` describe a short-lived server-side reuse of a **successful** inspection for
  the same platform + content id (`INSPECT_CACHE_TTL_MS`, default 120 s). The cached catalogue carries
  format ids only — never signed media URLs — so a download always re-resolves its URL from the
  platform at the moment it starts.
* A job request against media whose discovery failed answers `503` with
  `error.code: "RATE_LIMITED"` (or the relevant category) and a `Retry-After` header when the
  platform supplied one, instead of the generic `UNSUPPORTED_URL`.
* Partial metadata is reported through `metadataError` while still returning real format data.

## Jobs

### `POST /api/jobs`

```json
{ "url": "https://www.youtube.com/watch?v=aqz-KE-bpKQ", "formatId": "yt:137+bestaudio" }
```

`202 Accepted` with the capability token that authorizes every later call:

```json
{ "success": true, "data": { "jobId": "job_mx4…", "status": "queued", "accessToken": "…", "job": { } } }
```

* `formatId` must come from a prior inspect; otherwise `422 INVALID_FORMAT` with
  `details.available` listing the ids that are actually offered.
* The token is a per-job secret, sent as `x-job-token` (or `?token=` for `EventSource`, which cannot
  set headers). A missing or malformed token → `400 VALIDATION_ERROR` with
  `details[0].field === "token"`; a well-formed but wrong token → `403 JOB_ACCESS_DENIED`; a malformed job id →
  `400 VALIDATION_ERROR` with `details[0].field === "jobId"`; unknown job →
  `404 JOB_NOT_FOUND`. Tokens are stored hashed, never in plain text.
* Queue saturation → `429 QUEUE_SATURATED` rather than an unbounded backlog.

### `GET /api/jobs/:jobId`

Current state. Send `x-job-token`. `data` is the job:

```json
{
  "id": "job_mx4…", "status": "downloading", "stage": "downloading",
      "stageLabel": "Downloading from source", "statusLabel": "Downloading from source",
  "progress": { "percent": 42, "bytes": 1200000, "totalBytes": 4800000 },
  "platform": "youtube", "title": "…", "formatId": "yt:137+bestaudio",
  "format": { "id": "yt:137+bestaudio", "kind": "video+audio", "label": "1080p · muxed", "container": "mp4", "resolution": { "width": 1920, "height": 1080, "label": "1080p" }, "fileSizeBytes": 104857600 },
  "createdAt": "…", "updatedAt": "…", "startedAt": "…", "completedAt": null, "expiresAt": null,
  "attempts": 1, "error": null, "verification": null, "output": null,
  "actions": { "canCancel": true, "canDownload": false },
  "history": [ { "at": "…", "status": "downloading", "message": "Downloading" } ]
}
```

Lifecycle: `queued → validating → inspecting → downloading → processing → merging → verifying →
completed`, or `failed` / `cancelled` at any point. `progress.percent` is measured, never simulated;
`bytes`/`totalBytes` are `null` when the source does not report them.

### `GET /api/jobs/:jobId/events`

Server-Sent Events. `text/event-stream`, `event: state` frames carrying the same job object, an
initial frame with the current state, `retry: 3000`, and a comment heartbeat every 15 s. The stream
closes when the job reaches a terminal state. The client falls back to polling
(`GET /api/jobs/:jobId` every 1.5 s) if the stream cannot be established.

```
retry: 3000

event: state
data: {"type":"state","at":"…","job":{ }}
```

### `GET /api/jobs/:jobId/download`

Serves the finished file. `200` with `Content-Disposition: attachment`, or `206 Partial Content` when
`Range` is supplied (`Accept-Ranges: bytes`, `Content-Range` set) so players can seek.

Errors: `404` unknown job, `403` bad token, `409 JOB_NOT_COMPLETE`, `410 JOB_EXPIRED`,
`413 FILE_TOO_LARGE` when the artifact exceeds the configured ceiling.

The SPA fetches the blob with the token in a header and saves it locally, so the token never appears
in a URL that could be logged by a proxy.

### `DELETE /api/jobs/:jobId`

Cancels a queued or running job: aborts the work in progress and deletes its partial files. Returns
the terminal job object (`status: "cancelled"`, `actions.canCancel === false`).

`409 JOB_NOT_CANCELLABLE` when the job already finished — a completed file is removed by the TTL
sweeper (`JOB_TTL_MS`) rather than by a cancel call.

## Error codes

| Code | HTTP | Meaning |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | Body/query failed schema validation. `details` lists field errors. |
| `INVALID_URL` | 400 | Not a usable http(s) URL. |
| `UNSUPPORTED_URL` | 422 | Host is not a supported platform. |
| `UNSUPPORTED_PROVIDER` | 422 | Platform known but its adapter is disabled on this deployment. |
| `UNSUPPORTED_CAPABILITY` | 422 | Platform cannot do what was asked (Instagram downloads). |
| `INVALID_FORMAT` | 422 | `formatId` was not offered; `details.available` lists valid ids. |
| `JOB_NOT_FOUND` | 404 | Unknown job id (or expired and swept). |
| `JOB_ACCESS_DENIED` | 403 | Token is valid in shape but does not belong to this job. |
| `JOB_NOT_COMPLETE` | 409 | Download requested before completion. |
| `JOB_NOT_CANCELLABLE` | 409 | Cancel requested for a finished job (completed/failed/cancelled). |
| `JOB_EXPIRED` | 410 | TTL passed; files were deleted. |
| `FILE_TOO_LARGE` | 413 | Exceeds `MAX_FILE_SIZE_BYTES`. |
| `STORAGE_FULL` | 503 | Free space below the reserve. |
| `FFMPEG_UNAVAILABLE` / `FFMPEG_FAILED` | 503 / 500 | Media tooling missing or the pipeline failed. `details.stage` says which stage. |
| `SOURCE_NO_VIDEO` | — (job error) | The downloaded source had no video stream, e.g. a provider that advertised a video but served audio. The job fails before producing a file. |
| `SOURCE_NO_AUDIO` | — (job error) | The source has no audio track although the chosen format promised sound. |
| `VERIFY_NO_VIDEO` / `VERIFY_NO_AUDIO` / `VERIFY_TRUNCATED` | — (job error) | The finished file failed verification. The bad output is deleted and the job is reported as failed with diagnostics. |
| `PROVIDER_UNAVAILABLE` | 503 | Source unreachable or rate-limited upstream. |
| `QUEUE_SATURATED` | 429 | Too many queued jobs. |
| `RATE_LIMITED` | 429 | Per-IP limit; `Retry-After` present. |
| `WORKER_RESTARTED` | — | Job state after a process restart; the job is failed, not resumed silently. |
| `ENGINE_UNAVAILABLE` | — (job error) | The media engine (yt-dlp) could not be started. `details.osCode` carries the OS error (`ENOENT`, `EPERM`, …) and `details.hint` the fix. Never retried. |
| `ENGINE_CONFIGURATION` | — (job error) | `YTDLP_PATH` points at something that cannot be executed directly (for example a Windows `.cmd` shim). `details.hint` names the supported alternative. |
| `ENGINE_NOT_CONFIGURED` | — (job error) | No engine path is configured at all. |
| `STORAGE_UNAVAILABLE` | 503 | The job directory could not be created, measured, or has too little free space. |
| `INTERNAL_ERROR` | 500 | Unexpected failure. `details.stage` says where the job stopped; the full cause and stack are logged server-side with the job id and request id — never sent to the browser. |
