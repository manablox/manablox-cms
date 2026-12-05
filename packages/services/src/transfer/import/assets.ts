import { ASSET_KEY_PREFIX, normaliseMimeType } from '@manablox/core';
import type { Repositories } from '@manablox/db';
import { buildStorageKey } from '@manablox/storage';
import { dateOf, dateOrNull, type ExportedAsset, type SpaceExport } from '../format.js';
import type { FilePlacement, StagedFile } from '../staging.js';

/** The ids among `ids` that already have an asset row. */
export async function existingAssets(repos: Repositories, ids: string[]): Promise<Set<string>> {
  return new Set((await repos.assets.listByIds(ids)).map((row) => row.id));
}

/**
 * Whether `key` lies in the new space's own part of storage. The space is new, so no other
 * space's file is there; one copied over with the export, or left by a space of this id
 * deleted before, is.
 */
const ownKey = (key: string, spaceId: string): boolean =>
  key.startsWith(`${ASSET_KEY_PREFIX}${spaceId}/`) && !key.split('/').includes('..');

/**
 * An uploaded export's assets as this instance stores them. One with a file in the archive
 * gets a new key in the new space and is typed, sized and summed by that file; one without
 * keeps its key only inside the new space's part of storage. An id a space already holds is
 * left out: adding it would hand that space's file, and the name and edits all its spaces
 * share, to the new space. A row no space holds any more is taken over as it is. Only the assets in `selected` change. Returns the export to
 * import, where each staged file goes, and notes on what was left out.
 */
export async function uploadedAssets(
  repos: Repositories,
  data: SpaceExport,
  selected: ReadonlySet<string>,
  staged: ReadonlyMap<string, StagedFile>,
): Promise<{ data: SpaceExport; placements: FilePlacement[]; notes: string[] }> {
  const assets = data.assets ?? [];
  const existing = [
    ...(await existingAssets(
      repos,
      assets.filter((asset) => selected.has(asset.id)).map((asset) => asset.id),
    )),
  ];
  const spacesOf = await repos.assets.listSpaceIdsByAssets(existing);
  const kept: ExportedAsset[] = [];
  const placements: FilePlacement[] = [];
  const notes: string[] = [];
  for (const asset of assets) {
    if (!selected.has(asset.id)) {
      kept.push(asset);
      continue;
    }
    if (existing.includes(asset.id)) {
      if (spacesOf.get(asset.id)?.length) {
        notes.push(
          `Asset "${asset.name}" (${asset.id}) already belongs to another space and was not added; a superadmin can share it with this space.`,
        );
      } else {
        // Left by a deleted space and not purged yet: the stored row and file are taken over.
        kept.push(asset);
      }
      continue;
    }
    const file = staged.get(asset.key);
    if (!file) {
      const own = ownKey(asset.key, data.space.id);
      const mimeType = normaliseMimeType(asset.mimeType);
      const key = own ? asset.key : buildStorageKey(data.space.id, asset.filename, mimeType);
      kept.push({ ...asset, key, mimeType, ...(own ? {} : { size: 0, checksum: null }) });
      continue;
    }
    const key = buildStorageKey(data.space.id, asset.filename, file.mimeType);
    kept.push({
      ...asset,
      key,
      filename: key.split('/').pop() ?? asset.filename,
      mimeType: file.mimeType,
      size: file.size,
      checksum: file.checksum,
    });
    placements.push({ index: file.index, key, contentType: file.mimeType });
  }
  return { data: { ...data, ...(data.assets ? { assets: kept } : {}) }, placements, notes };
}

/** Assets are shared between spaces; an existing one only gets this space added. */
export async function importAssets(
  repos: Repositories,
  spaceId: string,
  assets: ExportedAsset[],
  actorId: string | null,
): Promise<void> {
  const known = await existingAssets(
    repos,
    assets.map((asset) => asset.id),
  );
  for (const asset of assets) {
    if (known.has(asset.id)) {
      await repos.assets.addToSpace(asset.id, spaceId);
      continue;
    }
    await repos.assets.create({
      ...asset,
      spaceId,
      publishAt: dateOrNull(asset.publishAt),
      unpublishAt: dateOrNull(asset.unpublishAt),
      actorId,
    });
    await repos.assets.restoreTimestamps(
      asset.id,
      dateOf(asset.createdAt),
      dateOf(asset.updatedAt),
    );
  }
}
