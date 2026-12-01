import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { contentDisposition } from '../utils/file-names.js';
import { sendSuccess } from '../utils/api-response.js';
import { assertAccessToken, readAccessToken } from '../validators/media.validator.js';

export function createJobsController({ jobService, events, logger }) {
  return {
    /** POST /api/jobs */
    async create(req, res) {
      const { url, formatId } = req.validatedBody;
      const { job, accessToken } = await jobService.createJob({ url, formatId }, { requestId: req.id });
      // 202: the job is accepted and queued; nothing has been claimed to have completed yet.
      sendSuccess(res, { jobId: job.id, status: job.status, accessToken, job }, 202);
    },

    /** GET /api/jobs/:jobId */
    async get(req, res) {
      const token = assertAccessToken(readAccessToken(req));
      sendSuccess(res, jobService.getJobForClient(req.params.jobId, token));
    },

    /**
     * GET /api/jobs/:jobId/events — Server-Sent Events.
     * Emits the current state immediately, then every real transition until the client leaves.
     */
    async stream(req, res) {
      const token = assertAccessToken(readAccessToken(req));
      const jobId = req.params.jobId;

      // Authorization first: an SSE endpoint must not leak whether a job exists.
      const current = jobService.getJobForClient(jobId, token);

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('retry: 3000\n\n');

      const send = (payload) => {
        res.write(`event: ${payload.type ?? 'state'}\ndata: ${JSON.stringify(payload)}\n\n`);
      };
      send({ type: 'state', job: current, at: new Date().toISOString() });

      const subscription = events.subscribe(jobId, (payload) => {
        try {
          send(payload);
        } catch (error) {
          logger?.warn?.('sse write failed', { jobId, message: error.message });
        }
      });

      // Replay the newest event if it arrived between the initial read and subscription.
      if (subscription.last && subscription.last.job?.updatedAt !== current.updatedAt) {
        send(subscription.last);
      }

      const heartbeat = setInterval(() => {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      }, 15_000);
      heartbeat.unref?.();

      const cleanup = () => {
        clearInterval(heartbeat);
        subscription.unsubscribe();
      };
      req.on('close', cleanup);
      req.on('error', cleanup);
    },

    /** DELETE /api/jobs/:jobId */
    async cancel(req, res) {
      const token = assertAccessToken(readAccessToken(req));
      const job = await jobService.cancelJob(req.params.jobId, token);
      sendSuccess(res, job);
    },

    /** GET /api/jobs/:jobId/download */
    async download(req, res) {
      const token = assertAccessToken(readAccessToken(req));
      const file = await jobService.getDownload(req.params.jobId, token);
      const jobId = req.params.jobId;

      res.setHeader('Content-Type', file.contentType);
      res.setHeader('Content-Disposition', contentDisposition(file.fileName));
      res.setHeader('Content-Length', String(file.sizeBytes));
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('x-job-id', jobId);

      const range = parseRange(req.get('range'), file.sizeBytes);
      if (range) {
        res.status(206);
        res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${file.sizeBytes}`);
        res.setHeader('Content-Length', String(range.end - range.start + 1));
        await pipeline(fs.createReadStream(file.path, { start: range.start, end: range.end }), res);
        return;
      }

      await pipeline(fs.createReadStream(file.path), res);
      logger?.info?.('download served', { jobId, bytes: file.sizeBytes });
    },

  };
}

function parseRange(header, size) {
  if (typeof header !== 'string') return null;
  const match = header.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return null;
  let start = rawStart === '' ? size - Number(rawEnd) : Number(rawStart);
  let end = rawEnd === '' ? size - 1 : Number(rawEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  start = Math.max(0, start);
  end = Math.min(size - 1, end);
  if (start > end) return null;
  return { start, end };
}
