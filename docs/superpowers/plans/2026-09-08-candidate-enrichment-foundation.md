# Candidate Enrichment Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不新增 TikHub 请求的前提下，让现有监控响应携带候选分析素材，并把飞书候选表目标结构固化为可测试契约。

**Architecture:** TikHub 列表响应只解析一次；纯函数提取封面、媒体、原生字幕和标签。候选写回与后台分析清单分离，清单只包含本轮候选及其真实记录 ID。

**Tech Stack:** Node.js ESM、`node:test`、现有 `lark-cli` user 身份、飞书 Base。

**执行约束:** 不运行 `pnpm run monitor`，不访问 TikHub，不提交 Git；每个任务结束只记录本地检查点。

---

## 文件边界

- Create `scripts/tikhub-video-assets.mjs`：只负责从现有作品对象提取分析素材。
- Create `scripts/tikhub-video-assets.test.mjs`：覆盖不同响应形状和缺失值。
- Create `scripts/candidate-presentation.mjs`：时长、入选依据和原始英文标签格式化。
- Create `scripts/candidate-presentation.test.mjs`：边界值测试。
- Create `scripts/candidate-analysis-batch.mjs`：把候选、更新 ID、创建 ID 组装为后台 allowlist 清单。
- Create `scripts/candidate-analysis-batch.test.mjs`：去重、完成态跳过和顺序映射测试。
- Modify `scripts/tikhub-profile-reader.mjs`：调用素材提取函数，不增加 fetch。
- Modify `scripts/monitor-candidates.mjs`：保留素材并写入新存储字段。
- Modify `scripts/monitor-candidates.test.mjs`：验证字段和值。
- Modify `scripts/monitor-lark.mjs`：返回批量创建产生的记录 ID。
- Modify `scripts/monitor-lark.test.mjs`：验证返回契约。
- Modify `scripts/profile-schema.mjs`：候选表 24 字段 SSOT。
- Modify `scripts/profile-schema.test.mjs`：精确校验字段结构。

### Task 1: 从同一次 TikHub 响应提取素材

- [ ] **Step 1: 写失败测试**

```js
test('extracts candidate assets without another request', () => {
  assert.deepEqual(candidateAssetsFromTikHub({
    video: { cover: { url_list: ['https://cdn/cover'] }, play_addr: { url_list: ['https://cdn/video'] } },
    video_text: ['hello', 'world'], cha_list: [{ cha_name: 'news' }],
  }), {
    coverUrl: 'https://cdn/cover', mediaUrl: 'https://cdn/video',
    nativeCaptionText: 'hello\nworld', rawTags: ['news'],
  });
});
```

- [ ] **Step 2: 运行并确认 RED**

Run: `node --test scripts/tikhub-video-assets.test.mjs`
Expected: FAIL，模块或导出不存在。

- [ ] **Step 3: 写最小实现并接入 reader**

```js
export function candidateAssetsFromTikHub(aweme) {
  const firstUrl = (value) => Array.isArray(value?.url_list)
    ? value.url_list.find((url) => /^https?:\/\//i.test(String(url))) || '' : '';
  const captions = typeof aweme?.video_text === 'string'
    ? [aweme.video_text] : Array.isArray(aweme?.video_text) ? aweme.video_text : [];
  return {
    coverUrl: firstUrl(aweme?.video?.cover),
    mediaUrl: firstUrl(aweme?.video?.play_addr),
    nativeCaptionText: captions.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim()).join('\n'),
    rawTags: Array.isArray(aweme?.cha_list) ? aweme.cha_list.map((tag) => String(tag?.cha_name || '').trim()).filter(Boolean) : [],
  };
}
```

`videoFromTikHub()` 只增加 `...candidateAssetsFromTikHub(video)`；不得新增接口、分页或重试。

- [ ] **Step 4: 运行并确认 GREEN**

Run: `node --test scripts/tikhub-video-assets.test.mjs scripts/tikhub-profile-reader.test.mjs scripts/tikhub-profile-reader-fallback.test.mjs`
Expected: PASS，现有 `onApiCall` 次数断言不变。

### Task 2: 固化展示值与候选素材

- [ ] **Step 1: 写时长与标签失败测试**

```js
assert.equal(formatCandidateDuration(45), '45s');
assert.equal(formatCandidateDuration(60), '1min');
assert.equal(formatCandidateDuration(80), '1min20s');
assert.equal(formatCandidateDuration(null), '时长缺失');
assert.equal(englishVideoHashtags(['News', '新闻'], 'Title #news #update'), '#News #update');
```

- [ ] **Step 2: 运行 RED 后实现纯函数**

```js
export const CANDIDATE_ENTRY_BASIS = '24h内｜10万+｜≥60秒/时长缺失｜有链接｜非置顶';
export function formatCandidateDuration(seconds) {
  if (seconds === null || seconds === undefined || seconds === '') return '时长缺失';
  const wholeSeconds = Number(seconds);
  if (!Number.isInteger(wholeSeconds) || wholeSeconds < 0) throw new Error(`候选时长无效：${seconds}`);
  const minutes = Math.floor(wholeSeconds / 60);
  const remainder = wholeSeconds % 60;
  return `${minutes ? `${minutes}min` : ''}${remainder ? `${remainder}s` : ''}`;
}

export function englishVideoHashtags(apiTags, title) {
  const titleTags = [...String(title || '').matchAll(/(?<!\w)#([A-Za-z0-9_]*[A-Za-z][A-Za-z0-9_]*)(?!\w)/g)].map((match) => match[1]);
  const output = [];
  const seen = new Set();
  for (const rawTag of [...apiTags, ...titleTags]) {
    const tag = String(rawTag || '').trim().replace(/^#/, '');
    const key = tag.toLowerCase();
    if (/^[A-Za-z0-9_]*[A-Za-z][A-Za-z0-9_]*$/.test(tag) && !seen.has(key)) {
      seen.add(key); output.push(`#${tag}`);
    }
  }
  return output.join(' ');
}
```

Run: `node --test scripts/candidate-presentation.test.mjs`
Expected: PASS。

- [ ] **Step 3: 更新候选对象与写回字段**

`candidateFromVideo()` 保留 `coverUrl/mediaUrl/nativeCaptionText/rawTags`，用 `formatCandidateDuration` 写“时长”；`candidateRecordFields()` 增加：

```js
[fieldIds.entryBasis]: CANDIDATE_ENTRY_BASIS,
[fieldIds.analysisStatus]: candidate.analysisStatus || '待分析（已入选未处理）',
```

更新测试，确认候选筛选仍使用原始秒数，素材字段不会进入聊天汇总或日志。

### Task 3: 把 24 字段结构写成唯一代码契约

- [ ] **Step 1: 把 schema 测试改为精确期望 24 个字段**

新增字段契约必须是：

```js
['入选依据:text', '首帧截图:attachment', '标题翻译:text', '口播内容摘要:text',
 '字幕翻译:text', '建议搜索标签:text', '视频标签:text', '播放量显示:formula',
 '分析状态:select', '字幕来源:select', '分析说明:text']
```

原“视频时长”改名“时长”。公式字段使用：

```text
IF(ISBLANK([播放量]), "", IFS([播放量] < 1000, ROUND([播放量], 0) & "", [播放量] < 1000000, ROUND([播放量] / 1000, 1) & "k", [播放量] >= 1000000, ROUND([播放量] / 1000000, 2) & "M"))
```

单选值必须与设计文档逐字一致；`首帧截图` 类型为 `attachment`，`播放量显示` 为 `formula`，其他新增业务文本为 `text`。

- [ ] **Step 2: 运行 RED、实现 schema、再运行 GREEN**

Run: `node --test scripts/profile-schema.test.mjs`
Expected before implementation: FAIL；实现后 PASS，`candidateTableSchema.fields.length === 24`。

### Task 4: 生成真实记录 ID allowlist 清单

- [ ] **Step 1: 写失败测试**

```js
assert.deepEqual(createdRecordIds({ data: { record_id_list: ['recA', 'recB'] } }, 2), ['recA', 'recB']);
assert.throws(() => createdRecordIds({ data: { record_id_list: ['recA'] } }, 2), /预期 2/);
```

- [ ] **Step 2: 实现 create 返回值校验**

```js
export function createdRecordIds(result, expectedCount) {
  const ids = result?.data?.record_id_list;
  if (!Array.isArray(ids) || ids.length !== expectedCount || ids.some((id) => !/^rec/.test(id))) {
    throw new Error(`候选创建记录 ID 数量无效：预期 ${expectedCount}，实际 ${Array.isArray(ids) ? ids.length : '非数组'}`);
  }
  return ids;
}
```

`createRecords()` 按批次收集并返回全部 ID；`candidate-analysis-batch.mjs` 将已有更新 ID 与创建 ID 按候选身份匹配，跳过 `已完成（全部字段已验证）`，最终按 `recordId` 去重。

- [ ] **Step 3: 运行基础阶段全量测试**

Run: `node --test scripts/*.test.mjs`
Expected: 0 failed；测试中无 `api.tikhub.io` 网络调用。

- [ ] **Step 4: 保存检查点（不提交）**

Run: `git diff --check`
Expected: exit 0。记录变更文件；不得运行监控、不得 commit。
