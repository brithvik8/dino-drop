import { getSql } from '../../server/db.js';
import {
  type ApiRequest,
  type ApiResponse,
  MAX_SNIPPET_LENGTH,
  PayloadTooLargeError,
  TEXT_CODE_REGEX,
  checkRateLimit,
  generatePrivateToken,
  generateRandomCode,
  hashPrivateToken,
  normalizeSnippetCode,
  readJsonBody,
  sendJson,
} from '../../server/http.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  const rl = await checkRateLimit({
    req,
    bucket: 'snippets:create',
    limit: 20,
    windowSeconds: 60,
  });
  if (!rl.allowed) {
    return sendJson(
      res,
      429,
      { error: 'Too many requests. Please wait before creating another snippet.' },
      { 'Retry-After': String(rl.retryAfterSeconds) }
    );
  }

  let body: { code?: unknown; content?: unknown };
  try {
    body = await readJsonBody(req, 600_000);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return sendJson(res, 413, { error: err.message });
    }
    return sendJson(res, 400, { error: 'Invalid JSON request body.' });
  }

  const content = body.content === undefined ? '' : body.content;
  if (typeof content !== 'string') {
    return sendJson(res, 400, { error: 'Snippet content must be a string.' });
  }
  if (content.length > MAX_SNIPPET_LENGTH) {
    return sendJson(res, 413, {
      error: `Snippet content exceeds the maximum length of ${MAX_SNIPPET_LENGTH.toLocaleString()} characters.`,
    });
  }

  const requestedCode =
    typeof body.code === 'string' && body.code.trim()
      ? normalizeSnippetCode(body.code)
      : null;

  if (requestedCode !== null && !TEXT_CODE_REGEX.test(requestedCode)) {
    return sendJson(res, 400, {
      error: 'Snippet code must be exactly 6 uppercase alphanumeric characters (A–Z, 0–9).',
    });
  }

  const sql = getSql();
  const editToken = generatePrivateToken();
  const editTokenHash = hashPrivateToken(editToken);

  try {
    if (requestedCode) {
      const inserted = (await sql`
        INSERT INTO public.snippets (code, content, edit_token_hash)
        VALUES (${requestedCode}, ${content}, ${editTokenHash})
        ON CONFLICT (code) DO NOTHING
        RETURNING id, code, content, created_at, updated_at
      `) as Array<{
        id: string;
        code: string;
        content: string;
        created_at: string;
        updated_at: string;
      }>;

      if (inserted.length === 0) {
        return sendJson(res, 409, {
          error: `Code "${requestedCode}" is already taken and cannot be overwritten without its edit token.`,
        });
      }

      return sendJson(res, 201, {
        snippet: inserted[0],
        editToken,
        canEdit: true,
      });
    }

    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = generateRandomCode(6);
      const inserted = (await sql`
        INSERT INTO public.snippets (code, content, edit_token_hash)
        VALUES (${candidate}, ${content}, ${editTokenHash})
        ON CONFLICT (code) DO NOTHING
        RETURNING id, code, content, created_at, updated_at
      `) as Array<{
        id: string;
        code: string;
        content: string;
        created_at: string;
        updated_at: string;
      }>;

      if (inserted.length > 0) {
        return sendJson(res, 201, {
          snippet: inserted[0],
          editToken,
          canEdit: true,
        });
      }
    }

    return sendJson(res, 503, {
      error: 'Could not generate a unique sharing code. Please try again.',
    });
  } catch (err) {
    console.error('POST /api/snippets error:', err);
    return sendJson(res, 500, { error: 'Failed to create text snippet.' });
  }
}
