import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scriptsDirectory = path.dirname(fileURLToPath(import.meta.url));
const runnerPath = path.join(scriptsDirectory, 'run-review-preflight.mjs');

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

test('review preflight reads cached sec_user_id mappings from its working directory', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tikhub-preflight-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = path.join(directory, 'monitor.json');
  const fakeLarkCliPath = path.join(directory, 'fake-lark-cli.mjs');
  await mkdir(path.join(directory, 'tmp'), { recursive: true });
  await writeFile(configPath, JSON.stringify({
    baseToken: 'test-base-token', tableId: 'main-table', maxRecordsPerRun: 10,
    tikhubUnitCost: 0.01, maxCostMultiplier: 3,
  }));
  await writeFile(path.join(directory, 'tmp', 'tikhub-sec-user-ids.json'), JSON.stringify({
    'cached.account': 'sec-cached-account',
  }));
  await writeFile(fakeLarkCliPath, `
const fields = ['序号', '原博主id（自填）', '主页链接（自填）', '博主类型（自填）', '备注（自填）', '监控状态', '监控建议']
  .map((name, index) => ({ name, id: 'field-' + index }));
const args = process.argv.slice(2);
const reply = (data) => console.log(JSON.stringify({ data }));
if (args.includes('+field-list')) reply({ fields });
else if (args.includes('+record-list')) {
  const fieldIds = args.flatMap((value, index) => value === '--field-id' ? [args[index + 1]] : []);
  const values = Object.fromEntries(fields.map((field) => [field.id, {
    'field-0': 1, 'field-1': 'cached.account', 'field-2': 'https://www.tiktok.com/@cached.account',
    'field-3': '热门案件', 'field-4': '测试', 'field-5': '监控中（正常执行）', 'field-6': '',
  }[field.id]]));
  reply({ data: [fieldIds.map((fieldId) => values[fieldId])], record_id_list: ['record-1'], has_more: false });
} else process.exit(1);
`);

  const result = await runNode([runnerPath, '--config', configPath], {
    cwd: directory,
    env: { ...process.env, LARK_CLI_JS: fakeLarkCliPath },
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).cachedUniqueAccounts, 1);
  assert.equal(JSON.parse(result.stdout).estimatedTikHubApiCalls, 1);
});
