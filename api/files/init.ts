import crypto from 'node:crypto';
import { cleanupExpiredFiles, purgeSingleFileRecord } from '../../server/cleanup.js';
import { getSql } from '../../server/db.js';
import { sanitizeStorageFileName, validateFileMetadata } from '../../server/fileValidation.js';
import {
  type ApiRequest,
  type ApiResponse,
  FILE_CODE_REGEX,
  PayloadTooLargeError,
  checkRateLimit,
  generatePrivateToken,
  generateRandomCode,
  hashPrivateToken,
  normalizeFileCode,
  readJsonBody,
  sendJson,
} from '../../server/http.js';
import { createPresignedPutUrl } from '../../server/storage.js';

// Default 4 GiB cap leaves safe headroom below Neon Free plan's 5 GB Object Storage limit
const DEFAULT_MAX_TOTAL_STORAGE_BYTES = 4 * 1024 * 1024 * 1024;

function getMaxTotalStorageBytes(): number {
  const configured = Number(process.env.MAX_TOTAL_STORAGE_BYTES);
  if (Number.isFinite(configured) && configured > 0) {
    return configured;
  }
  return DEFAULT_MAX_TOTAL_STORAGE_BYTES;
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  const rl = await checkRateLimit({
    req,
    bucket: 'files:init',
    limit: 10,
    windowSeconds: 60,
  });
  if (!rl.allowed) {
    return sendJson(
      res,
      429,
      { error: 'Too many upload attempts. Please wait a minute and try again.' },
      { 'Retry-After': String(rl.retryAfterSeconds) }
    );
  }

  let body: {
    fileName?: unknown;
    fileSize?: unknown;
    fileType?: unknown;
    customCode?: unknown;
  };
  try {
    body = await readJsonBody(req, 32_768);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return sendJson(res, 413, { error: err.message });
    }
    return sendJson(res, 400, { error: 'Invalid JSON request body.' });
  }

  const metaValidation = validateFileMetadata({
    fileName: body.fileName,
    fileSize: body.fileSize,
    fileType: body.fileType,
  });

  if (!metaValidation.valid) {
    return sendJson(res, 400, { error: metaValidation.error });
  }

  const customRaw = typeof body.customCode === 'string' ? body.customCode.trim() : '';
  let requestedCode: string | null = null;
  if (customRaw) {
    const canonical = normalizeFileCode(customRaw);
    if (!FILE_CODE_REGEX.test(canonical)) {
      return sendJson(res, 400, {
        error: 'Custom code must be 6 to 12 alphanumeric characters (e.g. $ABC123 or ABC123).',
      });
    }
    requestedCode = canonical;
  }

  const sql = getSql();

  try {
    // Run throttled background cleanup of expired files & stale pending uploads
    await cleanupExpiredFiles({ limit: 25 }).catch((e) => {
      console.warn('Opportunistic cleanup warning:', e);
    });

    // Enforce global storage quota to protect Neon Free plan 5 GB limit
    const maxTotalBytes = getMaxTotalStorageBytes();
    const usageRows = (await sql`
      SELECT COALESCE(SUM(file_size), 0)::bigint AS total_bytes
      FROM public.shared_files
    `) as Array<{ total_bytes: string | number }>;
    let totalBytes = Number(usageRows[0]?.total_bytes ?? 0);

    if (totalBytes + metaValidation.fileSize > maxTotalBytes) {
      await cleanupExpiredFiles({ force: true, limit: 200 }).catch(() => {});
      const recheckRows = (await sql`
        SELECT COALESCE(SUM(file_size), 0)::bigint AS total_bytes
        FROM public.shared_files
      `) as Array<{ total_bytes: string | number }>;
      totalBytes = Number(recheckRows[0]?.total_bytes ?? 0);

      if (totalBytes + metaValidation.fileSize > maxTotalBytes) {
        return sendJson(res, 507, {
          error: 'Temporary storage capacity limit reached. Please try again later.',
        });
      }
    }

    const uploadToken = generatePrivateToken();
    const uploadTokenHash = hashPrivateToken(uploadToken);
    const sanitizedName = sanitizeStorageFileName(metaValidation.fileName);

    let allocatedRow: {
      id: string;
      code: string;
      storage_path: string;
      expires_at: string;
    } | null = null;

    if (requestedCode) {
      // Purge specifically if the requested code belongs to an expired or abandoned pending record
      const existing = (await sql`
        SELECT id, storage_path, status, expires_at, created_at
        FROM public.shared_files
        WHERE code = ${requestedCode}
        LIMIT 1
      `) as Array<{
        id: string;
        storage_path: string;
        status: string;
        expires_at: string;
        created_at: string;
      }>;

      if (existing[0]) {
        const rec = existing[0];
        const isExpired = new Date(rec.expires_at).getTime() <= Date.now();
        const isStalePending =
          rec.status === 'pending' &&
          Date.now() - new Date(rec.created_at).getTime() > 15 * 60 * 1000;

        if (isExpired || isStalePending) {
          await purgeSingleFileRecord(rec.id, rec.storage_path);
        } else {
          return sendJson(res, 409, {
            error: `Code "${requestedCode}" is already in use. Please choose another code.`,
          });
        }
      }

      const cleanCode = requestedCode.slice(1);
      // Upload to a staging prefix; complete.ts promotes to immutable uploads/ key
      const stagingPath = `pending/${cleanCode}/${crypto.randomUUID()}-${sanitizedName}`;
      const inserted = (await sql`
        INSERT INTO public.shared_files (
          code,
          file_name,
          file_size,
          file_type,
          storage_path,
          status,
          upload_token_hash,
          expires_at
        )
        VALUES (
          ${requestedCode},
          ${metaValidation.fileName},
          ${metaValidation.fileSize},
          ${metaValidation.resolvedMime},
          ${stagingPath},
          'pending',
          ${uploadTokenHash},
          now() + interval '24 hours'
        )
        ON CONFLICT (code) DO NOTHING
        RETURNING id, code, storage_path, expires_at
      `) as Array<{
        id: string;
        code: string;
        storage_path: string;
        expires_at: string;
      }>;

      if (inserted.length === 0) {
        return sendJson(res, 409, {
          error: `Code "${requestedCode}" is already in use. Please choose another code.`,
        });
      }

      allocatedRow = inserted[0];
    } else {
      for (let attempt = 0; attempt < 10; attempt++) {
        const cleanCode = generateRandomCode(6);
        const candidateCode = `$${cleanCode}`;
        const stagingPath = `pending/${cleanCode}/${crypto.randomUUID()}-${sanitizedName}`;

        const inserted = (await sql`
          INSERT INTO public.shared_files (
            code,
            file_name,
            file_size,
            file_type,
            storage_path,
            status,
            upload_token_hash,
            expires_at
          )
          VALUES (
            ${candidateCode},
            ${metaValidation.fileName},
            ${metaValidation.fileSize},
            ${metaValidation.resolvedMime},
            ${stagingPath},
            'pending',
            ${uploadTokenHash},
            now() + interval '24 hours'
          )
          ON CONFLICT (code) DO NOTHING
          RETURNING id, code, storage_path, expires_at
        `) as Array<{
          id: string;
          code: string;
          storage_path: string;
          expires_at: string;
        }>;

        if (inserted.length > 0) {
          allocatedRow = inserted[0];
          break;
        }
      }

      if (!allocatedRow) {
        return sendJson(res, 503, {
          error: 'Could not generate a unique sharing code. Please try again.',
        });
      }
    }

    try {
      const uploadUrl = await createPresignedPutUrl({
        key: allocatedRow.storage_path,
        contentType: metaValidation.resolvedMime,
        contentLength: metaValidation.fileSize,
        expiresInSeconds: 300,
      });

      return sendJson(res, 201, {
        code: allocatedRow.code,
        uploadUrl,
        uploadToken,
        contentType: metaValidation.resolvedMime,
        expiresAt: allocatedRow.expires_at,
      });
    } catch (signErr) {
      await purgeSingleFileRecord(allocatedRow.id, allocatedRow.storage_path).catch(() => {});
      throw signErr;
    }
  } catch (err) {
    console.error('POST /api/files/init error:', err);
    return sendJson(res, 500, { error: 'Could not initialize file upload.' });
  }
}
