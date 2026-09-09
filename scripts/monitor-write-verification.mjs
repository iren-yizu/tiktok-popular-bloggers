import { canonicalSelectLabel } from './monitor-option-labels.mjs';

const tierNames = [
  ['viral100k', '24h内100k爆款数'],
  ['viral300k', '24h内300k爆款数'],
  ['viral500k', '24h内500k爆款数'],
];

const trackedFieldNames = [
  ...tierNames,
  ['viralLinks', '爆款视频链接'],
  ['updatedDate', '更新日期'],
  ['consecutiveNo100k', '连续无100k+次数'],
  ['latestVideoPublishedAt', '最新视频发布时间'],
  ['monitoringAdvice', '监控建议'],
  ['monitoringStatus', '监控状态'],
  ['status', '运行状态'],
  ['failReason', '失败原因'],
];

const singleSelectFieldKeys = new Set(['monitoringAdvice', 'monitoringStatus', 'status']);
const dateTimeFieldKeys = new Set(['updatedDate', 'latestVideoPublishedAt']);
const chinaBareDateTimePattern = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const isoDateTimePattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

export function previousMetricAndDateUpdates(records, ids) {
  return records.map((record) => ({
    recordId: record.recordId,
    fields: Object.fromEntries(trackedFieldNames.map(([fieldKey]) => [
      ids[fieldKey],
      previousTrackedValue(fieldKey, record.values[ids[fieldKey]]),
    ])),
  }));
}

export function writeVerificationFailureReason(writeFailure, rollbackFailure = '') {
  const prefix = `写回或回读校验失败：${writeFailure}`;
  return rollbackFailure ? `${prefix}；回滚失败：${rollbackFailure}` : prefix;
}

export function assertPersistedTierCounts(records, ids, tierCounts) {
  for (const record of records) {
    for (const [tierKey, fieldName] of tierNames) {
      const expected = finiteNumericValue(tierCounts[tierKey]);
      const actual = finiteNumericValue(record.values[ids[tierKey]]);
      if (expected === null || actual === null || actual !== expected) {
        throw new Error(`${record.recordId} 三档爆款数回读不一致：${fieldName} 预期 ${expected}，实际 ${actual}`);
      }
    }
  }
}

function readbackValue(value) {
  if (Array.isArray(value) && value.length > 1) {
    throw new Error(`单选回读只允许一个值，实际为：${value.map(String).join('、')}`);
  }
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

function previousTrackedValue(fieldKey, value) {
  if (!singleSelectFieldKeys.has(fieldKey)) return value ?? null;
  const selectedValue = readbackValue(value);
  return selectedValue === null ? null : canonicalSelectLabel(selectedValue);
}

function finiteNumericValue(value) {
  const readback = readbackValue(value);
  if (typeof readback === 'number') return Number.isFinite(readback) ? readback : null;
  if (typeof readback !== 'string' || !readback.trim()) return null;
  const numericValue = Number(readback);
  return Number.isFinite(numericValue) ? numericValue : null;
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

function dateTimeMilliseconds(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value ?? '').trim();
  if (/^\d+$/.test(text)) {
    const milliseconds = Number(text);
    return Number.isFinite(milliseconds) ? milliseconds : null;
  }
  const chinaBareDateTime = chinaBareDateTimePattern.exec(text);
  if (chinaBareDateTime) {
    const [, year, month, day, hour = '00', minute = '00', second = '00'] = chinaBareDateTime;
    if (!validDateTimeParts(year, month, day, hour, minute, second)) return null;
    const milliseconds = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`);
    return Number.isFinite(milliseconds) ? milliseconds : null;
  }
  const isoDateTime = isoDateTimePattern.exec(text);
  if (isoDateTime) {
    const [, year, month, day, hour, minute, second = '00', offset] = isoDateTime;
    if (!validDateTimeParts(year, month, day, hour, minute, second) || !validOffset(offset)) return null;
    const milliseconds = Date.parse(text);
    return Number.isFinite(milliseconds) ? milliseconds : null;
  }
  return null;
}

function valuesMatch(fieldKey, expected, actual) {
  const actualValue = readbackValue(actual);
  if (dateTimeFieldKeys.has(fieldKey)) {
    const expectedMilliseconds = dateTimeMilliseconds(expected);
    const actualMilliseconds = dateTimeMilliseconds(actualValue);
    return expectedMilliseconds !== null
      && actualMilliseconds !== null
      && expectedMilliseconds === actualMilliseconds;
  }
  if (typeof expected === 'number') {
    const actualNumber = finiteNumericValue(actualValue);
    return actualNumber !== null && actualNumber === expected;
  }
  return String(actualValue) === String(expected ?? null);
}

export function assertPersistedTrackingFields(records, ids, successfulUpdates) {
  const updatesByRecordId = new Map(successfulUpdates.map((update) => [update.recordId, update]));
  for (const record of records) {
    const update = updatesByRecordId.get(record.recordId);
    if (!update) throw new Error(`缺少 ${record.recordId} 的成功写回预期值`);
    for (const [fieldKey, fieldName] of trackedFieldNames) {
      const fieldId = ids[fieldKey];
      if (!(fieldId in update.fields)) continue;
      const expected = update.fields[fieldId];
      const actual = record.values[fieldId];
      if (!valuesMatch(fieldKey, expected, actual)) {
        throw new Error(`${record.recordId} 追踪字段回读不一致：${fieldName} 预期 ${String(expected)}，实际 ${String(readbackValue(actual))}`);
      }
    }
  }
}
