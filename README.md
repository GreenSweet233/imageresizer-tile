# PixelFoundry · 像素工坊

[![CI + Pages](https://github.com/GreenSweet233/imageresizer-tile/actions/workflows/ci.yml/badge.svg)](https://github.com/GreenSweet233/imageresizer-tile/actions/workflows/ci.yml)


浏览器本地像素图处理工具：**自动去除背景色 → SuperSaI / xBR 2× 放大 → 清理滤镜产生的半透明像素**，支持把精灵图按 8×8 / 16×16 等图块拆分处理再拼回。

纯前端、零依赖、完全离线：图片只在本机内存中处理，不经过任何网络。打开 `index.html` 即可使用（建议通过本地静态服务器打开，双击 file:// 也能工作）。

## 功能

- **智能多底色检测（滤镜之前执行）**：在图片外环（边框 + 1–2px 内圈）采集候选色 → 5bit/通道粗直方图聚类 → 相近色（RGB 距离 ≤ 24）合并为同一种底色 → 只保留“从边框可达”且占比 ≥ 4% 的色簇。棋盘格底、双色横条带、抖动噪声这类多种背景色会被全部识别。另有**第二遍封闭底色检测**：大面积（≥512px）且与已检测底色同色相族的封闭平涂区域（如 STEP/HIT 标签框内的浅色衬底、灰度图的亮灰带）也会识别为背景；小面积 pocket 和前景色相永远不会误判。界面以色块展示每种底色，点击可只保留某一种（再点恢复全部）。清除时按“到最近底色的距离 ≤ 容差”一次匹配所有底色；被清除的像素 RGB 一并归零。
- **放大滤镜**：Super2xSaI（Kreed）、xBR 2×（Hyllian XBR2Xv5 内核）、EPX / EPXB / EPXC（SNES9x）、Eagle 2×、Eagle 3×（Hawkynt 变体）、Scale2x / Scale3x（Andrea Mazzoleni），以及“不放大”只清理模式。全部走统一的透明邻域与 alpha 插值策略。
- **图块拆分**：8×8 / 16×16 / 32×32 / 自定义，含外边距与格间距。每个图块独立洗底、独立放大（透明邻域，绝不串色）。
- **半透明清理（滤镜之后执行）**：按阈值把 alpha 硬化为 0 / 255 两档，专治放大算法在轮廓上留下的半透明像素；透明像素 RGB 同样清零。
- **导出**：无损 RGBA PNG（自研编码器，`CompressionStream` 优先、Stored-DEFLATE 兜底）。
- **中英双语**：所有界面文案（含状态栏、错误提示、tooltip）走 `I18N` 字典；⋯ 菜单里一键切换中文 / English，选择持久化到 `localStorage`，默认跟随浏览器语言。
- **亮 / 暗主题**：顶栏太阳 / 月亮按钮切换 `data-theme`，两套完整的 CSS 变量（棋盘格、面板、输入框、菜单、toast 全部适配），选择同样持久化，默认跟随系统 `prefers-color-scheme`。

## 结构

- `index.html` — 界面与交互
- `src/pixel-kernel.js` — 纯像素内核（去背景 / 滤镜 / 网格 / alpha 策略），无 DOM 依赖
- `src/png-codec.js` — PNG 编码器
- `tests/` — 41 项单元测试（`node --test tests/*.test.cjs`）与真实浏览器 E2E（`node tests/e2e.cjs`）

## 测试

```bash
node --test tests/*.test.cjs   # 单元 + 编码器测试（41 项）
node tests/e2e.cjs             # 无头 Edge/Chrome 端到端验证（截图写入 preview/）
```

## 路线图（仅设计，未实现）

以下功能已完成算法层设计并写入本文档，尚未编码。实现顺序按依赖关系排列：邻接图（A.1）是其余所有功能的基础。

### A. Tileset 智能分析

#### A.1 自动推断网格与有效图块

以现有 `planGrid()` 为起点扩展：

1. **格距检测**：对每行/每列计算“相邻像素差异熵”，在周期处会出现峰值（图块边界通常有 1px 分隔或硬切换）。峰值间隔即 tileW/tileH；与外边距、格间距一起反解。
2. **有效图块检测**：全透明图块（如 Godot 导出常见的空格子）标记为空，不参与后续分析；半透明残留用现有 alpha 阈值策略先行清理。
3. 输出：`{ tileW, tileH, margin, gap, cols, rows, tiles: [{col,row,empty}] }`，直接作为 `planGrid()` 的输入。

#### A.2 图块邻接关系（左右/上下/四向）

数据结构：邻接图 `adjacency: Map<tileId, {left: tileId[], right: tileId[], up: tileId[], down: tileId[]}>`。

1. **提取边缘向量**：每个图块取四条边各 tileW 像素，量化为 5bit/通道（复用 `bgKey()`）得到四个边缘签名。
2. **匹配**：图块 A 的右边缘与图块 B 的左边缘逐像素计算 RGB 色距，全部 ≤ 阈值（默认 8，可调）则记 A→B 可右接。
3. **去歧义**：若一对图块存在多种接法（平铺纹理常见），按“接缝两侧颜色连续性”打分（接缝处梯度变化最小者优先），并输出置信度而非硬结论。
4. **用途**：为 C 的自动排序提供约束；也可导出为 JSON 供外部 terrain/Wang tile 工具使用。

#### A.3 相似图块识别

1. **感知哈希**：每个图块计算 64-bit dHash（9×8 灰度缩放 + 水平差分）+ 8×8 aHash，两个哈希异或得到汉明距离。
2. **精确去重**：RGBA 逐字节相等的图块直接合并（分辨率不变时的硬重复）。
3. **近似分组**：汉明距离 ≤ 阈值（默认 6，可调）的图块聚为一组，组内展示代表图块 + 差异高亮。
4. **对称归一**（可选开关）：检测 90°/180°/270° 旋转与水平/垂直翻转等价的图块（Godot TileSet 的 alternative tile 对应物）。
5. 输出：`groups: [{representative, members: tileId[], symmetric: 'rot90'|'flipH'|…}]`。

#### A.4 自动排序（Godot TileSet 惯例）

目标布局（Godot 4 terrain/autotile 社区最常见的 16×16 排序，见 godotengine/godot-demo-projects 的 tileset 用法）：

1. **主排序键**：图块用途分类——纯色/平铺块 → 地形边缘块 → 内角块 → 斜坡 → 装饰 → 其余。分类依据：A.2 邻接度（每个方向的可行邻居数）+ 透明占比 + 色彩方差。
2. **邻接驱动排列**：同类内按邻接图做贪心路径排序——从邻接度最高的图块开始，每次优先放置与其右邻接的图块，行尾换行时保证下行首块与上行尾块“上邻接”成立。
3. **保底**：邻接图断裂（无解）时退化为按相似组分组、组内按出现顺序排列，保证输出总是完整的图块网格。
4. **输出**：新 PNG + 一份映射表 JSON（原坐标 → 新坐标），便于在 Godot 里重建 TileSet atlas 或回滚。

### B. 中英双语界面

- 所有 UI 字符串收敛到一个 `I18N` 字典（`zh-CN` / `en` 两个对象），`data-i18n` 属性 + `t(key)` 函数替换现有硬编码文案。
- 语言切换按钮放在 ⋯ 菜单顶部；选择持久化到 `localStorage`，跟随浏览器 `navigator.language` 作为默认值。
- 状态栏、toast、错误信息、`title`/`aria-label` 全部走字典；滤镜名、Godot 相关术语保留英文原文。
- 内核错误消息（RangeError 文本）由 UI 层按 key 翻译，内核本身保持抛出稳定错误码而非中文文本（`e.code` + 参数）。
预计改动集中在 `index.html`，内核不动；E2E 增加两种语言各跑一遍关键断言。

### C. 更多滤镜（复用 Hawkynt/2dimagefilter 的算法清单）

按实现难度排序，全部沿用“参考实现移植 + 逐像素对拍”的验收方式：

| 滤镜 | 倍数 | 难度 | 说明 |
|---|---|---|---|
| Scale2x / Scale3x | 2×/3× | 低 | MAME 的经典整数放大，规则最简单，适合当第二个对拍基准 |
| Eagle2x / SuperEagle | 2× | 低 | pixelart-scaler 已有 Eagle/Kreed 移植可参考（Kreed.ts 里有 SuperEagle） |
| 2xSaI | 2× | 低 | 同上，Kreed.ts 已有 |
| EPX / EPXB / EPXC / EPX3 | 2×/3× | 低 | pixelart-scaler 的 EPX.ts 可直接参考 |
| HQ2x / HQ3x / HQ4x | 2–4× | 中 | 需要 libHQ 的 32/48/64 相位混合表；Salmakis 仓库的 libHQ.cs 是完整参考（GPL） |
| LQ2x / LQ3x（Bold/Smart） | 2–3× | 中 | 同上 |
| xBR 3× / 4× | 3×/4× | 中 | 现 xbr2xWords 的旋转结构直接扩展，需补 3×/4× 的相位数组 |
| xBRz 2–6× | 2–6× | 高 | Zenju 的标量算法，任何倍数；upstream xBRZ.ts 是现成 TypeScript 参考 |
| Reverse AA / MLAA | 1× | 高 | 反锯齿（缩小/平滑），作为放大前的预处理选项 |

实现约定：每个新滤镜加一个 `xxxWords()` 纯函数 + 旋转/邻域约定与现有内核一致；接受“透明邻域不拖暗”的 alpha 策略（`weighted2` 家族）；测试里至少包含一个“均匀色不串色”与一个“与参考实现逐像素一致”的用例。

## 许可
## 许可

GPL-3.0。滤镜实现参考了以下开放源码项目（均已注明出处）：

- [Hawkynt/2dimagefilter](https://github.com/Hawkynt/2dimagefilter)（LGPL-3.0）
- [kitsunegadget/pixelart-scaler](https://github.com/kitsunegadget/pixelart-scaler)（GPL-3.0）
- Super2xSaI © Derek Liauw Kie Fa (Kreed)；xBR © Hyllian；EPX/Eagle/Scale2x 参考实现见 [kitsunegadget/pixelart-scaler](https://github.com/kitsunegadget/pixelart-scaler) 与 [Scale2x 官方规范](https://github.com/anzz1/scale2x)（Andrea Mazzoleni）

> 说明：上游参考实现的 TypeScript 使用 `>> 24` 提取 packed RGBA 的 alpha，会把不透明像素读成负数；本项目改用 `>>> 24`，并在混合 alpha 时改为预乘插值后再反预乘，避免透明 RGB 把边缘“拖暗”。对全不透明输入，输出与上游逐像素一致。