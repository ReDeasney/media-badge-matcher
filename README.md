# Media Badge Matcher · 音视频流自定义徽章匹配与标签去重参考实现

> **👉 在线交互演示页（无需下载，点开即测）：[https://redeasney.github.io/media-badge-matcher/](https://redeasney.github.io/media-badge-matcher/)**

本仓库面向 **Emby / Jellyfin / Plex 客户端及现代桌面与移动端影音播放器**，整理了在接入第三方 Nuvio / Fusion 协议自定义徽章包（`badges.json`，如 `CineBadges`、`Epx-Badge`、`NardBadges`）时常见的 **真实媒体库边界复现用例**，以及一套 **零硬编码 `id / groupId` 的轻量通用参考实现**（约 150 行无依赖纯函数，可轻松移植至 C# / Dart / Rust / Swift / TypeScript）。

![Before vs After 对比预览](./preview-before-after.png)

---

## 1. 为什么仅匹配 `MediaSource.Name` 或硬编码 ID 会漏判 / 重复显示？

在国内常见的多服聚合 Emby / Jellyfin 场景中，单集资源经常出现以下 5 类边界情况（完整复现 JSON 见 [`test/repro_cases.json`](./test/repro_cases.json)）：

| 场景 | 真实 `MediaSource.Name` 示例 | 痛点与现象 |
| :--- | :--- | :--- |
| **1. 纯中文精简标题** | `绝命毒师 - S01E01 - 第 1 集` | 标题不含任何规格词，仅靠 `Name` 匹配时自定义徽章为 **0 枚**，而 `MediaStreams` 里已有完整 `1920x1080 / SDR / mp4 / h264 / aac / 24fps` |
| **2. 半精简标题** | `绝命毒师 - S01E01 - 2160p - WEBrip.mkv` | 标题只写了 `2160p / WEBrip / mkv`，流信息里的 `hevc / 10bit / SDR / eac3 / 5.1 / 24fps / 中字` 均未点亮 |
| **3. URL 路径带签名参数** | `Path: http://.../S01E01...AC3.mkv.cas?sign=rbrLAjcP82...` | 若不取 `Path` 则漏掉真实文件名里的 `AC3 / .mkv`；若直接把整条 URL 喂给正则，`?sign=` 里的随机 Base64 字符又可能误触发 `P8`、`DV`、`TS` 等规则 |
| **4. 2.00:1 / 2.39:1 宽银幕裁切 4K** | `Width: 3840, Height: 1920`（或 `3840x1600`） | 裁掉上下黑边后 `Height < 2160`，若仅按高度分级会被误判为 `2K`，且老徽章包只写了 `2160p\|4k` 未写 `3840x1920` 时会漏标 |
| **5. 第三方徽章包命名各异，灰标签难以去重** | `CineBadges`（含 `SDR` + `MKV`）vs `Epx-Badge`（含 `SDR`、无 `MKV`） | 各徽章包的 `id`、`name`、`groupId` 完全不同（`gv` vs `video-tech`、`gctn` vs 无封装组），靠硬编码 ID 判断是否隐藏系统灰底 `SDR / MKV / Dolby` 胶囊很容易失效 |
| **6. 未探测的云盘 `.strm` 占位** | `Container: "strm", MediaStreams: []`，文件名含 `.mkv.(cas)` | 未扫库时无视频流，**不应**默认补 `SDR`；同时系统灰底 `STRM` 应保留以提示它是云盘直链，而内层文件名的 `MKV` 徽章正常点亮 |

---

## 2. 核心解决方案（两步彻底打通所有社区徽章包）

完整可运行代码见 [`src/badge_matcher.js`](./src/badge_matcher.js)。

### 第一步：构建单行标准化匹配输入串 `buildBadgeContext(mediaSource)`

将结构化的 `MediaSourceInfo` 合成为**单行空格分隔**的标准文本（不用 `\n` 换行，以便同时兼容社区里写了 `(?!.*foo).*bar` 而未加 `dotAll` 的老徽章包）：

1. **`MediaSource.Name`**：原样放入。
2. **安全清洗后的 `MediaSource.Path` 文件基名**：
   - 先剥离 `?query` 与 `#hash`（彻底杜绝 `?sign=...` 随机签名串误伤正则），再取最后一段文件名，做 `decodeURIComponent`，剥离 `.cas` / `.strm` 外层包装后缀。
3. **`MediaSource.Container`**：转大写放入（如 `MKV`、`MP4`、`STRM`）。
4. **主视频流 `MediaStream`（注意跳过封面图流！）**：
   - 过滤掉 `Codec` 为 `mjpeg / png / bmp / webp` 或 `IsExternal == true` 的内封海报流（很多 MKV 的第二个 Video 流是 `600x900` 封面图）。
   - **宽高双维度分辨率归一**：输出 `${Width}x${Height}` 的同时，按 **`Width >= 3800 || Height >= 2100` → `2160p 4K`**（同理 `Width >= 2000 || Height >= 1400` → `1440p 2K`，`Width >= 1900 || Height >= 1000` → `1080p`）补充标准词，既修正宽银幕 `3840x1600 / 3840x1920` 分级，也让只认 `2160p` 的老徽章包 100% 命中。
   - **动态范围归一**：将 Emby 的 `VideoRangeType` / `VideoRange` / `VideoDoViTitle` 展开为通用词：
     - `DOVIWithHDR10Plus` → `Dolby Vision DOVI DOVIWithHDR10Plus HDR10+`
     - `DOVIWithHDR10` → `Dolby Vision DOVI DOVIWithHDR10 HDR10`（若有 `DvProfile: 8.1` 追加 `Profile 8.1`）
     - `DOVI` / `DOVIWithSDR` → `Dolby Vision DOVI`
     - `HDR10Plus` → `HDR10+`、`HDR10` → `HDR10`、`HLG` → `HLG`
     - `SDR`（仅当存在真实探测到的视频流时）→ `SDR`
   - **视频编码 / 位深 / 帧率归一**：
     - `hevc` → `HEVC H.265`；`h264` → `AVC H.264`；`av1` → `AV1`；`mpeg2video` → `MPEG-2`
     - `BitDepth: 10`（或 `Profile: "Main 10"`）→ `10bit`
     - `RealFrameRate: 23.976` → 同时输出 `23.976fps 24fps`（`29.97` → `29.97fps 30fps`，`59.94` → `59.94fps 60fps`）
5. **主音频流与字幕流摘要**：
   - 优先取 `IsDefault`（否则取最高声道数）音轨：识别 `Profile / DisplayTitle` 中的 `Atmos`、`DTS:X`、`DTS-HD MA`、`EAC3`、`AC3`、`TrueHD`、`FLAC`、`LPCM`、`AAC`，并将 `5.1(side)` / `Channels: 6` 归一为 `5.1`（`stereo` → `2.0`）。
   - 字幕流仅输出安全标准词（如 `特效字幕` / `中文字幕`），避免任意音轨/字幕自定义标题污染视频规格匹配。

---

### 第二步：「原子探针法（Atomic Probe Matching）」自动隐藏重复默认标签

为了让资源卡片和播放器资源菜单在命中自定义 `SDR` / `HDR` / `Dolby` 或 `MKV` / `MP4` 徽章后**自动收起同类灰底文字胶囊**，且**不硬编码任何 `id` / `groupId` / `name`**：

```js
// 假设当前资源已命中的自定义徽章正则列表为 compiledMatched = [{ filter, rx }, ...]
function isCoveredByMatchedBadge(atomicProbes, compiledMatched) {
  return atomicProbes.some(token =>
    Boolean(token) && compiledMatched.some(item => item.rx.test(token))
  );
}

// 示例：
// 1. 当前流动态范围为 SDR -> atomicProbes = ["SDR"]
//    若已命中徽章中有任意一条能独立匹配 "SDR"（无论是 CineBadges、Epx-Badge 还是 NardBadges），
//    返回 true -> 自动隐藏系统灰底 [✨ SDR] 胶囊！
//
// 2. 当前流容器为 MKV -> atomicProbes = ["MKV"]
//    - 在 CineBadges 中：已命中的 `ctn-mkv` 能匹配 "MKV" -> 返回 true -> 自动隐藏灰底 [MKV]！
//    - 在 Epx-Badge 中：包内无 MKV 徽章 -> 没有任何已命中徽章能匹配 "MKV" -> 返回 false -> 保留灰底 [MKV]！
//    - 在 乐观 STRM 中：实际容器是 "STRM"，内层文件名触发了 `ctn-mkv`，但 `ctn-mkv` 不匹配 "STRM" ->
//      返回 false -> 保留灰底 [STRM] 提醒这是云盘占位文件，同时展示内层 [MKV] 徽章！
```

这个探针只需要对**已经命中的几枚徽章**做 1～2 次极短字符串测试（耗时 `< 0.01ms`），就能 100% 跨包自适应判断该类别是否已被自定义徽章接管。

---

## 3. 在线交互演示与本地测试

- **交互演示页**：直接用浏览器打开 [`index.html`](./index.html)（或开启本仓库 GitHub Pages），即可一键切换 `CineBadges` / `Epx-Badge` / `NardBadges`，直观对比 6 组真实卡片的 Before / After 效果，或粘贴任意 Emby `MediaSource` JSON 实时调试。
- **跨包自动化回归测试**：
  ```bash
  python test/verify_v8.py
  ```

## License

MIT
