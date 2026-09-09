import { normalizeAccountId } from './monitor-metrics.mjs';

function urlFromFeishuLinkCell(profileLink) {
  const text = String(profileLink || '').trim();
  const match = text.match(/^\[[^\]]*\]\((https?:\/\/[^()\s]+)\)$/);
  return match ? match[1] : text;
}

function profileAccountId(profileLink) {
  const match = String(profileLink || '').trim().match(/tiktok\.com\/@([^/?\s#]+)/i);
  return match ? normalizeAccountId(match[1]) : '';
}

function isProfileLink(profileLink) {
  return /^https?:\/\/(?:www\.)?tiktok\.com\/@[^/?\s#]+\/?(?:\?[^#\s]*)?$/i.test(String(profileLink || '').trim());
}

export function validateProfileMonitorInput({ account, profileLink, bloggerType }) {
  const accountId = normalizeAccountId(account);
  const missingFields = [
    !accountId && '原博主id（自填）',
    !String(profileLink || '').trim() && '主页链接（自填）',
    !String(bloggerType || '').trim() && '博主类型（自填）',
  ].filter(Boolean);
  if (missingFields.length > 0) {
    return { valid: false, reason: `缺少必填字段：${missingFields.join('、')}` };
  }

  const profileUrl = urlFromFeishuLinkCell(profileLink);
  const profileAccount = profileAccountId(profileUrl);
  if (!profileAccount) return { valid: false, reason: '主页链接未包含 @账号' };
  if (!isProfileLink(profileUrl)) return { valid: false, reason: '主页链接不是博主主页' };
  if (profileAccount !== accountId) {
    return {
      valid: false,
      reason: `主页链接账号 @${profileAccount} 与原博主id @${accountId} 不一致`,
    };
  }
  return { valid: true, accountId };
}
