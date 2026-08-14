export function videoDetailFromUniversalDataText(rawText, videoId) {
  const data = JSON.parse(rawText || '{}');
  const seen = new WeakSet();
  function walk(value) {
    if (!value || typeof value !== 'object' || seen.has(value)) return null;
    seen.add(value);
    if ((value.id === videoId || value.itemId === videoId || value.videoId === videoId) && value.stats) {
      const createTime = Number(value.createTime ?? value.video?.createTime);
      return { createTime: Number.isFinite(createTime) ? createTime : null, stats: value.stats };
    }
    for (const child of Object.values(value)) {
      const detail = walk(child);
      if (detail) return detail;
    }
    return null;
  }
  return walk(data);
}

export function profileVideoDetailsFromObjects(values, videoIds) {
  const requestedVideoIds = new Set((videoIds || []).map((videoId) => String(videoId)).filter(Boolean));
  const detailsByVideoId = {};
  if (requestedVideoIds.size === 0) return detailsByVideoId;
  const seen = new WeakSet();

  function walk(value, depth) {
    if (!value || typeof value !== 'object' || seen.has(value) || depth > 8) return;
    seen.add(value);
    const videoId = [value.id, value.itemId, value.videoId]
      .map((candidate) => String(candidate || ''))
      .find((candidate) => requestedVideoIds.has(candidate));
    const playCount = Number(value.stats?.playCount);
    if (videoId && Number.isFinite(playCount) && playCount >= 0) {
      const createTime = Number(value.createTime ?? value.video?.createTime);
      detailsByVideoId[videoId] = {
        createTime: Number.isFinite(createTime) ? createTime : null,
        stats: value.stats,
      };
    }
    for (const child of Object.values(value)) walk(child, depth + 1);
  }

  for (const value of values || []) walk(value, 0);
  return detailsByVideoId;
}

export function profileVideoDetailsFromUniversalDataText(rawText, videoIds) {
  return profileVideoDetailsFromObjects([JSON.parse(rawText || '{}')], videoIds);
}

export function statsFromUniversalDataText(rawText, videoId) {
  return videoDetailFromUniversalDataText(rawText, videoId)?.stats || null;
}
