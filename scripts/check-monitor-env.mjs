import { readJsonFile, listFields } from './monitor-lark.mjs';
import { chromeIsReachable } from './monitor-cdp.mjs';

const args = process.argv.slice(2);
const configIndex = args.indexOf('--config');
const configPath = configIndex >= 0 ? args[configIndex + 1] : 'config/monitor.config.json';
const config = await readJsonFile(configPath);
const sourceRequiredFields = [
  '序号', '原博主id（自填）', '24h内50k爆款数', '24h内100k爆款数', '剪辑优先级',
];

const chromeReady = await chromeIsReachable(config.chromeDebuggingPort);
const { byName } = await listFields(config);
const missingSourceFields = sourceRequiredFields.filter((name) => !byName.has(name));
console.log(JSON.stringify({
  ok: missingSourceFields.length === 0,
  chromeReady,
  missingSourceFields,
}, null, 2));
