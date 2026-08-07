# TikTok Feishu Monitor Agent

This project contains a portable runner for the TikTok creator monitoring workflow.

## Quick Commands

Check environment:

```powershell
pnpm run check
```

Run a small test:

```powershell
node scripts/run-daily-profile-monitor.mjs --config config/monitor.config.json --seq 55 --seq 56 --force
```

Run all unfinished rows:

```powershell
node scripts/run-daily-profile-monitor.mjs --config config/monitor.config.json --only-needs-run
```

## Migration Checklist

1. Install Node.js and pnpm.
2. Install and authorize `lark-cli`.
3. Install Google Chrome.
4. Copy this folder to the new computer.
5. Copy `config/monitor.config.example.json` to `config/monitor.config.json`, then fill in the Feishu source Base token and table ID.
6. Run `pnpm run check`.
7. Start the daily monitor command.

## Notes

- Chrome must be able to access TikTok.
- The runner starts Chrome with the configured user-data directory if CDP port 9223 is not already open.
- Feishu field order can change; the runner looks up fields by name every run.
- 24-hour playback counts use TikTok video-detail internal JSON. Detail `createTime` takes precedence over the video-ID timestamp; videos within a two-hour boundary grace period are checked to prevent edge-window omissions.
- `剪辑优先级` is calculated in Feishu: `一级优先` when the 100k count is positive; otherwise `二级优先` when the 50k count is positive; otherwise blank.
- Logs are stored in `tmp/monitor-runs/`.
