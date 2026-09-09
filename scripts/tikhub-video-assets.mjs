function firstHttpUrl(urlList) {
  if (!Array.isArray(urlList)) return '';
  for (const value of urlList) {
    if (typeof value !== 'string') continue;
    const candidateUrl = value.trim();
    try {
      const protocol = new URL(candidateUrl).protocol;
      if (protocol === 'http:' || protocol === 'https:') return candidateUrl;
    } catch {
      continue;
    }
  }
  return '';
}

function normalizedVideoText(videoText) {
  const lines = typeof videoText === 'string'
    ? [videoText]
    : Array.isArray(videoText) ? videoText.filter((line) => typeof line === 'string') : [];
  return lines.map((line) => line.trim()).filter(Boolean).join('\n');
}

function rawTagsFromChallenges(challenges) {
  if (!Array.isArray(challenges)) return [];
  return challenges
    .map((challenge) => typeof challenge?.cha_name === 'string' ? challenge.cha_name.trim() : '')
    .filter(Boolean);
}

export function candidateAssetsFromTikHub(video) {
  if (!video || typeof video !== 'object' || Array.isArray(video)) {
    return { coverUrl: '', mediaUrl: '', nativeCaptionText: '', rawTags: [] };
  }
  return {
    coverUrl: firstHttpUrl(video.video?.cover?.url_list),
    mediaUrl: firstHttpUrl(video.video?.play_addr?.url_list),
    nativeCaptionText: normalizedVideoText(video.video_text),
    rawTags: rawTagsFromChallenges(video.cha_list),
  };
}
