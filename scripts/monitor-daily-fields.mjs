import {
  MONITORING_STATUS_LABELS,
  RUN_STATUS_LABELS,
  canonicalSelectLabel,
} from './monitor-option-labels.mjs';

export const MAX_VIRAL_LINKS = 10;

export function successfulMetricFields(ids, metrics, updatedDateTime) {
  const links = (metrics.viralLinks || [])
    .slice(0, MAX_VIRAL_LINKS)
    .map((link) => `[查看视频](${link})`)
    .join('\n');
  return {
    [ids.viral100k]: metrics.tierCounts.viral100k,
    [ids.viral300k]: metrics.tierCounts.viral300k,
    [ids.viral500k]: metrics.tierCounts.viral500k,
    [ids.updatedDate]: updatedDateTime,
    [ids.status]: RUN_STATUS_LABELS.success,
    [ids.failReason]: '',
    [ids.viralLinks]: links,
  };
}

export function failedRecordFields(ids, reason, status = RUN_STATUS_LABELS.retry) {
  return {
    [ids.status]: canonicalSelectLabel(status),
    [ids.failReason]: reason,
  };
}

export function correctionRecordFields(ids, reason) {
  return {
    [ids.monitoringStatus]: MONITORING_STATUS_LABELS.correction,
    [ids.failReason]: reason,
  };
}

export function costProtectionPausedFields(ids, reason) {
  return {
    [ids.monitoringStatus]: MONITORING_STATUS_LABELS.costProtection,
    [ids.failReason]: reason,
  };
}
