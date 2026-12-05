import type { AssetImageEdits, MediaPreset } from '@manablox/core';
import sharp, { type Metadata, type Sharp } from 'sharp';
import { coverWindow, hasAdjustments, rotatedSize } from './edits.js';

/** Formats a variant can be rendered in. */
export const IMAGE_FORMATS = new Set(['avif', 'webp', 'jpeg', 'png']);

/**
 * Renders a preset through the edits in the editor's order: EXIF orientation, mirror,
 * turn, crop plus `cover` focal window (one extract), resize, then colour (cheaper after).
 */
export async function transform(
  source: Buffer,
  preset: MediaPreset,
  format: string,
  edits: AssetImageEdits,
  maxPixels: number,
): Promise<Buffer> {
  // `autoOrient` handles EXIF, since sharp allows only one `rotate()`. Sharp always
  // mirrors before turning, matching the editor preview.
  const pipeline = sharp(source, { failOn: 'error', limitInputPixels: maxPixels }).autoOrient();
  if (edits.flipHorizontal) pipeline.flop();
  if (edits.flipVertical) pipeline.flip();
  if (edits.rotate) pipeline.rotate(edits.rotate);

  const meta = await pipeline.metadata();
  const oriented = rotatedSize(orientedSize(meta) ?? { width: 0, height: 0 }, edits.rotate);
  let region = edits.crop ?? null;
  const size = region ? { width: region.width, height: region.height } : oriented;

  if (preset.width && preset.height && (preset.fit ?? 'inside') === 'cover' && size) {
    const window = coverWindow(
      size,
      { width: preset.width, height: preset.height },
      edits.focalPoint ?? undefined,
    );
    region = {
      left: (region?.left ?? 0) + window.left,
      top: (region?.top ?? 0) + window.top,
      width: window.width,
      height: window.height,
    };
  }

  if (region) pipeline.extract(region);

  if (preset.width || preset.height) {
    pipeline.resize({
      ...(preset.width ? { width: preset.width } : {}),
      ...(preset.height ? { height: preset.height } : {}),
      fit: preset.fit ?? 'inside',
      withoutEnlargement: true,
    });
  }

  applyColour(pipeline, edits);

  const quality = preset.quality ?? 82;
  switch (format) {
    case 'avif':
      return pipeline.avif({ quality }).toBuffer();
    case 'png':
      return pipeline.png().toBuffer();
    case 'jpeg':
      return pipeline.jpeg({ quality, mozjpeg: true }).toBuffer();
    default:
      return pipeline.webp({ quality }).toBuffer();
  }
}

/** Sepia as a channel mix. */
const SEPIA: [[number, number, number], [number, number, number], [number, number, number]] = [
  [0.393, 0.769, 0.189],
  [0.349, 0.686, 0.168],
  [0.272, 0.534, 0.131],
];

/** Adjustments, then the effect. Contrast is a linear ramp about mid-grey. */
function applyColour(pipeline: Sharp, edits: AssetImageEdits): void {
  const adjust = edits.adjust ?? null;
  if (hasAdjustments(adjust) && adjust) {
    const { brightness, saturation, hue } = adjust;
    if (
      (brightness !== undefined && brightness !== 1) ||
      (saturation !== undefined && saturation !== 1) ||
      (hue !== undefined && hue !== 0)
    ) {
      pipeline.modulate({
        ...(brightness !== undefined ? { brightness } : {}),
        ...(saturation !== undefined ? { saturation } : {}),
        ...(hue !== undefined ? { hue } : {}),
      });
    }
    const contrast = adjust.contrast;
    if (contrast !== undefined && contrast !== 1) {
      pipeline.linear(contrast, 128 * (1 - contrast));
    }
  }

  switch (edits.effect) {
    case 'grayscale':
      pipeline.greyscale();
      break;
    case 'sepia':
      // Alpha is left untouched.
      pipeline.recomb(SEPIA);
      break;
    case 'invert':
      pipeline.negate({ alpha: false });
      break;
    default:
      break;
  }
}

/**
 * The pixels of an image (width x height of its first frame), read from its header without
 * decoding it; `null` for what sharp cannot read.
 */
export async function imagePixels(body: Buffer | string, mimeType: string): Promise<number | null> {
  if (!mimeType.startsWith('image/')) return null;
  try {
    const { width, height } = await sharp(body, { limitInputPixels: false }).metadata();
    return width && height ? width * height : null;
  } catch {
    return null;
  }
}

export async function probeImage(body: Buffer | string, mimeType: string) {
  if (!mimeType.startsWith('image/')) return null;
  try {
    return orientedSize(await sharp(body, { limitInputPixels: false }).metadata());
  } catch {
    // A format sharp cannot read is stored without dimensions.
    return null;
  }
}

/** Formats an upload is written again in to drop its metadata; others are stored as sent. */
const REWRITE: Readonly<Record<string, (image: Sharp) => Sharp>> = {
  'image/jpeg': (image) => image.jpeg({ quality: 92 }),
  'image/png': (image) => image.png(),
  'image/webp': (image) => image.webp({ quality: 92 }),
  'image/tiff': (image) => image.tiff(),
};

/**
 * The image written again without EXIF (location included), XMP and IPTC, turned upright
 * and keeping its colour profile; `null` when it carries none of them or is not a format
 * written again (HEIC, AVIF, GIF), so the upload is stored as sent.
 */
export async function withoutMetadata(
  body: Buffer | string,
  mimeType: string,
  maxPixels: number,
): Promise<Buffer | null> {
  const write = REWRITE[mimeType];
  if (!write) return null;
  const meta = await sharp(body, { limitInputPixels: false }).metadata();
  if (!meta.exif && !meta.xmp && !meta.iptc) return null;
  return write(
    sharp(body, { limitInputPixels: maxPixels }).autoOrient().keepIccProfile(),
  ).toBuffer();
}

/** A rendered variant's stored dimensions. */
export async function renderedSize(
  body: Buffer,
): Promise<{ width: number | null; height: number | null }> {
  const meta = await sharp(body).metadata();
  return { width: meta.width ?? null, height: meta.height ?? null };
}

/** The size as displayed, with EXIF orientation applied. */
function orientedSize(meta: Metadata): { width: number; height: number } | null {
  if (!meta.width || !meta.height) return null;
  const swapped = (meta.orientation ?? 1) >= 5;
  return swapped
    ? { width: meta.height, height: meta.width }
    : { width: meta.width, height: meta.height };
}
