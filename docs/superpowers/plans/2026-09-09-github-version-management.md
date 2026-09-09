# GitHub Version Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Safely commit the complete TikTok monitoring project and push it to the existing public GitHub repository.

**Architecture:** Keep the existing `main` history and add one fast-forward commit. Publish source, tests, templates, and documentation while excluding secrets and machine-generated state through `.gitignore` and staged-content verification.

**Tech Stack:** Git, GitHub, Node.js test runner, Python unittest, Markdown

---

### Task 1: Define the public repository boundary

**Files:**
- Modify: `.gitignore`
- Create: `docs/superpowers/specs/2026-09-09-github-version-management-design.md`

- [ ] Add explicit ignore rules for secrets, real configuration, dependencies, caches, browser state, logs, outputs, and temporary media.
- [ ] Run `git status --short --ignored` and confirm local-only files are ignored.
- [ ] Scan publishable files for credential-shaped values without printing secret contents.

### Task 2: Replace the outdated README

**Files:**
- Modify: `README.md`

- [ ] Document only workflows and thresholds confirmed by current code, Skill, and Profile.
- [ ] Include prerequisites, setup, commands, tests, cost behavior, security limits, project structure, and Profile/runtime distinctions.
- [ ] Verify every referenced local path and command exists.

### Task 3: Verify the project

**Files:**
- Test: `scripts/*.test.mjs`
- Test: `tests/test_*.py`

- [ ] Run `node --test scripts/*.test.mjs` and require zero failures.
- [ ] Run `python -m unittest discover -s tests -p "test_*.py"` and require zero failures, allowing documented skips.
- [ ] Run `git diff --check` and inspect the exact staged file list.

### Task 4: Commit and push

**Files:**
- Stage: all non-ignored project files

- [ ] Confirm `origin` is `https://github.com/iren-yizu/tiktok-popular-bloggers.git` and `origin/main` is an ancestor of `HEAD`.
- [ ] Create one semantic commit: `feat: complete TikTok monitoring workflow`.
- [ ] Push with ordinary `git push origin main`; never force push.
- [ ] Fetch the remote, compare commit IDs, and use the GitHub plugin to verify the published README.
