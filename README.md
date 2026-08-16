# TikTok 热门博主监控

每天从 TikHub 读取飞书表中的 `原博主id（自填）`，统计最近 24 小时非置顶视频的播放量，并批量写回：

- `24h内50k爆款数`
- `24h内100k爆款数`
- `24h内300k爆款数`
- `24h内1M爆款数`
- `更新日期`

不会改动主页链接、昵称、头像、备注或其他自填字段。视频列表读取失败时会保留旧数据，不会写入假的 0，并自动重试一次。

## 本机配置

1. 把 TikHub 密钥放在根目录 `mishi.env`：`TIKHUB_API_KEY=...`。
2. 复制 `config/tikhub-monitor.config.example.json` 为 `config/tikhub-monitor.config.json`，填写飞书 Base、数据表和视图 ID。
3. 完成飞书 `lark-cli` 用户授权。

`sec_user_id` 是 TikTok API 的内部账号标识。程序首次用表里的账号 id 换取并缓存它；你无需在飞书维护该字段。

## 命令

```powershell
pnpm run check
pnpm run monitor
node scripts/run-daily-profile-monitor.mjs --config config/tikhub-monitor.config.json --seq-start 1 --seq-end 10
```

运行日志在 `tmp/monitor-runs/`；账号内部标识缓存为 `tmp/tikhub-sec-user-ids.json`。
