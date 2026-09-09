export function normalizeAccountId(value) {
  const rawText = String(value || '').trim();
  const markdownLabel = rawText.match(/^\[([^\]]+)\]\([^)]*\)$/)?.[1];
  const text = (markdownLabel || rawText).replace(/^@/, '');
  const match = text.match(/tiktok\.com\/@([^/?\s]+)/i);
  return (match ? match[1] : text).replace(/\s+/g, '').toLowerCase();
}

const MIN_QUALIFYING_PLAY_COUNT = 100000;

function createdAt(video) {
  const seconds = Number(video.createTime);
  if (!Number.isFinite(seconds) || seconds < 1200000000) return null;
  return new Date(seconds * 1000);
}

function durationDetails(video) {
  const rawDuration = video.duration;
  if (rawDuration === undefined || rawDuration === null || rawDuration === '') {
    return { duration: rawDuration, durationMissing: true };
  }

  const duration = Number(rawDuration);
  if (!Number.isFinite(duration) || duration < 0) return null;
  return { duration, durationMissing: false };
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

export function metricsFromVideos(videos, { queryTimeMs = Date.now() } = {}) {
  const cutoffMs = queryTimeMs - 24 * 60 * 60 * 1000;
  const recentVideos = videos
    .filter((video) => !video.pinned)
    .filter((video) => {
      const time = createdAt(video);
      return time && time.getTime() >= cutoffMs && time.getTime() <= queryTimeMs;
    });

  let skippedVideos = 0;
  const eligibleVideos = [];
  for (const video of recentVideos) {
    const playCount = Number(video.playCount);
    if (!Number.isFinite(playCount) || playCount < 0) {
      skippedVideos += 1;
      continue;
    }

    const duration = durationDetails(video);
    if (!duration || (!duration.durationMissing && duration.duration < 60)) {
      skippedVideos += 1;
      continue;
    }

    eligibleVideos.push({ ...video, playCount, ...duration });
  }

  const qualifyingVideos = eligibleVideos
    .filter((video) => video.playCount >= MIN_QUALIFYING_PLAY_COUNT)
    .sort((a, b) => b.playCount - a.playCount);

  return {
    tierCounts: {
      viral100k: qualifyingVideos.filter((video) => video.playCount < 300000).length,
      viral300k: qualifyingVideos.filter((video) => video.playCount >= 300000 && video.playCount < 500000).length,
      viral500k: qualifyingVideos.filter((video) => video.playCount >= 500000).length,
    },
    qualifyingVideos,
    skippedVideos,
  };
}
