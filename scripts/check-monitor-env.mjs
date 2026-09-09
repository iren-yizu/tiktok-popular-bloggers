import { readFile } from 'node:fs/promises';
import {
  monitorEnvironmentExitCode,
  monitorEnvironmentReport,
  safeEnvironmentErrorSummary,
} from './monitor-env-report.mjs';
import { checkMonitorEnvironment } from './monitor-environment-check.mjs';
import { listFields, readJsonFile } from './monitor-lark.mjs';

const args = process.argv.slice(2);
const configIndex = args.indexOf('--config');
const configPath = configIndex >= 0 ? args[configIndex + 1] : 'config/tikhub-monitor.config.json';
const review = args.includes('--review');
let report;
try {
  const config = await readJsonFile(configPath);
  report = await checkMonitorEnvironment({
    config,
    review,
    readEnvironment: (filePath) => readFile(filePath, 'utf8'),
    listFields,
  });
} catch (error) {
  report = monitorEnvironmentReport({
    apiTokenConfigured: false,
    missingFields: [],
    schemaErrors: [],
    errorSummary: safeEnvironmentErrorSummary(error),
  });
}
console.log(JSON.stringify(report, null, 2));
process.exitCode = monitorEnvironmentExitCode(report);
