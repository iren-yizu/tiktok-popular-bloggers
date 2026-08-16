export function normalizeAccountId(value) {
  const text = String(value || '').trim().replace(/^@/, '');
  const match = text.match(/tiktok\.com\/@([^/?\s]+)/i);
  return (match ? match[1] : text).replace(/\s+/g, '').toLowerCase();
}

function internalPlayCount(video) {
  const playCount = Number(video.playCount);
  if (Number.isFinite(playCount) && playCount >= 0) return playCount;
  throw new Error(`Recent video ${video.videoId || ''} missing internal playCount`);
}

function createdAt(video) {
  const seconds = Number(video.createTime);
  if (!Number.isFinite(seconds) || seconds < 1200000000) return null;
  return new Date(seconds * 1000);
}

export function todayDateTime(timezone) {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  return `${day} 00:00:00`;
}

export function metricsFromVideos(videos) {
  const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
  const recentVideos = videos
    .filter((video) => !video.pinned)
    .filter((video) => {
      const time = createdAt(video);
      return time && time.getTime() >= cutoffMs && time.getTime() <= Date.now();
    })
    .map((video) => ({ ...video, playCount: internalPlayCount(video) }));

  return {
    viral50kCount: recentVideos.filter((video) => video.playCount >= 50000).length,
    viral100kCount: recentVideos.filter((video) => video.playCount >= 100000).length,
    viral300kCount: recentVideos.filter((video) => video.playCount >= 300000).length,
    viral1mCount: recentVideos.filter((video) => video.playCount >= 1000000).length,
  };
}
