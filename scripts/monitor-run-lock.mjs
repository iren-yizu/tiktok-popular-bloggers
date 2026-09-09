import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';

export async function acquireMonitorRunLock(lockPath, runId) {
  await mkdir(path.dirname(lockPath), { recursive: true });
  let lockFile;
  try {
    lockFile = await open(lockPath, 'wx');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = await readFile(lockPath, 'utf8').catch(() => '');
    const currentRun = String(existing || '').trim();
    throw new Error(currentRun
      ? `监控任务正在运行；本次未启动（${currentRun}）`
      : '监控任务正在运行；本次未启动');
  }
  await lockFile.writeFile(runId);
  await lockFile.close();
  return {
    async release() {
      await unlink(lockPath).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    },
  };
}
