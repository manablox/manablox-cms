/** MIME allowlists: entries are exact types (`image/png`) or families (`image/`). */

/**
 * Types a browser runs as a page, stylesheet or script of the origin that serves them. A
 * family (`text/`) or an open list never admits them, only their exact type. SVG is not one:
 * originals are served sandboxed, and uploads are never inlined as markup.
 */
export const ACTIVE_MIME_TYPES: readonly string[] = Object.freeze([
  'text/html',
  'application/xhtml+xml',
  'text/xml',
  'application/xml',
  'text/javascript',
  'application/javascript',
  'text/css',
]);

export const isActiveMimeType = (mimeType: string): boolean => ACTIVE_MIME_TYPES.includes(mimeType);

/** Bytes this many long cover every signature `detectMimeType` reads. */
export const MIME_SNIFF_BYTES = 16;

const SIGNATURES: ReadonlyArray<readonly [string, readonly number[]]> = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/gif', [0x47, 0x49, 0x46, 0x38]],
  ['application/pdf', [0x25, 0x50, 0x44, 0x46]],
  ['font/woff2', [0x77, 0x4f, 0x46, 0x32]],
  ['font/woff', [0x77, 0x4f, 0x46, 0x46]],
];

/** The bytes from `start` to `end` as ASCII. */
const ascii = (bytes: Uint8Array, start: number, end: number): string =>
  String.fromCharCode(...bytes.subarray(start, end));

/**
 * Magic-number sniffing of a file's first bytes for the formats worth trusting; falls back to
 * the declared type, normalised so the allowlist compares what is stored.
 */
export function detectMimeType(head: Uint8Array, declared: string): string {
  for (const [mimeType, bytes] of SIGNATURES) {
    if (bytes.every((byte, index) => head[index] === byte)) return mimeType;
  }
  // RIFF....WEBP
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return 'image/webp';
  // ISO-BMFF brands: AVIF and HEIC share the ftyp box.
  if (ascii(head, 4, 8) === 'ftyp') {
    const brand = ascii(head, 8, 12);
    if (brand.startsWith('avif')) return 'image/avif';
    if (brand.startsWith('heic') || brand.startsWith('mif1')) return 'image/heic';
    if (brand.startsWith('isom') || brand.startsWith('mp4')) return 'video/mp4';
  }
  // Unrecognised bytes keep the declared type; the allowlist still applies.
  return normaliseMimeType(declared);
}

/** A declared type as compared and stored: lowercase, without parameters. */
export function normaliseMimeType(declared: string): string {
  const type = declared.split(';')[0]?.trim().toLowerCase() ?? '';
  return type || 'application/octet-stream';
}

/** True when `mimeType` matches an allowlist entry; see `ACTIVE_MIME_TYPES`. */
export function mimeTypeAllowed(mimeType: string, allowed: readonly string[]): boolean {
  if (isActiveMimeType(mimeType)) return allowed.includes(mimeType);
  if (allowed.length === 0) return true;
  return allowed.some((entry) =>
    entry.endsWith('/') ? mimeType.startsWith(entry) : mimeType === entry,
  );
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/tiff': 'tif',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/ogg': 'ogv',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/webm': 'weba',
  'audio/flac': 'flac',
  'application/pdf': 'pdf',
  'application/rtf': 'rtf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'application/vnd.oasis.opendocument.presentation': 'odp',
  'application/zip': 'zip',
  'application/octet-stream': 'bin',
  'application/json': 'json',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'text/markdown': 'md',
  'text/html': 'html',
  'application/xhtml+xml': 'xhtml',
  'text/xml': 'xml',
  'application/xml': 'xml',
  'text/css': 'css',
  'text/javascript': 'js',
  'application/javascript': 'js',
  'font/woff2': 'woff2',
  'font/woff': 'woff',
  'font/ttf': 'ttf',
  'font/otf': 'otf',
};

/**
 * The file extension a stored object of `mimeType` gets, so a server that types files by
 * their extension serves them as the type the upload was checked as; `''` when unknown.
 */
export function extensionForMimeType(mimeType: string): string {
  return EXTENSIONS[mimeType] ?? '';
}

/** True when everything `entry` admits, the instance admits too. */
export function withinInstance(entry: string, instance: readonly string[]): boolean {
  if (instance.length === 0) return true;
  // A family must be listed whole; an exact type may be covered by its family.
  return entry.endsWith('/')
    ? instance.includes(entry)
    : instance.some((allowed) =>
        allowed.endsWith('/') ? entry.startsWith(allowed) : entry === allowed,
      );
}

/** The types both lists admit; `null` admits any type, `[]` none. */
export function intersectMimeTypes(
  a: readonly string[] | null,
  b: readonly string[] | null,
): string[] | null {
  if (a === null) return b === null ? null : [...b];
  if (b === null) return [...a];
  if (a.length === 0 || b.length === 0) return [];
  return [
    ...new Set([
      ...a.filter((entry) => withinInstance(entry, b)),
      ...b.filter((entry) => withinInstance(entry, a)),
    ]),
  ];
}
