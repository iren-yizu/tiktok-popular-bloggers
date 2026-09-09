# TikTok 博主监控助手

一个由 Hermes Agent 驱动的人工触发式 TikTok 博主监控项目。它从飞书多维表格读取博主名单，通过 TikHub 查询最近 24 小时作品，写回爆款统计，并把符合规则的视频加入“待剪辑清单”。

> 本项目不会定时自动监控。只有已授权用户明确发送“开始监控”或“复盘博主”时，才会执行相应流程。

## 核心能力

- 统计最近 24 小时非置顶视频的 `100k+`、`300k+`、`500k+` 数量。
- 把爆款链接、运行状态、失败原因和更新时间写回飞书主表。
- 将 24 小时内、播放量至少 100k、链接有效且时长符合要求的视频写入“待剪辑清单”。
- 案件/热点类视频达到 200k、其他类型达到 300k 时建议确认剪辑。
- 在人工复盘时，根据连续 7 个监控日无 100k+、连续 15 个自然日未发视频等规则给出监控建议。
- 候选分析复用同次 TikHub 响应；优先使用原生字幕，否则在本机用 Whisper 转写，再由当前 Hermes 模型生成四个文本字段。
- 通过账号缓存、候选复用和调用前成本保护减少 TikHub 请求。

## 工作流程

```text
飞书博主监控表
  → 环境与字段检查
  → TikHub 查询最近 24 小时作品
  → 写回三档爆款统计
  → 符合条件的视频进入待剪辑清单
  → 本机补充封面、字幕和候选文本分析
  → 飞书回读验证与结果通知
```

“复盘博主”使用独立的只读预检，先计算待抓取账号数、缓存命中数、预计 API 次数和成本上限，再执行复盘写回；复盘不生成候选。

## 环境要求

- Node.js 20 或更高版本
- pnpm
- Python 3.11 或 3.12
- Hermes Agent CLI
- 已完成用户授权的 `lark-cli`
- TikHub API 凭据
- 候选转写需要 `ffmpeg` 与 `faster-whisper`

候选后台分析目前包含本机 Windows 可执行文件路径。迁移到其他电脑前，需要按目标机器调整 `scripts/candidate-analysis-launcher.mjs` 和 `automation/candidate_analysis/dispatch_runtime.py` 中的路径。

## 配置

1. 安装项目所需的 Node.js 环境：

   ```powershell
   pnpm install
   ```

2. 复制配置模板：

   ```powershell
   Copy-Item config/tikhub-monitor.config.example.json config/tikhub-monitor.config.json
   ```

3. 在本机配置文件中填写飞书 Base、主表、候选表和视图 ID。
4. 在根目录创建 `mishi.env`，只保存 `TIKHUB_API_KEY`。
5. 完成 `lark-cli` 用户授权，并确认 Hermes 的目标 Profile 可用。

真实配置和凭据已由 `.gitignore` 排除，不应提交到 GitHub。

## 常用命令

| 命令 | 作用 | TikHub 调用 |
| --- | --- | --- |
| `pnpm run check` | 检查日常监控配置及主表、候选表字段 | 无 |
| `pnpm run monitor` | 执行一次人工授权的日常监控 | 有 |
| `pnpm run check:review` | 检查复盘配置与主表字段 | 无 |
| `pnpm run review:preflight` | 读取主表并估算复盘范围和成本 | 无 |
| `pnpm run review` | 执行一次人工授权的博主复盘 | 有 |

限定主表序号范围时可直接运行：

```powershell
node scripts/run-daily-profile-monitor.mjs --config config/tikhub-monitor.config.json --seq-start 1 --seq-end 10
```

## 测试

```powershell
node --test scripts/*.test.mjs
python -m unittest discover -s tests -p "test_*.py"
```

测试使用本地替身和临时目录，不应调用 TikHub 或修改真实飞书数据。

## 成本与数据安全

- TikHub 按实际 API 调用计费；单价和成本倍数由本机配置提供，代码不会猜测价格。
- 已缓存账号通常可省去账号解析请求，候选分析不会再次调用 TikHub。
- DeepSeek 只用于候选的标题翻译、口播摘要、字幕翻译和搜索标签。
- `ffmpeg`、Whisper 和本地规则处理不产生模型费用。
- API 密钥、真实飞书配置、浏览器登录态、日志和临时媒体均不进入版本库。
- 查询或写回失败时保留真实错误，不用虚构数据或假成功覆盖旧值。

## 项目结构

```text
automation/                     候选后台分析与安全写回
config/                         可公开的配置模板
docs/                           设计、实施计划和业务规格
prompts/                        版本化的候选分析提示词
scripts/                        监控、复盘、校验和测试脚本
skills/tiktok-feishu-monitor/   Hermes 工作流 Skill
tests/                          Python 候选分析测试
01-岗位卡.md ~ 04-Profile.md     岗位、工作流与 Profile 作业资料
```

## Hermes Profile 与 Bot 回复

本仓库保存业务代码、Skill 和 Profile 作业备份。Hermes 真正运行的 Profile 位于本机用户目录，不在仓库内。

飞书 Bot 初始回复的唯一维护源为：

```text
C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor\INITIAL_REPLY.md
```

修改仓库中的 `04-Profile.md` 不会自动修改 Hermes 的运行文件。

## 文档

- [Hermes Agent Profile](04-Profile.md)
- [视频处理业务规格](docs/specs/tiktok-video-processing-v1.md)
- [设计与实施记录](docs/superpowers/)

## 许可证

当前仓库尚未配置开源许可证。未经仓库所有者明确许可，不代表允许复制、分发或商用。
