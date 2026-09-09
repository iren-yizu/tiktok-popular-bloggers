import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { redactSensitiveText } from './sensitive-text.mjs';

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function readJsonFile(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'));
}

export async function writeJsonFile(filePath, value) {
  await writeFile(filePath, JSON.stringify(value, null, 2));
}

export async function runLark(args, timeoutMs = 60000) {
  let lastResult = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    lastResult = await runCommand('lark-cli', args, timeoutMs);
    if (lastResult.code === 0) return JSON.parse(lastResult.stdout);
    if (!/EOF|timeout|ECONN|ETIMEDOUT|socket|network|1254291/i.test(lastResult.stderr)) break;
    await wait(attempt * 3000);
  }
  throw new Error(redactSensitiveText(`lark-cli failed: ${lastResult.stderr || lastResult.stdout}`));
}

function runCommand(command, args, timeoutMs) {
  return new Promise((resolve) => {
    const larkCliScript = process.env.LARK_CLI_JS
      || path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js');
    const useNodeEntrypoint = command === 'lark-cli' && existsSync(larkCliScript);
    const child = spawn(useNodeEntrypoint ? process.execPath : command, useNodeEntrypoint ? [larkCliScript, ...args] : args, {
      cwd: process.cwd(),
      env: { ...process.env, LARK_CLI_NO_PROXY: '1' },
      shell: process.platform === 'win32' && !useNodeEntrypoint,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      stderr += `\ncommand timed out after ${timeoutMs}ms`;
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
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

export async function listFields(config) {
  const result = await runLark([
    'base', '+field-list', '--as', 'user',
    '--base-token', config.baseToken,
    '--table-id', config.tableId,
  ]);
  const fields = result.data.fields || [];
  const byName = new Map(fields.map((field) => [field.name, field]));
  return { fields, byName };
}

export function recordListArguments(config, fieldIds, offset) {
  const args = [
    'base', '+record-list', '--as', 'user',
    '--base-token', config.baseToken,
    '--table-id', config.tableId,
  ];
  if (config.viewId) args.push('--view-id', config.viewId);
  args.push('--limit', '200', '--offset', String(offset), '--format', 'json');
  for (const fieldId of fieldIds) args.push('--field-id', fieldId);
  return args;
}

export function recordGetArguments(config, recordIds, fieldIds) {
  const args = [
    'base', '+record-get', '--as', 'user',
    '--base-token', config.baseToken,
    '--table-id', config.tableId,
  ];
  for (const recordId of recordIds) args.push('--record-id', recordId);
  for (const fieldId of fieldIds) args.push('--field-id', fieldId);
  args.push('--format', 'json');
  return args;
}

function recordsFromResult(result, fieldIds) {
  const rows = result.data?.data || [];
  const recordIds = result.data?.record_id_list || [];
  if (rows.length !== recordIds.length) {
    throw new Error(`lark-cli readback returned ${rows.length} rows for ${recordIds.length} record IDs`);
  }
  return rows.map((row, rowIndex) => {
    const values = {};
    for (let fieldIndex = 0; fieldIndex < fieldIds.length; fieldIndex += 1) {
      values[fieldIds[fieldIndex]] = row[fieldIndex];
    }
    return { recordId: recordIds[rowIndex], values };
  });
}

export async function listRecords(config, fieldIds) {
  const allRecords = [];
  for (let offset = 0; ; offset += 200) {
    const args = recordListArguments(config, fieldIds, offset);
    const result = await runLark(args, 60000);
    allRecords.push(...recordsFromResult(result, fieldIds));
    if (!result.data.has_more) return allRecords;
  }
}

export async function getRecordsById(config, recordIds, fieldIds) {
  const records = [];
  for (const recordBatch of recordBatches(recordIds)) {
    const result = await runLark(recordGetArguments(config, recordBatch, fieldIds), 60000);
    records.push(...recordsFromResult(result, fieldIds));
  }
  return records;
}

export function batchUpdatePayload(updates) {
  return {
    update_records: Object.fromEntries(updates.map(({ recordId, fields }) => [recordId, fields])),
  };
}

export function batchCreatePayload(records) {
  return { create_records: records.map((record) => record.fields ?? record) };
}

export function createdRecordIds(result, expectedCount) {
  const recordIds = result?.data?.record_id_list;
  if (!Array.isArray(recordIds)) {
    throw new Error(`候选创建记录 ID 无效：预期 ${expectedCount} 个，实际为非数组`);
  }
  if (recordIds.length !== expectedCount) {
    throw new Error(`候选创建记录 ID 数量无效：预期 ${expectedCount} 个，实际 ${recordIds.length} 个`);
  }
  const invalidIndex = recordIds.findIndex(
    (recordId) => typeof recordId !== 'string' || !/^rec[A-Za-z0-9]+$/.test(recordId),
  );
  if (invalidIndex !== -1) {
    const invalidRecordId = recordIds[invalidIndex];
    const displayedValue = typeof invalidRecordId === 'string' ? JSON.stringify(invalidRecordId) : String(invalidRecordId);
    throw new Error(
      `候选创建记录 ID 无效：预期 ${expectedCount} 个，实际 ${recordIds.length} 个；索引 ${invalidIndex} 的值 ${displayedValue} 必须匹配 rec 后跟英文字母或数字`,
    );
  }
  return [...recordIds];
}

export function recordBatches(items) {
  return Array.from({ length: Math.ceil(items.length / 200) }, (_, index) => items.slice(index * 200, index * 200 + 200));
}

export async function updateRecords(config, updates) {
  for (const [index, updateBatch] of recordBatches(updates).entries()) {
    const filePath = path.join(process.cwd(), 'tmp', `monitor-update-${Date.now()}-${index}.json`);
    const relativePath = path.relative(process.cwd(), filePath);
    await writeJsonFile(filePath, batchUpdatePayload(updateBatch));
    await runLark([
      'base', '+record-batch-update', '--as', 'user',
      '--base-token', config.baseToken,
      '--table-id', config.tableId,
      '--json', `@${relativePath}`,
    ], 60000);
  }
}

export async function createRecords(config, records) {
  const recordIds = [];
  for (const [index, createBatch] of recordBatches(records).entries()) {
    const filePath = path.join(process.cwd(), 'tmp', `monitor-create-${Date.now()}-${index}.json`);
    const relativePath = path.relative(process.cwd(), filePath);
    await writeJsonFile(filePath, batchCreatePayload(createBatch));
    const result = await runLark([
      'base', '+record-batch-create', '--as', 'user',
      '--base-token', config.baseToken,
      '--table-id', config.tableId,
      '--json', `@${relativePath}`,
    ], 60000);
    recordIds.push(...createdRecordIds(result, createBatch.length));
  }
  return recordIds;
}
