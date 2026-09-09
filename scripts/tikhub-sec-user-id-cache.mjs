import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export class SecUserIdCacheWriteError extends Error {
  constructor(operation, cause) {
    super(`Could not write TikHub user cache during ${operation}: ${cause.code || 'filesystem error'}`);
    this.name = 'SecUserIdCacheWriteError';
    this.cause = cause;
  }
}

function normalizedSecUserId(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

async function throwAfterTemporaryFileCleanup(temporaryPath, operation, cause) {
  try {
    await unlink(temporaryPath);
  } catch (cleanupError) {
    if (cleanupError.code !== 'ENOENT') {
      throw new SecUserIdCacheWriteError(`cleaning up after ${operation}`, cleanupError);
    }
  }
  throw new SecUserIdCacheWriteError(operation, cause);
}

export async function readSecUserIds(cachePath) {
  let serialized;
  try {
    serialized = await readFile(cachePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return new Map();
    throw new Error(`Could not read TikHub user cache: ${error.code || error.message}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw new Error('Could not read TikHub user cache: invalid JSON');
  }
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
    throw new Error('Could not read TikHub user cache: expected a JSON object');
  }
  return new Map(Object.entries(parsed).map(([accountId, secUserId]) => {
    const normalized = normalizedSecUserId(secUserId);
    if (!normalized) {
      throw new Error('Could not read TikHub user cache: expected a non-empty string sec_user_id');
    }
    return [accountId, normalized];
  }));
}

export async function writeSecUserIds(cachePath, secUserIds) {
  const entries = Array.from(secUserIds, ([accountId, secUserId]) => {
    const normalized = normalizedSecUserId(secUserId);
    if (!normalized) {
      throw new SecUserIdCacheWriteError('validating sec_user_id cache values', { code: 'EINVAL' });
    }
    return [accountId, normalized];
  });
  const directory = path.dirname(cachePath);
  const temporaryPath = path.join(
    directory,
    `.${path.basename(cachePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    await mkdir(directory, { recursive: true });
  } catch (error) {
    throw new SecUserIdCacheWriteError('creating the cache directory', error);
  }
  try {
    await writeFile(temporaryPath, JSON.stringify(Object.fromEntries(entries), null, 2));
  } catch (error) {
    await throwAfterTemporaryFileCleanup(temporaryPath, 'writing the temporary cache file', error);
  }
  try {
    await rename(temporaryPath, cachePath);
  } catch (error) {
    await throwAfterTemporaryFileCleanup(temporaryPath, 'replacing the cache file', error);
  }
}
