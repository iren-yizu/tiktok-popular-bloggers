export const MONITORING_STATUS_LABELS = Object.freeze({
  active: '监控中（正常执行）',
  paused: '暂停监控（人工/重复账号）',
  correction: '待修正（资料错误）',
  costProtection: '成本保护暂停（达到成本上限）',
});

export const MONITORING_ADVICE_LABELS = Object.freeze({
  continue: '持续监控（其余/数据不足）',
  pause: '暂不监控（7个监控日无10万+）',
  delete: '建议删除（15个自然日未发视频）',
});

export const CANDIDATE_STATUS_LABELS = Object.freeze({
  confirm: '建议确认剪辑（案件/热点20万+；其他30万+）',
  pending: '待定（10万+未达确认线）',
  expired: '已过期（发现超24小时）',
});

export const RUN_STATUS_LABELS = Object.freeze({
  success: '成功（写回已验证）',
  retry: '待重试（抓取/写回失败）',
  writeFailure: '写入失败（当前未使用）',
});

const legacySelectLabels = new Map([
  ['监控中', MONITORING_STATUS_LABELS.active],
  ['暂停监控', MONITORING_STATUS_LABELS.paused],
  ['待修正', MONITORING_STATUS_LABELS.correction],
  ['成本保护暂停', MONITORING_STATUS_LABELS.costProtection],
  ['持续监控', MONITORING_ADVICE_LABELS.continue],
  ['暂不监控', MONITORING_ADVICE_LABELS.pause],
  ['建议删除', MONITORING_ADVICE_LABELS.delete],
  ['建议确认剪辑', CANDIDATE_STATUS_LABELS.confirm],
  ['待定', CANDIDATE_STATUS_LABELS.pending],
  ['已过期', CANDIDATE_STATUS_LABELS.expired],
  ['成功', RUN_STATUS_LABELS.success],
  ['待重试', RUN_STATUS_LABELS.retry],
  ['写入失败', RUN_STATUS_LABELS.writeFailure],
]);

export function canonicalSelectLabel(value) {
  if (Array.isArray(value) && value.length > 1) {
    throw new Error(`单选标签只允许一个值，实际为：${value.map(String).join('、')}`);
  }
  const rawLabel = Array.isArray(value) ? value[0] : value;
  const trimmedLabel = typeof rawLabel === 'string' ? rawLabel.trim() : '';
  return legacySelectLabels.get(trimmedLabel) ?? trimmedLabel;
}
