import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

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
  throw new Error(`lark-cli failed: ${lastResult.stderr || lastResult.stdout}`);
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

export async function listRecords(config, fieldIds) {
  const allRecords = [];
  for (let offset = 0; ; offset += 200) {
    const args = recordListArguments(config, fieldIds, offset);
    const result = await runLark(args, 60000);
    const rows = result.data.data || [];
    const recordIds = result.data.record_id_list || [];
    for (let index = 0; index < rows.length; index += 1) {
      const values = {};
      for (let fieldIndex = 0; fieldIndex < fieldIds.length; fieldIndex += 1) {
        values[fieldIds[fieldIndex]] = rows[index][fieldIndex];
      }
      allRecords.push({ recordId: recordIds[index], values });
    }
    if (!result.data.has_more) return allRecords;
  }
}

export async function updateRecord(config, recordId, fields) {
  const filePath = path.join(process.cwd(), 'tmp', `monitor-update-${recordId}.json`);
  const relativePath = path.relative(process.cwd(), filePath);
  await writeJsonFile(filePath, { update_records: { [recordId]: fields } });
  await runLark([
    'base', '+record-batch-update', '--as', 'user',
    '--base-token', config.baseToken,
    '--table-id', config.tableId,
    '--json', `@${relativePath}`,
  ], 60000);
}

function chunks(items, size) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}

export async function deleteRecords(config, recordIds) {
  for (const [index, recordIdList] of chunks(recordIds, 200).entries()) {
    const filePath = path.join(process.cwd(), 'tmp', `monitor-delete-${Date.now()}-${index}.json`);
    const relativePath = path.relative(process.cwd(), filePath);
    await writeJsonFile(filePath, { record_id_list: recordIdList });
    await runLark([
      'base', '+record-delete', '--as', 'user', '--yes',
      '--base-token', config.baseToken,
      '--table-id', config.tableId,
      '--json', `@${relativePath}`,
    ], 60000);
  }
}

export async function createRecords(config, records) {
  for (const [index, createRecords] of chunks(records, 200).entries()) {
    const filePath = path.join(process.cwd(), 'tmp', `monitor-create-${Date.now()}-${index}.json`);
    const relativePath = path.relative(process.cwd(), filePath);
    await writeJsonFile(filePath, { create_records: createRecords });
    await runLark([
      'base', '+record-batch-create', '--as', 'user',
      '--base-token', config.baseToken,
      '--table-id', config.tableId,
      '--json', `@${relativePath}`,
    ], 60000);
  }
}

export async function uploadAttachment(config, recordId, fieldId, filePath) {
  const relativePath = path.relative(process.cwd(), filePath);
  await runLark([
    'base', '+record-upload-attachment', '--as', 'user',
    '--base-token', config.baseToken,
    '--table-id', config.tableId,
    '--record-id', recordId,
    '--field-id', fieldId,
    '--file', relativePath,
  ], 90000);
}
