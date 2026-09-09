export const CANDIDATE_ENTRY_BASIS = '24h内｜10万+｜≥60秒/时长缺失｜有链接｜非置顶';

export function formatCandidateDuration(seconds) {
  if (seconds === null || seconds === undefined || (typeof seconds === 'string' && !seconds.trim())) {
    return '时长缺失';
  }
  const durationSeconds = Number(seconds);
  if (!Number.isFinite(durationSeconds) || durationSeconds < 0 || !Number.isInteger(durationSeconds)) {
    throw new Error(`候选视频时长必须是非负整数秒，收到：${String(seconds)}`);
  }
  const minutes = Math.floor(durationSeconds / 60);
  const remainingSeconds = durationSeconds % 60;
  if (minutes === 0) return `${remainingSeconds}s`;
  return remainingSeconds === 0 ? `${minutes}min` : `${minutes}min${remainingSeconds}s`;
}

function apiTagName(apiTag) {
  if (typeof apiTag === 'string') return apiTag;
  if (!apiTag || typeof apiTag !== 'object' || Array.isArray(apiTag)) return '';
  return apiTag.cha_name || apiTag.hashtag_name || apiTag.name || '';
}

export function englishVideoHashtags(apiTags, title) {
  const tagNames = [];
  for (const apiTag of Array.isArray(apiTags) ? apiTags : []) {
    const tagName = String(apiTagName(apiTag)).trim().replace(/^#/, '');
    if (/^(?=[A-Za-z0-9_]*[A-Za-z])[A-Za-z0-9_]+$/.test(tagName)) tagNames.push(tagName);
  }

  const titleHashtagPattern = /(?:^|[^\p{L}\p{N}_#])#(?=[A-Za-z0-9_]*[A-Za-z])([A-Za-z0-9_]+)(?![\p{L}\p{N}_])/gu;
  for (const match of String(title || '').matchAll(titleHashtagPattern)) tagNames.push(match[1]);

  const seen = new Set();
  return tagNames
    .filter((tagName) => {
      const normalizedTag = tagName.toLowerCase();
      if (seen.has(normalizedTag)) return false;
      seen.add(normalizedTag);
      return true;
    })
    .map((tagName) => `#${tagName}`)
    .join(' ');
}
