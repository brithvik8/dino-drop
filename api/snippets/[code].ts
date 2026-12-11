import { getSql } from '../../server/db.js';
import {
  type ApiRequest,
  type ApiResponse,
  MAX_SNIPPET_LENGTH,
  PayloadTooLargeError,
  TEXT_CODE_REGEX,
  checkRateLimit,
  getHeader,
  getRouteParam,
  normalizeSnippetCode,
  readJsonBody,
  sendJson,
  verifyPrivateToken,
} from '../../server/http.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  const rawCode = getRouteParam(req, 'code');
  const code = normalizeSnippetCode(rawCode);

  if (!code || !TEXT_CODE_REGEX.test(code)) {
    return sendJson(res, 400, {
      error: 'This code is invalid. Codes are 6 characters, A–Z and 0–9.',
    });
  }

  const sql = getSql();

  if (req.method === 'GET') {
    const rl = await checkRateLimit({
      req,
      bucket: 'snippets:read',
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

    try {
      const rows = (await sql`
        SELECT id, code, content, edit_token_hash, created_at, updated_at
        FROM public.snippets
        WHERE code = ${code}
        LIMIT 1
      `) as Array<{
        id: string;
        code: string;
        content: string;
        edit_token_hash: string;
        created_at: string;
        updated_at: string;
      }>;

      const row = rows[0];
      if (!row) {
        return sendJson(res, 404, { error: 'Snippet not found.' });
      }

      const token = getHeader(req, 'x-edit-token');
      const canEdit = verifyPrivateToken(token, row.edit_token_hash);

      return sendJson(res, 200, {
        snippet: {
          id: row.id,
          code: row.code,
          content: row.content,
          created_at: row.created_at,
          updated_at: row.updated_at,
        },
        canEdit,
      });
    } catch (err) {
      console.error('GET /api/snippets/[code] error:', err);
      return sendJson(res, 500, { error: 'Could not load snippet from the database.' });
    }
  }

  if (req.method === 'PUT') {
    const rl = await checkRateLimit({
      req,
      bucket: 'snippets:update',
      limit: 60,
      windowSeconds: 60,
    });
    if (!rl.allowed) {
      return sendJson(
        res,
        429,
        { error: 'Too many save requests. Please wait a moment.' },
        { 'Retry-After': String(rl.retryAfterSeconds) }
      );
    }

    let body: { content?: unknown; editToken?: unknown };
    try {
      body = await readJsonBody(req, 600_000);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        return sendJson(res, 413, { error: err.message });
      }
      return sendJson(res, 400, { error: 'Invalid JSON request body.' });
    }

    const tokenFromHeader = getHeader(req, 'x-edit-token');
    const tokenFromBody = typeof body.editToken === 'string' ? body.editToken : undefined;
    const editToken = tokenFromHeader || tokenFromBody;

    if (!editToken) {
      return sendJson(res, 401, {
        error: 'Unauthorized: missing private edit token for this snippet.',
      });
    }

    if (typeof body.content !== 'string') {
      return sendJson(res, 400, { error: 'Snippet content must be a string.' });
    }
    if (body.content.length > MAX_SNIPPET_LENGTH) {
      return sendJson(res, 413, {
        error: `Snippet content exceeds the maximum length of ${MAX_SNIPPET_LENGTH.toLocaleString()} characters.`,
      });
    }

    try {
      const existing = (await sql`
        SELECT id, edit_token_hash
        FROM public.snippets
        WHERE code = ${code}
        LIMIT 1
      `) as Array<{ id: string; edit_token_hash: string }>;

      const row = existing[0];
      if (!row) {
        return sendJson(res, 404, { error: 'Snippet not found.' });
      }

      if (!verifyPrivateToken(editToken, row.edit_token_hash)) {
        return sendJson(res, 403, {
          error: 'Forbidden: invalid edit token. You are not authorized to modify this snippet.',
        });
      }

      const updated = (await sql`
        UPDATE public.snippets
        SET content = ${body.content}
        WHERE id = ${row.id}::uuid
        RETURNING id, code, content, created_at, updated_at
      `) as Array<{
        id: string;
        code: string;
        content: string;
        created_at: string;
        updated_at: string;
      }>;

      return sendJson(res, 200, {
        snippet: updated[0],
        canEdit: true,
      });
    } catch (err) {
      console.error('PUT /api/snippets/[code] error:', err);
      return sendJson(res, 500, { error: 'Could not update snippet.' });
    }
  }

  res.setHeader('Allow', 'GET, PUT');
  return sendJson(res, 405, { error: 'Method not allowed.' });
}
