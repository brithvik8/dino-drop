import { cleanupExpiredFiles } from '../../server/cleanup.js';
import {
  type ApiRequest,
  type ApiResponse,
  getHeader,
  sendJson,
  timingSafeEqualStrings,
} from '../../server/http.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  const cronSecret = process.env.CRON_SECRET;
  const isHostedOrProd =
    process.env.VERCEL === '1' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.VERCEL_ENV === 'preview' ||
    process.env.NODE_ENV === 'production';

  if (cronSecret) {
    const auth = getHeader(req, 'authorization') || '';
    const expected = `Bearer ${cronSecret}`;
    if (!timingSafeEqualStrings(auth, expected)) {
      return sendJson(res, 401, { error: 'Unauthorized.' });
    }
  } else if (isHostedOrProd) {
    return sendJson(res, 503, { error: 'CRON_SECRET is not configured.' });
  }

  try {
    let deletedFiles = 0;
    let deletedStorageObjects = 0;
    let deletedRateLimits = 0;
    let deletedOrphanedStagingObjects = 0;

    for (let batch = 0; batch < 5; batch++) {
      const r = await cleanupExpiredFiles({ force: true, limit: 500 });
      deletedFiles += r.deletedFiles;
      deletedStorageObjects += r.deletedStorageObjects;
      deletedRateLimits += r.deletedRateLimits;
      deletedOrphanedStagingObjects += r.deletedOrphanedStagingObjects;
      if (r.deletedFiles < 500) break;
    }

    return sendJson(res, 200, {
      ok: true,
      deletedFiles,
      deletedStorageObjects,
      deletedRateLimits,
      deletedOrphanedStagingObjects,
    });
  } catch (err) {
    console.error('/api/cron/cleanup error:', err);
    return sendJson(res, 500, { error: 'Cleanup failed.' });
  }
}
