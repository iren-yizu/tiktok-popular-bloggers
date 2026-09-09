import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

function finalSummary(stdout) {
  const start = stdout.indexOf('{\n  "runDirectory"');
  assert.notEqual(start, -1, `missing summary in output: ${stdout}`);
  return JSON.parse(stdout.slice(start));
}

const mainFields = [
  '序号', '原博主id（自填）', '主页链接（自填）', '博主类型（自填）', '备注（自填）',
  '24h内100k爆款数', '24h内300k爆款数', '24h内500k爆款数', '更新日期', '运行状态',
  '失败原因', '爆款视频链接', '监控状态', '监控建议', '连续无100k+次数', '最新视频发布时间',
];

async function reviewWithLatestVideoMode(t, videoMode) {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'tiktok-review-latest-video-'));
  t.after(async () => { await rm(tempDirectory, { recursive: true, force: true }); });

  const configPath = path.join(tempDirectory, 'monitor.json');
  const statePath = path.join(tempDirectory, 'lark-state.json');
  const fakeLarkCliPath = path.join(tempDirectory, 'fake-lark-cli.mjs');
  const fakeFetchPath = path.join(tempDirectory, 'fake-fetch.cjs');
  const fields = mainFields.map((name, index) => ({ name, id: `field-${index}` }));
  const ids = Object.fromEntries(fields.map((field) => [field.name, field.id]));
  const oldLatestVideoPublishedAt = Date.parse('2026-01-01T00:00:00.000Z');

  await writeFile(configPath, JSON.stringify({
    baseToken: 'test-base-token',
    tableId: 'main-table',
    maxRecordsPerRun: 10,
    tikhubUnitCost: 0.01,
    maxCostMultiplier: 3,
    tikhubEnvPath: path.join(tempDirectory, 'mishi.env'),
  }));
  await writeFile(path.join(tempDirectory, 'mishi.env'), 'TIKHUB_API_KEY=test-token\n');
  await writeFile(statePath, JSON.stringify({
    record: {
      [ids['序号']]: 1,
      [ids['原博主id（自填）']]: 'rileyluenews',
      [ids['主页链接（自填）']]: 'https://www.tiktok.com/@rileyluenews',
      [ids['博主类型（自填）']]: '热点案件',
      [ids['备注（自填）']]: '',
      [ids['24h内100k爆款数']]: 0,
      [ids['24h内300k爆款数']]: 0,
      [ids['24h内500k爆款数']]: 0,
      [ids['更新日期']]: '',
      [ids['运行状态']]: '',
      [ids['失败原因']]: '',
      [ids['爆款视频链接']]: '',
      [ids['监控状态']]: '监控中（正常执行）',
      [ids['监控建议']]: '持续监控（其余/数据不足）',
      [ids['连续无100k+次数']]: 0,
      [ids['最新视频发布时间']]: oldLatestVideoPublishedAt,
    },
  }));
  await writeFile(fakeLarkCliPath, `
import { readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const statePath = process.env.FAKE_LARK_STATE;
const fields = ${JSON.stringify(fields)};
const fieldIds = args.flatMap((value, index) => value === '--field-id' ? [args[index + 1]] : []);
const state = JSON.parse(readFileSync(statePath, 'utf8'));
const reply = (data) => console.log(JSON.stringify({ data }));
if (args.includes('+field-list')) {
  reply({ fields });
} else if (args.includes('+record-list')) {
  reply({ data: [fieldIds.map((fieldId) => state.record[fieldId] ?? '')], record_id_list: ['record-1'], has_more: false });
} else if (args.includes('+record-batch-update')) {
  const jsonFile = args[args.indexOf('--json') + 1].slice(1);
  const updates = JSON.parse(readFileSync(jsonFile, 'utf8')).update_records;
  Object.assign(state.record, updates['record-1']);
  writeFileSync(statePath, JSON.stringify(state));
  reply({});
} else if (args.includes('+record-get')) {
  reply({ data: [fieldIds.map((fieldId) => state.record[fieldId] ?? '')], record_id_list: ['record-1'], has_more: false });
} else {
  console.error('unexpected lark command: ' + args.join(' '));
  process.exit(1);
}
`);
  await writeFile(fakeFetchPath, `
const videoMode = process.env.TIKHUB_TEST_VIDEO_MODE;
const response = (body) => ({ ok: true, status: 200, json: async () => body });
global.fetch = async (url) => {
  const request = String(url);
  if (request.includes('get_user_id_and_sec_user_id_by_username')) {
    return response({ code: 0, data: { sec_user_id: 'test-sec-user-id' } });
  }
  if (request.includes('fetch_user_post_videos')) {
    const aweme_list = videoMode === 'invalid-create-time'
      ? [{ aweme_id: 'invalid-time', create_time: 1199999999, statistics: { play_count: 0 }, duration: 60 }]
      : [];
    return response({ code: 0, data: { aweme_list, has_more: false } });
  }
  throw new Error('unexpected TikHub request: ' + request);
};
`);

  const result = await runNode([runnerPath, '--config', configPath, '--review'], {
    cwd: tempDirectory,
    env: {
      ...process.env,
      FAKE_LARK_STATE: statePath,
      LARK_CLI_JS: fakeLarkCliPath,
      NODE_OPTIONS: `--require=${fakeFetchPath}`,
      TIKHUB_TEST_VIDEO_MODE: videoMode,
    },
  });

  assert.equal(result.code, 0, result.stderr);
  const summary = finalSummary(result.stdout);
  assert.equal(summary.reviewAdvice[0].advice, '持续监控（其余/数据不足）');
  const persisted = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(persisted.record[ids['监控建议']], '持续监控（其余/数据不足）');
}

test('review does not reuse a stored latest-video time when TikHub returns no valid current video time', async (t) => {
  await t.test('empty video list', async (subtest) => {
    await reviewWithLatestVideoMode(subtest, 'empty');
  });
  await t.test('invalid TikHub createTime', async (subtest) => {
    await reviewWithLatestVideoMode(subtest, 'invalid-create-time');
  });
});
