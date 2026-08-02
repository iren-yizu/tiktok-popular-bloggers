import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readTikTokProfile } from './tiktok-profile-reader.mjs';
import { rebuildDailyClipQueue } from './monitor-clip-queue.mjs';
import { failedMetricFields, successfulMetricFields } from './monitor-daily-fields.mjs';
import { listFields, listRecords, readJsonFile, updateRecord } from './monitor-lark.mjs';
import { metricsFromVideos, normalizeAccountId } from './monitor-metrics.mjs';
import { wait } from './monitor-cdp.mjs';

const args = parseArgs(process.argv.slice(2));
const configPath = args.config || 'config/monitor.config.json';
const config = await readJsonFile(path.resolve(configPath));
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const runDirectory = path.join(process.cwd(), 'tmp', 'monitor-runs', runId);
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

function fieldId(fieldsByName, name, required = false) {
  const field = fieldsByName.get(name);
  if (!field && required) throw new Error(`Missing Feishu field: ${name}`);
  return field?.id || null;
}

const { byName } = await listFields(config);
const ids = {
  seq: fieldId(byName, '序号', true),
  account: fieldId(byName, '原博主id（自填）', true),
  nickname: fieldId(byName, '昵称（自填）', true),
  profileUrl: fieldId(byName, '主页链接（自填）', true),
  viral10k: fieldId(byName, '24h内10k爆款数', true),
  viral30k: fieldId(byName, '24h内30k爆款数', true),
  viral100k: fieldId(byName, '24h内100k爆款数', true),
  needsEditing: fieldId(byName, '今日是否剪辑', true),
  priority: fieldId(byName, '剪辑优先级', true),
};
const projection = [...new Set(Object.values(ids).filter(Boolean))];
const records = await listRecords(config, projection);
const selectedRecords = records.filter((record) => shouldRun(record, ids));
const limitedRecords = selectedRecords.slice(0, config.maxRecordsPerRun || 300);

function shouldRun(record, fieldIds) {
  const seq = Number(record.values[fieldIds.seq]);
  const account = normalizeAccountId(record.values[fieldIds.account]);
  if (!account) return false;
  if (args.seqs.length > 0 && !args.seqs.includes(seq)) return false;
  if (Number.isFinite(args.seqStart) && seq < args.seqStart) return false;
  if (Number.isFinite(args.seqEnd) && seq > args.seqEnd) return false;
  return true;
}

async function refreshRecord(record) {
  const seq = Number(record.values[ids.seq]);
  const accountId = normalizeAccountId(record.values[ids.account]);
  console.log(`[${seq}] @${accountId}`);
  try {
    const profile = await readTikTokProfile(accountId, { ...config, skipAvatarScreenshot: true }, runDirectory);
    await writeFile(path.join(runDirectory, accountId, 'profile.json'), JSON.stringify(profile, null, 2));
    if (profile.accountMissing) throw new Error('账号不存在');
    if (profile.privateAccount) throw new Error('访问受限');
    if (profile.videoLoadFailed) throw new Error('视频加载失败');
    if (profile.videoStatsIncomplete) throw new Error('视频播放量读取失败');

    const metrics = metricsFromVideos(profile.videos, config.timezone);
    await updateRecord(config, record.recordId, successfulMetricFields(ids, metrics));
    return { record, seq, accountId, status: '成功', ...metrics };
  } catch (error) {
    const reason = error.message || String(error);
    await updateRecord(config, record.recordId, failedMetricFields(ids));
    return { record, seq, accountId, status: '待重试', reason };
  }
}

const initialResults = [];
for (const record of limitedRecords) {
  initialResults.push(await refreshRecord(record));
  await wait(config.delayBetweenProfilesMs || 4500);
}
const results = [];
for (const result of initialResults) {
  if (result.status !== '待重试') {
    results.push(result);
    continue;
  }
  results.push(await refreshRecord(result.record));
}
const refreshedRecords = await listRecords(config, projection);
const clipQueue = await rebuildDailyClipQueue(config, refreshedRecords, ids);
await writeFile(path.join(runDirectory, 'summary.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify({
  runDirectory,
  selected: selectedRecords.length,
  retried: initialResults.filter((result) => result.status === '待重试').length,
  processed: results.length,
  clipQueue,
  results,
}, null, 2));
