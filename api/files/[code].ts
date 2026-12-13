import { cleanupExpiredFiles, purgeSingleFileRecord } from '../../server/cleanup.js';
import { getSql } from '../../server/db.js';
import { getRemainingTtlSeconds, isFileExpired } from '../../server/expiration.js';
import { getExtension, isInlinePreviewableImage } from '../../server/fileValidation.js';
import {
  type ApiRequest,
  type ApiResponse,
  FILE_CODE_REGEX,
  checkRateLimit,
  getRouteParam,
  normalizeFileCode,
  sendJson,
} from '../../server/http.js';
import { createPresignedGetUrl } from '../../server/storage.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  const rl = await checkRateLimit({
    req,
    bucket: 'files:read',
    limit: 120,
    windowSeconds: 60,
  });
  if (!rl.allowed) {
    return sendJson(
      res,
      429,
      { error: 'Too many requests. Please slow down.' },
      { 'Retry-After': String(rl.retryAfterSeconds) }
    );
  }

  const rawCode = getRouteParam(req, 'code');
  const canonicalCode = normalizeFileCode(rawCode);
  if (!canonicalCode || !FILE_CODE_REGEX.test(canonicalCode)) {
    return sendJson(res, 400, {
      error: 'Invalid code. File sharing codes are 6 to 12 alphanumeric characters (e.g. $ABC123 or #ABC123).',
    });
  }

  const sql = getSql();

  try {
    // Run throttled expired-file cleanup in the background
    await cleanupExpiredFiles({ limit: 25 }).catch((e) => {
      console.warn('Opportunistic cleanup warning:', e);
    });

    const rows = (await sql`
      SELECT id, code, file_name, file_size, file_type, storage_path, status, created_at, expires_at
      FROM public.shared_files
      WHERE code = ${canonicalCode}
      LIMIT 1
    `) as Array<{
      id: string;
      code: string;
      file_name: string;
      file_size: number | string;
      file_type: string;
      storage_path: string;
      status: string;
      created_at: string;
      expires_at: string | null;
    }>;

    const record = rows[0];
    if (!record) {
      return sendJson(res, 404, { error: 'File not found.' });
    }

    if (isFileExpired(record.expires_at)) {
      await purgeSingleFileRecord(record.id, record.storage_path);
      return sendJson(res, 404, {
        error: 'This file has expired and has been removed.',
      });
    }

    if (record.status !== 'ready') {
      return sendJson(res, 404, { error: 'File upload is not complete.' });
    }

    // For expiring files, ensure signed URLs cannot outlive the file's expiration timestamp
    const remainingSeconds = getRemainingTtlSeconds(record.expires_at);
    if (remainingSeconds !== null && remainingSeconds <= 0) {
      await purgeSingleFileRecord(record.id, record.storage_path);
      return sendJson(res, 404, {
        error: 'This file has expired and has been removed.',
      });
    }

    const downloadExpiresIn =
      remainingSeconds !== null ? Math.max(1, Math.min(300, remainingSeconds)) : 300;
    const previewExpiresIn =
      remainingSeconds !== null ? Math.max(1, Math.min(3600, remainingSeconds)) : 3600;

    const downloadUrl = await createPresignedGetUrl({
      key: record.storage_path,
      fileName: record.file_name,
      contentType: record.file_type || 'application/octet-stream',
      disposition: 'attachment',
      expiresInSeconds: downloadExpiresIn,
    });

    const ext = getExtension(record.file_name);
    // Disable inline previews for SVG to prevent active-content execution
    const previewUrl = isInlinePreviewableImage(ext)
      ? await createPresignedGetUrl({
          key: record.storage_path,
          fileName: record.file_name,
          contentType: record.file_type || 'application/octet-stream',
          disposition: 'inline',
          expiresInSeconds: previewExpiresIn,
        })
      : null;

    return sendJson(res, 200, {
      file: {
        id: record.id,
        code: record.code,
        file_name: record.file_name,
        file_size: Number(record.file_size),
        file_type: record.file_type,
        created_at: record.created_at,
        expires_at: record.expires_at,
      },
      downloadUrl,
      previewUrl,
    });
  } catch (err) {
    console.error('GET /api/files/[code] error:', err);
    return sendJson(res, 500, { error: 'Could not reach the database. Please try again.' });
  }
}
