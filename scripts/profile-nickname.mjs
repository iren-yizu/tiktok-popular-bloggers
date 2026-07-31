function compactTextValue(value) {
  if (Array.isArray(value)) return value.join('');
  return String(value ?? '').trim();
}

const genericNicknames = new Set([
  '案件讲述姐',
  '口播博主号',
  '新闻快评号',
  '八卦热评姐',
  '灵异故事哥',
  '妈妈生活姐',
  '历史案件姐',
  '护士口播姐',
]);

const knownNicknameRules = [
  ['金发听诊姐', /the\.nurse\.erica|nurse erica|\bnurse\b|\brn\b|registered nurse|scrubs/],
  ['黑胡西装哥', /hailtheking23/],
  ['金发墨镜姐', /haussdrama/],
  ['白衫马尾姐', /mshellly/],
  ['贝姬爆料姐', /messybecky|becky/],
  ['普兰口播哥', /theplanker|planker/],
  ['团结新闻号', /unitingnow/],
  ['西装斯隆哥', /sloanhooks|sloan/],
  ['红帽卡迪姐', /kadishalynnnn|kadisha/],
  ['CrimeCam姐', /truecrimecam/],
];

const stopWords = new Set([
  'the', 'real', 'official', 'tiktok', 'user', 'backup', 'account',
  'true', 'crime', 'news', 'daily', 'update', 'updates', 'story',
]);

function nicknameAnchor(profile) {
  const candidates = [profile.displayName, profile.usernameText, profile.accountId].filter(Boolean);
  for (const candidate of candidates) {
    const chinese = String(candidate).match(/[\u4e00-\u9fa5]{2,}/);
    if (chinese) return chinese[0].slice(0, 2);
    const words = String(candidate).match(/[a-zA-Z][a-zA-Z0-9]{1,}/g) || [];
    const word = words.find((item) => !stopWords.has(item.toLowerCase())) || words[0];
    if (word) return titleCase(word.replace(/([a-zA-Z])\1{2,}/g, '$1$1').slice(0, 7));
  }
  return '该号';
}

function titleCase(text) {
  return text ? text[0].toUpperCase() + text.slice(1).toLowerCase() : text;
}

function likelyMale(text) {
  return /\b(man|male|guy|dad|father|king|bro|mr|justin|nate)\b/.test(text);
}

function roleSuffix(text) {
  const male = likelyMale(text);
  if (/nurse|\brn\b|registered nurse|scrubs/.test(text)) return male ? '护士哥' : '护士姐';
  if (/crime|case|murder|missing|police|killer|truecrime|bars|court|trial/.test(text)) return male ? '案件哥' : '案件姐';
  if (/news|update|breaking|politic/.test(text)) return '新闻号';
  if (/drama|tea|gossip|exposed|chisme|behind/.test(text)) return male ? '爆料哥' : '爆料姐';
  if (/history|archive|cold case/.test(text)) return male ? '历史哥' : '历史姐';
  if (/mom|mother|family|life|daily/.test(text)) return male ? '生活哥' : '生活姐';
  return '口播号';
}

export function nicknameFromProfile(profile) {
  const identityText = `${profile.accountId} ${profile.displayName} ${profile.usernameText} ${profile.bio}`.toLowerCase();
  const text = `${identityText} ${profile.bodyText}`.toLowerCase();
  for (const [nickname, pattern] of knownNicknameRules) {
    if (pattern.test(identityText)) return nickname;
  }
  return `${nicknameAnchor(profile)}${roleSuffix(text)}`;
}

export function shouldReplaceNickname(value) {
  const nickname = compactTextValue(value);
  return !nickname || genericNicknames.has(nickname);
}
