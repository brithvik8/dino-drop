export const MAX_FILE_SIZE_BYTES = 52_428_800; // 50 MiB (52,428,800 bytes)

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

const DEFAULT_MIME_BY_EXT: Record<AllowedExtension, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  mdj: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

const EXPECTED_MIMES_BY_EXT: Record<AllowedExtension, string[]> = {
  pdf: ['application/pdf'],
  doc: ['application/msword', 'application/vnd.ms-office', 'application/octet-stream', 'application/x-msword'],
  docx: [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/octet-stream',
  ],
  txt: ['text/plain', 'text/x-log'],
  ppt: ['application/vnd.ms-powerpoint', 'application/vnd.ms-office', 'application/octet-stream'],
  pptx: [
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip',
    'application/octet-stream',
  ],
  xls: ['application/vnd.ms-excel', 'application/vnd.ms-office', 'application/octet-stream'],
  xlsx: [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/zip',
    'application/octet-stream',
  ],
  mdj: ['application/json', 'text/plain', 'application/octet-stream'],
  png: ['image/png'],
  jpg: ['image/jpeg', 'image/pjpeg'],
  jpeg: ['image/jpeg', 'image/pjpeg'],
  gif: ['image/gif'],
  webp: ['image/webp'],
  svg: ['image/svg+xml', 'text/xml', 'application/xml'],
};

const DANGEROUS_MIMES = new Set([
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
  'application/xhtml+xml',
  'application/x-php',
  'application/x-httpd-php',
]);

export function getExtension(fileName: string): string {
  const trimmed = fileName.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) return '';
  return trimmed.slice(dotIdx + 1).toLowerCase();
}

export function isImageExtension(ext: string): boolean {
  return (ALLOWED_IMAGE_EXTENSIONS as readonly string[]).includes(ext.toLowerCase());
}

export function sanitizeStorageFileName(originalName: string): string {
  const parts = originalName.trim().split('.');
  const ext = parts.length > 1 ? '.' + (parts.pop()?.toLowerCase().replace(/[^a-z0-9]/g, '') || '') : '';
  const base = parts.join('_').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
  return `${base || 'file'}${ext}`;
}

export function validateFileMetadata(params: {
  fileName: unknown;
  fileSize: unknown;
  fileType?: unknown;
}): { valid: true; fileName: string; ext: AllowedExtension; fileSize: number; resolvedMime: string } | { valid: false; error: string } {
  if (typeof params.fileName !== 'string' || !params.fileName.trim()) {
    return { valid: false, error: 'File name is required.' };
  }
  const cleanName = params.fileName.trim();
  if (cleanName.length > 255 || cleanName.includes('\0') || cleanName.includes('/') || cleanName.includes('\\')) {
    return { valid: false, error: 'Invalid file name.' };
  }

  if (typeof params.fileSize !== 'number' || !Number.isInteger(params.fileSize) || params.fileSize <= 0) {
    return { valid: false, error: 'File size must be a positive integer.' };
  }
  if (params.fileSize > MAX_FILE_SIZE_BYTES) {
    return {
      valid: false,
      error: 'File exceeds the 50 MiB (52,428,800 bytes) maximum upload limit.',
    };
  }

  const ext = getExtension(cleanName);
  if (!(ALLOWED_EXTENSIONS as readonly string[]).includes(ext)) {
    return {
      valid: false,
      error: `File extension ".${ext || 'unknown'}" is not supported. Only documents and images are allowed.`,
    };
  }
  const typedExt = ext as AllowedExtension;

  const rawMime = typeof params.fileType === 'string' ? params.fileType.split(';')[0].trim().toLowerCase() : '';
  if (rawMime && DANGEROUS_MIMES.has(rawMime)) {
    return {
      valid: false,
      error: `File type "${rawMime}" is not permitted for security reasons.`,
    };
  }

  if (rawMime) {
    const allowedMimes = EXPECTED_MIMES_BY_EXT[typedExt];
    const matches =
      allowedMimes.includes(rawMime) ||
      (typedExt === 'svg' && (rawMime.includes('svg') || rawMime.includes('xml'))) ||
      (isImageExtension(typedExt) && rawMime.startsWith('image/')) ||
      (typedExt === 'txt' && rawMime.startsWith('text/'));

    if (!matches) {
      return {
        valid: false,
        error: `MIME type "${rawMime}" does not match the file extension ".${typedExt}".`,
      };
    }
  }

  const resolvedMime =
    rawMime && rawMime !== 'application/octet-stream'
      ? rawMime
      : DEFAULT_MIME_BY_EXT[typedExt];

  return {
    valid: true,
    fileName: cleanName,
    ext: typedExt,
    fileSize: params.fileSize,
    resolvedMime,
  };
}

function startsWithBytes(buf: Uint8Array, prefix: number[], offset = 0): boolean {
  if (buf.length < offset + prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (buf[offset + i] !== prefix[i]) return false;
  }
  return true;
}

function hasExecutableSignature(buf: Uint8Array): boolean {
  // MZ (DOS/PE .exe/.dll), ELF, Mach-O, Java class, WebAssembly
  if (startsWithBytes(buf, [0x4d, 0x5a])) return true; // MZ
  if (startsWithBytes(buf, [0x7f, 0x45, 0x4c, 0x46])) return true; // \x7fELF
  if (startsWithBytes(buf, [0xfe, 0xed, 0xfa, 0xce]) || startsWithBytes(buf, [0xfe, 0xed, 0xfa, 0xcf])) return true;
  if (startsWithBytes(buf, [0xcf, 0xfa, 0xed, 0xfe]) || startsWithBytes(buf, [0xce, 0xfa, 0xed, 0xfe])) return true;
  if (startsWithBytes(buf, [0x00, 0x61, 0x73, 0x6d])) return true; // \0asm
  return false;
}

function containsNullByte(buf: Uint8Array): boolean {
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function verifySvgTextSafety(text: string): { valid: true } | { valid: false; error: string } {
  if (
    /<script[\s>/]/i.test(text) ||
    /<foreignobject[\s>/]/i.test(text) ||
    /<iframe[\s>/]/i.test(text) ||
    /<object[\s>/]/i.test(text) ||
    /<embed[\s>/]/i.test(text) ||
    /<!entity[\s]/i.test(text) ||
    /\bon[a-z]+\s*=/i.test(text) ||
    /javascript\s*:/i.test(text) ||
    /vbscript\s*:/i.test(text) ||
    /data\s*:\s*text\/html/i.test(text)
  ) {
    return {
      valid: false,
      error: 'SVG files containing active scripts, entities, or event handlers are not permitted.',
    };
  }
  return { valid: true };
}

export async function verifySvgStreamSafety(
  stream: AsyncIterable<Uint8Array> | null
): Promise<{ valid: true } | { valid: false; error: string }> {
  if (!stream) {
    return { valid: false, error: 'Uploaded SVG file is empty.' };
  }

  let tail = '';
  let sawSvgTag = false;

  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (containsNullByte(buf)) {
      return { valid: false, error: 'SVG file contains binary null bytes.' };
    }
    const text = tail + buf.toString('utf8');
    if (!sawSvgTag && /<svg[\s>]/i.test(text)) {
      sawSvgTag = true;
    }
    const check = verifySvgTextSafety(text);
    if (!check.valid) {
      return check;
    }
    tail = text.slice(-256);
  }

  if (!sawSvgTag) {
    return { valid: false, error: 'File content does not appear to be a valid SVG image.' };
  }

  return { valid: true };
}

export function verifyFileMagicBytes(ext: AllowedExtension, headBytes: Uint8Array): { valid: true } | { valid: false; error: string } {
  if (headBytes.length === 0) {
    return { valid: false, error: 'Uploaded file is empty.' };
  }

  if (hasExecutableSignature(headBytes)) {
    return { valid: false, error: 'Executable binaries are not permitted.' };
  }

  switch (ext) {
    case 'pdf': {
      const text = Buffer.from(headBytes.subarray(0, 64)).toString('utf8').replace(/^\uFEFF/, '').trimStart();
      if (!text.startsWith('%PDF-')) {
        return { valid: false, error: 'File content is not a valid PDF document.' };
      }
      return { valid: true };
    }
    case 'png': {
      if (!startsWithBytes(headBytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
        return { valid: false, error: 'File content is not a valid PNG image.' };
      }
      return { valid: true };
    }
    case 'jpg':
    case 'jpeg': {
      if (!startsWithBytes(headBytes, [0xff, 0xd8, 0xff])) {
        return { valid: false, error: 'File content is not a valid JPEG image.' };
      }
      return { valid: true };
    }
    case 'gif': {
      const sig = Buffer.from(headBytes.subarray(0, 6)).toString('ascii');
      if (sig !== 'GIF87a' && sig !== 'GIF89a') {
        return { valid: false, error: 'File content is not a valid GIF image.' };
      }
      return { valid: true };
    }
    case 'webp': {
      const riff = Buffer.from(headBytes.subarray(0, 4)).toString('ascii');
      const webp = Buffer.from(headBytes.subarray(8, 12)).toString('ascii');
      if (riff !== 'RIFF' || webp !== 'WEBP') {
        return { valid: false, error: 'File content is not a valid WebP image.' };
      }
      return { valid: true };
    }
    case 'docx':
    case 'pptx':
    case 'xlsx': {
      // OOXML documents are ZIP containers (PK\x03\x04 or empty/spanned PK)
      if (!startsWithBytes(headBytes, [0x50, 0x4b, 0x03, 0x04])) {
        return { valid: false, error: `File content is not a valid .${ext} archive.` };
      }
      return { valid: true };
    }
    case 'doc':
    case 'ppt':
    case 'xls': {
      // Legacy Office OLE2 compound document, or RTF for .doc, or OOXML ZIP
      const isOle2 = startsWithBytes(headBytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
      const isZip = startsWithBytes(headBytes, [0x50, 0x4b, 0x03, 0x04]);
      const textHead = Buffer.from(headBytes.subarray(0, 64)).toString('utf8').trimStart().toLowerCase();
      const isRtf = ext === 'doc' && textHead.startsWith('{\\rtf');
      if (!isOle2 && !isZip && !isRtf) {
        return { valid: false, error: `File content is not a valid .${ext} document.` };
      }
      return { valid: true };
    }
    case 'svg': {
      if (containsNullByte(headBytes)) {
        return { valid: false, error: 'SVG file contains binary null bytes.' };
      }
      const text = Buffer.from(headBytes).toString('utf8').toLowerCase();
      if (!text.includes('<svg')) {
        return { valid: false, error: 'File content does not appear to be a valid SVG image.' };
      }
      return verifySvgTextSafety(text);
    }
    case 'mdj': {
      if (containsNullByte(headBytes)) {
        return { valid: false, error: 'MDJ file contains binary null bytes.' };
      }
      const text = Buffer.from(headBytes).toString('utf8').replace(/^\uFEFF/, '').trimStart();
      if (!text.startsWith('{') && !text.startsWith('[')) {
        return { valid: false, error: 'MDJ file content must be valid JSON.' };
      }
      return { valid: true };
    }
    case 'txt': {
      if (containsNullByte(headBytes)) {
        return { valid: false, error: 'Text file contains binary null bytes.' };
      }
      const textHead = Buffer.from(headBytes.subarray(0, 256)).toString('utf8').trimStart().toLowerCase();
      if (textHead.startsWith('<!doctype html') || textHead.startsWith('<html')) {
        return { valid: false, error: 'HTML documents are not permitted.' };
      }
      return { valid: true };
    }
  }
}
