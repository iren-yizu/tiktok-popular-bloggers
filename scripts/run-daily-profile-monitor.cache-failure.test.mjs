import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

test('daily runner stops before retrying or fetching videos when atomic cache persistence fails', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tikhub-cache-write-failure-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = path.join(directory, 'monitor.json');
  const larkCliPath = path.join(directory, 'fake-lark-cli.mjs');
  const fetchPreloadPath = path.join(directory, 'fake-fetch.mjs');
  const cachePath = path.join(directory, 'tmp', 'tikhub-sec-user-ids.json');
  const eventsPath = path.join(directory, 'fetch-events.json');
  await mkdir(path.dirname(cachePath), { recursive: true });
  await writeFile(cachePath, '{}');
  await writeFile(path.join(directory, 'mishi.env'), 'TIKHUB_API_KEY=test-token\n');
  await writeFile(configPath, JSON.stringify({
    baseToken: 'test-base-token', tableId: 'main-table', maxRecordsPerRun: 1,
    tikhubUnitCost: 0.01, maxCostMultiplier: 3, tikhubEnvPath: path.join(directory, 'mishi.env'),
  }));
  await writeFile(eventsPath, '[]');
  await writeFile(larkCliPath, `
const fields = ['序号', '原博主id（自填）', '主页链接（自填）', '博主类型（自填）', '备注（自填）', '24h内100k爆款数', '24h内300k爆款数', '24h内500k爆款数', '更新日期', '运行状态', '失败原因', '爆款视频链接', '监控状态', '监控建议', '连续无100k+次数', '最新视频发布时间'].map((name, index) => ({ name, id: 'field-' + index }));
const args = process.argv.slice(2); const reply = (data) => console.log(JSON.stringify({ data }));
if (args.includes('+field-list')) reply({ fields });
else if (args.includes('+record-list')) {
  const ids = args.flatMap((value, index) => value === '--field-id' ? [args[index + 1]] : []);
  const values = { 'field-0': 1, 'field-1': 'new.account', 'field-2': 'https://www.tiktok.com/@new.account', 'field-3': '热门案件', 'field-4': '测试', 'field-12': '监控中（正常执行）', 'field-13': '', 'field-14': 0 };
  reply({ data: [ids.map((id) => values[id] ?? '')], record_id_list: ['record-1'], has_more: false });
} else if (args.includes('+record-batch-update')) reply({}); else process.exit(1);
`);
  await writeFile(fetchPreloadPath, `
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
const event = (name) => { const items = JSON.parse(readFileSync(process.env.FETCH_EVENTS_PATH, 'utf8')); items.push(name); writeFileSync(process.env.FETCH_EVENTS_PATH, JSON.stringify(items)); };
global.fetch = async (url) => {
  if (String(url).includes('get_user_id_and_sec_user_id_by_username')) {
    event('resolver'); rmSync(process.env.SEC_USER_IDS_PATH); mkdirSync(process.env.SEC_USER_IDS_PATH);
    return { ok: true, status: 200, json: async () => ({ data: { sec_user_id: 'sec-new-account' } }) };
  }
  event('video'); throw new Error('video endpoint must not be called');
};
`);

  const result = await runNode(['--import', pathToFileURL(fetchPreloadPath).href, runnerPath, '--config', configPath, '--review'], {
    cwd: directory,
    env: {
      ...process.env, LARK_CLI_JS: larkCliPath, SEC_USER_IDS_PATH: cachePath, FETCH_EVENTS_PATH: eventsPath,
    },
  });

  assert.notEqual(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(await readFile(eventsPath, 'utf8')), ['resolver'], result.stderr);
});

test('daily runner writes candidate presentation fields and preserves completed analysis', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'candidate-presentation-runner-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = path.join(directory, 'monitor.json');
  const statePath = path.join(directory, 'lark-state.json');
  const larkCliPath = path.join(directory, 'fake-lark-cli.mjs');
  const fetchPreloadPath = path.join(directory, 'fake-fetch.mjs');
  const launcherPath = path.join(directory, 'fake-candidate-launcher.mjs');
  const loaderPath = path.join(directory, 'candidate-loader.mjs');
  const launchesPath = path.join(directory, 'candidate-launches.ndjson');
  const profileRoot = path.join(directory, 'profile');
  const mainNames = [
    '序号', '原博主id（自填）', '主页链接（自填）', '博主类型（自填）', '备注（自填）',
    '24h内100k爆款数', '24h内300k爆款数', '24h内500k爆款数', '更新日期', '运行状态',
    '失败原因', '爆款视频链接', '监控状态', '监控建议', '连续无100k+次数', '最新视频发布时间',
  ];
  const candidateNames = [
    '视频 ID', '原博主 ID', '博主类型', '原始标题', '视频链接', '发布时间', '时长',
    '播放量', '备注快照', '建议状态', '首次发现时间', '最后提醒时间', '确认时间', '入选依据', '分析状态',
  ];
  const ids = Object.fromEntries(candidateNames.map((name, index) => [name, `candidate-${index}`]));
  const mainValues = Object.fromEntries(mainNames.map((name, index) => [`main-${index}`, '']));
  Object.assign(mainValues, {
    'main-0': 1, 'main-1': 'creator', 'main-2': 'https://www.tiktok.com/@creator',
    'main-3': '日常', 'main-12': '监控中（正常执行）', 'main-13': '持续监控（其余/数据不足）', 'main-14': 0,
  });
  await writeFile(configPath, JSON.stringify({
    baseToken: 'test-base', tableId: 'main-table', candidateTableId: 'candidate-table',
    maxRecordsPerRun: 1, tikhubUnitCost: 0.01, maxCostMultiplier: 3,
    tikhubEnvPath: path.join(directory, 'mishi.env'),
    candidateAnalysisEnabled: true, candidateAnalysisProfileRoot: profileRoot,
  }));
  await mkdir(profileRoot);
  await writeFile(launchesPath, '');
  await writeFile(path.join(directory, 'mishi.env'), 'TIKHUB_API_KEY=test-token\n');
  await writeFile(statePath, JSON.stringify({ main: [{ recordId: 'main-1', values: mainValues }], candidates: [] }));
  await writeFile(larkCliPath, `
import { readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2), table = args[args.indexOf('--table-id') + 1];
const mainNames = ${JSON.stringify(mainNames)}, candidateNames = ${JSON.stringify(candidateNames)};
const names = table === 'main-table' ? mainNames : candidateNames.filter((name) => name !== process.env.OMIT_CANDIDATE_FIELD);
const prefix = table === 'main-table' ? 'main-' : 'candidate-';
const fields = names.map((name) => ({ name, id: prefix + (table === 'main-table' ? mainNames : candidateNames).indexOf(name) }));
const state = JSON.parse(readFileSync(process.env.LARK_STATE, 'utf8'));
const records = table === 'main-table' ? state.main : state.candidates;
const fieldIds = args.flatMap((value, index) => value === '--field-id' ? [args[index + 1]] : []);
const reply = (data) => console.log(JSON.stringify({ data }));
if (args.includes('+field-list')) reply({ fields });
else if (args.includes('+record-list') || args.includes('+record-get')) {
  const wanted = args.includes('+record-get') ? args.flatMap((v, i) => v === '--record-id' ? [args[i + 1]] : []) : null;
  const selected = wanted ? records.filter((record) => wanted.includes(record.recordId)) : records;
  reply({ data: selected.map((record) => fieldIds.map((id) => record.values[id] ?? '')), record_id_list: selected.map((record) => record.recordId), has_more: false });
} else if (args.includes('+record-batch-update')) {
  const payload = JSON.parse(readFileSync(args[args.indexOf('--json') + 1].slice(1), 'utf8')).update_records;
  for (const [recordId, values] of Object.entries(payload)) Object.assign(records.find((record) => record.recordId === recordId).values, values);
  writeFileSync(process.env.LARK_STATE, JSON.stringify(state)); reply({});
} else if (args.includes('+record-batch-create')) {
  const created = JSON.parse(readFileSync(args[args.indexOf('--json') + 1].slice(1), 'utf8')).create_records;
  const record_id_list = created.map((values) => {
    const recordId = 'recCandidate' + (records.length + 1);
    records.push({ recordId, values });
    return recordId;
  });
  writeFileSync(process.env.LARK_STATE, JSON.stringify(state)); reply({ record_id_list });
} else process.exit(1);
`);
  await writeFile(fetchPreloadPath, `
const response = (body) => ({ ok: true, status: 200, json: async () => body });
global.fetch = async (url) => String(url).includes('get_user_id_and_sec_user_id_by_username')
  ? response({ code: 200, data: { sec_user_id: 'sec-creator' } })
  : response({ code: 200, data: { aweme_list: [{ aweme_id: 'video-1', create_time: Math.floor(Date.now() / 1000) - 60, duration: 80, desc: 'Candidate', share_info: { share_url: 'https://www.tiktok.com/video-1' }, statistics: { play_count: 100000 } }], has_more: false } });
`);
  await writeFile(launcherPath, `
import { appendFile } from 'node:fs/promises';
export function candidateAnalysisJob(source) { return structuredClone(source); }
export async function launchCandidateAnalysis(options) {
  await appendFile(process.env.CANDIDATE_LAUNCHES, JSON.stringify(options) + '\\n');
}
`);
  await writeFile(loaderPath, `
export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('candidate-analysis-launcher.mjs')) {
    return { url: ${JSON.stringify(pathToFileURL(launcherPath).href)}, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
`);
  const runnerArgs = [
    '--experimental-loader', pathToFileURL(loaderPath).href,
    '--import', pathToFileURL(fetchPreloadPath).href,
    runnerPath, '--config', configPath,
  ];
  const runnerOptions = { cwd: directory, env: {
    ...process.env, LARK_CLI_JS: larkCliPath, LARK_STATE: statePath,
    CANDIDATE_LAUNCHES: launchesPath,
  } };
  const firstRun = await runNode(runnerArgs, runnerOptions);
  assert.equal(firstRun.code, 0, firstRun.stderr);
  const firstSummary = finalSummary(firstRun.stdout);
  assert.equal(firstSummary.candidateAnalysis.status, '已排队');
  assert.equal(firstSummary.candidateAnalysis.recordCount, 1);
  let launches = (await readFile(launchesPath, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  assert.equal(launches.length, 1);
  assert.equal(launches[0].profileRoot, profileRoot);
  assert.deepEqual(launches[0].job.records.map(({ recordId }) => recordId), ['recCandidate1']);
  let state = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(state.candidates[0].values[ids['入选依据']], '24h内｜10万+｜≥60秒/时长缺失｜有链接｜非置顶');
  assert.equal(state.candidates[0].values[ids['分析状态']], '待分析（已入选未处理）');

  state.candidates[0].values[ids['分析状态']] = '已完成（全部字段已验证）';
  await writeFile(statePath, JSON.stringify(state));
  const secondRun = await runNode(runnerArgs, runnerOptions);
  assert.equal(secondRun.code, 0, secondRun.stderr);
  assert.deepEqual(finalSummary(secondRun.stdout).candidateAnalysis, {
    status: '无需分析', recordCount: 0,
  });
  launches = (await readFile(launchesPath, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  assert.equal(launches.length, 1);
  state = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(state.candidates[0].values[ids['分析状态']], '已完成（全部字段已验证）');

  for (const missingFieldName of ['入选依据', '分析状态']) {
    const missingFieldRun = await runNode(runnerArgs, {
      ...runnerOptions,
      env: { ...runnerOptions.env, OMIT_CANDIDATE_FIELD: missingFieldName },
    });
    assert.notEqual(missingFieldRun.code, 0);
    assert.match(missingFieldRun.stderr, new RegExp(`Missing Feishu field: ${missingFieldName}`));
  }
});
