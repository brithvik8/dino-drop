import crypto from 'node:crypto';
import { cleanupExpiredFiles, purgeSingleFileRecord } from '../../server/cleanup.js';
import { getSql } from '../../server/db.js';
import {
  EXPIRATION_TTL_SECONDS,
  isFileExpired,
  parseExpirationOption,
} from '../../server/expiration.js';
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

// Default 4 GiB global storage quota
const DEFAULT_MAX_TOTAL_STORAGE_BYTES = 4 * 1024 * 1024 * 1024;
const STORAGE_QUOTA_LOCK_KEY = 94726101;

type AllocatedRow = {
  id: string;
  code: string;
  storage_path: string;
  expires_at: string | null;
};

function getMaxTotalStorageBytes(): number {
  const configured = Number(process.env.MAX_TOTAL_STORAGE_BYTES);
  if (Number.isFinite(configured) && configured > 0) {
    return configured;
  }
  return DEFAULT_MAX_TOTAL_STORAGE_BYTES;
}

async function tryAllocateWithQuotaLock(params: {
  code: string;
  fileName: string;
  fileSize: number;
  fileType: string;
  stagingPath: string;
  uploadTokenHash: string;
  ttlSeconds: number | null;
  maxTotalBytes: number;
}): Promise<{ allocated: AllocatedRow | null; quotaExceeded: boolean }> {
  const sql = getSql();
  const results = await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(${STORAGE_QUOTA_LOCK_KEY})`,
    sql`SELECT COALESCE(SUM(file_size), 0)::bigint AS total_bytes FROM public.shared_files`,
    sql`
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
      SELECT
        ${params.code},
        ${params.fileName},
        ${params.fileSize},
        ${params.fileType},
        ${params.stagingPath},
        'pending',
        ${params.uploadTokenHash},
        CASE
          WHEN ${params.ttlSeconds}::integer IS NULL THEN NULL
          ELSE now() + make_interval(secs => ${params.ttlSeconds}::integer)
        END
      WHERE (SELECT COALESCE(SUM(file_size), 0)::bigint FROM public.shared_files) + ${params.fileSize} <= ${params.maxTotalBytes}
      ON CONFLICT (code) DO NOTHING
      RETURNING id, code, storage_path, expires_at
    `,
  ]);

  const usageRows = results[1] as Array<{ total_bytes: string | number }>;
  const insertedRows = results[2] as AllocatedRow[];
  const currentBytes = Number(usageRows[0]?.total_bytes ?? 0);

  if (insertedRows.length > 0) {
    return { allocated: insertedRows[0], quotaExceeded: false };
  }

  return {
    allocated: null,
    quotaExceeded: currentBytes + params.fileSize > params.maxTotalBytes,
  };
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
    expiration?: unknown;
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

  const expirationValidation = parseExpirationOption(body.expiration);
  if (!expirationValidation.valid) {
    return sendJson(res, 400, { error: expirationValidation.error });
  }
  const expiration = expirationValidation.value;
  const ttlSeconds = EXPIRATION_TTL_SECONDS[expiration];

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

    const maxTotalBytes = getMaxTotalStorageBytes();
    const uploadToken = `${expiration}.${generatePrivateToken()}`;
    const uploadTokenHash = hashPrivateToken(uploadToken);
    const sanitizedName = sanitizeStorageFileName(metaValidation.fileName);

    let allocatedRow: AllocatedRow | null = null;
    let cleanedForQuota = false;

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
        expires_at: string | null;
        created_at: string;
      }>;

      if (existing[0]) {
        const rec = existing[0];
        const expired = isFileExpired(rec.expires_at);
        const isStalePending =
          rec.status === 'pending' &&
          Date.now() - new Date(rec.created_at).getTime() > 15 * 60 * 1000;

        if (expired || isStalePending) {
          await purgeSingleFileRecord(rec.id, rec.storage_path);
        } else {
          return sendJson(res, 409, {
            error: `Code "${requestedCode}" is already in use. Please choose another code.`,
          });
        }
      }

      const cleanCode = requestedCode.slice(1);
      const stagingPath = `pending/${cleanCode}/${crypto.randomUUID()}-${sanitizedName}`;

      let attempt = await tryAllocateWithQuotaLock({
        code: requestedCode,
        fileName: metaValidation.fileName,
        fileSize: metaValidation.fileSize,
        fileType: metaValidation.resolvedMime,
        stagingPath,
        uploadTokenHash,
        ttlSeconds,
        maxTotalBytes,
      });

      if (attempt.quotaExceeded && !cleanedForQuota) {
        cleanedForQuota = true;
        await cleanupExpiredFiles({ force: true, limit: 200 }).catch(() => {});
        attempt = await tryAllocateWithQuotaLock({
          code: requestedCode,
          fileName: metaValidation.fileName,
          fileSize: metaValidation.fileSize,
          fileType: metaValidation.resolvedMime,
          stagingPath,
          uploadTokenHash,
          ttlSeconds,
          maxTotalBytes,
        });
      }

      if (attempt.quotaExceeded) {
        return sendJson(res, 507, {
          error: 'Temporary storage capacity limit reached. Please try again later.',
        });
      }

      if (!attempt.allocated) {
        return sendJson(res, 409, {
          error: `Code "${requestedCode}" is already in use. Please choose another code.`,
        });
      }

      allocatedRow = attempt.allocated;
    } else {
      for (let i = 0; i < 10; i++) {
        const cleanCode = generateRandomCode(6);
        const candidateCode = `$${cleanCode}`;
        const stagingPath = `pending/${cleanCode}/${crypto.randomUUID()}-${sanitizedName}`;

        let attempt = await tryAllocateWithQuotaLock({
          code: candidateCode,
          fileName: metaValidation.fileName,
          fileSize: metaValidation.fileSize,
          fileType: metaValidation.resolvedMime,
          stagingPath,
          uploadTokenHash,
          ttlSeconds,
          maxTotalBytes,
        });

        if (attempt.quotaExceeded && !cleanedForQuota) {
          cleanedForQuota = true;
          await cleanupExpiredFiles({ force: true, limit: 200 }).catch(() => {});
          attempt = await tryAllocateWithQuotaLock({
            code: candidateCode,
            fileName: metaValidation.fileName,
            fileSize: metaValidation.fileSize,
            fileType: metaValidation.resolvedMime,
            stagingPath,
            uploadTokenHash,
            ttlSeconds,
            maxTotalBytes,
          });
        }

        if (attempt.quotaExceeded) {
          return sendJson(res, 507, {
            error: 'Temporary storage capacity limit reached. Please try again later.',
          });
        }

        if (attempt.allocated) {
          allocatedRow = attempt.allocated;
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
        expiration,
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
