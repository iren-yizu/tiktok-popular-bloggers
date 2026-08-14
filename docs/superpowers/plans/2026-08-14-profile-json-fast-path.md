# Profile JSON Fast Path Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Read reliable TikTok profile-page video statistics before falling back to individual video detail pages.

**Architecture:** `tiktok-video-detail.mjs` gains one pure parser for requested video IDs. `tiktok-profile-reader.mjs` reads the React `__reactProps` internal values nearest to each video link, then falls back to the profile hydration JSON and finally a video detail page only when a valid play count is absent.

**Tech Stack:** Node.js ESM, Node test runner, Chrome DevTools Protocol.

---

### Task 1: Parse profile internal video statistics

**Files:**
- Modify: `scripts/tiktok-video-detail.mjs`
- Test: `scripts/tiktok-profile-reader.test.mjs`

- [ ] **Step 1: Write the failing test**

```js
assert.deepEqual(profileReader.profileVideoDetailsFromUniversalDataText(raw, ['7001']), {
  '7001': { createTime: 1785000000, stats: { playCount: 52000 } },
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts/tiktok-profile-reader.test.mjs`

Expected: FAIL because `profileVideoDetailsFromUniversalDataText` is not exported yet.

- [ ] **Step 3: Write minimal implementation**

Add `profileVideoDetailsFromObjects(values, videoIds)`. Walk the supplied internal objects once, collect only matching IDs whose `stats.playCount` is a finite non-negative number, and return `{ [videoId]: { createTime, stats } }`. Keep the hydration JSON parser as a wrapper around the same pure function.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test scripts/tiktok-profile-reader.test.mjs`

Expected: PASS.

### Task 2: Avoid needless detail-page navigation

**Files:**
- Modify: `scripts/tiktok-profile-reader.mjs`
- Test: `scripts/tiktok-profile-reader.test.mjs`

- [ ] **Step 1: Write the failing test**

```js
assert.deepEqual(profileReader.videoIdsMissingInternalPlayCount([
  { videoId: '7001', stats: { playCount: 52000 } },
  { videoId: '7002' },
]), ['7002']);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts/tiktok-profile-reader.test.mjs`

Expected: FAIL because the helper is not exported yet.

- [ ] **Step 3: Write minimal implementation**

Attach matching React props data to the homepage video list, use hydration JSON only for IDs React did not expose, and have `addRecentVideoStats` call `readVideoDetail` only for recent entries missing a valid internal play count.

- [ ] **Step 4: Run tests to verify it passes**

Run: `node --test scripts/*.test.mjs`

Expected: PASS with no failures.

### Task 3: Verify a real profile without writing Feishu

**Files:**
- No production file changes.

- [ ] **Step 1: Run a one-account read-only diagnostic**

Run `readTikTokProfile` with the existing Chrome profile and a temporary run directory.

- [ ] **Step 2: Check results**

Confirm that every counted video has `playCountSource` equal to `profile-react-json`, `profile-json`, or `detail-json`; compare one React result to video-detail JSON, record elapsed time and fallback count. Do not write any Feishu record during this check.

- [ ] **Step 3: Commit and push**

Run the full test suite, inspect `git diff`, commit only the parser, reader, tests and documents, then push the verified commit.
