import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { successfulMetricFields } from './monitor-daily-fields.mjs';
import { listFields, listRecords, readJsonFile, updateRecords } from './monitor-lark.mjs';
import { metricsFromVideos, normalizeAccountId, todayDateTime } from './monitor-metrics.mjs';
import { envValue } from './tikhub-env.mjs';
import { readTikHubProfile } from './tikhub-profile-reader.mjs';

const args = parseArgs(process.argv.slice(2));
const configPath = args.config || 'config/monitor.config.json';
const config = await readJsonFile(path.resolve(configPath));
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const runDirectory = path.join(process.cwd(), 'tmp', 'monitor-runs', runId);
const secUserIdsPath = path.join(process.cwd(), 'tmp', 'tikhub-sec-user-ids.json');
await mkdir(runDirectory, { recursive: true });

function parseArgs(argv) {
  const parsed = { seqs: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === '--seq') parsed.seqs.push(Number(argv[++index]));
    else if (item === '--seq-start') parsed.seqStart = Number(argv[++index]);
    else if (item === '--seq-end') parsed.seqEnd = Number(argv[++index]);
    else if (item === '--config') parsed.config = argv[++index];
    else if (item === '--only-needs-run') parsed.onlyNeedsRun = true;
    else if (item === '--force') parsed.force = true;
    else throw new Error(`Unknown argument ${item}`);
  }
  return parsed;
}

function fieldId(fieldsByName, name) {
  const field = fieldsByName.get(name);
  if (!field) throw new Error(`Missing Feishu field: ${name}`);
  return field.id;
}

function shouldRun(record, fieldIds) {
  const seq = Number(record.values[fieldIds.seq]);
  const account = normalizeAccountId(record.values[fieldIds.account]);
  if (!account) return false;
  if (args.seqs.length > 0 && !args.seqs.includes(seq)) return false;
  if (Number.isFinite(args.seqStart) && seq < args.seqStart) return false;
  if (Number.isFinite(args.seqEnd) && seq > args.seqEnd) return false;
  return true;
}

async function readSecUserIds() {
  try {
    const parsed = JSON.parse(await readFile(secUserIdsPath, 'utf8'));
    return new Map(Object.entries(parsed));
  } catch (error) {
    if (error.code === 'ENOENT') return new Map();
    throw new Error(`Could not read TikHub user cache: ${error.message}`);
  }
}

async function writeSecUserIds(secUserIds) {
  await writeFile(secUserIdsPath, JSON.stringify(Object.fromEntries(secUserIds), null, 2));
}

function shortReason(error) {
  return String(error?.message || error).replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(0, 500);
}

const apiTokenPath = path.resolve(config.tikhubEnvPath || 'mishi.env');
const apiToken = envValue(await readFile(apiTokenPath, 'utf8'), 'TIKHUB_API_KEY');
const secUserIds = await readSecUserIds();
const { byName } = await listFields(config);
const ids = {
  seq: fieldId(byName, '序号'),
  account: fieldId(byName, '原博主id（自填）'),
  viral50k: fieldId(byName, '24h内50k爆款数'),
  viral100k: fieldId(byName, '24h内100k爆款数'),
  viral300k: fieldId(byName, '24h内300k爆款数'),
  viral1m: fieldId(byName, '24h内1M爆款数'),
  updatedDate: fieldId(byName, '更新日期'),
};
const records = await listRecords(config, [...new Set(Object.values(ids))]);
const selectedRecords = records.filter((record) => shouldRun(record, ids));
const limitedRecords = selectedRecords.slice(0, config.maxRecordsPerRun || 300);
const updatedDateTime = todayDateTime(config.timezone || 'Asia/Shanghai');

async function refreshRecord(record) {
  const seq = Number(record.values[ids.seq]);
  const accountId = normalizeAccountId(record.values[ids.account]);
  try {
    const profile = await readTikHubProfile(accountId, { apiToken, secUserIds });
    const metrics = metricsFromVideos(profile.videos, config.timezone || 'Asia/Shanghai');
    return {
      record,
      seq,
      accountId,
      status: '成功',
      fields: successfulMetricFields(ids, metrics, updatedDateTime),
      metrics,
    };
  } catch (error) {
    return { record, seq, accountId, status: '待重试', reason: shortReason(error) };
  }
}

const initialResults = [];
for (const record of limitedRecords) {
  const result = await refreshRecord(record);
  initialResults.push(result);
  console.log(`[${result.seq}] @${result.accountId} ${result.status}`);
}

const results = [];
for (const result of initialResults) {
  if (result.status === '成功') {
    results.push(result);
    continue;
  }
  const retryResult = await refreshRecord(result.record);
  results.push(retryResult);
  console.log(`[${retryResult.seq}] @${retryResult.accountId} ${retryResult.status}${retryResult.reason ? `: ${retryResult.reason}` : ''}`);
}

await writeSecUserIds(secUserIds);
const successfulUpdates = results
  .filter((result) => result.status === '成功')
  .map((result) => ({ recordId: result.record.recordId, fields: result.fields }));
if (successfulUpdates.length > 0) await updateRecords(config, successfulUpdates);

const summary = {
  runDirectory,
  selected: selectedRecords.length,
  processed: results.length,
  successful: successfulUpdates.length,
  retried: initialResults.filter((result) => result.status === '待重试').length,
  pendingRetry: results
    .filter((result) => result.status === '待重试')
    .map(({ seq, accountId, reason }) => ({ seq, accountId, reason })),
};
await writeFile(path.join(runDirectory, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
