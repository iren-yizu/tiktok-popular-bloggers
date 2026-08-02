# Simplified Daily Monitor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refresh only three viral-count fields and rebuild a four-field daily clip queue without touching user-managed data.

**Architecture:** Keep TikTok collection unchanged. Replace the source-record schema with the new self-filled field names, make a small pure helper for allowed metric writes, and make the queue rebuild select formula value “是” without date/status gates.

**Tech Stack:** Node.js ESM, Node test runner, Feishu Base CLI, Windows Task Scheduler.

---

### Task 1: Lock the permitted source writes with tests

**Files:**
- Create: `scripts/monitor-daily-fields.mjs`
- Create: `scripts/monitor-daily-fields.test.mjs`

- [ ] **Step 1: Write failing tests**

```js
import assert from 'node:assert/strict';
import test from 'node:test';
import { failedMetricFields, successfulMetricFields } from './monitor-daily-fields.mjs';

const ids = { viral10k: '10', viral30k: '30', viral100k: '100' };

test('successfulMetricFields writes only the three current metrics', () => {
  assert.deepEqual(successfulMetricFields(ids, { viral10kCount: 2, viral30kCount: 1, viral100kCount: 0 }), { 10: 2, 30: 1, 100: 0 });
});

test('failedMetricFields clears only the three current metrics', () => {
  assert.deepEqual(failedMetricFields(ids), { 10: null, 30: null, 100: null });
});
```

- [ ] **Step 2: Run red test**

Run: `node --test scripts/monitor-daily-fields.test.mjs`

Expected: fail because the module does not exist.

- [ ] **Step 3: Add the two pure functions**

```js
export function successfulMetricFields(ids, metrics) {
  return { [ids.viral10k]: metrics.viral10kCount, [ids.viral30k]: metrics.viral30kCount, [ids.viral100k]: metrics.viral100kCount };
}

export function failedMetricFields(ids) {
  return { [ids.viral10k]: null, [ids.viral30k]: null, [ids.viral100k]: null };
}
```

- [ ] **Step 4: Run green test and commit**

Run: `node --test scripts/monitor-daily-fields.test.mjs`

Expected: 2 passing tests.

### Task 2: Rebuild the queue with exactly four mapped fields

**Files:**
- Modify: `scripts/monitor-clip-queue.mjs`
- Modify: `scripts/monitor-clip-queue.test.mjs`

- [ ] **Step 1: Write failing tests**

```js
const ids = { account: 'account', nickname: 'nickname', profileUrl: 'profile', needsEditing: 'editing', priority: 'priority', viral10k: '10', viral30k: '30', viral100k: '100' };
const records = [
  { values: { account: 'alpha', nickname: 'Alpha', profile: 'https://tiktok.com/@alpha', editing: '是', priority: '10k，三级优先', 10: 1, 30: 0, 100: 0 } },
  { values: { account: 'beta', nickname: 'Beta', profile: 'https://tiktok.com/@beta', editing: '否', priority: '', 10: 0, 30: 0, 100: 0 } },
];
assert.deepEqual(clipQueueRecordsFromSource(records, ids), [{ accountId: 'alpha', nickname: 'Alpha', profileUrl: 'https://tiktok.com/@alpha', priority: '10k，三级优先' }]);
```

- [ ] **Step 2: Run red tests**

Run: `node --test scripts/monitor-clip-queue.test.mjs`

Expected: old code fails because it requires date/status and omits nickname.

- [ ] **Step 3: Implement minimal mapping**

Use source fields `原博主id（自填）`, `昵称（自填）`, `主页链接（自填）`, `今日是否剪辑`, `剪辑优先级`; remove date/status filtering and avatar handling. Rebuild target records using `原博主id`, `昵称`, `主页链接`, and `剪辑优先级` only.

- [ ] **Step 4: Run green tests and commit**

Run: `node --test scripts/monitor-clip-queue.test.mjs`

Expected: all queue tests pass.

### Task 3: Shrink the daily runner to the new schema

**Files:**
- Modify: `scripts/run-daily-profile-monitor.mjs`
- Modify: `scripts/check-monitor-env.mjs`

- [ ] **Step 1: Replace old required fields**

```js
const ids = {
  seq: fieldId(byName, '序号', true),
  account: fieldId(byName, '原博主id（自填）', true),
  nickname: fieldId(byName, '昵称（自填）', true),
  profileUrl: fieldId(byName, '主页链接（自填）', true),
  viral10k: fieldId(byName, '24h内10k爆款数', true),
  viral30k: fieldId(byName, '24h内30k爆款数', true),
  viral100k: fieldId(byName, '24h内100k爆款数', true),
  needsEditing: fieldId(byName, '今日是否剪辑', true),
  priority: fieldId(byName, '剪辑优先级', true),
};
```

- [ ] **Step 2: Replace runner writes**

```js
const selectedRecords = records.filter((record) => normalizeAccountId(record.values[ids.account]));
const fields = successfulMetricFields(ids, metrics);
await updateRecord(config, record.recordId, fields);
// In the record-level catch block:
await updateRecord(config, record.recordId, failedMetricFields(ids));
```

Keep profile JSON logs and the single in-memory retry for video-load failures before rebuilding the queue. Do not import or call duplicate deletion, metadata refresh, status writes, date writes, or avatar upload.

- [ ] **Step 3: Run full local tests**

Run: `node --test scripts/*.test.mjs`

Expected: all tests pass with no failures.

- [ ] **Step 4: Commit**

Run: `git add scripts && git commit -m "feat: simplify daily monitor writes"`

### Task 4: Verify the real 06:00 path and publish

**Files:**
- Verify: `scripts/check-monitor-env.mjs`
- Verify: Windows task `TikTok 原博主表每日早间刷新`

- [ ] **Step 1: Run the read-only environment check**

Run: `node scripts/check-monitor-env.mjs --config config/monitor.config.json`

Expected: `ok: true` and no missing source or target fields.

- [ ] **Step 2: Inspect the scheduled task action**

Run: `Get-ScheduledTask -TaskName 'TikTok 原博主表每日早间刷新' | Get-ScheduledTaskInfo`

Expected: next run at 06:00 and the task is ready.

- [ ] **Step 3: Push verified commits**

Run: `git push origin main`

Expected: remote `main` contains the design and implementation commits.
