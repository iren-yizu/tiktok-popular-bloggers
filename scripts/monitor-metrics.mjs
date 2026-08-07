export { nicknameFromProfile, shouldReplaceNickname } from './profile-nickname.mjs';

export function normalizeAccountId(value) {
  const text = String(value || '').trim().replace(/^@/, '');
  const match = text.match(/tiktok\.com\/@([^/?\s]+)/i);
  return (match ? match[1] : text).replace(/\s+/g, '').toLowerCase();
}

export function compactTextValue(value) {
  if (Array.isArray(value)) return value.join('');
  return String(value ?? '').trim();
}

export function selectValue(value) {
  if (!Array.isArray(value)) return compactTextValue(value);
  return compactTextValue(value[0]);
}

export function countTextToNumber(text) {
  const match = String(text || '').replace(/,/g, '').toUpperCase().match(/([\d.]+)\s*([KMB]?)/);
  if (!match) return 0;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value)) return 0;
  const multiplier = { K: 1000, M: 1000000, B: 1000000000 }[match[2]] || 1;
  return Math.round(value * multiplier);
}

const baseViralPlayThreshold = 10000;
const weeklyDayNumbers = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

function internalPlayCountFromVideo(video) {
  const numericPlayCount = Number(video.playCount ?? video.stats?.playCount);
  if (Number.isFinite(numericPlayCount) && numericPlayCount >= 0) return numericPlayCount;
  throw new Error(`Recent video ${video.videoId || video.href || ''} missing internal playCount`);
}

export function videoCreatedAtFromId(videoId) {
  if (!/^\d+$/.test(String(videoId || ''))) return null;
  const seconds = Number(BigInt(videoId) >> 32n);
  if (!Number.isFinite(seconds) || seconds < 1200000000) return null;
  return new Date(seconds * 1000);
}

export function videoCreatedAt(video) {
  const createTime = Number(video?.createTime);
  if (Number.isFinite(createTime) && createTime >= 1200000000) return new Date(createTime * 1000);
  return videoCreatedAtFromId(video?.videoId);
}

export function formatDateTime(date, timezone) {
  if (!date) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date).reduce((all, part) => ({ ...all, [part.type]: part.value }), {});
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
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

export function datePart(dateTimeText) {
  return String(dateTimeText || '').slice(0, 10);
}

export function shouldInitializeProfile(profileUrl, runStatus) {
  return !compactTextValue(profileUrl) || !selectValue(runStatus);
}

export function shouldRefreshProfileMetadata(profileUrl, currentDate, timezone, weeklyRefreshWeekday) {
  if (!compactTextValue(profileUrl)) return true;
  if (!Number.isInteger(weeklyRefreshWeekday) || weeklyRefreshWeekday < 1 || weeklyRefreshWeekday > 7) {
    throw new Error(`Invalid weekly refresh weekday: ${weeklyRefreshWeekday}`);
  }
  const weekdayName = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: timezone }).format(currentDate);
  return weeklyDayNumbers[weekdayName] === weeklyRefreshWeekday;
}

export function metricsFromVideos(videos, timezone) {
  const nowMs = Date.now();
  const usableVideos = videos
    .filter((video) => !video.pinned)
    .map((video) => {
      const createdAt = videoCreatedAt(video);
      return {
        ...video,
        createdAt,
        ageHours: createdAt ? (nowMs - createdAt.getTime()) / 3600000 : Number.POSITIVE_INFINITY,
      };
    })
    .filter((video) => video.createdAt)
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());

  const recent24 = usableVideos.filter((video) => video.ageHours >= 0 && video.ageHours <= 24);
  const recent24WithPlayCount = recent24.map((video) => ({
    ...video,
    playCount: internalPlayCountFromVideo(video),
  }));
  const viral10kCount = recent24WithPlayCount.filter((video) => video.playCount >= baseViralPlayThreshold).length;
  const viral30kCount = recent24WithPlayCount.filter((video) => video.playCount >= 30000).length;
  const latestVideo = usableVideos[0] || null;
  return {
    latestDateTime: latestVideo ? formatDateTime(latestVideo.createdAt, timezone) : null,
    todayVideoCount: recent24.length,
    viral50kCount: recent24WithPlayCount.filter((video) => video.playCount >= 50000).length,
    viral10kCount,
    viral30kCount,
    viral20kCount: viral10kCount,
    viral100kCount: recent24WithPlayCount.filter((video) => video.playCount >= 100000).length,
    updateFrequency: updateFrequencyFromVideos(usableVideos),
  };
}

function updateFrequencyFromVideos(videos) {
  if (videos.length === 0) return '多日一更';
  const dayCounts = new Map();
  for (const video of videos.slice(0, 16)) {
    const day = video.createdAt.toISOString().slice(0, 10);
    dayCounts.set(day, (dayCounts.get(day) || 0) + 1);
  }
  if ([...dayCounts.values()].some((count) => count >= 3)) return '每日多更';
  if (new Set([...dayCounts.keys()].slice(0, 5)).size >= 4) return '每日一更';
  return '多日一更';
}

export function contentTypeFromText(text, allowedOptions) {
  const compact = String(text || '').toLowerCase();
  const rules = [
    ['历史案件', /cold case|history|historic|archive|decades/i],
    ['热点案件', /crime|murder|court|trial|missing|police|case|killer|truecrime|body|suspect/i],
    ['政治经济', /politic|trump|biden|election|economy|stock|market|tax/i],
    ['网红话题', /celebrity|drama|tea|influencer|tiktok|relationship|exposed|viral/i],
    ['猎奇故事', /weird|mystery|scary|creepy|paranormal|horror|strange/i],
    ['生活类', /life|family|mom|health|food|travel|daily|baby|home/i],
    ['人物故事', /story|journey|personal|interview|woman|man|girl|boy/i],
  ];
  for (const [option, pattern] of rules) {
    if (allowedOptions.has(option) && pattern.test(compact)) return option;
  }
  return allowedOptions.has('热点事件') ? '热点事件' : [...allowedOptions][0] || null;
}

export function monitorStatusFromMetrics(metrics, previousNoBurstDays, latestDateTime) {
  const viral10kCount = metrics.viral10kCount ?? metrics.viral20kCount;
  if (metrics.viral100kCount > 0 || viral10kCount >= 3) return '重点关注';
  if (!latestDateTime) return '账号异常';
  const latestAgeHours = (Date.now() - new Date(`${latestDateTime.replace(' ', 'T')}+08:00`).getTime()) / 3600000;
  if (latestAgeHours > 24 * 14) return '停更';
  if (previousNoBurstDays >= 7) return '低效';
  return '正常';
}

export function nextNoBurstDays(metrics, previousNoBurstDays, previousDateTime, currentDateTime) {
  const viral10kCount = metrics.viral10kCount ?? metrics.viral20kCount;
  if (viral10kCount > 0) return 0;
  if (datePart(previousDateTime) === datePart(currentDateTime)) return previousNoBurstDays;
  return previousNoBurstDays + 1;
}
