import path from 'node:path';

const RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;
const UNSAFE_PATH_CHARS = /[\\/:*?"<>|]/g;
const COMBINING = /[\u0300-\u036F]/g;

/**
 * Turns untrusted media metadata into a safe download filename.
 * Strips path separators, control characters, leading dots and reserved device names,
 * collapses whitespace, and enforces a byte-ish length budget.
 */
export function sanitizeBaseName(input, { fallback = 'mediadock-media', maxLength = 80 } = {}) {
  let value = typeof input === 'string' ? input : '';
  value = value.normalize('NFKD').replace(COMBINING, '');
  value = value.replace(CONTROL_CHARS, ' ');
  value = value.replace(UNSAFE_PATH_CHARS, ' ');
  value = value.replace(/[\u2010-\u2015]/g, '-');
  value = value.replace(/\s+/g, ' ').trim();
  value = value.replace(/^[.\-_\s]+/, '');
  value = value.replace(/[.\s]+$/, '');

  if (!value) value = fallback;
  if (RESERVED.has(value.toLowerCase())) value = `${value}-media`;

  const sliced = [...value].slice(0, maxLength).join('').trim();
  return sliced || fallback;
}

const EXTENSION_TO_MIME = new Map([
  ['.mp4', 'video/mp4'],
  ['.m4a', 'audio/mp4'],
  ['.webm', 'video/webm'],
  ['.weba', 'audio/webm'],
  ['.mkv', 'video/x-matroska'],
  ['.mp3', 'audio/mpeg'],
  ['.opus', 'audio/ogg'],
  ['.ogg', 'audio/ogg'],
  ['.wav', 'audio/wav'],
  ['.aac', 'audio/aac'],
  ['.mov', 'video/quicktime'],
  ['.jpg', 'image/jpeg'],
]);

export function contentTypeForFile(filePath) {
  return EXTENSION_TO_MIME.get(path.extname(filePath).toLowerCase()) ?? 'application/octet-stream';
}

export function extensionFor(container) {
  const normalized = String(container ?? '').trim().toLowerCase();
  const allowed = new Set(['mp4', 'webm', 'mkv', 'm4a', 'mp3', 'opus', 'ogg', 'wav', 'aac', 'mov']);
  return allowed.has(normalized) ? `.${normalized}` : '.mp4';
}

/** Builds the user-facing filename: "<sanitized title> [<quality>].<ext>" */
export function buildOutputFileName({ title, quality, extension }) {
  const base = sanitizeBaseName(title);
  const tag = quality ? sanitizeBaseName(quality, { fallback: '', maxLength: 24 }) : '';
  const ext = extension.startsWith('.') ? extension : `.${extension}`;
  return tag ? `${base} [${tag}]${ext}`.replace(/\s+/g, ' ') : `${base}${ext}`;
}

/** Encodes a filename for RFC 6266 Content-Disposition (ASCII fallback + UTF-8 form). */
export function contentDisposition(fileName, { inline = false } = {}) {
  const ascii = fileName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  const type = inline ? 'inline' : 'attachment';
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * Resolves a path strictly inside `root`. Throws if traversal would escape the root.
 * Guards every filesystem write/read that is influenced by a job payload.
 */
export function resolveInside(root, ...segments) {
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, ...segments.map(String));
  const withSep = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
  if (target !== resolvedRoot && !target.startsWith(withSep)) {
    throw Object.assign(new Error('Path escapes the storage root'), { code: 'PATH_ESCAPE' });
  }
  return target;
}
