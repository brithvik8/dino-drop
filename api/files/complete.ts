import crypto from 'node:crypto';
import { purgeSingleFileRecord } from '../../server/cleanup.js';
import { getSql } from '../../server/db.js';
import {
  type AllowedExtension,
  MAX_FILE_SIZE_BYTES,
  getExtension,
  sanitizeStorageFileName,
  verifyFileMagicBytes,
  verifySvgStreamSafety,
} from '../../server/fileValidation.js';
import {
  type ApiRequest,
  type ApiResponse,
  FILE_CODE_REGEX,
  PayloadTooLargeError,
  checkRateLimit,
  normalizeFileCode,
  readJsonBody,
  sendJson,
  verifyPrivateToken,
} from '../../server/http.js';
import {
  copyStorageObject,
  deleteStorageObject,
  headStorageObject,
  readStorageObjectHeadBytes,
  readStorageObjectStream,
} from '../../server/storage.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  const rl = await checkRateLimit({
    req,
    bucket: 'files:complete',
    limit: 20,
    windowSeconds: 60,
  });
  if (!rl.allowed) {
    return sendJson(
      res,
      429,
      { error: 'Too many requests. Please wait before trying again.' },
      { 'Retry-After': String(rl.retryAfterSeconds) }
    );
  }

  let body: { code?: unknown; uploadToken?: unknown };
  try {
    body = await readJsonBody(req, 16_384);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return sendJson(res, 413, { error: err.message });
    }
    return sendJson(res, 400, { error: 'Invalid JSON request body.' });
  }

  const code = typeof body.code === 'string' ? normalizeFileCode(body.code) : '';
  if (!FILE_CODE_REGEX.test(code)) {
    return sendJson(res, 400, { error: 'Invalid file code.' });
  }

  const uploadToken = typeof body.uploadToken === 'string' ? body.uploadToken : '';
  if (!uploadToken) {
    return sendJson(res, 401, { error: 'Missing upload authorization token.' });
  }

  const sql = getSql();

  try {
    const rows = (await sql`
      SELECT id, code, file_name, file_size, file_type, storage_path, status, upload_token_hash, created_at, expires_at
      FROM public.shared_files
      WHERE code = ${code}
      LIMIT 1
    `) as Array<{
      id: string;
      code: string;
      file_name: string;
      file_size: number | string;
      file_type: string;
      storage_path: string;
      status: string;
      upload_token_hash: string;
      created_at: string;
      expires_at: string;
    }>;

    const record = rows[0];
    if (!record) {
      return sendJson(res, 404, { error: 'Upload session not found.' });
    }

    if (!verifyPrivateToken(uploadToken, record.upload_token_hash)) {
      return sendJson(res, 403, { error: 'Invalid upload authorization token.' });
    }

    if (new Date(record.expires_at).getTime() <= Date.now()) {
      await purgeSingleFileRecord(record.id, record.storage_path);
      return sendJson(res, 410, { error: 'Upload session has expired.' });
    }

    if (record.status === 'ready') {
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
      });
    }

    // 1. Verify object exists in Neon Object Storage and check actual byte size
    let actualSize = 0;
    try {
      const head = await headStorageObject(record.storage_path);
      actualSize = Number(head.ContentLength ?? 0);
    } catch {
      await purgeSingleFileRecord(record.id, record.storage_path);
      return sendJson(res, 400, {
        error: 'Uploaded file was not found in storage. Please upload the file again.',
      });
    }

    const declaredSize = Number(record.file_size);
    if (!Number.isFinite(actualSize) || actualSize <= 0 || actualSize > MAX_FILE_SIZE_BYTES) {
      await purgeSingleFileRecord(record.id, record.storage_path);
      return sendJson(res, 400, {
        error: 'Uploaded file size exceeds the 50 MiB limit or is empty.',
      });
    }

    if (actualSize !== declaredSize) {
      await purgeSingleFileRecord(record.id, record.storage_path);
      return sendJson(res, 400, {
        error: 'Uploaded file size does not match the declared file size.',
      });
    }

    // 2. Verify content structure / magic bytes on the server
    const ext = getExtension(record.file_name) as AllowedExtension;
    if (ext === 'svg') {
      const stream = await readStorageObjectStream(record.storage_path);
      const svgCheck = await verifySvgStreamSafety(stream);
      if (!svgCheck.valid) {
        await purgeSingleFileRecord(record.id, record.storage_path);
        return sendJson(res, 400, { error: svgCheck.error });
      }
    } else {
      const headBytes = await readStorageObjectHeadBytes(record.storage_path, 4096);
      const contentCheck = verifyFileMagicBytes(ext, headBytes);
      if (!contentCheck.valid) {
        await purgeSingleFileRecord(record.id, record.storage_path);
        return sendJson(res, 400, { error: contentCheck.error });
      }
    }

    // 3. Promote staging object to an immutable finalized key that the client never had a PUT URL for
    const cleanCode = record.code.slice(1);
    const sanitizedName = sanitizeStorageFileName(record.file_name);
    const finalPath = `uploads/${cleanCode}/${crypto.randomUUID()}-${sanitizedName}`;

    await copyStorageObject({
      sourceKey: record.storage_path,
      destKey: finalPath,
      contentType: record.file_type || 'application/octet-stream',
    });

    const updated = (await sql`
      UPDATE public.shared_files
      SET status = 'ready',
          storage_path = ${finalPath}
      WHERE id = ${record.id}::uuid AND status = 'pending'
      RETURNING id, code, file_name, file_size, file_type, created_at, expires_at
    `) as Array<{
      id: string;
      code: string;
      file_name: string;
      file_size: number | string;
      file_type: string;
      created_at: string;
      expires_at: string;
    }>;

    const finalized = updated[0];
    if (!finalized) {
      await deleteStorageObject(finalPath).catch(() => {});
      return sendJson(res, 409, { error: 'File upload could not be finalized.' });
    }

    // Remove staging object (client's presigned PUT target)
    await deleteStorageObject(record.storage_path).catch(() => {});

    return sendJson(res, 200, {
      file: {
        id: finalized.id,
        code: finalized.code,
        file_name: finalized.file_name,
        file_size: Number(finalized.file_size),
        file_type: finalized.file_type,
        created_at: finalized.created_at,
        expires_at: finalized.expires_at,
      },
    });
  } catch (err) {
    console.error('POST /api/files/complete error:', err);
    return sendJson(res, 500, { error: 'Could not verify and finalize file upload.' });
  }
}
