import path from 'node:path';
import { listFields, listRecords, readJsonFile } from './monitor-lark.mjs';
import { readReviewPreflight } from './monitor-review-preflight.mjs';
import { parseMonitorRunArguments } from './monitor-run-arguments.mjs';
import { readSecUserIds } from './tikhub-sec-user-id-cache.mjs';

const args = parseMonitorRunArguments(['--review', ...process.argv.slice(2)]);
const configPath = args.config || 'config/tikhub-monitor.config.json';
const config = await readJsonFile(path.resolve(configPath));
const secUserIds = await readSecUserIds(path.join(process.cwd(), 'tmp', 'tikhub-sec-user-ids.json'));
const report = await readReviewPreflight({ config, listFields, listRecords, secUserIds });

console.log(JSON.stringify(report, null, 2));
