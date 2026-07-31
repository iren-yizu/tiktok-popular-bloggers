---
name: tiktok-feishu-monitor
version: 0.1.0
description: Run the TikTok creator monitoring workflow and write profile metrics back to a Feishu Base.
---

# TikTok Feishu Monitor

Use this skill when the user asks to run the TikTok creator monitoring workflow for the Feishu Base in this project.

## What The Workflow Does

1. Read rows from the configured Feishu Base view.
2. Use `原博主id` as the TikTok account id.
3. Open the TikTok profile through Chrome CDP.
4. Capture the profile avatar if the Feishu avatar cell is empty.
5. Write daily profile data back to Feishu:
   - 日期
   - 原博主主页链接
   - 原博主粉丝数
   - 点赞量
   - 原博主更新频率
   - 内容类型
   - 原博主昵称
   - 当日发视频数
   - 24h内20k爆款数
   - 24h内100k爆款数
   - 最近视频发布时间
   - 连续无爆款天数
   - 运行状态
   - 监控状态
   - 失败原因

## Commands

Check the environment:

```powershell
pnpm run check
```

Run selected rows:

```powershell
node scripts/run-daily-profile-monitor.mjs --config config/monitor.config.json --seq 55 --seq 56 --force
```

Run unfinished rows in a range:

```powershell
node scripts/run-daily-profile-monitor.mjs --config config/monitor.config.json --seq-start 1 --seq-end 54 --only-needs-run
```

## Rules

- `24h` means the current run time minus 24 hours.
- Count 24h viral videos from TikTok internal `stats.playCount`, not profile-card text.
- Count `10K` as meeting the 10k threshold. The Feishu field may still be named like 20k for compatibility.
- If videos or real play counts fail to load, write an error status instead of writing fake zero metrics.
- Skip rows whose `监控状态` is `暂停监控`, `重复`, or `淘汰候选`.
- Do not overwrite an existing avatar attachment.
