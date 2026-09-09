import assert from 'node:assert/strict';
import test from 'node:test';
import { validateProfileMonitorInput } from './monitor-profile-input.mjs';

test('validateProfileMonitorInput accepts matching account, profile link and blogger type when note is empty', () => {
  assert.deepEqual(validateProfileMonitorInput({
    account: '@Example.Account',
    profileLink: 'https://www.tiktok.com/@example.account?lang=en',
    bloggerType: '案件',
    note: '',
  }), {
    valid: true,
    accountId: 'example.account',
  });
});

test('validateProfileMonitorInput accepts a TikTok profile link returned by a Feishu URL field', () => {
  assert.deepEqual(validateProfileMonitorInput({
    account: 'rileyluenews',
    profileLink: '[https://www.tiktok.com/@rileyluenews](https://www.tiktok.com/@rileyluenews)',
    bloggerType: '热门案件',
    note: '',
  }), {
    valid: true,
    accountId: 'rileyluenews',
  });
});

test('validateProfileMonitorInput reports every missing required input field', () => {
  assert.deepEqual(validateProfileMonitorInput({
    account: '',
    profileLink: '',
    bloggerType: '',
    note: '暂停候选剪辑',
  }), {
    valid: false,
    reason: '缺少必填字段：原博主id（自填）、主页链接（自填）、博主类型（自填）',
  });
});

test('validateProfileMonitorInput rejects a profile link whose account differs from the account id', () => {
  assert.deepEqual(validateProfileMonitorInput({
    account: 'alpha.creator',
    profileLink: 'https://www.tiktok.com/@beta.creator',
    bloggerType: '热点',
    note: '',
  }), {
    valid: false,
    reason: '主页链接账号 @beta.creator 与原博主id @alpha.creator 不一致',
  });
});

test('validateProfileMonitorInput rejects a profile link without an @ account', () => {
  assert.deepEqual(validateProfileMonitorInput({
    account: 'alpha.creator',
    profileLink: 'https://www.tiktok.com/share/user/123',
    bloggerType: '热点',
    note: '',
  }), {
    valid: false,
    reason: '主页链接未包含 @账号',
  });
});

test('validateProfileMonitorInput rejects a video link even when its account matches', () => {
  assert.deepEqual(validateProfileMonitorInput({
    account: 'alpha.creator',
    profileLink: 'https://www.tiktok.com/@alpha.creator/video/123',
    bloggerType: '热点',
    note: '',
  }), {
    valid: false,
    reason: '主页链接不是博主主页',
  });
});
