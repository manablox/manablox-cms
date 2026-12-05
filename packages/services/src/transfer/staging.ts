import { createHash } from 'node:crypto';
import { type Readable, Transform } from 'node:stream';
import { detectMimeType, MIME_SNIFF_BYTES, PRIVATE_KEY_PREFIX } from '@manablox/core';

/** The storage an import stages its file in; a `StorageDriver` fits. */
export interface ImportStorage {
  put(key: string, body: Buffer | Readable, options: { contentType: string }): Promise<unknown>;
  get(key: string): Promise<Buffer>;
  stream(key: string): Promise<Readable>;
  delete(key: string): Promise<void>;
  deletePrefix?(prefix: string): Promise<void>;
}

/** Where archive files are handed over: each entry's bytes as a stream, by its asset key. */
export interface ImportFileSink {
  /** Reads `body` to its end, or leaves it to the source when the file is not wanted. */
  put(key: string, body: Readable): Promise<unknown>;
}

/** Walks an archive's files into `sink`. */
export type ImportFileSource = (sink: ImportFileSink) => Promise<unknown>;

/** A file of the archive as staged, measured as it streamed past. */
export interface StagedFile {
  /** Its number under the staging area's `files/`. */
  index: number;
  size: number;
  /** SHA-256 of the bytes, hex, as an upload's checksum. */
  checksum: string;
  /** The type its first bytes show, else the one the export declared. */
  mimeType: string;
}

/** Where a restored asset's staged file goes once the import finished. */
export interface FilePlacement {
  index: number;
  key: string;
  contentType: string;
}

/** Staging prefix of all imports. */
const IMPORT_STAGING_PREFIX = `${PRIVATE_KEY_PREFIX}imports/`;

/**
 * An import's staging area under `private/imports/<id>/`: the export file (so Resume needs no
 * upload), the archive's files by number, and where each goes.
 */
export class ImportStaging {
  private readonly root: string;
  /** Numbers of the files this instance staged, for `remove` before `save`. */
  private readonly indexes: number[] = [];

  constructor(
    private readonly storage: ImportStorage,
    readonly id: string,
  ) {
    this.root = `${IMPORT_STAGING_PREFIX}${id}/`;
  }

  /**
   * Streams each archive entry in `wanted` (asset key to declared type) into staging once,
   * hashing, counting and sniffing it on the way. Returns the staged files by asset key.
   */
  async stageFiles(
    source: ImportFileSource,
    wanted: ReadonlyMap<string, string>,
  ): Promise<Map<string, StagedFile>> {
    const staged = new Map<string, StagedFile>();
    await source({
      put: async (key, body) => {
        const declared = wanted.get(key);
        if (declared === undefined || staged.has(key)) {
          body.resume();
          return;
        }
        const index = this.indexes.length;
        this.indexes.push(index);
        const file: StagedFile = { index, size: 0, checksum: '', mimeType: declared };
        staged.set(key, file);
        const hash = createHash('sha256');
        let head = Buffer.alloc(0);
        const meter = new Transform({
          transform(chunk: Buffer, _encoding, done) {
            hash.update(chunk);
            file.size += chunk.length;
            if (head.length < MIME_SNIFF_BYTES) {
              head = Buffer.concat([head, chunk]).subarray(0, MIME_SNIFF_BYTES);
            }
            done(null, chunk);
          },
        });
        body.on('error', (error) => meter.destroy(error));
        await this.storage.put(this.fileKey(index), body.pipe(meter), {
          contentType: 'application/octet-stream',
        });
        file.checksum = hash.digest('hex');
        file.mimeType = detectMimeType(head, declared);
      },
    });
    return staged;
  }

  /**
   * Keeps the export to import and where its staged files go, for `place` and a resume; a
   * staged file no asset takes is deleted.
   */
  async save(payload: unknown, placements: FilePlacement[]): Promise<void> {
    const placed = new Set(placements.map(({ index }) => index));
    for (const index of this.indexes) {
      if (!placed.has(index)) await this.storage.delete(this.fileKey(index));
    }
    await this.storage.put(`${this.root}space.json`, Buffer.from(JSON.stringify(payload)), {
      contentType: 'application/json',
    });
    await this.storage.put(`${this.root}files.json`, Buffer.from(JSON.stringify(placements)), {
      contentType: 'application/json',
    });
  }

  async payload(): Promise<unknown> {
    return JSON.parse((await this.storage.get(`${this.root}space.json`)).toString('utf8'));
  }

  /** Copies every staged file to its asset's key; returns the count. */
  async place(): Promise<number> {
    const placements = await this.placements();
    for (const { index, key, contentType } of placements) {
      await this.storage.put(key, await this.storage.stream(this.fileKey(index)), { contentType });
    }
    return placements.length;
  }

  /** Deletes everything staged. */
  async remove(): Promise<void> {
    const placed = (await this.placements().catch(() => [])).map(({ index }) => index);
    for (const index of new Set([...this.indexes, ...placed])) {
      await this.storage.delete(this.fileKey(index));
    }
    await this.storage.delete(`${this.root}files.json`);
    await this.storage.delete(`${this.root}space.json`);
    await this.storage.deletePrefix?.(this.root);
  }

  private async placements(): Promise<FilePlacement[]> {
    return JSON.parse(
      (await this.storage.get(`${this.root}files.json`)).toString('utf8'),
    ) as FilePlacement[];
  }

  private fileKey(index: number): string {
    return `${this.root}files/${index}`;
  }
}
