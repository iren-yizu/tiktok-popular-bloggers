function scalarValues(value) {
  if (Array.isArray(value)) return value.flatMap(scalarValues);
  if (value && typeof value === 'object') {
    return ['link', 'text', 'name', 'value']
      .filter((name) => Object.hasOwn(value, name))
      .flatMap((name) => scalarValues(value[name]));
  }
  return [value];
}

function chinaDateMilliseconds(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second = '00'] = match;
  const parsed = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`);
  return Number.isFinite(parsed) ? parsed : null;
}

function matchesExpected(expected, actual) {
  return scalarValues(actual).some((value) => {
    if (typeof expected === 'number') {
      const numeric = Number(value);
      if (Number.isFinite(numeric) && numeric === expected) return true;
      return typeof value === 'string' && chinaDateMilliseconds(value) === expected;
    }
    if (expected === null) return value === null || value === '' || value === undefined;
    return String(value ?? '') === String(expected);
  });
}

export function assertCandidateWritesPersisted(records, writes) {
  if (!Array.isArray(records) || !Array.isArray(writes) || records.length !== writes.length) {
    throw new Error(`候选写回数量不一致：预期 ${writes?.length ?? 0}，实际 ${records?.length ?? 0}`);
  }
  const recordsById = new Map(records.map((record) => [record.recordId, record]));
  for (const write of writes) {
    const record = recordsById.get(write.recordId);
    if (!record) throw new Error(`候选写回缺少记录 ${write.recordId}`);
    for (const [fieldId, expected] of Object.entries(write.fields)) {
      if (!matchesExpected(expected, record.values?.[fieldId])) {
        throw new Error(`候选写回回读不一致：${write.recordId} ${fieldId}`);
      }
    }
  }
}
