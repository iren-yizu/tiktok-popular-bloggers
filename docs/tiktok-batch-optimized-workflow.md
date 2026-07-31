# TikTok 原博主批量工作流优化版

## 目标

在不明显牺牲准确度的前提下，减少 TikTok 页面访问、截图复核次数和上下文消耗。

## 运行原则

1. TikTok 访问默认串行；只有页面稳定后再考虑 2 并发。
2. 每次先批量读取飞书待处理行：`账号id` 有值且 `原博主id` 为空。
3. 源账号只看非置顶的最新 3 条视频，选播放最高的一条。
4. 搜索只允许用清洗后的完整标题；找不到再用去标签标题搜索一次。
5. 候选判断优先看搜索结果截图和紧凑摘要；不确定才打开候选视频。
6. 找到候选原博主 id 后，先和本批读取到的已有 `原博主id` 集合比对；如果已存在，当前行直接写 `重复`，不再取粉丝数、头像、更新频率，也不写缓存。
7. 原博主资料优先读 `tmp/blogger-cache.json`，缓存命中就不再打开主页。
8. 头像允许带字幕，只要是本人出镜且脸基本完整清晰即可。
9. 页面出错固定重试 1 次；仍失败就写 `找不到`，不无限排查。

## 推荐命令

源账号紧凑包：

```powershell
node scripts\tiktok-compact-source-run.mjs <账号id>
```

把飞书读取结果压缩成待处理行和已有原博主 id 集合：

```powershell
lark-cli base +record-list ... > tmp\lark-record-list.txt
node scripts\lark-record-list-summary.mjs tmp\lark-record-list.txt
```

需要去标签搜索时：

```powershell
node scripts\tiktok-compact-source-run.mjs <账号id> --no-tags
```

原博主资料和最近视频截图：

```powershell
node scripts\tiktok-blogger-profile-package.mjs <原博主id>
```

强制刷新缓存：

```powershell
node scripts\tiktok-blogger-profile-package.mjs <原博主id> --refresh
```

生成飞书写入 JSON：

```powershell
node scripts\write-lark-update-json.mjs <账号id> <原博主id> <主页链接> <粉丝数> <更新频率>
```

未找到：

```powershell
node scripts\write-lark-update-json.mjs <账号id> NOT_FOUND
```

重复：

```powershell
node scripts\write-lark-update-json.mjs <账号id> DUPLICATE
```
