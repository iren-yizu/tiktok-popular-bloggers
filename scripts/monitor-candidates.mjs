import {
  CANDIDATE_STATUS_LABELS,
  MONITORING_ADVICE_LABELS,
  canonicalSelectLabel,
} from './monitor-option-labels.mjs';
import {
  CANDIDATE_ENTRY_BASIS,
  englishVideoHashtags,
  formatCandidateDuration,
} from './candidate-presentation.mjs';
import { inspect } from 'node:util';

const oneDayMs = 24 * 60 * 60 * 1000;
const fifteenChinaCalendarDays = 15;
const minimumTikHubCreateTimeSeconds = 1_200_000_000;
const chinaBareDateTimePattern = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/;
const isoDateTimePattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const chinaDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function normalizedLink(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    url.hash = '';
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
    return url.toString();
  } catch {
    return '';
  }
}

function isPriorityType(bloggerType) {
  return /案件|热点/u.test(String(bloggerType || ''));
}

function candidateStatus(playCount, bloggerType) {
  const confirmationThreshold = isPriorityType(bloggerType) ? 200_000 : 300_000;
  return playCount >= confirmationThreshold
    ? CANDIDATE_STATUS_LABELS.confirm
    : CANDIDATE_STATUS_LABELS.pending;
}

function protectCandidateSourceUrls(candidate) {
  const candidateWithoutSourceUrls = () => {
    const { coverUrl, mediaUrl, ...safeCandidate } = candidate;
    return safeCandidate;
  };
  Object.defineProperty(candidate, 'toJSON', {
    value: candidateWithoutSourceUrls,
  });
  Object.defineProperty(candidate, inspect.custom, {
    value(_depth, options, inspectValue) {
      return inspectValue(candidateWithoutSourceUrls(), options);
    },
  });
  return candidate;
}

function hasAnalysisStatus(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

function candidateFromVideo(profile, video, nowMs) {
  if (video.pinned) return null;
  const createTime = Number(video.createTime);
  const playCount = Number(video.playCount);
  const videoLink = normalizedLink(video.videoLink);
  if (!Number.isFinite(createTime) || createTime * 1000 < nowMs - oneDayMs || createTime * 1000 > nowMs) return null;
  if (!Number.isFinite(playCount) || playCount < 100_000 || !videoLink) return null;

  const rawDuration = video.duration;
  const durationMissing = video.durationMissing === true
    || rawDuration === undefined || rawDuration === null || rawDuration === '';
  const duration = Number(rawDuration);
  if (!durationMissing && (!Number.isFinite(duration) || duration < 60)) return null;

  return protectCandidateSourceUrls({
    videoId: String(video.videoId || '').trim(),
    accountId: String(profile.accountId || '').trim(),
    bloggerType: String(profile.bloggerType || '').trim(),
    note: String(profile.note || '').trim(),
    title: String(video.title || '').trim() || '无标题',
    videoLink,
    createTime,
    duration: formatCandidateDuration(durationMissing ? null : duration),
    playCount,
    suggestedStatus: candidateStatus(playCount, profile.bloggerType),
    coverUrl: video.coverUrl,
    mediaUrl: video.mediaUrl,
    nativeCaptionText: video.nativeCaptionText,
    rawTags: video.rawTags,
    videoTags: englishVideoHashtags(video.rawTags, video.title),
  });
}

export function candidateIdentity(candidate) {
  const videoId = String(candidate?.videoId || '').trim();
  if (videoId) return `id:${videoId}`;
  const videoLink = normalizedLink(candidate?.videoLink);
  return videoLink ? `link:${videoLink}` : '';
}

function sortCandidates(candidates) {
  return candidates.sort((left, right) => {
    const typeDifference = Number(isPriorityType(right.bloggerType)) - Number(isPriorityType(left.bloggerType));
    if (typeDifference !== 0) return typeDifference;
    return right.playCount - left.playCount;
  });
}

export function candidatesFromProfiles(profiles, { nowMs = Date.now() } = {}) {
  const byIdentity = new Map();
  for (const profile of profiles) {
    if (/不做|暂停/u.test(String(profile.note || ''))) continue;
    const queryTimeMs = Number(profile.queryTimeMs);
    const candidateTimeMs = Number.isFinite(queryTimeMs) ? queryTimeMs : nowMs;
    for (const video of profile.videos || []) {
      const candidate = candidateFromVideo(profile, video, candidateTimeMs);
      if (!candidate) continue;
      const identity = candidateIdentity(candidate);
      if (!identity || byIdentity.has(identity)) continue;
      byIdentity.set(identity, candidate);
    }
  }
  return sortCandidates([...byIdentity.values()]);
}

function effectiveCandidate(candidate, existing) {
  const existingStatus = canonicalSelectLabel(existing?.suggestedStatus);
  const nextStatus = canonicalSelectLabel(candidate.suggestedStatus);
  const analysisStatus = hasAnalysisStatus(existing?.analysisStatus)
    ? existing.analysisStatus
    : candidate.analysisStatus;
  if (existingStatus === CANDIDATE_STATUS_LABELS.confirm && nextStatus === CANDIDATE_STATUS_LABELS.pending) {
    return protectCandidateSourceUrls({
      ...candidate,
      suggestedStatus: CANDIDATE_STATUS_LABELS.confirm,
      analysisStatus,
    });
  }
  return protectCandidateSourceUrls({ ...candidate, suggestedStatus: nextStatus, analysisStatus });
}

function hasReminderTime(value) {
  const timestamp = Number(value);
  return Number.isFinite(timestamp) && timestamp > 0;
}

export function candidateUpserts(candidates, existingCandidates) {
  const existingByIdentity = new Map();
  for (const existing of existingCandidates) {
    const identity = candidateIdentity(existing);
    if (identity && !existingByIdentity.has(identity)) existingByIdentity.set(identity, existing);
  }

  const creates = [];
  const updates = [];
  const notifications = [];
  for (const candidate of candidates) {
    const existing = existingByIdentity.get(candidateIdentity(candidate));
    if (!existing) {
      creates.push(candidate);
      notifications.push(candidate);
      continue;
    }
    const nextCandidate = effectiveCandidate(candidate, existing);
    const existingStatus = canonicalSelectLabel(existing.suggestedStatus);
    const notify = existingStatus !== nextCandidate.suggestedStatus
      || !hasReminderTime(existing.lastReminderAt);
    updates.push({ recordId: existing.recordId, candidate: nextCandidate, existing, notify });
    if (notify) notifications.push(nextCandidate);
  }
  return { creates, updates, notifications };
}

export function candidateNotificationMark(existingCandidates, identity, lastReminderAtFieldId, timestamp) {
  const matches = existingCandidates.filter((candidate) => candidateIdentity(candidate) === identity);
  if (matches.length !== 1) throw new Error(`未找到唯一候选记录：${identity}`);
  const status = canonicalSelectLabel(matches[0].suggestedStatus);
  if (![CANDIDATE_STATUS_LABELS.confirm, CANDIDATE_STATUS_LABELS.pending].includes(status)) {
    throw new Error(`候选记录不是可提醒状态：${identity}`);
  }
  return {
    recordId: matches[0].recordId,
    fields: { [lastReminderAtFieldId]: timestamp },
  };
}

export function duplicateCandidateIdentities(existingCandidates) {
  const recordIdsByIdentity = new Map();
  for (const candidate of existingCandidates) {
    const identity = candidateIdentity(candidate);
    if (!identity) continue;
    const recordIds = recordIdsByIdentity.get(identity) || [];
    recordIds.push(candidate.recordId);
    recordIdsByIdentity.set(identity, recordIds);
  }
  return [...recordIdsByIdentity.entries()]
    .filter(([, recordIds]) => recordIds.length > 1)
    .map(([identity, recordIds]) => ({ identity, recordIds }));
}

export function expireableCandidates(existingCandidates, { nowMs = Date.now() } = {}) {
  return existingCandidates.filter((candidate) => {
    const status = canonicalSelectLabel(candidate.suggestedStatus);
    if (![CANDIDATE_STATUS_LABELS.confirm, CANDIDATE_STATUS_LABELS.pending].includes(status)) return false;
    const firstFoundAt = Number(candidate.firstFoundAt);
    return Number.isFinite(firstFoundAt) && nowMs - firstFoundAt > oneDayMs;
  });
}

function validDateTimeParts(yearText, monthText, dayText, hourText, minuteText, secondText) {
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) {
    return false;
  }
  const daysInMonth = [31, (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

function validOffset(offsetText) {
  if (offsetText === 'Z') return true;
  const offset = offsetText.replace(':', '');
  const hours = Number(offset.slice(1, 3));
  const minutes = Number(offset.slice(3, 5));
  return hours <= 14 && minutes <= 59 && (hours < 14 || minutes === 0);
}

function timestampMs(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value < 100_000_000_000 ? value * 1000 : value;
  }

  const text = String(value || '').trim();
  if (!text) return null;
  const numericValue = Number(text);
  if (Number.isFinite(numericValue) && numericValue > 0) {
    return numericValue < 100_000_000_000 ? numericValue * 1000 : numericValue;
  }

  const chinaBareDateTime = chinaBareDateTimePattern.exec(text);
  if (chinaBareDateTime) {
    const [, yearText, monthText, dayText, hourText, minuteText, secondText = '0'] = chinaBareDateTime;
    const parsed = Date.parse(`${text.replace(' ', 'T')}+08:00`);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    const chinaDate = new Date(parsed + 8 * 60 * 60 * 1000);
    const matchesInput = chinaDate.getUTCFullYear() === Number(yearText)
      && chinaDate.getUTCMonth() + 1 === Number(monthText)
      && chinaDate.getUTCDate() === Number(dayText)
      && chinaDate.getUTCHours() === Number(hourText)
      && chinaDate.getUTCMinutes() === Number(minuteText)
      && chinaDate.getUTCSeconds() === Number(secondText);
    return matchesInput ? parsed : null;
  }

  const isoDateTime = isoDateTimePattern.exec(text);
  if (!isoDateTime) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText = '0', offsetText] = isoDateTime;
  if (!validDateTimeParts(yearText, monthText, dayText, hourText, minuteText, secondText) || !validOffset(offsetText)) {
    return null;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function sameChinaDate(left, right) {
  const leftMs = timestampMs(left);
  const rightMs = timestampMs(right);
  if (leftMs === null || rightMs === null) return false;
  return chinaDateFormatter.format(leftMs) === chinaDateFormatter.format(rightMs);
}

function chinaCalendarDay(value) {
  const parts = Object.fromEntries(
    chinaDateFormatter
      .formatToParts(value)
      .filter((part) => ['year', 'month', 'day'].includes(part.type))
      .map((part) => [part.type, part.value]),
  );
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / oneDayMs;
}

export function nextConsecutiveNo100k({
  previousConsecutiveNo100k,
  has100kVideo,
  previousSuccessfulAt,
  nowMs = Date.now(),
}) {
  if (has100kVideo) return 0;
  const previous = Number(previousConsecutiveNo100k);
  const previousCount = Number.isFinite(previous) && previous >= 0 ? Math.floor(previous) : 0;
  return sameChinaDate(previousSuccessfulAt, nowMs) ? previousCount : previousCount + 1;
}

export function monitoringAdvice({
  consecutiveNo100k,
  latestVideoCreateTime,
  nowMs = Date.now(),
}) {
  const latestVideoMs = timestampMs(latestVideoCreateTime);
  if (latestVideoMs === null) return MONITORING_ADVICE_LABELS.continue;
  if (chinaCalendarDay(nowMs) - chinaCalendarDay(latestVideoMs) >= fifteenChinaCalendarDays) {
    return MONITORING_ADVICE_LABELS.delete;
  }
  return Number(consecutiveNo100k) >= 7
    ? MONITORING_ADVICE_LABELS.pause
    : MONITORING_ADVICE_LABELS.continue;
}

export function latestVideoCreateTime(videos) {
  const timestamps = videos
    .map((video) => Number(video.createTime))
    .filter((createTime) => Number.isFinite(createTime) && createTime >= minimumTikHubCreateTimeSeconds);
  return timestamps.length > 0 ? Math.max(...timestamps) : null;
}

export function candidateRecordFields(fieldIds, candidate, { firstFoundAt, lastReminderAt } = {}) {
  for (const requiredFieldId of ['entryBasis', 'analysisStatus']) {
    if (typeof fieldIds?.[requiredFieldId] !== 'string' || !fieldIds[requiredFieldId].trim()) {
      throw new Error(`候选展示字段 ID 缺失或为空：${requiredFieldId}=${String(fieldIds?.[requiredFieldId])}`);
    }
  }
  const fields = {
    [fieldIds.videoId]: candidate.videoId,
    [fieldIds.account]: candidate.accountId,
    [fieldIds.bloggerType]: candidate.bloggerType,
    [fieldIds.title]: candidate.title,
    [fieldIds.videoLink]: candidate.videoLink,
    [fieldIds.publishedAt]: candidate.createTime * 1000,
    [fieldIds.duration]: candidate.duration,
    [fieldIds.playCount]: candidate.playCount,
    [fieldIds.note]: candidate.note,
    [fieldIds.suggestedStatus]: canonicalSelectLabel(candidate.suggestedStatus),
  };
  if (Number.isFinite(firstFoundAt)) fields[fieldIds.firstFoundAt] = firstFoundAt;
  if (Number.isFinite(lastReminderAt)) fields[fieldIds.lastReminderAt] = lastReminderAt;
  fields[fieldIds.entryBasis] = CANDIDATE_ENTRY_BASIS;
  fields[fieldIds.analysisStatus] = hasAnalysisStatus(candidate.analysisStatus)
    ? candidate.analysisStatus
    : '待分析（已入选未处理）';
  return fields;
}
