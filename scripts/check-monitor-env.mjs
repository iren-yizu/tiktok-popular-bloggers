import { readFile } from 'node:fs/promises';
import { listFields, readJsonFile } from './monitor-lark.mjs';
import { envValue } from './tikhub-env.mjs';

const args = process.argv.slice(2);
const configIndex = args.indexOf('--config');
const configPath = configIndex >= 0 ? args[configIndex + 1] : 'config/tikhub-monitor.config.json';
const config = await readJsonFile(configPath);
const requiredFields = [
  '序号',
  '原博主id（自填）',
  '24h内50k爆款数',
  '24h内100k爆款数',
  '24h内300k爆款数',
  '24h内1M爆款数',
  '更新日期',
];

let apiTokenConfigured = false;
try {
  envValue(await readFile(config.tikhubEnvPath || 'mishi.env', 'utf8'), 'TIKHUB_API_KEY');
  apiTokenConfigured = true;
} catch {
  apiTokenConfigured = false;
}
const { byName } = await listFields(config);
const missingFields = requiredFields.filter((name) => !byName.has(name));
console.log(JSON.stringify({
  ok: apiTokenConfigured && missingFields.length === 0,
  apiTokenConfigured,
  missingFields,
}, null, 2));
