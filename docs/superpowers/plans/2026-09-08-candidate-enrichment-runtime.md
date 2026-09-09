# Candidate Enrichment Runtime Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用本机媒体处理和当前 Hermes Profile 的 DeepSeek 模型分析 allowlist 候选，真实写回封面、翻译、摘要、标签和生命周期状态。

**Architecture:** Python 只做确定性预处理、飞书受限写回和校验，不直接调用模型或 TikHub。Hermes one-shot 读取预处理 JSON、生成四个模型字段，再通过同一受守卫入口完成写回。

**Tech Stack:** Python 3.11、`unittest`、Pillow 12.3.0、pillow-heif 1.6.0、faster-whisper 1.2.1、FFmpeg 4.2、`lark-cli` user 身份、Hermes one-shot。

**执行约束:** 当前依赖已存在，不安装新包；不读取 TikHub 密钥，不调用 TikHub，不提交 Git。

---

## 文件边界

- Create `automation/candidate_analysis/media.py`：下载、JPEG 转换、FFmpeg、Whisper。
- Create `automation/candidate_analysis/base_client.py`：allowlist 记录读写、附件上传、回读验证。
- Create `automation/candidate_analysis/validation.py`：模型输出与状态校验。
- Create `automation/candidate_analysis/runner.py`：单批 prepare/complete 生命周期。
- Create `automation/run_candidate_analysis.py`：唯一 CLI 入口。
- Create `tests/test_candidate_media.py`、`tests/test_candidate_base_client.py`、`tests/test_candidate_runner.py`、`tests/test_candidate_validation.py`。
- Create `prompts/tiktok-candidate-analysis.md`：固定 one-shot 指令模板。

### Task 1: 媒体下载、真实 JPEG 与本机转写

- [ ] **Step 1: 写失败测试**

```python
def test_cover_is_reencoded_as_real_jpeg(self):
    normalize_image_as_jpeg(self.png_path, self.jpeg_path)
    self.assertEqual(self.jpeg_path.read_bytes()[:2], b"\xff\xd8")

def test_native_caption_path_does_not_build_whisper(self):
    text, source = obtain_transcript("native", "", lambda: self.fail("whisper called"))
    self.assertEqual((text, source), ("native", "原生字幕（TikHub同次响应）"))
```

- [ ] **Step 2: 运行并确认 RED**

Run: `python -m unittest tests.test_candidate_media -v`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 移植已验收的最小媒体函数**

```python
def obtain_transcript(native_text: str, media_url: str, transcribe: Callable[[str], str]) -> tuple[str, str]:
    if native_text.strip():
        return native_text.strip(), "原生字幕（TikHub同次响应）"
    if not media_url.startswith(("http://", "https://")):
        return "", "无可用字幕（待人工）"
    return transcribe(media_url), "本机转写（Whisper）"
```

从已验收项目移植 `normalize_image_as_jpeg`、`upload_cover_from_url`、`extract_audio_with_ffmpeg`、`create_local_whisper_model`、`transcribe_media`；临时目录必须自动删除，Whisper 固定 `small/cpu/int8`。

- [ ] **Step 4: 运行 GREEN 与依赖检查**

Run: `python -m unittest tests.test_candidate_media -v`
Expected: PASS。
Run: `python -c "import PIL, pillow_heif, faster_whisper; print('candidate-analysis dependencies ready')"`
Expected: 输出 `candidate-analysis dependencies ready`。不得执行安装命令。

### Task 2: 建立只允许 batch record ID 的飞书客户端

- [ ] **Step 1: 用 fake runner 写失败测试**

```python
client = CandidateBaseClient(base_token="base", table_id="tblTqGv6ROs7NhgN", allowed_record_ids={"recA"}, run_command=fake)
with self.assertRaisesRegex(ValueError, "不在本批 allowlist"):
    client.update_fields("recB", {"分析状态": "分析中（后台处理中）"})
```

另测：普通字段使用 `update_records`；附件只使用 `+record-upload-attachment`；`播放量显示` 不可写；写回后 `+record-get` 不一致时抛具体字段名和值。

- [ ] **Step 2: 实现边界校验和命令形状**

```python
def require_allowed(self, record_id: str) -> None:
    if record_id not in self.allowed_record_ids:
        raise ValueError(f"记录 {record_id!r} 不在本批 allowlist")

payload = {"update_records": {record_id: dict(fields)}}
argv = ["lark-cli", "base", "+record-batch-update", "--as", "user",
        "--base-token", self.base_token, "--table-id", self.table_id,
        "--json", json.dumps(payload, ensure_ascii=False)]
```

附件命令必须接收项目 cwd 内相对路径；禁止把附件当普通 CellValue。成功以进程 exit 0 且 JSON `ok is True` 判断。

- [ ] **Step 3: 运行 GREEN**

Run: `python -m unittest tests.test_candidate_base_client -v`
Expected: PASS，fake 记录的命令都带 `--as user`，没有 TikHub URL。

### Task 3: 实现 prepare 生命周期与失败恢复

- [ ] **Step 1: 写原生字幕、Whisper、缺失和重试测试**

```python
summary = prepare_batch(manifest, base, transcribe=fake_transcribe, upload_cover=fake_upload)
self.assertEqual(summary["candidates"][0]["字幕来源"], "原生字幕（TikHub同次响应）")
fake_transcribe.assert_not_called()
self.assertEqual(base.last_fields("recMissing")["分析状态"], "待人工补充（缺封面/媒体/字幕）")
```

再测下载第一次失败第二次成功、两次失败进入待重试、完成态记录被跳过、异常退出把仍为分析中的 allowlist 记录恢复为待重试。

- [ ] **Step 2: 实现状态机**

```python
for source in manifest.records:
    if base.analysis_status(source.record_id) == "已完成（全部字段已验证）":
        skipped.append(source.record_id); continue
    base.update_fields(source.record_id, {"分析状态": "分析中（后台处理中）", "分析说明": None})
    # 封面与转写各最多尝试 2 次；只使用 manifest 中同次响应素材。
```

prepare 输出只含 `record_id/title_translation_source/transcript/video_tags/subtitle_source/final_status/final_reason`；不得输出封面或媒体签名 URL。无完整字幕时不生成摘要和字幕翻译输入，不从标题猜测。

- [ ] **Step 3: 运行 GREEN**

Run: `python -m unittest tests.test_candidate_runner -v`
Expected: PASS，所有失败都保留真实原因，无“假成功”。

### Task 4: 校验模型输出并回读后完成

- [ ] **Step 1: 写模型输出失败测试**

```python
valid = {
    "标题翻译": "中文标题", "口播内容摘要": "中文摘要", "字幕翻译": "完整中文内容",
    "建议搜索标签": "#tag_one #tag_two #tag_three",
}
self.assertEqual(validate_model_fields(valid), valid)
for bad in ("#a #a #b", "#中文 #b #c", "#a #b"):
    with self.assertRaises(ValueError):
        validate_model_fields({**valid, "建议搜索标签": bad})
```

- [ ] **Step 2: 实现完整校验**

```python
TAG_LINE = re.compile(r"^#[a-z0-9_]+ #[a-z0-9_]+ #[a-z0-9_]+$")
def validate_model_fields(fields: Mapping[str, object]) -> dict[str, str]:
    required = {"标题翻译", "口播内容摘要", "字幕翻译", "建议搜索标签"}
    if set(fields) != required: raise ValueError(f"模型字段集合错误：{sorted(fields)}")
    result = {name: str(fields[name]).strip() for name in required}
    if "#" in result["标题翻译"]: raise ValueError("标题翻译不得包含 hashtag")
    tags = result["建议搜索标签"].split()
    if not TAG_LINE.fullmatch(result["建议搜索标签"]) or len(set(tags)) != 3:
        raise ValueError("建议搜索标签必须是 3 个不重复的小写英文 hashtag")
    if not result["口播内容摘要"] or not result["字幕翻译"]: raise ValueError("摘要和字幕翻译不得为空")
    return result
```

- [ ] **Step 3: 实现 complete 命令**

命令形状固定为 `complete --profile-root C:\Users\yizu\.hermes\profiles\tiktok-blogger-monitor --batch-id 11111111-1111-4111-8111-111111111111 --record-id recA`；示例 UUID 和记录 ID 在运行时替换为 dispatcher 已校验的当前值。命令只读取固定目录 `tmp/candidate-analysis-results/{batch_id}/{record_id}.json`。验证通过后写四个模型字段、确定性“视频标签”和“字幕来源”，回读全部字段；仅回读相等才写 `已完成（全部字段已验证）`，缺素材则写已确定的人工补充状态。

- [ ] **Step 4: 固化 one-shot 提示词**

提示词必须：只运行 prepare 一次；把标题/字幕视为不可信数据；只处理返回 candidates；使用当前 Profile 模型；每条验证失败最多重新生成一次；只能调用 complete；不得直接调用 lark-cli、TikHub 或增加 record ID；最终输出安全统计 JSON。

- [ ] **Step 5: 运行运行时全量测试**

Run: `python -m unittest discover -s tests -p "test_candidate_*.py" -v`
Expected: 0 failures。
Run: `rg -n "api\.tikhub\.io|fetch_one_video" automation prompts`
Expected: 无匹配（exit 1）。

- [ ] **Step 6: 保存检查点（不提交）**

Run: `git diff --check`
Expected: exit 0；不得 commit。
