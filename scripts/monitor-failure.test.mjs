import test from 'node:test';
import assert from 'node:assert/strict';
import { failureStatusFromReason } from './monitor-failure.mjs';

test('transient TikTok failures are marked for retry instead of account abnormal', () => {
  assert.deepEqual(failureStatusFromReason('视频加载失败'), {
    runStatus: '待重试',
    monitorStatus: null,
  });
  assert.deepEqual(failureStatusFromReason('CDP Page.captureScreenshot timed out after 45000ms'), {
    runStatus: '待重试',
    monitorStatus: null,
  });
  assert.deepEqual(failureStatusFromReason('视频播放量读取失败'), {
    runStatus: '待重试',
    monitorStatus: null,
  });
});

test('permanent account failures mark the account abnormal', () => {
  assert.deepEqual(failureStatusFromReason('账号不存在'), {
    runStatus: '账号不存在',
    monitorStatus: '账号异常',
  });
  assert.deepEqual(failureStatusFromReason('访问受限'), {
    runStatus: '访问受限',
    monitorStatus: '账号异常',
  });
});
