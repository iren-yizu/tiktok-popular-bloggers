import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scriptsDirectory = path.dirname(fileURLToPath(import.meta.url));
const runnerPath = path.join(scriptsDirectory, 'run-daily-profile-monitor.mjs');

function runNode(args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, options);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('review mode does not access an unavailable candidate table and emits empty candidate summary fields', async (t) => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'tiktok-review-no-candidates-'));
  t.after(async () => { await rm(tempDirectory, { recursive: true, force: true }); });

  const configPath = path.join(tempDirectory, 'monitor.json');
  const fakeLarkCliPath = path.join(tempDirectory, 'fake-lark-cli.mjs');
  await writeFile(configPath, JSON.stringify({
    baseToken: 'test-base-token',
    tableId: 'main-table',
    candidateTableId: 'candidate-table-that-must-not-be-read',
    maxRecordsPerRun: 10,
    tikhubUnitCost: 0.01,
    maxCostMultiplier: 3,
  }));
  await writeFile(fakeLarkCliPath, `
const args = process.argv.slice(2);
const tableId = args[args.indexOf('--table-id') + 1];
if (tableId !== 'main-table') {
  console.error('candidate table access: ' + tableId);
  process.exit(1);
}
if (args.includes('+field-list')) {
  console.log(JSON.stringify({ data: { fields: [
    '序号', '原博主id（自填）', '主页链接（自填）', '博主类型（自填）', '备注（自填）',
    '24h内100k爆款数', '24h内300k爆款数', '24h内500k爆款数', '更新日期', '运行状态',
    '失败原因', '爆款视频链接', '监控状态', '监控建议', '连续无100k+次数', '最新视频发布时间',
  ].map((name, index) => ({ name, id: 'field-' + index })) } }));
} else if (args.includes('+record-list')) {
  console.log(JSON.stringify({ data: { data: [], record_id_list: [], has_more: false } }));
} else {
  console.error('unexpected lark command');
  process.exit(1);
}
`);

  const result = await runNode([
    runnerPath,
    '--config', configPath,
    '--review',
  ], {
    cwd: tempDirectory,
    env: { ...process.env, LARK_CLI_JS: fakeLarkCliPath },
  });

  assert.equal(result.code, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.review, true);
  assert.deepEqual(summary.duplicateCandidateIdentities, []);
  assert.deepEqual(summary.candidates, {
    total: 0,
    byCategory: { 案件: 0, 热点: 0, 其他: 0 },
    recommendedByCategory: { 案件: 0, 热点: 0, 其他: 0 },
    byBlogger: [],
  });
  assert.deepEqual(summary.pendingCandidateGroups, []);
  assert.deepEqual(summary.pendingCandidates, []);
  assert.equal(summary.candidateNotificationStatus, '');
  assert.equal(summary.markedNotified, '');
});
