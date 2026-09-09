# TikTok 博主监控 Profile 对齐 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让现有 TikHub + 飞书 Base 监控脚本与当前 `tiktok-blogger-monitor` Profile 的统计、候选、状态和失败处理规则一致。

**Architecture:** 保留现有监控表作为博主来源与汇总结果；新增最少的监控状态字段和独立“待剪辑清单”表。Node 脚本负责确定性抓取、统计、候选去重和 Base 写回；Hermes Profile 负责接收“开始监控”并发送结果，不执行下载、剪辑或发布。

**Tech Stack:** Node.js ESM、node:test、TikHub App V3 API、lark-cli Base、Hermes 飞书网关。

**Profile precedence:** 当前 `C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor\SOUL.md` 是业务规则唯一来源。旧版 `50k / 1M` 统计不再作为运行要求。

---

### Task 1: 建立 Profile 统计规则的回归测试

**Files:**
- Modify: `scripts/monitor-metrics.test.mjs`
- Modify: `scripts/monitor-metrics.mjs`

- [ ] **Step 1: 写失败测试，覆盖互斥统计区间。**

```js
test('counts 100k, 300k and 500k tiers as mutually exclusive ranges', () => {
  const now = Math.floor(Date.now() / 1000);
  const metrics = metricsFromVideos([
    { videoId: '100', createTime: now - 60, playCount: 100000, pinned: false, duration: 60 },
    { videoId: '300', createTime: now - 60, playCount: 300000, pinned: false, duration: 60 },
    { videoId: '500', createTime: now - 60, playCount: 500000, pinned: false, duration: 60 },
  ]);
  assert.deepEqual(metrics.tierCounts, { viral100k: 1, viral300k: 1, viral500k: 1 });
});
```

- [ ] **Step 2: 运行测试，确认因为 `tierCounts` 不存在而失败。**

Run: `node --test scripts/monitor-metrics.test.mjs`

- [ ] **Step 3: 最小实现。**

`metricsFromVideos` 仅保留发布时间有效、未置顶、播放量有效且时长已知时不少于 60 秒或时长缺失的视频；计算互斥的三个区间，并保留候选所需的视频元数据。

- [ ] **Step 4: 再运行测试，确认通过。**

Run: `node --test scripts/monitor-metrics.test.mjs`

### Task 2: 对齐监控表字段与输入校验

**Files:**
- Modify: `scripts/check-monitor-env.mjs`
- Modify: `scripts/monitor-daily-fields.mjs`
- Modify: `scripts/monitor-daily-fields.test.mjs`
- Modify: `scripts/run-daily-profile-monitor.mjs`

- [ ] **Step 1: 写失败测试。**

覆盖成功写回只更新 `24h内100k爆款数`、`24h内300k爆款数`、`24h内500k爆款数`，不再要求或写入 `24h内50k爆款数`、`24h内1M爆款数`。

- [ ] **Step 2: 运行测试，确认旧字段断言失败。**

Run: `node --test scripts/monitor-daily-fields.test.mjs`

- [ ] **Step 3: 最小实现。**

读取现有字段 `主页链接（自填）`、`博主类型（自填）`、`备注（自填）`，并新增解析后的字段映射。账号、主页、类型缺失或账号与主页不一致时只写“待修正”与真实原因，不调用 TikHub；成功时立即写回三个互斥统计值、运行状态、失败原因和更新日期。

- [ ] **Step 4: 更新只读环境检查。**

`check-monitor-env.mjs` 要求三个 Profile 统计字段及输入字段，不再检查 50k 和 1M 字段；缺少必需的成本单价配置时明确失败，不估算假成本。

- [ ] **Step 5: 运行完整单元测试。**

Run: `node --test scripts/*.test.mjs`

### Task 3: 创建最小飞书 Base 数据结构

**Files:**
- Modify: `config/tikhub-monitor.config.example.json`
- Create: `scripts/profile-schema.mjs`
- Test: `scripts/profile-schema.test.mjs`

- [ ] **Step 1: 写失败测试，定义所需字段与候选表 schema。**

监控表新增：`监控状态`（监控中、暂停监控、待修正、成本保护暂停）、`连续无100k+次数`、`最新视频发布时间`。候选表“待剪辑清单”新增：视频 ID、原博主 ID、博主类型、原始标题、视频链接、发布时间、视频时长、播放量、备注快照、建议状态、首次发现时间、最后提醒时间、确认时间。

- [ ] **Step 2: 运行测试，确认 schema 模块尚不存在。**

Run: `node --test scripts/profile-schema.test.mjs`

- [ ] **Step 3: 最小实现。**

导出纯数据 schema；候选过期使用 `建议状态=已过期`，不删除记录。

- [ ] **Step 4: 根据 schema 以 `lark-cli base` 创建字段与唯一候选表。**

先读取真实 Base 结构，再仅创建缺失字段/表；绝不改动现有字段，不创建第二张候选表。

- [ ] **Step 5: 回读验证。**

确认一张“数据表”、一张“待剪辑清单”，以及所有新增字段存在。

### Task 4: 候选生成、去重与暂停状态

**Files:**
- Create: `scripts/monitor-candidates.mjs`
- Create: `scripts/monitor-candidates.test.mjs`
- Modify: `scripts/tikhub-profile-reader.mjs`
- Modify: `scripts/run-daily-profile-monitor.mjs`

- [ ] **Step 1: 写失败测试。**

覆盖：100k+、24 小时内、时长≥60秒或缺失、链接存在的候选；案件/热点 200k 确认、其他类型 300k 确认；同一视频 ID 去重；备注“不做/暂停”排除；24 小时后软过期。

- [ ] **Step 2: 运行测试，确认模块不存在。**

Run: `node --test scripts/monitor-candidates.test.mjs`

- [ ] **Step 3: 最小实现。**

扩展 TikHub 映射以保留视频时长、标题和链接可用性；候选函数只做纯判断、排序与状态转换。脚本读取已有候选，以视频 ID 幂等 upsert，并对到期候选写“已过期”。

- [ ] **Step 4: 添加监控暂停逻辑。**

成功运行后有任一 100k+ 视频则清零连续次数，否则加一；连续七次无 100k+ 或最新视频超过七天时改为“暂停监控”。失败不得改变统计或成功日期。

- [ ] **Step 5: 运行完整测试。**

Run: `node --test scripts/*.test.mjs`

### Task 5: 成本保护、Skill 指令与端到端只读验证

**Files:**
- Modify: `config/tikhub-monitor.config.example.json`
- Modify: `skills/tiktok-feishu-monitor/SKILL.md`
- Modify: `C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor\skills\tiktok-feishu-monitor\SKILL.md`

- [ ] **Step 1: 为 `tikhubUnitCost` 和 `maxCostMultiplier` 写失败测试。**

缺失真实单价时拒绝运行；实际调用成本超过预计成本三倍时停止未处理账号并标记“成本保护暂停”。

- [ ] **Step 2: 最小实现与测试通过。**

Run: `node --test scripts/*.test.mjs`

- [ ] **Step 3: 更新 Skill。**

要求先运行 `pnpm run check`；只在收到授权用户“开始监控”后运行；禁止浏览器自动化、下载、剪辑、发布与假成功。

- [ ] **Step 4: 只读端到端验证。**

Run: `pnpm run check`

Expected: TikHub 密钥、Base 结构、输入字段和成本配置均通过；不调用 TikHub，不写 Base。

### Task 6: 完成验证

- [ ] **Step 1: 运行所有单元测试。**

Run: `node --test scripts/*.test.mjs`

- [ ] **Step 2: 运行只读环境检查。**

Run: `pnpm run check`

- [ ] **Step 3: 回读飞书 Base 结构。**

确认字段与“待剪辑清单”表均存在，且没有重复候选表。

- [ ] **Step 4: 检查工作区 diff。**

Run: `git diff --check && git status --short`

确认只包含本次新增或修改的目标文件；不暂存、不提交既有未提交改动。
