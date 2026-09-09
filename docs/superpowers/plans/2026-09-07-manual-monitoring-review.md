# Manual Monitoring Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended) or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add user-triggered daily monitoring and ten-day review classification without any scheduled TikTok run.

**Architecture:** Keep “监控状态” as an operational field and add a separate `监控建议` select field. The existing runner gains a `--review` mode so daily monitoring and review share the same TikHub, Base write, locking and cost-protection paths. Pure selection, counter and classification rules remain unit-testable modules.

**Tech Stack:** Node.js ESM, `node:test`, pnpm scripts, TikHub App V3 API, lark-cli Base, Hermes Profile.

**Workspace note:** The existing checkout is dirty and the user explicitly asked not to handle prior uncommitted changes. Do not stage, commit, reset, clean, or modify unrelated files.

---

### Task 1: Define the new field and review rules with failing tests

**Files:**
- Modify: `scripts/profile-schema.mjs`
- Modify: `scripts/profile-schema.test.mjs`
- Modify: `scripts/monitor-selection.mjs`
- Modify: `scripts/monitor-selection.test.mjs`
- Modify: `scripts/monitor-candidates.mjs`
- Modify: `scripts/monitor-candidates.test.mjs`

- [ ] **Step 1: Add failing schema assertions for `监控建议`.**

Require a single-select field with these options in this exact order: `持续监控`、`暂不监控`、`建议删除`. Add the field to `monitorTableRequiredFieldNames` and `monitorTableMissingFields`.

- [ ] **Step 2: Run the schema test and observe the missing-field assertion fail.**

Run: `node --test scripts/profile-schema.test.mjs`

Expected: FAIL because the schema does not yet define `监控建议`.

- [ ] **Step 3: Add failing rule tests.**

Test these pure behaviors:

```js
assert.equal(canDailyMonitor('监控中', ''), true);
assert.equal(canDailyMonitor('监控中', '持续监控'), true);
assert.equal(canDailyMonitor('监控中', '暂不监控'), false);
assert.equal(canReviewMonitor('暂停监控', '暂不监控'), true);
assert.equal(nextConsecutiveNo100k({ previous: 3, has100kVideo: false, previousUpdatedAt: today, nowMs }), 3);
assert.equal(nextConsecutiveNo100k({ previous: 3, has100kVideo: false, previousUpdatedAt: yesterday, nowMs }), 4);
assert.equal(monitoringAdvice({ latestVideoCreateTime: fifteenDaysAgo, consecutiveNo100k: 0, nowMs }), '建议删除');
assert.equal(monitoringAdvice({ latestVideoCreateTime: recent, consecutiveNo100k: 7, nowMs }), '暂不监控');
assert.equal(monitoringAdvice({ latestVideoCreateTime: null, consecutiveNo100k: 99, nowMs }), '持续监控');
```

- [ ] **Step 4: Run the rule tests and observe failure caused by missing functions or old auto-pause behavior.**

Run: `node --test scripts/monitor-selection.test.mjs scripts/monitor-candidates.test.mjs`

Expected: FAIL because daily selection ignores `监控建议` and the old `monitoringPauseState` still returns `暂停监控`.

- [ ] **Step 5: Implement the minimum pure behavior.**

Add `canDailyMonitor` and `canReviewMonitor` to `scripts/monitor-selection.mjs`. Replace the old performance-driven pause helper with:

```js
nextConsecutiveNo100k({ previous, has100kVideo, previousUpdatedAt, nowMs })
monitoringAdvice({ latestVideoCreateTime, consecutiveNo100k, nowMs })
```

The counter resets on any qualifying video, otherwise advances only when the previous success date is not the current Asia/Shanghai calendar date. `monitoringAdvice` applies the 15-day stale-video rule first, then seven successful no-100K days, then continuous monitoring; missing latest-video time always returns `持续监控`.

- [ ] **Step 6: Run the focused tests and confirm they pass.**

Run: `node --test scripts/profile-schema.test.mjs scripts/monitor-selection.test.mjs scripts/monitor-candidates.test.mjs`

Expected: PASS with no test failures.

### Task 2: Add explicit review mode to the runner

**Files:**
- Modify: `scripts/monitor-run-arguments.mjs`
- Modify: `scripts/monitor-run-arguments.test.mjs`
- Modify: `scripts/run-daily-profile-monitor.mjs`
- Modify: `scripts/monitor-write-verification.mjs`
- Modify: `scripts/monitor-write-verification.test.mjs`
- Modify: `scripts/monitor-daily-fields.mjs`
- Modify: `scripts/monitor-daily-fields.test.mjs`
- Modify: `package.json`

- [ ] **Step 1: Add failing argument tests for `--review`.**

`--review` must parse to `{ seqs: [], review: true }` and must reject combination with `--mark-notified` or any sequence filter.

- [ ] **Step 2: Run the parser test and observe the unknown-argument failure.**

Run: `node --test scripts/monitor-run-arguments.test.mjs`

Expected: FAIL because `--review` is not recognized.

- [ ] **Step 3: Implement only the `--review` argument contract and add `pnpm run review`.**

Add `"review": "node scripts/run-daily-profile-monitor.mjs --config config/tikhub-monitor.config.json --review"` without adding dependencies.

- [ ] **Step 4: Add failing runner-adjacent tests.**

Cover that a successful metric write no longer contains an automatic `暂停监控` change or forced zero metrics, and that a failed write rollback restores the old `连续无100k+次数` and `最新视频发布时间` values in addition to existing tiers and update date.

- [ ] **Step 5: Run the focused tests and observe failure against the old behavior.**

Run: `node --test scripts/monitor-daily-fields.test.mjs scripts/monitor-write-verification.test.mjs`

Expected: FAIL because the old helper clears metrics for paused records and rollback omits the two tracking fields.

- [ ] **Step 6: Update runner integration minimally.**

Map the `监控建议` field ID. For normal mode, select only `监控中` rows whose advice is blank or `持续监控`; for review mode, select records with advice blank, `持续监控` or `暂不监控`, regardless of their operational monitoring status. Retain optional sequence filters only in normal mode.

On successful fetch, calculate the daily-safe counter and write metrics, latest video time and date. Do not change `监控状态` because of performance, do not clear metric fields for paused records, and preserve explicit cost-protection recovery behavior. In review mode only, also write the calculated `监控建议`.

Expand rollback values to include the counter, latest-video time and any operational status value that this run changes. Keep the existing readback verification for tier counts.

- [ ] **Step 7: Run focused tests and confirm they pass.**

Run: `node --test scripts/monitor-run-arguments.test.mjs scripts/monitor-daily-fields.test.mjs scripts/monitor-write-verification.test.mjs`

Expected: PASS with no test failures.

### Task 3: Update the Agent instructions and course backup

**Files:**
- Modify: `04-Profile.md`
- Modify: `skills/tiktok-feishu-monitor/SKILL.md`
- Modify: `C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor\SOUL.md`
- Modify: `C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor\skills\tiktok-feishu-monitor\SKILL.md`

- [ ] **Step 1: Replace the old automatic seven-day pause policy in both Profile copies.**

Document the two exact user commands: `开始监控` and `复盘博主`. State that no schedule may call either. Explain the separate `监控建议` values and the 15-day / seven-successful-day / data-insufficient priority.

- [ ] **Step 2: Update both Skill copies.**

For “开始监控”: run `pnpm run check`, then `pnpm run monitor` only after a successful check. For “复盘博主”: run `pnpm run check`, state the estimated cost, then run `pnpm run review` only after the user explicitly confirms the review command. Do not run an extra daily monitor on a review day.

- [ ] **Step 3: Verify Profile backup equivalence.**

Run: `Compare-Object (Get-Content -Raw 04-Profile.md) (Get-Content -Raw C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor\SOUL.md)`

Expected: no output.

### Task 4: Create and verify the one Base field

**Files:**
- Modify: remote Base table `tblmqoexixijbv1L` only

- [ ] **Step 1: Resolve the user’s Base URL and list the target table fields as the user identity.**

Run `lark-cli base +url-resolve` followed by `lark-cli base +field-list` and confirm that `监控建议` is absent before creating anything.

- [ ] **Step 2: Create exactly one field.**

Use `lark-cli base +field-create` with a single-select JSON definition for `监控建议` and only these three existing option names: `持续监控`、`暂不监控`、`建议删除`. Do not alter existing fields, views, records, or candidate tables.

- [ ] **Step 3: Read back the created field.**

Confirm the name, `select` type, single-select setting, and option order. Report the field ID internally only; never expose tokens or credentials.

### Task 5: Full verification without running TikTok monitoring

**Files:**
- Verify only

- [ ] **Step 1: Run all unit tests.**

Run: `node --test scripts/*.test.mjs`

Expected: all tests pass.

- [ ] **Step 2: Run the read-only environment check.**

Run: `pnpm run check`

Expected: exit code 0; it confirms the new Base field and existing configuration without calling TikHub or writing monitoring records.

- [ ] **Step 3: Verify the changed-file scope.**

Run: `git diff --check` and `git status --short`.

Expected: no whitespace errors; report only this task’s changed files separately from prior dirty files. Do not stage or commit anything.

- [ ] **Step 4: Verify Profile runtime visibility.**

Use Hermes profile inspection/status only if it is read-only, then confirm that the runtime file exists and matches `04-Profile.md`. Do not send a test monitoring command.
