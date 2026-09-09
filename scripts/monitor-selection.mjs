import {
  MONITORING_ADVICE_LABELS,
  MONITORING_STATUS_LABELS,
  canonicalSelectLabel,
} from './monitor-option-labels.mjs';

export function canMonitorStatus(monitoringStatus, resumeCostProtection) {
  const status = canonicalSelectLabel(monitoringStatus);
  return status === MONITORING_STATUS_LABELS.active
    || (Boolean(resumeCostProtection) && status === MONITORING_STATUS_LABELS.costProtection);
}

export function canDailyMonitor(monitoringStatus, monitoringAdvice, resumeCostProtection) {
  const advice = canonicalSelectLabel(monitoringAdvice);
  return canMonitorStatus(monitoringStatus, resumeCostProtection)
    && (advice === '' || advice === MONITORING_ADVICE_LABELS.continue);
}

export function canReviewMonitor(_monitoringStatus, monitoringAdvice) {
  const advice = canonicalSelectLabel(monitoringAdvice);
  return advice === ''
    || advice === MONITORING_ADVICE_LABELS.continue
    || advice === MONITORING_ADVICE_LABELS.pause;
}
