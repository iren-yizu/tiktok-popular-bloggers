# TikHub Cache-Aware Cost Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `test-driven-development` while executing each task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make review preflight cost estimates cache-aware and persist newly resolved TikHub account IDs before later work can fail.

**Architecture:** Extract the existing JSON cache reads and writes into one small filesystem module shared by both entry points. Pass the cache into the pure preflight calculation, but retain the existing conservative runtime cost ceiling. Add an optional reader callback that the daily runner uses to atomically persist only newly resolved IDs.

**Exception handling:** Cache values must be non-empty strings, cache-write failures stop the run, and all errors redact `sec_user_id` values before reporting.

**Tech Stack:** Node.js ESM, `node:test`, built-in `fs/promises`; no new dependency.

**Workspace note:** Preserve all pre-existing uncommitted files and edits. Do not run live monitoring, access TikHub, or write Base records during verification.

---

### Task 1: Cache-aware preflight estimate

**Files:**
- Modify: `scripts/monitor-cost-protection.mjs`
- Modify: `scripts/monitor-cost-protection.test.mjs`
- Modify: `scripts/monitor-review-preflight.mjs`
- Modify: `scripts/monitor-review-preflight.test.mjs`

- [ ] Add a failing cost test where three accounts include two cache hits. Require four baseline calls, `$0.04` estimated cost, and the unchanged `$0.18` protection ceiling.
- [ ] Add a failing preflight test that supplies a cache Map and requires `cachedUniqueAccounts`, `uncachedUniqueAccounts`, cache-aware calls, and cache-aware cost.
- [ ] Run the two focused test files and verify the failures are caused by missing cache-aware behavior.
- [ ] Add optional `cachedAccountCount` to `estimateTikHubCost`. Calculate baseline calls as `accountCount * 2 - cachedAccountCount`; calculate the ceiling from the unchanged two-call conservative estimate.
- [ ] Count cache hits only after selection, validation, full-table duplicate blocking, and unique grouping.
- [ ] Run both focused test files and verify they pass.

### Task 2: Shared atomic cache and entry-point wiring

**Files:**
- Create: `scripts/tikhub-sec-user-id-cache.mjs`
- Create: `scripts/tikhub-sec-user-id-cache.test.mjs`
- Create: `scripts/run-review-preflight.test.mjs`
- Modify: `scripts/run-review-preflight.mjs`
- Modify: `scripts/run-daily-profile-monitor.mjs`

- [ ] Add failing tests that require a missing cache file to return an empty Map and a write/read round trip to preserve mappings.
- [ ] Add a failing subprocess test proving `run-review-preflight.mjs` reads the cache under its working directory.
- [ ] Implement `readSecUserIds(cachePath)` and `writeSecUserIds(cachePath, secUserIds)`. Write JSON to a same-directory temporary path, then rename it onto the target.
- [ ] Replace the runner-local cache functions with imports from the shared module.
- [ ] Make the preflight entry point read the shared cache path and pass the Map into `readReviewPreflight`.
- [ ] Run the three focused test files and verify they pass.

### Task 3: Persist each newly resolved mapping immediately

**Files:**
- Modify: `scripts/tikhub-profile-reader.mjs`
- Create: `scripts/tikhub-profile-reader-cache.test.mjs`
- Modify: `scripts/run-daily-profile-monitor.mjs`

- [ ] Add failing tests in `tikhub-profile-reader-cache.test.mjs` where account resolution succeeds and the following video request fails, and where an existing cache hit does not call `onSecUserIdResolved`.
- [ ] Await the optional callback immediately after inserting a newly resolved mapping into the Map.
- [ ] Pass a callback from the daily runner that writes the complete current Map through the shared atomic cache writer.
- [ ] Run the focused reader and cache tests and verify they pass.

### Task 4: Full local verification

**Files:**
- Verify only

- [ ] Run `node --test scripts/*.test.mjs` and require zero failures.
- [ ] Run `git diff --check` and inspect the task-specific diff.
- [ ] Confirm no test made a real TikHub request and no monitoring command was run.
