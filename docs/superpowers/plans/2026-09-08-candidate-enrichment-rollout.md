# Candidate Enrichment Rollout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把候选分析接到每次人工“开始监控”的尾部，安全迁移原飞书表和唯一 Hermes Profile，并完成不消耗 TikHub 的上线验证。

**Architecture:** 主监控只创建一次性 job；独立 dispatcher 串行消费、调用同 Profile Hermes one-shot、写安全日志并通过 Feishu home 发送完成摘要。迁移先全量备份，再原位修改和逐项回读。

**Tech Stack:** Node.js、Python 3.11、Hermes CLI、`lark-cli`、Playwright/飞书 Web（仅原位重命名已有单选项）。

**执行约束:** 不创建 Windows 计划任务或 Hermes cron；不自动运行监控；不提交 Git；不得修改 `01-岗位卡.md`、`02-工作流卡片.md`、`03-流程图.md`、`.skills_prompt_snapshot.json`。

---

## 文件边界

- Create `scripts/candidate-analysis-launcher.mjs`、`scripts/candidate-analysis-launcher.test.mjs`：写 job 并启动隐藏后台进程。
- Create `automation/dispatch_candidate_analysis.py`、`tests/test_candidate_dispatch.py`：互斥、one-shot、恢复、通知。
- Create `scripts/run-daily-profile-monitor.analysis.test.mjs`：触发边界回归测试。
- Modify `scripts/run-daily-profile-monitor.mjs`：日常模式完成候选写回后只排入本轮 allowlist。
- Create `scripts/snapshot-candidate-table.mjs`：迁移前全量字段/记录快照。
- Create `scripts/migrate-candidate-table.mjs`、`scripts/migrate-candidate-table.test.mjs`：幂等创建字段、重命名和历史回填。
- Modify `04-Profile.md`、`skills/tiktok-feishu-monitor/SKILL.md`：写入新工作流。
- Modify runtime `C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor\SOUL.md` 和对应 Skill：同步运行契约。
- Runtime only `C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor\state\candidate-analysis\`：queue/lease/result，不纳入 Git。
- Runtime only `C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor\logs\candidate-analysis.log`：安全滚动日志。

### Task 1: 一次性后台队列、互斥与完成通知

- [ ] **Step 1: 写 launcher 失败测试**

```js
const job = candidateAnalysisJob({ batchId: '11111111-1111-4111-8111-111111111111', records: [{ recordId: 'recA' }] });
assert.deepEqual(job.records.map(({ recordId }) => recordId), ['recA']);
assert.throws(() => candidateAnalysisJob({ batchId: '../bad', records: [] }), /batch/);
```

另测 spawn 参数包含 `windowsHide: true, detached: true, shell: false`，且没有媒体 URL出现在命令行。

- [ ] **Step 2: 实现安全 job 与隐藏启动**

```js
export async function launchCandidateAnalysis({ profileRoot, job }) {
  const queueDirectory = path.join(profileRoot, 'state', 'candidate-analysis', 'queue');
  await mkdir(queueDirectory, { recursive: true });
  const jobPath = path.join(queueDirectory, `${job.batchId}.json`);
  await writeFile(`${jobPath}.tmp`, JSON.stringify(job));
  await rename(`${jobPath}.tmp`, jobPath);
  const child = spawn('python', ['automation/dispatch_candidate_analysis.py', '--profile-root', profileRoot], {
    cwd: process.cwd(), detached: true, windowsHide: true, shell: false, stdio: 'ignore',
  });
  await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
  child.unref();
}
```

- [ ] **Step 3: 写 dispatcher 失败测试**

覆盖：两个进程只能一个持锁；job 原子改名为 processing；one-shot 非零退出把分析中恢复为待重试；过期 lease 下次人工触发可恢复；通知失败只重试通知 2 次，不再次调用 one-shot。

- [ ] **Step 4: 实现 dispatcher**

使用 Windows `msvcrt.locking(..., LK_LOCK, 1)` 阻塞取得独占锁，按文件名顺序排空 queue。每个 job 调用：

```python
run([hermes, "--oneshot", rendered_prompt, "--skills", "tiktok-feishu-monitor"],
    cwd=project_root, env={**os.environ, "HERMES_HOME": str(profile_root)},
    shell=False, timeout=13_800, check=False)
```

完成后用 `hermes send --to feishu <安全摘要>`；最多 3 次发送尝试。日志只写 batch ID、数量、状态和错误代码，不写标题、字幕、链接、Token。

- [ ] **Step 5: 运行 GREEN**

Run: `node --test scripts/candidate-analysis-launcher.test.mjs`
Run: `python -m unittest tests.test_candidate_dispatch -v`
Expected: 全部 PASS，没有真实 Hermes、飞书或网络调用。

### Task 2: 只在日常监控结束时排入本轮候选

- [ ] **Step 1: 写触发边界失败测试**

```js
assert.equal(analysisBatchForRun({ review: true, candidates: [candidate] }), null);
assert.deepEqual(analysisBatchForRun({ review: false, candidates: [candidate] }).records[0].recordId, 'recA');
```

测试必须证明：`--review`、`--mark-notified`、环境检查、网关启动、普通消息都不会启动分析；已完成记录跳过；同一 `recordId` 只出现一次。

- [ ] **Step 2: 最小接入主脚本**

候选字段映射增加 `入选依据/分析状态/字幕来源/分析说明` 等存储字段；existing candidate 读取 `分析状态`。`createRecords()` 的返回 ID 与 creates 顺序映射，updates 使用已有 ID。主表与候选写回回读完成后才构造 job；job 启动成功写入 summary：

```js
summary.candidateAnalysis = { status: '已排队', batchId, recordCount: job.records.length };
```

无候选时写 `{ status: '无需分析', recordCount: 0 }`，不得启动进程。

- [ ] **Step 3: 运行回归测试**

Run: `node --test scripts/run-daily-profile-monitor.analysis.test.mjs scripts/run-daily-profile-monitor.review.test.mjs scripts/*.test.mjs`
Expected: 0 failed；mock 统计 TikHub 调用数与改动前一致。

### Task 3: 备份并迁移原飞书候选表

- [ ] **Step 1: 做新鲜只读快照**

先 `lark-cli base +url-resolve --url "<your-feishu-base-url>" --as user`，确认真实 base/table/view ID。运行 snapshot 脚本分页保存：字段完整定义、全部记录、记录 ID、视图 ID和记录数到 `tmp/candidate-enrichment-migration/base-before/`；快照不得包含 access token。

Success: `has_more=false`，快照记录数等于全表读回数，base token 在 manifest 中写 `[REDACTED]`。

- [ ] **Step 2: 用 fake lark 写迁移脚本失败测试**

测试：已有字段不重复创建；“视频时长”只原位改名“时长”；公式命令含 `--i-have-read-guide`；字段更新含 `--yes`；第二次执行为 no-op；任何一步失败立即停止。

- [ ] **Step 3: 执行字段迁移并逐项回读**

使用 `candidateTableSchema` 创建缺失字段。公式表达式以 foundation 计划为唯一值；`首帧截图` 用 attachment；单选项逐字匹配设计。每次写入后 `+field-get` 回读；不删除或重建已有字段。

既有“建议状态”选项只在飞书 Web 中原位重命名为：

- `建议确认剪辑（案件/热点20万+；其他30万+）`
- `待定（10万+未达确认线）`
- `已过期（发现超24小时）`

禁止通过删除旧选项再创建新选项。浏览器未登录或控件不明确时停止并让用户完成登录。

- [ ] **Step 4: 免费回填历史候选**

现有记录只做本地转换：写入固定“入选依据”；秒数字符串转 min/s；历史候选写 `待人工补充（缺封面/媒体/字幕）`，说明 `历史候选无本轮 TikHub 同次响应，未补调接口`。不得补查 TikHub、补造封面或字幕。

- [ ] **Step 5: 完成迁移回读**

确认 24 个字段、公式样例 `999/1k/244.8k/1.25M`、记录数不变、视频 ID/链接/播放量不变、三个既有建议状态选项均为原位重命名且已有记录值仍存在。保存 `base-after` 快照和 before/after 对比摘要。

### Task 4: 同步唯一 Profile、Skill 与通知通道

- [ ] **Step 1: 先记录受保护文件哈希**

对 `01-岗位卡.md`、`02-工作流卡片.md`、`03-流程图.md`、运行目录 `.skills_prompt_snapshot.json` 记录 SHA256；后续必须一致。

- [ ] **Step 2: 更新项目 Profile 与 Skill**

加入：新候选字段、同次响应复用、一次性后台批次、Whisper/DeepSeek 分工、状态机、通知失败不重跑、禁止定时/启动时运行、禁止第二次 TikHub 请求。不得改变已有主表复盘规则。

- [ ] **Step 3: 同步运行文件并验证**

用 `apply_patch` 更新运行 `SOUL.md` 与运行 Skill；`04-Profile.md` 与 `SOUL.md` 必须字节一致。不得复制整个项目 Skill 覆盖运行 Skill，只修改对应段落。

Run: `certutil -hashfile 04-Profile.md SHA256` 和运行 `SOUL.md` 同命令。
Expected: 哈希相同。
Run: `hermes profile show tiktok-blogger-monitor`
Expected: exit 0，实际目录是目标 Profile。

- [ ] **Step 4: 验证 Feishu home 和新会话读取**

Run: `hermes send --list feishu`
Expected: 存在 home 目标；没有时只提示用户在目标私聊或群聊发送 `/sethome`，不启动监控。
用该 Profile 运行一次只读 one-shot：“只报告岗位和人工触发规则，不执行命令”。Expected: 明确只有“开始监控”才运行，且未调用 TikHub。

### Task 5: 离线总验收与人工业务门禁

- [ ] **Step 1: 全量离线验证**

Run: `node --test scripts/*.test.mjs`
Run: `python -m unittest discover -s tests -p "test_candidate_*.py" -v`
Run: `git diff --check`
Expected: 全部 exit 0、0 failures。

- [ ] **Step 2: 验证环境但不监控**

Run: `pnpm run check`
Expected: 飞书字段和本机依赖检查通过；命令不得访问 TikHub。确认 gateway 状态；只在原本运行时做受控 restart，重启本身不得触发监控或分析。

- [ ] **Step 3: 审计不变项**

受保护文件 SHA256 不变；没有 cron/计划任务；没有第二个 Profile、第二张候选表；快照 before/after 记录数一致；日志无签名 URL或密钥。

- [ ] **Step 4: 停在真实业务测试门口**

向用户报告离线结果、飞书迁移结果、Profile 识别状态和通知 home。不得自行执行 `pnpm run monitor`。只有用户之后再次明确发送“开始监控”，才进行首次真实端到端测试并可能产生 TikHub 成本。

- [ ] **Step 5: 保存最终检查点（不提交）**

列出工作区修改和运行目录修改；不得 commit，保留用户现有未提交内容。
