import { getSql } from './db.js';
import { deleteStorageObject, deleteStorageObjects, listObjectsByPrefix } from './storage.js';

let lastCleanupAt = 0;
const CLEANUP_THROTTLE_MS = 5 * 60 * 1000; // 5 minutes
const PENDING_ABANDONED_MS = 15 * 60 * 1000; // 15 minutes (3x presigned PUT 5m expiry)

export interface CleanupResult {
  deletedFiles: number;
  deletedStorageObjects: number;
  deletedRateLimits: number;
  deletedOrphanedStagingObjects: number;
}

export async function cleanupExpiredFiles(options?: {
  force?: boolean;
  limit?: number;
}): Promise<CleanupResult> {
  const now = Date.now();
  if (!options?.force && now - lastCleanupAt < CLEANUP_THROTTLE_MS) {
    return {
      deletedFiles: 0,
      deletedStorageObjects: 0,
      deletedRateLimits: 0,
      deletedOrphanedStagingObjects: 0,
    };
  }
  lastCleanupAt = now;

  const sql = getSql();
  const limit = options?.limit ?? 100;

  // Delete files past expiration (excluding NULL permanent files) AND abandoned pending uploads older than 15 minutes
  const expiredRows = (await sql`
    SELECT id, storage_path
    FROM public.shared_files
    WHERE (expires_at IS NOT NULL AND expires_at <= now())
       OR (status = 'pending' AND created_at <= now() - interval '15 minutes')
    ORDER BY expires_at ASC NULLS LAST
    LIMIT ${limit}
  `) as Array<{ id: string; storage_path: string }>;

  let deletedStorageObjects = 0;
  let deletedFiles = 0;

  if (expiredRows.length > 0) {
    const keys = expiredRows.map((r) => r.storage_path).filter(Boolean);
    if (keys.length > 0) {
      await deleteStorageObjects(keys);
      deletedStorageObjects = keys.length;
    }

    const ids = expiredRows.map((r) => r.id);
    const deleted = (await sql`
      DELETE FROM public.shared_files
      WHERE id = ANY(${ids}::uuid[])
      RETURNING id
    `) as Array<{ id: string }>;
    deletedFiles = deleted.length;
  }

  // On forced/cron cleanup, also sweep orphaned S3 objects under pending/ with no active DB row
  let deletedOrphanedStagingObjects = 0;
  if (options?.force) {
    try {
      const listed = await listObjectsByPrefix({ prefix: 'pending/', maxKeys: 500 });
      const candidates = (listed.Contents || []).filter((obj) => {
        if (!obj.Key || !obj.LastModified) return false;
        return Date.now() - obj.LastModified.getTime() > PENDING_ABANDONED_MS;
      });

      if (candidates.length > 0) {
        const activeRows = (await sql`
          SELECT storage_path
          FROM public.shared_files
          WHERE storage_path LIKE 'pending/%'
        `) as Array<{ storage_path: string }>;
        const activeSet = new Set(activeRows.map((r) => r.storage_path));
        const orphanKeys = candidates
          .map((c) => c.Key!)
          .filter((k) => !activeSet.has(k));

        if (orphanKeys.length > 0) {
          await deleteStorageObjects(orphanKeys);
          deletedOrphanedStagingObjects = orphanKeys.length;
        }
      }
    } catch {
      // Best-effort orphan sweep
    }
  }

  let deletedRateLimits = 0;
  try {
    const rl = (await sql`
      DELETE FROM public.rate_limits
      WHERE reset_at <= now() - interval '1 hour'
      RETURNING key
    `) as Array<{ key: string }>;
    deletedRateLimits = rl.length;
  } catch {
    // Rate limit table may not exist yet on first run
  }

  return {
    deletedFiles,
    deletedStorageObjects,
    deletedRateLimits,
    deletedOrphanedStagingObjects,
  };
}

export async function purgeSingleFileRecord(id: string, storagePath: string): Promise<void> {
  const sql = getSql();
  try {
    if (storagePath) {
      await deleteStorageObject(storagePath);
    }
  } catch {
    // Ignore missing object in storage so DB cleanup still proceeds
  }
  await sql`
    DELETE FROM public.shared_files
    WHERE id = ${id}::uuid
  `;
}
