const completedAnalysisStatus = '已完成（全部字段已验证）';

function isBaseRecordId(recordId) {
  return typeof recordId === 'string' && /^rec[A-Za-z0-9]+$/.test(recordId);
}

function recordIdDescription(recordId) {
  const actualType = Array.isArray(recordId) ? 'array' : typeof recordId;
  const length = typeof recordId === 'string' ? `，长度 ${recordId.length}` : '';
  return `类型 ${actualType}${length}`;
}

function requireBaseRecordId(recordId, source, index) {
  if (!isBaseRecordId(recordId)) {
    throw new Error(
      `候选分析批次的${source}记录 ID 无效：索引 ${index}，${recordIdDescription(recordId)}；必须匹配 rec 后跟英文字母或数字`,
    );
  }
}

function analysisRecord(recordId, candidate) {
  const rawTags = candidate?.rawTags;
  if (!Array.isArray(rawTags)) {
    const actualType = rawTags === null ? 'null' : typeof rawTags;
    throw new Error(`候选分析批次记录 ${recordId} 的 rawTags 必须是数组，实际类型 ${actualType}`);
  }
  const invalidTagIndex = rawTags.findIndex((tag) => typeof tag !== 'string');
  if (invalidTagIndex >= 0) {
    const actualType = rawTags[invalidTagIndex] === null ? 'null' : typeof rawTags[invalidTagIndex];
    throw new Error(`候选分析批次记录 ${recordId} 的 rawTags 元素索引 ${invalidTagIndex} 必须是字符串，实际类型 ${actualType}`);
  }
  const videoTags = candidate?.videoTags;
  if (typeof videoTags !== 'string') {
    const actualType = Array.isArray(videoTags) ? 'array' : typeof videoTags;
    throw new Error(`候选分析批次记录 ${recordId} 的 videoTags 必须是字符串，实际类型 ${actualType}`);
  }
  return {
    recordId,
    title: candidate?.title,
    coverUrl: candidate?.coverUrl,
    mediaUrl: candidate?.mediaUrl,
    nativeCaptionText: candidate?.nativeCaptionText,
    rawTags: candidate?.rawTags,
    videoTags,
  };
}

export function candidateAnalysisBatchRecords(candidateUpserts, createdRecordIds) {
  const updates = candidateUpserts?.updates;
  const creates = candidateUpserts?.creates;
  if (!Array.isArray(updates) || !Array.isArray(creates)) {
    throw new Error('候选分析批次需要数组形式的 updates 和 creates');
  }
  if (!Array.isArray(createdRecordIds)) {
    throw new Error('候选分析批次的创建记录 ID 必须是数组');
  }
  if (creates.length !== createdRecordIds.length) {
    throw new Error(
      `创建候选与记录 ID 数量不一致：创建候选 ${creates.length} 条，返回记录 ID ${createdRecordIds.length} 个`,
    );
  }

  const mappedCandidates = updates.map(({ recordId, candidate }, index) => {
    requireBaseRecordId(recordId, '更新候选', index);
    return { recordId, candidate };
  });
  for (let index = 0; index < creates.length; index += 1) {
    const recordId = createdRecordIds[index];
    requireBaseRecordId(recordId, '创建候选', index);
    mappedCandidates.push({ recordId, candidate: creates[index] });
  }

  const records = [];
  const seenRecordIds = new Set();
  for (const { recordId, candidate } of mappedCandidates) {
    if (seenRecordIds.has(recordId)) continue;
    seenRecordIds.add(recordId);
    if (candidate?.analysisStatus === completedAnalysisStatus) continue;
    records.push(analysisRecord(recordId, candidate));
  }
  return records;
}
