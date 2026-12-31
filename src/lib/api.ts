import {
  getCanonicalFileCode,
  isValidFileCode,
  normalizeCode,
} from './code';

export type Snippet = {
  id: string;
  code: string;
  content: string;
  created_at: string;
  updated_at: string;
};

export type ExpirationOption = 'never' | '24h' | '7d' | '30d';

export const EXPIRATION_OPTIONS: ReadonlyArray<{
  value: ExpirationOption;
  label: string;
}> = [
  { value: 'never', label: 'Never expire' },
  { value: '24h', label: '24 hours' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
];

export type SharedFile = {
  id: string;
  code: string;
  file_name: string;
  file_size: number;
  file_type: string;
  created_at: string;
  expires_at: string | null;
};

export const MAX_FILE_SIZE_BYTES = 52428800; // 50 MiB (52,428,800 bytes)

// Allowed document and image extensions
export const ALLOWED_DOC_EXTENSIONS = [
  'pdf',
  'doc',
  'docx',
  'txt',
  'ppt',
  'pptx',
  'xls',
  'xlsx',
  'mdj',
] as const;

export const ALLOWED_IMAGE_EXTENSIONS = [
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
] as const;

export const ALLOWED_EXTENSIONS = [
  ...ALLOWED_DOC_EXTENSIONS,
  ...ALLOWED_IMAGE_EXTENSIONS,
] as const;

export type AllowedExtension = (typeof ALLOWED_EXTENSIONS)[number];

const EXPECTED_MIMES_BY_EXT: Record<AllowedExtension, string[]> = {
  pdf: ['application/pdf'],
  doc: [
    'application/msword',
    'application/vnd.ms-office',
    'application/octet-stream',
    'application/x-msword',
  ],
  docx: [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/octet-stream',
  ],
  txt: ['text/plain', 'text/x-log'],
  ppt: [
    'application/vnd.ms-powerpoint',
    'application/vnd.ms-office',
    'application/octet-stream',
  ],
  pptx: [
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip',
    'application/octet-stream',
  ],
  xls: [
    'application/vnd.ms-excel',
    'application/vnd.ms-office',
    'application/octet-stream',
  ],
  xlsx: [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/zip',
    'application/octet-stream',
  ],
  mdj: ['', 'application/json', 'text/plain', 'application/octet-stream'],
  png: ['image/png'],
  jpg: ['image/jpeg', 'image/pjpeg'],
  jpeg: ['image/jpeg', 'image/pjpeg'],
  gif: ['image/gif'],
  webp: ['image/webp'],
  svg: ['image/svg+xml', 'text/xml', 'application/xml'],
};

const DANGEROUS_MIMES = [
  'application/x-msdownload',
  'application/x-executable',
  'application/x-sh',
  'application/x-csh',
  'application/x-bat',
  'application/x-dosexec',
  'application/vnd.microsoft.portable-executable',
  'application/javascript',
  'text/javascript',
  'text/html',
  'application/x-php',
  'application/x-httpd-php',
];

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatExpirationDisplay(expiresAt: string | null | undefined): string {
  if (!expiresAt) {
    return 'Never expires';
  }
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) {
    return 'Never expires';
  }
  return `Expires ${date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

export function validateFileForUpload(file: File): { valid: boolean; error?: string } {
  if (!file) {
    return { valid: false, error: 'No file selected.' };
  }
  if (file.size === 0) {
    return { valid: false, error: 'The selected file is empty (0 bytes).' };
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return {
      valid: false,
      error: `File exceeds the 50 MB limit (${formatFileSize(file.size)}). Maximum upload size is 50 MiB (52,428,800 bytes).`,
    };
  }

  const parts = file.name.split('.');
  if (parts.length < 2) {
    return {
      valid: false,
      error:
        'Unsupported file. DinoDrop only supports documents (.pdf, .doc, .docx, .txt, .ppt, .pptx, .xls, .xlsx, .mdj) and images (.png, .jpg, .jpeg, .gif, .webp, .svg).',
    };
  }
  const ext = parts.pop()?.toLowerCase() || '';
  if (!ALLOWED_EXTENSIONS.includes(ext as AllowedExtension)) {
    return {
      valid: false,
      error: `File extension ".${ext}" is not supported. Only documents (.pdf, .doc, .docx, .txt, .ppt, .pptx, .xls, .xlsx, .mdj) and images (.png, .jpg, .jpeg, .gif, .webp, .svg) are allowed.`,
    };
  }

  const fileMime = (file.type || '').toLowerCase().trim();

  if (fileMime && DANGEROUS_MIMES.includes(fileMime)) {
    return {
      valid: false,
      error: `File type "${fileMime}" is not permitted for security reasons.`,
    };
  }

  const allowedMimes = EXPECTED_MIMES_BY_EXT[ext as AllowedExtension];
  if (fileMime && allowedMimes && allowedMimes.length > 0) {
    const isAllowedMime =
      allowedMimes.includes(fileMime) ||
      (ext === 'svg' && (fileMime.includes('svg') || fileMime.includes('xml'))) ||
      (ALLOWED_IMAGE_EXTENSIONS.includes(ext as (typeof ALLOWED_IMAGE_EXTENSIONS)[number]) &&
        fileMime.startsWith('image/')) ||
      (ext === 'txt' && fileMime.startsWith('text/'));

    if (!isAllowedMime) {
      return {
        valid: false,
        error: `MIME type "${fileMime}" does not match the file extension ".${ext}". Please upload a valid document or image.`,
      };
    }
  }

  return { valid: true };
}

// Local private edit token storage keyed by uppercase snippet code
const EDIT_TOKEN_STORAGE_PREFIX = 'dinodrop:edit-token:';

export function getEditToken(code: string): string | null {
  try {
    const normalized = normalizeCode(code);
    if (!normalized) return null;
    return window.localStorage.getItem(`${EDIT_TOKEN_STORAGE_PREFIX}${normalized}`);
  } catch {
    return null;
  }
}

export function saveEditToken(code: string, token: string): void {
  try {
    const normalized = normalizeCode(code);
    if (!normalized || !token) return;
    window.localStorage.setItem(`${EDIT_TOKEN_STORAGE_PREFIX}${normalized}`, token);
  } catch {
    // Ignore storage errors (e.g., private browsing quota)
  }
}

async function parseJsonSafe(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function createSnippet(params?: {
  code?: string;
  content?: string;
}): Promise<{
  snippet?: Snippet;
  editToken?: string;
  canEdit?: boolean;
  error?: string;
  status: number;
}> {
  const res = await fetch('/api/snippets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: params?.code,
      content: params?.content ?? '',
    }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    return {
      status: res.status,
      error: typeof data.error === 'string' ? data.error : 'Could not create text snippet.',
    };
  }
  const snippet = data.snippet as Snippet;
  const editToken = typeof data.editToken === 'string' ? data.editToken : '';
  if (snippet?.code && editToken) {
    saveEditToken(snippet.code, editToken);
  }
  return {
    status: res.status,
    snippet,
    editToken,
    canEdit: Boolean(data.canEdit),
  };
}

export async function getSnippet(
  code: string,
  editToken?: string | null
): Promise<{
  snippet?: Snippet | null;
  canEdit: boolean;
  error?: string;
  status: number;
}> {
  const normalized = normalizeCode(code);
  const headers: Record<string, string> = {};
  if (editToken) {
    headers['X-Edit-Token'] = editToken;
  }
  const res = await fetch(`/api/snippets/${encodeURIComponent(normalized)}`, {
    method: 'GET',
    headers,
  });
  if (res.status === 404) {
    return { status: 404, snippet: null, canEdit: false };
  }
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    return {
      status: res.status,
      canEdit: false,
      error: typeof data.error === 'string' ? data.error : 'Could not reach the database.',
    };
  }
  return {
    status: res.status,
    snippet: data.snippet as Snippet,
    canEdit: Boolean(data.canEdit),
  };
}

export async function updateSnippet(
  code: string,
  content: string,
  editToken: string
): Promise<{
  snippet?: Snippet;
  error?: string;
  status: number;
}> {
  const normalized = normalizeCode(code);
  const res = await fetch(`/api/snippets/${encodeURIComponent(normalized)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'X-Edit-Token': editToken,
    },
    body: JSON.stringify({ content }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    return {
      status: res.status,
      error: typeof data.error === 'string' ? data.error : 'Save failed.',
    };
  }
  return {
    status: res.status,
    snippet: data.snippet as Snippet,
  };
}

export async function getSharedFile(code: string): Promise<{
  file?: SharedFile | null;
  downloadUrl?: string;
  previewUrl?: string | null;
  error?: string;
  status: number;
}> {
  const canonical = getCanonicalFileCode(code);
  if (!canonical || !isValidFileCode(canonical)) {
    return { status: 400, file: null, error: 'Invalid code.' };
  }
  const res = await fetch(`/api/files/${encodeURIComponent(canonical)}`, {
    method: 'GET',
  });
  if (res.status === 404) {
    return { status: 404, file: null };
  }
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    return {
      status: res.status,
      file: null,
      error: typeof data.error === 'string' ? data.error : 'Could not reach the database.',
    };
  }
  return {
    status: res.status,
    file: data.file as SharedFile,
    downloadUrl: typeof data.downloadUrl === 'string' ? data.downloadUrl : undefined,
    previewUrl: typeof data.previewUrl === 'string' ? data.previewUrl : null,
  };
}

export async function uploadSharedFile(
  file: File,
  customCode?: string,
  expiration: ExpirationOption = 'never'
): Promise<{ success: boolean; data?: SharedFile; error?: string }> {
  const validation = validateFileForUpload(file);
  if (!validation.valid) {
    return { success: false, error: validation.error || 'Invalid file.' };
  }

  let normalizedCustomCode: string | undefined;
  if (customCode && customCode.trim()) {
    const trimmed = customCode.trim();
    const withPrefix = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
    if (!isValidFileCode(withPrefix)) {
      return {
        success: false,
        error: 'Custom code must be 6 to 12 alphanumeric characters (e.g. #ABC123).',
      };
    }
    normalizedCustomCode = normalizeCode(withPrefix);
  }

  try {
    // 1. Initialize upload & obtain presigned PUT URL
    const initRes = await fetch('/api/files/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: file.name,
        fileSize: file.size,
        fileType: file.type || '',
        customCode: normalizedCustomCode,
        expiration,
      }),
    });
    const initData = await parseJsonSafe(initRes);
    if (!initRes.ok) {
      return {
        success: false,
        error:
          typeof initData.error === 'string'
            ? initData.error
            : 'Could not initialize file upload.',
      };
    }

    const code = initData.code as string;
    const uploadUrl = initData.uploadUrl as string;
    const uploadToken = initData.uploadToken as string;
    const contentType = (initData.contentType as string) || 'application/octet-stream';

    // 2. Upload directly to Neon Object Storage via presigned PUT URL
    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
      },
      body: file,
    });

    if (!putRes.ok) {
      return {
        success: false,
        error: `Upload to storage failed (HTTP ${putRes.status}). Please try again.`,
      };
    }

    // 3. Finalize & verify upload server-side
    const completeRes = await fetch('/api/files/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, uploadToken }),
    });
    const completeData = await parseJsonSafe(completeRes);
    if (!completeRes.ok || !completeData.file) {
      return {
        success: false,
        error:
          typeof completeData.error === 'string'
            ? completeData.error
            : 'Could not verify uploaded file.',
      };
    }

    return {
      success: true,
      data: completeData.file as SharedFile,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Upload failed.';
    return {
      success: false,
      error: msg,
    };
  }
}
