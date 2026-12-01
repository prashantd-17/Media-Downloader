import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures');

/**
 * Local HTTP origin used by integration tests as an "authorized source".
 * It can serve real bytes, trickle bytes (for cancellation), truncate, fail or redirect —
 * everything the download client must handle — without touching the public internet.
 */
export async function startMediaServer() {
  const videoBytes = await fs.promises.readFile(path.join(FIXTURES, 'sample-video-only.mp4'));
  const audioBytes = await fs.promises.readFile(path.join(FIXTURES, 'sample-audio.m4a'));
  const avBytes = await fs.promises.readFile(path.join(FIXTURES, 'sample-av.mp4'));
  const junkBytes = Buffer.from('this is definitely not a media file');

  let port;
  const routes = {
    '/video.mp4': () => ({ body: videoBytes, type: 'video/mp4' }),
    '/audio.m4a': () => ({ body: audioBytes, type: 'audio/mp4' }),
    '/av.mp4': () => ({ body: avBytes, type: 'video/mp4' }),
    '/junk.mp4': () => ({ body: junkBytes, type: 'video/mp4' }),
    '/redirect': () => ({ redirect: '/av.mp4' }),
    '/offsite-redirect': () => ({ redirect: 'http://169.254.169.254/latest/meta-data' }),
    '/missing': () => ({ status: 404, body: 'not found' }),
    '/empty': () => ({ body: Buffer.alloc(0), type: 'video/mp4' }),
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const handler = routes[url.pathname];

    if (url.pathname === '/slow.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(avBytes.length) });
      let offset = 0;
      const chunk = Math.ceil(avBytes.length / 10);
      const timer = setInterval(() => {
        if (offset >= avBytes.length) {
          clearInterval(timer);
          res.end();
          return;
        }
        res.write(avBytes.subarray(offset, offset + chunk));
        offset += chunk;
      }, 120);
      req.on('close', () => clearInterval(timer));
      return;
    }

    if (!handler) {
      res.writeHead(404).end('unknown route');
      return;
    }
    const result = handler();
    if (result.redirect) {
      res.writeHead(302, { location: result.redirect }).end();
      return;
    }
    if (result.status) {
      res.writeHead(result.status).end(result.body ?? '');
      return;
    }
    res.writeHead(200, { 'content-type': result.type, 'content-length': String(result.body.length) });
    res.end(result.body);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;

  return {
    origin,
    server,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
