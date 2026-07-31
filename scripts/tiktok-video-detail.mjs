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

export function statsFromUniversalDataText(rawText, videoId) {
  return videoDetailFromUniversalDataText(rawText, videoId)?.stats || null;
}
