# Visible Feishu Status Option Labels Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` and `test-driven-development` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace four Feishu select fields' short values with the thirteen approved condition-bearing labels while preserving every business rule and all existing record selections.

**Architecture:** Add one small ESM module containing the canonical labels and legacy-to-current normalization. Production code reads both legacy and current labels but writes only current labels; Feishu options are renamed in place during a no-run migration window and verified against full before/after record snapshots.

**Tech Stack:** Node.js ESM, `node:test`, Hermes Profile/Skill Markdown, lark-cli read APIs, Feishu Base web UI, Playwright browser control.

**Safety:** Preserve all pre-existing uncommitted work. Do not run `pnpm run monitor`, `pnpm run review`, or any TikHub request. Do not modify `01-岗位卡.md`, `02-工作流卡片.md`, `03-流程图.md`, `.skills_prompt_snapshot.json`, `package.json`, or environment files. Because several target files already contain user changes, do not create Git commits that could absorb unrelated work.

---

### Task 1: Baseline and rollback evidence

**Files:**
- Verify: `scripts/*.test.mjs`
- Snapshot: `tmp/status-label-migration/`

- [ ] Record `git status --short` and task-file SHA-256 values without staging anything.
- [ ] Run `node --test scripts/*.test.mjs`; require zero failures before editing.
- [ ] Confirm `tmp/monitor-runs/active.lock` does not exist. If it exists, stop and inspect the owning run instead of deleting the lock.
- [ ] Copy the current `04-Profile.md`, runtime `SOUL.md`, project Skill, and runtime Skill into `tmp/status-label-migration/file-backups/`; record hashes. These are rollback copies, not new source files.

### Task 2: Canonical labels and legacy compatibility

**Files:**
- Create: `scripts/monitor-option-labels.mjs`
- Create: `scripts/monitor-option-labels.test.mjs`

- [ ] Write a failing test that asserts all thirteen canonical values and maps every old value to its corresponding new value; also cover a one-element array, empty value, current value, and unknown value.
- [ ] Run `node --test scripts/monitor-option-labels.test.mjs`; expect failure because the module does not exist.
- [ ] Implement only these constants and the normalization function:

```js
export const MONITORING_STATUS_LABELS = Object.freeze({
  active: '监控中（正常执行）',
  paused: '暂停监控（人工/重复账号）',
  correction: '待修正（资料错误）',
  costProtection: '成本保护暂停（达到成本上限）',
});
export const RUN_STATUS_LABELS = Object.freeze({
  success: '成功（写回已验证）',
  retry: '待重试（抓取/写回失败）',
  writeFailure: '写入失败（当前未使用）',
});
export const MONITORING_ADVICE_LABELS = Object.freeze({
  continue: '持续监控（其余/数据不足）',
  pause: '暂不监控（7个监控日无10万+）',
  delete: '建议删除（15个自然日未发视频）',
});
export const CANDIDATE_STATUS_LABELS = Object.freeze({
  confirm: '建议确认剪辑（案件/热点20万+；其他30万+）',
  pending: '待定（10万+未达确认线）',
  expired: '已过期（发现超24小时）',
});
```

- [ ] Build one `Map` from the thirteen old values to the constants. `canonicalSelectLabel(value)` must trim strings or the first array item, return the mapped current value, leave current/unknown values unchanged, and return an empty string for empty input.
- [ ] Rerun the focused test; require all cases to pass.

### Task 3: Selection, writes, candidates, summaries, and rollback

**Files:**
- Modify: `scripts/monitor-selection.mjs`
- Modify: `scripts/monitor-candidates.mjs`
- Modify: `scripts/monitor-daily-fields.mjs`
- Modify: `scripts/monitor-dedup.mjs`
- Modify: `scripts/monitor-summary.mjs`
- Modify: `scripts/monitor-write-verification.mjs`
- Modify: `scripts/run-daily-profile-monitor.mjs`
- Modify corresponding `*.test.mjs` files

- [ ] First update focused tests so normal fixtures expect new labels while dedicated compatibility cases retain old labels.
- [ ] Require old and new values to select the same daily/review records; new writes must contain only current labels.
- [ ] Require an old candidate status to normalize before downgrade prevention, notification comparison, reminder validation, and expiry checks so migration does not create duplicate notices.
- [ ] Require `previousMetricAndDateUpdates` to normalize old status/advice before constructing rollback writes, while `assertPersistedTrackingFields` remains strict about the exact new value.
- [ ] Run the focused tests and verify they fail on old production literals:

```powershell
node --test scripts/monitor-selection.test.mjs scripts/monitor-candidates.test.mjs scripts/monitor-daily-fields.test.mjs scripts/monitor-cost-protection.test.mjs scripts/monitor-dedup.test.mjs scripts/monitor-summary.test.mjs scripts/monitor-write-verification.test.mjs
```

- [ ] Import the constants/normalizer and make surgical replacements in the named functions. `successfulMetricFields` writes `成功（写回已验证）`; `failedRecordFields` writes or normalizes to `待重试（抓取/写回失败）`/`写入失败（当前未使用）`. Keep internal runner states as short control values. Do not alter numeric thresholds, retry rules, cost logic, dates, or reason text such as `成本保护暂停：实际成本...`.
- [ ] Update `run-daily-profile-monitor.mjs` so legacy candidate reads and cost-protection reads normalize, while resumed monitoring and expiry writes use current labels.
- [ ] Rerun the focused tests; require zero failures.

### Task 4: Schema and entry-point integration tests

**Files:**
- Modify: `scripts/profile-schema.mjs`
- Modify: `scripts/profile-schema.test.mjs`
- Modify: `scripts/monitor-schema-validation.test.mjs`
- Modify: `scripts/monitor-review-preflight.test.mjs`
- Modify: `scripts/monitor-review-preflight-read.test.mjs`
- Modify: `scripts/run-review-preflight.test.mjs`
- Modify: `scripts/run-daily-profile-monitor.review-latest-video.test.mjs`
- Modify: `scripts/run-daily-profile-monitor.cache-failure.test.mjs`

- [ ] Change the schema tests first to require the exact approved option order.
- [ ] Generate schema options from `Object.values()` of the four ordered constants, including the existing main-table `运行状态`; do not change field names, types, styles, or `multiple`.
- [ ] Update normal entry-point fixtures and expected summaries to current labels; retain explicit legacy-only cases in the lower-level tests from Task 3.
- [ ] Run:

```powershell
node --test scripts/profile-schema.test.mjs scripts/monitor-schema-validation.test.mjs scripts/monitor-review-preflight.test.mjs scripts/monitor-review-preflight-read.test.mjs scripts/run-review-preflight.test.mjs scripts/run-daily-profile-monitor.review-latest-video.test.mjs scripts/run-daily-profile-monitor.cache-failure.test.mjs
```

- [ ] Run `node --test scripts/*.test.mjs`; require zero failures and confirm no real TikHub request occurred.

### Task 5: Profile and Skill wording

**Files:**
- Modify: `04-Profile.md`
- Modify: `C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor\SOUL.md`
- Modify: `skills/tiktok-feishu-monitor/SKILL.md`
- Modify: `C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor\skills\tiktok-feishu-monitor\SKILL.md`
- Modify: `C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor\skills\tiktok-feishu-monitor\references\table-write-model.md`

- [ ] Apply identical contextual patches to the two Profile files. Replace only literal field-option references; leave natural-language phrases such as “不自动暂停监控” and summary nouns such as “待修正数” unchanged.
- [ ] Apply separate contextual patches to both Skill files; never copy one whole Skill over the other. Update the runtime Skill's candidate readback example from `待定` to `待定（10万+未达确认线）`.
- [ ] Document the `运行状态` write contract in both Profiles, both Skills, and the runtime table-write reference: verified success writes `成功（写回已验证）`; fetch or write/readback failure writes `待重试（抓取/写回失败）`; `写入失败（当前未使用）` remains compatibility-only and current code does not actively write it.
- [ ] Confirm the two Profile hashes remain identical. For each Skill, compare against its own backup and require every changed line to be a label-related replacement.
- [ ] Use a negative-pattern scan to reject any unannotated old option literal outside the compatibility map/tests; exclude `03-流程图.md`, backup files, generated output, and natural-language phrases.

### Task 6: Resolve the live Base and make full snapshots

**Files:**
- Create generated snapshots under: `tmp/status-label-migration/base-before/`

- [ ] Run `lark-cli auth status --json --verify`. If user auth is expired, start a fresh split-flow login with scopes `base:block:read base:field:read base:record:read wiki:node:retrieve`, generate the required QR code, and wait for the user to authorize before polling the returned device code.
- [ ] Resolve the exact user URL with `lark-cli base +url-resolve --as user`; require its Base identity, `table=tblmqoexixijbv1L`, and `view=vewCMb6ss7` to agree with the active `baseToken`, `tableId`, and `viewId` in `config/tikhub-monitor.config.json`. Never print the Base token.
- [ ] Read the live table list and field lists. Confirm main table `监控建议`/`监控状态`/`运行状态` and candidate table `建议状态` are single-select fields with the old option sets.
- [ ] Export all main-table record IDs plus `监控建议`, `监控状态`, and `运行状态`, and all candidate-table record IDs plus `建议状态`, as NDJSON with `--limit 2000`. Verify the manifests report complete reads with no remaining page.
- [ ] Save field definitions, option colors, table record totals, and per-option counts. Reject migration if any live option already differs unexpectedly.

### Task 7: Rename four fields in place and verify every record

**Files:**
- Create generated readbacks under: `tmp/status-label-migration/base-after/`

- [ ] Confirm again that no monitor run lock exists and announce the no-run migration window.
- [ ] Use the authenticated Feishu Base web UI through Playwright. Open each existing field's option editor and rename its options one at a time; do not add/delete options, change colors/types, or touch other fields.
- [ ] After each field, read its definition and all record values through lark-cli. Normalize before/after values to semantic keys and compare by record ID; require no missing/extra record, no blank introduced value, unchanged option counts, and unchanged colors.
- [ ] If any comparison fails, stop immediately and restore that field and its record values from the before snapshot before touching the next field.
- [ ] After all four fields, run `pnpm run check` and `pnpm run check:review`; both are read-only environment checks and must report ready without invoking TikHub.

### Task 8: Final runtime verification

**Files:**
- Verify only

- [ ] Run `hermes profile show tiktok-blogger-monitor` and require the reported path to be `C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor` with `SOUL.md: exists`.
- [ ] Start a fresh Hermes profile session or restart its configured gateway only after all file/Base checks pass; do not send a monitoring instruction.
- [ ] Verify the fresh runtime reads the annotated labels from `SOUL.md` and that the Feishu bot can answer a harmless role/status question. Do not run monitoring or spend TikHub balance.
- [ ] Run `node --test scripts/*.test.mjs`, `git diff --check`, task-specific diff inspection, Profile hash comparison, Skill patch inspection, and a final full Base readback.
- [ ] Report exact changed files, three live fields, before/after record counts, test totals, Hermes recognition/read status, gateway status, and explicit confirmation of zero TikHub calls.
