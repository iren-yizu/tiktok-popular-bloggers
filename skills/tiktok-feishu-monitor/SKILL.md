---
name: tiktok-feishu-monitor
version: 1.0.0
description: Refresh TikTok 24-hour viral-video counts in the configured Feishu Base through TikHub.
---

# TikTok 热门博主监控

运行前先执行 `pnpm run check`；确认后执行 `pnpm run monitor`。

流程读取 `原博主id（自填）`，使用 TikHub 的内部视频 JSON 统计非置顶视频在 24 小时内达到 50k、100k、300k、1M 的数量，并写入这四个数值和 `更新日期`。

不修改用户自填字段。读取失败时保留原值，自动重试一次；仍失败则在运行日志中报告，绝不写 0 伪造结果。
