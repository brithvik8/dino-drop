import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ensureRateLimitTable, getSql } from './db.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789';
export const TEXT_CODE_REGEX = /^[A-Z0-9]{6}$/;
export const FILE_CODE_REGEX = /^#[A-Z0-9]{6,12}$/;
export const MAX_SNIPPET_LENGTH = 512_000;

export type ApiRequest = IncomingMessage & {
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
  ip?: string;
};

export type ApiResponse = ServerResponse;

export function generateRandomCode(length = 6): string {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += ALPHABET[crypto.randomInt(0, ALPHABET.length)];
  }
  return code;
}

export function normalizeSnippetCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function normalizeFileCode(raw: string): string {
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) return '';
  return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
}

export function generatePrivateToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashPrivateToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function verifyPrivateToken(token: string | undefined | null, expectedHash: string): boolean {
  if (!token || typeof token !== 'string' || !expectedHash) return false;
  const candidateHash = hashPrivateToken(token);
  return timingSafeEqualStrings(candidateHash, expectedHash);
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function getHeader(req: ApiRequest, name: string): string | undefined {
  const val = req.headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0];
  return val;
}

export function getClientIp(req: ApiRequest): string {
  // Prefer Vercel-verified edge client IP headers over spoofable x-forwarded-for
  const vercelIp = getHeader(req, 'x-vercel-forwarded-for');
  if (vercelIp) {
    const first = vercelIp.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = getHeader(req, 'x-real-ip');
  if (realIp) return realIp.trim();
  const xff = getHeader(req, 'x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function sendJson(res: ApiResponse, statusCode: number, payload: unknown, extraHeaders?: Record<string, string>) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
  }
  res.end(JSON.stringify(payload));
}

export async function readJsonBody<T = Record<string, unknown>>(req: ApiRequest, maxBytes = 1_048_576): Promise<T> {
  if (req.body !== undefined) {
    if (typeof req.body === 'string') {
      return (req.body ? JSON.parse(req.body) : {}) as T;
    }
    if (typeof req.body === 'object' && req.body !== null) {
      return req.body as T;
    }
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new PayloadTooLargeError('Request body too large.');
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  return JSON.parse(raw) as T;
}

export class PayloadTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PayloadTooLargeError';
  }
}

export function getRouteParam(req: ApiRequest, paramName: string): string {
  const fromQuery = req.query?.[paramName];
  if (typeof fromQuery === 'string') return fromQuery;
  if (Array.isArray(fromQuery) && fromQuery[0]) return fromQuery[0];

  const rawUrl = req.url || '';
  const pathname = rawUrl.split('?')[0] || '';
  const segments = pathname.split('/').filter(Boolean);
  const last = segments[segments.length - 1] || '';
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

async function incrementRateLimitRow(key: string, windowSeconds: number) {
  const sql = getSql();
  return (await sql`
    INSERT INTO public.rate_limits (key, count, reset_at)
    VALUES (${key}, 1, now() + make_interval(secs => ${windowSeconds}))
    ON CONFLICT (key) DO UPDATE SET
      count = CASE
        WHEN public.rate_limits.reset_at <= now() THEN 1
        ELSE public.rate_limits.count + 1
      END,
      reset_at = CASE
        WHEN public.rate_limits.reset_at <= now() THEN now() + make_interval(secs => ${windowSeconds})
        ELSE public.rate_limits.reset_at
      END
    RETURNING count, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (reset_at - now()))))::int AS retry_after
  `) as Array<{ count: number; retry_after: number }>;
}

export async function checkRateLimit(params: {
  req: ApiRequest;
  bucket: string;
  limit: number;
  windowSeconds: number;
}): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
  const ip = getClientIp(params.req);
  const ipHash = crypto.createHash('sha256').update(ip).digest('hex').slice(0, 24);
  const key = `${params.bucket}:${ipHash}`;

  try {
    let rows: Array<{ count: number; retry_after: number }>;
    try {
      rows = await incrementRateLimitRow(key, params.windowSeconds);
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code: unknown }).code)
          : '';
      if (code === '42P01') {
        await ensureRateLimitTable();
        rows = await incrementRateLimitRow(key, params.windowSeconds);
      } else {
        throw err;
      }
    }

    const row = rows[0];
    if (!row) {
      return { allowed: true, remaining: params.limit - 1, retryAfterSeconds: params.windowSeconds };
    }
    const allowed = row.count <= params.limit;
    const remaining = Math.max(0, params.limit - row.count);
    return {
      allowed,
      remaining,
      retryAfterSeconds: row.retry_after || params.windowSeconds,
    };
  } catch {
    // Fail open if rate limit storage is transiently unavailable so legitimate traffic isn't bricked
    return { allowed: true, remaining: 1, retryAfterSeconds: params.windowSeconds };
  }
}
