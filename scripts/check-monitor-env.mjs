import { readJsonFile, listFields } from './monitor-lark.mjs';
import { chromeIsReachable } from './monitor-cdp.mjs';

const args = process.argv.slice(2);
const configIndex = args.indexOf('--config');
const configPath = configIndex >= 0 ? args[configIndex + 1] : 'config/monitor.config.json';
const config = await readJsonFile(configPath);
const sourceRequiredFields = [
  '序号', '原博主id', '原博主主页链接', '原博主粉丝数', '点赞量', '原博主更新频率', '原博主昵称',
  '24h内10k爆款数', '24h内30k爆款数', '24h内100k爆款数', '今日是否剪辑', '剪辑优先级',
  '日期', '运行状态', '失败原因',
];
const targetRequiredFields = ['序号', '原博主id', '原博主主页链接', '剪辑优先级'];

const chromeReady = await chromeIsReachable(config.chromeDebuggingPort);
const { byName } = await listFields(config);
const { byName: targetByName } = await listFields(config.dailyClipTarget);
const missingSourceFields = sourceRequiredFields.filter((name) => !byName.has(name));
const missingTargetFields = targetRequiredFields.filter((name) => !targetByName.has(name));
console.log(JSON.stringify({
  ok: missingSourceFields.length === 0 && missingTargetFields.length === 0,
  chromeReady,
  missingSourceFields,
  missingTargetFields,
}, null, 2));
