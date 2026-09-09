import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const lockModule = await import('./monitor-run-lock.mjs').catch(() => ({}));

test('rejects a second monitor run while the current run owns the lock', async () => {
  assert.equal(typeof lockModule.acquireMonitorRunLock, 'function');
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'tiktok-monitor-lock-'));
  const lockPath = path.join(tempDirectory, 'monitor.lock');
  const lock = await lockModule.acquireMonitorRunLock(lockPath, 'run-current');

  await assert.rejects(
    () => lockModule.acquireMonitorRunLock(lockPath, 'run-second'),
    /监控任务正在运行；本次未启动/,
  );

  await lock.release();
  await rm(tempDirectory, { recursive: true, force: true });
});
