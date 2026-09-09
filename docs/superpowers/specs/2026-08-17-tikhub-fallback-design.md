# TikHub Fallback Design

## Goal

Recover valid accounts when the primary TikHub resolver or video-list endpoint returns an incomplete success response, without writing unverified zero values.

## Decisions

- Extract the visible username from Feishu Markdown links such as `[the.legal.np](http://the.legal.np)`.
- Keep the existing V1 endpoint as the fast path.
- Use V3 only after the fast path cannot resolve `sec_user_id` or does not provide a video array.
- Write zero counts only when V3 returns `status_code: 0` and no public video list. Any non-zero status remains `待重试`.
- Re-run only the twelve rows from the 2026-08-17 failure list after verification.

## Evidence

- The cleaned username `the.legal.np` returned 22 videos from V3.
- Rows 83, 122, and 231 returned V1 and V3 success responses with no public videos.
- Rows with V3 `status_code: 5` or HTTP 400 remain unresolved and must not be converted to zero.
