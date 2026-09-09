import {
  CANDIDATE_STATUS_LABELS,
  MONITORING_ADVICE_LABELS,
  MONITORING_STATUS_LABELS,
  canonicalSelectLabel,
} from './monitor-option-labels.mjs';

function candidateCategory(bloggerType) {
  const type = String(bloggerType || '');
  if (/案件/u.test(type)) return '案件';
  if (/热点/u.test(type)) return '热点';
  return '其他';
}

export function candidateSummary(candidates) {
  const byCategory = { 案件: 0, 热点: 0, 其他: 0 };
  const recommendedByCategory = { 案件: 0, 热点: 0, 其他: 0 };
  const bloggers = new Map();
  for (const candidate of candidates) {
    const category = candidateCategory(candidate.bloggerType);
    byCategory[category] += 1;
    if (canonicalSelectLabel(candidate.suggestedStatus) === CANDIDATE_STATUS_LABELS.confirm) {
      recommendedByCategory[category] += 1;
    }
    const accountId = String(candidate.accountId || '').trim();
    const group = bloggers.get(accountId) || {
      accountId,
      bloggerType: String(candidate.bloggerType || '').trim(),
      candidates: [],
    };
    group.candidates.push(candidate);
    bloggers.set(accountId, group);
  }
  return {
    total: candidates.length,
    byCategory,
    recommendedByCategory,
    byBlogger: [...bloggers.values()],
  };
}

export function reviewedPreviouslyPaused(results, monitoringAdviceFieldId) {
  const reviewedAccountIds = new Set();
  let count = 0;

  for (const result of results) {
    if (result.status !== '成功') continue;
    const accountId = String(result.accountId || '').trim();
    if (!accountId || reviewedAccountIds.has(accountId)) continue;
    reviewedAccountIds.add(accountId);

    const originalAdvice = result.group?.records?.[0]?.values?.[monitoringAdviceFieldId];
    if (canonicalSelectLabel(originalAdvice) === MONITORING_ADVICE_LABELS.pause) count += 1;
  }

  return count;
}

export function legacyPausedStillContinuous({
  review,
  records,
  monitoringStatusFieldId,
  monitoringAdviceFieldId,
}) {
  if (!review) return 0;

  let count = 0;
  for (const record of records) {
    const monitoringStatus = record.values?.[monitoringStatusFieldId];
    const monitoringAdvice = record.values?.[monitoringAdviceFieldId];
    if (
      canonicalSelectLabel(monitoringStatus) === MONITORING_STATUS_LABELS.paused
      && canonicalSelectLabel(monitoringAdvice) === MONITORING_ADVICE_LABELS.continue
    ) {
      count += 1;
    }
  }
  return count;
}
