# TikHub Fallback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Recover valid TikHub monitor rows while preserving the no-fake-zero data rule.

**Architecture:** The existing V1 API remains the normal path. The reader cleans Feishu Markdown account text and calls V3 only when V1 cannot resolve an account or cannot return a video array. V3 status zero with no list is an explicit empty-public-video result; all other responses remain errors.

**Tech Stack:** Node.js ESM, node:test, TikHub App V3 API, Feishu Base CLI.

---

### Task 1: Lock expected fallback behavior with tests

**Files:**
- Modify: `scripts/monitor-metrics.test.mjs`
- Create: `scripts/tikhub-profile-reader-fallback.test.mjs`

- [ ] **Step 1: Write failing tests**
  - A Markdown profile label normalizes to its visible username.
  - Empty resolver output falls back to V3 with `unique_id`.
  - An empty V1 response writes zero only after V3 returns `status_code: 0` with no list.
  - A non-zero V3 status rejects instead of returning zero.

- [ ] **Step 2: Run tests to verify failure**

  Run: `node --test scripts/monitor-metrics.test.mjs scripts/tikhub-profile-reader-fallback.test.mjs`

  Expected: failure because the current reader has no V3 fallback and Markdown labels are not normalized.

### Task 2: Add the smallest fallback implementation

**Files:**
- Modify: `scripts/monitor-metrics.mjs`
- Modify: `scripts/tikhub-profile-reader.mjs`

- [ ] **Step 1: Extract Markdown labels before normal account normalization.**
- [ ] **Step 2: Add V3 pagination and call it only after the V1 path is incomplete.**
- [ ] **Step 3: Treat only V3 `status_code: 0` with no list as an empty public-video list.**
- [ ] **Step 4: Run the two targeted test files and then all script tests.**

### Task 3: Repair only the failed Feishu rows

**Files:**
- Runtime: `scripts/run-daily-profile-monitor.mjs`

- [ ] **Step 1: Run the 12 failed sequence numbers.**
- [ ] **Step 2: Read back rows 83, 122, 219, and 231 from Feishu.**
- [ ] **Step 3: Report successes and remaining pending rows with reasons.**
