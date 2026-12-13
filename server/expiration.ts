export const EXPIRATION_OPTIONS = ['never', '24h', '7d', '30d'] as const;

export type ExpirationOption = (typeof EXPIRATION_OPTIONS)[number];

export const EXPIRATION_TTL_SECONDS: Record<ExpirationOption, number | null> = {
  never: null,
  '24h': 24 * 60 * 60,
  '7d': 7 * 24 * 60 * 60,
  '30d': 30 * 24 * 60 * 60,
};

export function parseExpirationOption(
  raw: unknown
): { valid: true; value: ExpirationOption } | { valid: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { valid: true, value: 'never' };
  }
  if (typeof raw !== 'string') {
    return {
      valid: false,
      error: 'Invalid expiration option. Supported options are: never, 24h, 7d, 30d.',
    };
  }
  const normalized = raw.trim();
  if (!(EXPIRATION_OPTIONS as readonly string[]).includes(normalized)) {
    return {
      valid: false,
      error: 'Invalid expiration option. Supported options are: never, 24h, 7d, 30d.',
    };
  }
  return { valid: true, value: normalized as ExpirationOption };
}

export function extractExpirationFromUploadToken(uploadToken: string): ExpirationOption {
  const dotIdx = uploadToken.indexOf('.');
  // Legacy dotless upload tokens from pre-expiration init handlers preserve 24h TTL
  if (dotIdx <= 0) return '24h';
  const prefix = uploadToken.slice(0, dotIdx);
  if ((EXPIRATION_OPTIONS as readonly string[]).includes(prefix)) {
    return prefix as ExpirationOption;
  }
  return '24h';
}

export function isFileExpired(expiresAt: string | Date | null | undefined): boolean {
  if (expiresAt === null || expiresAt === undefined) {
    return false;
  }
  const ms = expiresAt instanceof Date ? expiresAt.getTime() : new Date(expiresAt).getTime();
  if (!Number.isFinite(ms)) {
    return false;
  }
  return ms <= Date.now();
}

export function getRemainingTtlSeconds(expiresAt: string | Date | null | undefined): number | null {
  if (expiresAt === null || expiresAt === undefined) {
    return null;
  }
  const ms = expiresAt instanceof Date ? expiresAt.getTime() : new Date(expiresAt).getTime();
  if (!Number.isFinite(ms)) {
    return null;
  }
  return Math.floor((ms - Date.now()) / 1000);
}
