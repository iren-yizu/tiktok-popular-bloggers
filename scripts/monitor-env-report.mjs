import { costConfigurationError } from './monitor-cost-protection.mjs';

export function safeEnvironmentErrorSummary(error) {
  const message = String(error?.message || error)
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/(--(?:base-token|access-token)\s+)\S+/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|token)\s*[=:]\s*)\S+/gi, '$1[redacted]')
    .trim();
  return message.slice(0, 500) || '环境检查失败';
}

export function monitorEnvironmentReport({
  apiTokenConfigured,
  missingFields,
  schemaErrors = [],
  errorSummary,
  tikhubUnitCost,
  maxCostMultiplier,
}) {
  const summary = errorSummary
    || costConfigurationError({ tikhubUnitCost, maxCostMultiplier })
    || (apiTokenConfigured ? '' : '未配置 TikHub API 密钥');
  return {
    ok: Boolean(apiTokenConfigured) && missingFields.length === 0 && schemaErrors.length === 0 && !summary,
    apiTokenConfigured: Boolean(apiTokenConfigured),
    missingFields,
    schemaErrors,
    errorSummary: summary,
  };
}

export function monitorEnvironmentExitCode(report) {
  return report.ok ? 0 : 1;
}
