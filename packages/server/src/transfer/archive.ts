import { PassThrough, type Readable } from 'node:stream';
import { ManabloxError } from '@manablox/core';
import {
  type ImportFileSink,
  SPACE_EXPORT_SECTIONS,
  type SpaceExport,
  type SpaceExportSection,
} from '@manablox/services';
import type { StorageDriver } from '@manablox/storage';
import { strToU8, Unzip, UnzipInflate, Zip, ZipDeflate, ZipPassThrough } from 'fflate';

/** A space export zip: the JSON manifest first, then every asset file it names. */
const MANIFEST_NAME = 'space.json';
const FILES_PREFIX = 'files/';

/** Core's export sections plus `files`. */
const ARCHIVE_SECTIONS = [...SPACE_EXPORT_SECTIONS, 'files'] as const;

/** A core section, `files`, or a data provider's kind. */
export type ArchiveSection = (typeof ARCHIVE_SECTIONS)[number] | SpaceExportSection;

export interface ArchiveManifest extends SpaceExport {
  /** Number of asset files after the manifest. */
  archive: { files: number };
}

/** Whether `value` is a core section, `files`, or one of the data provider `kinds`. */
export function isArchiveSection(
  value: string,
  kinds: readonly string[] = [],
): value is ArchiveSection {
  return (ARCHIVE_SECTIONS as readonly string[]).includes(value) || kinds.includes(value);
}

/** Inflation limits per entry and per archive, against zip bombs; entries are streamed. */
export interface ArchiveLimits {
  maxEntryBytes: number;
  maxTotalBytes: number;
}

const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxEntryBytes: 512 * 1024 * 1024,
  maxTotalBytes: 4 * 1024 * 1024 * 1024,
};

/**
 * The largest manifest or plain JSON export, inflated: it is read whole and parsed, which
 * takes several times its size in memory.
 */
export const MANIFEST_MAX_BYTES = 100 * 1024 * 1024;

/**
 * Streams the manifest, then each asset still in storage (stored, not deflated). Honours
 * backpressure so a slow download does not buffer the bucket.
 */
export function writeArchive(
  payload: SpaceExport,
  storage: StorageDriver,
): { stream: ReadableStream<Uint8Array>; files: Promise<number> } {
  let resolveFiles: (count: number) => void = () => {};
  const files = new Promise<number>((resolve) => {
    resolveFiles = resolve;
  });

  let wanted: (() => void) | null = null;
  const whenWanted = (controller: ReadableStreamDefaultController<Uint8Array>) =>
    (controller.desiredSize ?? 1) > 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          wanted = resolve;
        });

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const zip = new Zip((error, chunk, final) => {
        if (error) {
          controller.error(error);
          return;
        }
        controller.enqueue(chunk);
        if (final) controller.close();
      });

      void (async () => {
        try {
          const present: NonNullable<SpaceExport['assets']> = [];
          for (const asset of payload.assets ?? []) {
            if (await storage.exists(asset.key)) present.push(asset);
          }
          resolveFiles(present.length);

          const manifest: ArchiveManifest = { ...payload, archive: { files: present.length } };
          const entry = new ZipDeflate(MANIFEST_NAME, { level: 6 });
          zip.add(entry);
          // Compact: indenting would add megabytes for a reader that holds it in memory.
          entry.push(strToU8(JSON.stringify(manifest)), true);

          for (const asset of present) {
            const file = new ZipPassThrough(FILES_PREFIX + asset.key);
            zip.add(file);
            for await (const chunk of await storage.stream(asset.key)) {
              await whenWanted(controller);
              file.push(chunk instanceof Uint8Array ? chunk : Buffer.from(chunk));
            }
            file.push(new Uint8Array(0), true);
          }
          zip.end();
        } catch (error) {
          resolveFiles(0);
          controller.error(error);
        }
      })();
    },
    pull() {
      wanted?.();
      wanted = null;
    },
  });

  return { stream, files };
}

/** Reads the manifest (the first entry) and stops; past `maxBytes` inflated it is refused. */
export async function readManifest(
  source: AsyncIterable<Uint8Array>,
  maxBytes: number = MANIFEST_MAX_BYTES,
): Promise<ArchiveManifest> {
  let manifest: ArchiveManifest | null = null;
  await scanArchive(
    source,
    (name) => {
      if (name !== MANIFEST_NAME) return null;
      return async (body) => {
        const chunks: Uint8Array[] = [];
        for await (const chunk of body) chunks.push(chunk as Uint8Array);
        try {
          manifest = JSON.parse(Buffer.from(concat(chunks)).toString('utf8')) as ArchiveManifest;
        } catch {
          throw ManabloxError.badRequest('space.import.notAnExport');
        }
        return true;
      };
    },
    { maxEntryBytes: maxBytes, maxTotalBytes: maxBytes },
  );
  if (!manifest) throw ManabloxError.badRequest('space.import.notAnExport');
  return manifest;
}

/**
 * Streams the files of the asset `keys` into `sink`, each once, ignoring other entries.
 * Returns the count handed over.
 */
export async function extractFiles(
  source: AsyncIterable<Uint8Array>,
  keys: ReadonlySet<string>,
  sink: ImportFileSink,
  limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS,
): Promise<number> {
  const seen = new Set<string>();
  await scanArchive(
    source,
    (name) => {
      if (!name.startsWith(FILES_PREFIX)) return null;
      const key = name.slice(FILES_PREFIX.length);
      if (!keys.has(key) || seen.has(key)) return null;
      seen.add(key);
      return async (body) => {
        await sink.put(key, body);
        return false;
      };
    },
    limits,
  );
  return seen.size;
}

/**
 * One pass over an archive; `select` picks entries and reads each as a stream, `true` stops.
 * The next archive bytes wait until the entry's reader caught up, so an entry is never held
 * whole, and a reader that fails ends the pass.
 */
async function scanArchive(
  source: AsyncIterable<Uint8Array>,
  select: (name: string) => ((body: Readable) => Promise<boolean>) | null,
  limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS,
): Promise<void> {
  let failure: unknown = null;
  let stop = false;
  let total = 0;
  const reading: Array<Promise<void>> = [];
  const bodies: PassThrough[] = [];

  const unzip = new Unzip((file) => {
    const handle = select(file.name);
    if (!handle) return;
    const body = new PassThrough();
    bodies.push(body);
    let size = 0;
    reading.push(
      handle(body).then(
        (done) => {
          if (done) stop = true;
          // What the reader left is read past, so the archive goes on.
          body.resume();
        },
        (error: unknown) => {
          failure ??= error;
          body.destroy();
        },
      ),
    );
    file.ondata = (error, chunk, final) => {
      if (failure || stop) return;
      if (error) {
        failure = error;
        body.destroy();
        return;
      }
      // Count inflated bytes; header sizes can lie.
      size += chunk.length;
      total += chunk.length;
      if (size > limits.maxEntryBytes || total > limits.maxTotalBytes) {
        failure = ManabloxError.badRequest('space.import.tooLarge', {
          entry: file.name,
          maxEntryBytes: limits.maxEntryBytes,
          maxTotalBytes: limits.maxTotalBytes,
        });
        body.destroy();
        return;
      }
      if (chunk.length) body.write(chunk);
      if (final) body.end();
    };
    file.start();
  });
  unzip.register(UnzipInflate);

  /** Waits until the entry being written drained, or is done with. */
  const caughtUp = () =>
    new Promise<void>((resolve) => {
      const body = bodies.at(-1);
      if (!body?.writableNeedDrain || body.destroyed) {
        resolve();
        return;
      }
      const done = () => {
        body.off('drain', done);
        body.off('close', done);
        resolve();
      };
      body.on('drain', done);
      body.on('close', done);
    });

  /** Ends every reader before a failure is thrown, so none writes after the caller cleaned up. */
  const fail = async () => {
    for (const body of bodies) body.destroy();
    await Promise.allSettled(reading);
    throw failure;
  };

  for await (const chunk of source) {
    unzip.push(chunk instanceof Uint8Array ? chunk : Buffer.from(chunk), false);
    await caughtUp();
    if (failure) return fail();
    if (stop) break;
  }
  if (!stop) unzip.push(new Uint8Array(0), true);
  await Promise.all(reading);
  if (failure) return fail();
}

function concat(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0] as Uint8Array;
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
