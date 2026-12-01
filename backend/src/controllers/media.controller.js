import { sendSuccess } from '../utils/api-response.js';

export function createMediaController({ metadataService }) {
  return {
    /** POST /api/media/inspect — metadata + real format catalogue, nothing more. */
    async inspect(req, res) {
      const { url } = req.validatedBody;
      const controller = new AbortController();
      const onClose = () => controller.abort(new Error('Client disconnected'));
      req.on('close', onClose);

      try {
        const result = await metadataService.inspect(url, { signal: controller.signal });
        sendSuccess(res, result);
      } finally {
        req.off('close', onClose);
      }
    },
  };
}
