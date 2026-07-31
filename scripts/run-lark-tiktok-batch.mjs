import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const monitorConfig = await readJsonFile(path.join(process.cwd(), 'config', 'monitor.config.json'), null);
if (!monitorConfig?.baseToken || !monitorConfig.tableId) {
  throw new Error('Missing config/monitor.config.json baseToken or tableId');
}
const baseToken = monitorConfig.baseToken;
const tableId = monitorConfig.tableId;
const avatarFieldId = 'fldSkSEh5E';
const larkCliScriptPath = 'C:\\Users\\yizu\\AppData\\Roaming\\npm\\node_modules\\@larksuite\\cli\\scripts\\run.js';
const targetRowsPath = path.join(process.cwd(), 'tmp', 'current-target-rows.json');
const existingOriginalIdsPath = path.join(process.cwd(), 'tmp', 'existing-original-ids.json');
const existingSourceIdsPath = path.join(process.cwd(), 'tmp', 'existing-source-ids.json');
const progressPath = path.join(process.cwd(), 'tmp', 'batch-run-progress.json');
const limitArgIndex = process.argv.indexOf('--limit');
const runLimit = limitArgIndex >= 0 ? Number(process.argv[limitArgIndex + 1]) : Number.POSITIVE_INFINITY;
const startSeqArgIndex = process.argv.indexOf('--start-seq');
const startSeq = startSeqArgIndex >= 0 ? Number(process.argv[startSeqArgIndex + 1]) : 0;

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function readJsonFile(filePath, fallbackValue) {
  if (!existsSync(filePath)) return fallbackValue;
  return JSON.parse(await readFile(filePath, 'utf8'));
}

function runCommand(command, args, options = {}) {
  const timeoutMs = options.timeoutMs || 60000;
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env: { ...process.env, LARK_CLI_NO_PROXY: '1', ...(options.env || {}) },
      shell: process.platform === 'win32' && command.toLowerCase().endsWith('.cmd'),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      stderr += `\ncommand timed out after ${timeoutMs}ms`;
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: `${stderr}\n${error.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function firstNonSourceVideo(searchData) {
  return (searchData?.videos || []).find((video) => {
    if (video.isSourceAccount) return false;
    if (/^\d{10,}$/.test(String(video.accountId || ''))) return false;
    if (/commented:|liked your video|following accounts|activity|messages|\u53d1\u8868\u4e86\u8bc4\u8bba|\u70b9\u8d5e\u4e86\u4f60\u7684\u89c6\u9891|\u5173\u6ce8\u8d26\u53f7/i.test(String(video.text || ''))) return false;
    return true;
  }) || null;
}

function selectOriginalCandidate(sourcePackage) {
  return firstNonSourceVideo(sourcePackage.taggedSearch) || firstNonSourceVideo(sourcePackage.noTagSearch);
}

function normalizeAccountId(accountId) {
  return String(accountId || '').replace(/\s+/g, '').toLowerCase();
}

function statusFromSourceFailure(stderr) {
  const text = String(stderr || '');
  if (/no latest videos found|timed out|HTTP|CDP|context|target|net::|failed/i.test(text)) return 'RETRY';
  return 'RETRY';
}

async function writeRow(recordId, sourceAccountId, status, profile = null) {
  const args = ['scripts/write-lark-update-json.mjs', sourceAccountId, status];
  if (profile) {
    args.push(profile.profileUrl, profile.followerCount || '', profile.updateFrequency || '');
  }
  const jsonRun = await runCommand(process.execPath, args, { timeoutMs: 15000 });
  if (jsonRun.code !== 0) throw new Error(`write json failed for @${sourceAccountId}: ${jsonRun.stderr}`);
  const jsonPath = path.relative(process.cwd(), jsonRun.stdout.trim().split(/\r?\n/).pop());
  const upsertRun = await runLarkCommandWithRetries([
    'base',
    '+record-upsert',
    '--as',
    'user',
    '--base-token',
    baseToken,
    '--table-id',
    tableId,
    '--record-id',
    recordId,
    '--json',
    `@${jsonPath}`,
  ]);
  if (upsertRun.code !== 0) throw new Error(`lark upsert failed for @${sourceAccountId}: ${upsertRun.stderr}`);
}

async function uploadAvatar(recordId, avatarPath) {
  if (!avatarPath) return;
  const relativeAvatarPath = path.relative(process.cwd(), avatarPath);
  const uploadRun = await runLarkCommandWithRetries([
    'base',
    '+record-upload-attachment',
    '--as',
    'user',
    '--base-token',
    baseToken,
    '--table-id',
    tableId,
    '--record-id',
    recordId,
    '--field-id',
    avatarFieldId,
    '--file',
    relativeAvatarPath,
  ], 60000);
  if (uploadRun.code !== 0) throw new Error(`avatar upload failed for ${avatarPath}: ${uploadRun.stderr}`);
}

async function runLarkCommandWithRetries(args, timeoutMs = 45000) {
  let lastRun = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    lastRun = await runCommand(process.execPath, [larkCliScriptPath, ...args], { timeoutMs });
    if (lastRun.code === 0) return lastRun;
    if (!/EOF|timeout|ECONN|ETIMEDOUT|socket|network/i.test(lastRun.stderr) || attempt === 3) return lastRun;
    await wait(3000 * attempt);
  }
  return lastRun;
}

async function main() {
  await mkdir(path.join(process.cwd(), 'tmp'), { recursive: true });
  const targetRows = (await readJsonFile(targetRowsPath, [])).filter((row) => row.seq >= startSeq);
  const existingOriginalIds = new Set((await readJsonFile(existingOriginalIdsPath, [])).map(normalizeAccountId));
  const existingSourceIds = new Set((await readJsonFile(existingSourceIdsPath, [])).map(normalizeAccountId));
  const progress = await readJsonFile(progressPath, { processedSourceIds: [], results: [] });
  const recordIdBySeq = new Map(targetRows.map((row) => [row.seq, row.recordId]));
  const processedRecordIds = new Set(progress.processedRecordIds || []);
  for (const result of progress.results || []) {
    const recordId = recordIdBySeq.get(result.seq);
    if (recordId) processedRecordIds.add(recordId);
  }
  for (const result of progress.results || []) {
    if (result.status === 'FOUND') existingOriginalIds.add(normalizeAccountId(result.originalAccountId));
  }
  const rowsToRun = targetRows
    .filter((row) => row.sourceAccountId && !processedRecordIds.has(row.recordId))
    .slice(0, runLimit);

  let consecutiveRetries = 0;
  for (const row of rowsToRun) {
    const sourceAccountId = row.sourceAccountId;
    console.log(`[${row.seq}] source @${sourceAccountId}`);
    if (existingSourceIds.has(normalizeAccountId(sourceAccountId))) {
      await writeRow(row.recordId, sourceAccountId, 'DUPLICATE');
      progress.results.push({ seq: row.seq, sourceAccountId, status: 'DUPLICATE', duplicateSource: 'existing-table' });
      progress.processedSourceIds.push(sourceAccountId);
      progress.processedRecordIds = [...processedRecordIds.add(row.recordId)];
      await writeFile(progressPath, JSON.stringify(progress, null, 2));
      console.log(`[${row.seq}] DUPLICATE existing source`);
      await wait(2000);
      continue;
    }

    const earlierSourceResult = (progress.results || []).find((result) => {
      return normalizeAccountId(result.sourceAccountId) === normalizeAccountId(sourceAccountId)
        && result.seq !== row.seq
        && ['FOUND', 'DUPLICATE'].includes(result.status);
    });
    if (earlierSourceResult) {
      await writeRow(row.recordId, sourceAccountId, 'DUPLICATE');
      progress.results.push({ seq: row.seq, sourceAccountId, status: 'DUPLICATE', duplicateSourceSeq: earlierSourceResult.seq });
      progress.processedSourceIds.push(sourceAccountId);
      progress.processedRecordIds = [...processedRecordIds.add(row.recordId)];
      await writeFile(progressPath, JSON.stringify(progress, null, 2));
      console.log(`[${row.seq}] DUPLICATE source seq ${earlierSourceResult.seq}`);
      await wait(2000);
      continue;
    }

    const sourceRun = await runCommand(process.execPath, [
      'scripts/tiktok-compact-source-run.mjs',
      sourceAccountId,
    ], { timeoutMs: 90000, env: { SOURCE_RUN_ATTEMPTS: '2' } });

    if (sourceRun.code !== 0) {
      const status = statusFromSourceFailure(sourceRun.stderr);
      await writeRow(row.recordId, sourceAccountId, status);
      progress.results.push({ seq: row.seq, sourceAccountId, status, error: sourceRun.stderr.trim().slice(0, 500) });
      progress.processedSourceIds.push(sourceAccountId);
      progress.processedRecordIds = [...processedRecordIds.add(row.recordId)];
      await writeFile(progressPath, JSON.stringify(progress, null, 2));
      consecutiveRetries += 1;
      console.log(`[${row.seq}] ${status}`);
      if (consecutiveRetries >= 4) await wait(20000);
      await wait(3000);
      continue;
    }

    consecutiveRetries = 0;
    const sourcePackage = JSON.parse(sourceRun.stdout);
    const candidate = selectOriginalCandidate(sourcePackage);
    if (!candidate) {
      await writeRow(row.recordId, sourceAccountId, 'NOT_FOUND');
      progress.results.push({ seq: row.seq, sourceAccountId, status: 'NOT_FOUND', title: sourcePackage.titleData?.cleanedTitle || '' });
      progress.processedSourceIds.push(sourceAccountId);
      progress.processedRecordIds = [...processedRecordIds.add(row.recordId)];
      await writeFile(progressPath, JSON.stringify(progress, null, 2));
      console.log(`[${row.seq}] NOT_FOUND`);
      await wait(2500);
      continue;
    }

    const originalAccountId = normalizeAccountId(candidate.accountId);
    if (existingOriginalIds.has(originalAccountId)) {
      await writeRow(row.recordId, sourceAccountId, 'DUPLICATE');
      progress.results.push({ seq: row.seq, sourceAccountId, status: 'DUPLICATE', originalAccountId: candidate.accountId });
      progress.processedSourceIds.push(sourceAccountId);
      progress.processedRecordIds = [...processedRecordIds.add(row.recordId)];
      await writeFile(progressPath, JSON.stringify(progress, null, 2));
      console.log(`[${row.seq}] DUPLICATE @${candidate.accountId}`);
      await wait(2500);
      continue;
    }

    const profileRun = await runCommand(process.execPath, [
      'scripts/tiktok-blogger-profile-package.mjs',
      candidate.accountId,
      '--refresh',
      '--video-url',
      candidate.videoUrl,
    ], { timeoutMs: 105000 });
    if (profileRun.code !== 0) {
      await writeRow(row.recordId, sourceAccountId, 'RETRY');
      progress.results.push({ seq: row.seq, sourceAccountId, status: 'RETRY', originalAccountId: candidate.accountId, error: profileRun.stderr.trim().slice(0, 500) });
      progress.processedSourceIds.push(sourceAccountId);
      progress.processedRecordIds = [...processedRecordIds.add(row.recordId)];
      await writeFile(progressPath, JSON.stringify(progress, null, 2));
      console.log(`[${row.seq}] RETRY profile @${candidate.accountId}`);
      await wait(3000);
      continue;
    }

    const profile = JSON.parse(profileRun.stdout);
    await writeRow(row.recordId, sourceAccountId, candidate.accountId, profile);
    await uploadAvatar(row.recordId, profile.avatarScreenshotPath);
    existingOriginalIds.add(originalAccountId);
    progress.results.push({ seq: row.seq, sourceAccountId, status: 'FOUND', originalAccountId: candidate.accountId, followerCount: profile.followerCount, updateFrequency: profile.updateFrequency });
    progress.processedSourceIds.push(sourceAccountId);
    progress.processedRecordIds = [...processedRecordIds.add(row.recordId)];
    await writeFile(progressPath, JSON.stringify(progress, null, 2));
    console.log(`[${row.seq}] FOUND @${candidate.accountId}`);
    await wait(3500);
  }

  const counts = progress.results.reduce((countsByStatus, result) => {
    countsByStatus[result.status] = (countsByStatus[result.status] || 0) + 1;
    return countsByStatus;
  }, {});
  console.log(JSON.stringify({ ranThisPass: rowsToRun.length, totalProcessed: processedRecordIds.size, counts }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
