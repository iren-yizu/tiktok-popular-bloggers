import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { listFields, listRecords, readJsonFile, updateRecord } from './monitor-lark.mjs';
import { nicknameFromProfile } from './profile-nickname.mjs';
import { normalizeAccountId } from './monitor-metrics.mjs';

const configPath = process.argv.includes('--config')
  ? process.argv[process.argv.indexOf('--config') + 1]
  : 'config/monitor.config.json';
const config = await readJsonFile(path.resolve(configPath));
const runRoot = path.join(process.cwd(), 'tmp', 'monitor-runs');

const { byName } = await listFields(config);
const seqField = byName.get('序号')?.id;
const accountField = byName.get('原博主id')?.id;
const nicknameField = byName.get('原博主昵称')?.id;
if (!seqField || !accountField || !nicknameField) throw new Error('Missing required Feishu fields for nickname refresh');

const profilesByAccount = await latestProfilesByAccount(runRoot);
const records = await listRecords(config, [seqField, accountField, nicknameField]);
const results = [];

for (const record of records) {
  const seq = Number(record.values[seqField]);
  const accountId = normalizeAccountId(record.values[accountField]);
  if (!accountId) continue;
  const profileEntry = profilesByAccount.get(accountId);
  if (!profileEntry) {
    results.push({ seq, accountId, status: 'missing-profile-json' });
    continue;
  }
  const nickname = nicknameFromProfile(profileEntry.profile);
  await updateRecord(config, record.recordId, { [nicknameField]: nickname });
  results.push({ seq, accountId, status: 'updated', nickname, source: profileEntry.path });
}

console.log(JSON.stringify({
  total: results.length,
  updated: results.filter((item) => item.status === 'updated').length,
  missing: results.filter((item) => item.status !== 'updated'),
  results,
}, null, 2));

async function latestProfilesByAccount(rootDirectory) {
  const profiles = new Map();
  for (const runName of await safeReaddir(rootDirectory)) {
    const runDirectory = path.join(rootDirectory, runName);
    if (!(await isDirectory(runDirectory))) continue;
    for (const accountName of await safeReaddir(runDirectory)) {
      const profilePath = path.join(runDirectory, accountName, 'profile.json');
      const fileStat = await safeStat(profilePath);
      if (!fileStat) continue;
      const accountId = normalizeAccountId(accountName);
      const current = profiles.get(accountId);
      if (current && current.mtimeMs >= fileStat.mtimeMs) continue;
      profiles.set(accountId, {
        path: profilePath,
        mtimeMs: fileStat.mtimeMs,
        profile: JSON.parse(await readFile(profilePath, 'utf8')),
      });
    }
  }
  return profiles;
}

async function safeReaddir(directory) {
  try {
    return await readdir(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function safeStat(filePath) {
  try {
    return await stat(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function isDirectory(filePath) {
  const fileStat = await safeStat(filePath);
  return Boolean(fileStat?.isDirectory());
}
