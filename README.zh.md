# Better Markdown Reading v2 · 精读 2

[English](README.md) | **中文**

> 为 **DeepSeek Harness（DSH）** 右侧文档预览从零重写的 Markdown 长文阅读器：自己解析、自己排版、用浏览器原生 `content-visibility` 虚拟化，滚动路径没有 React 重渲染；顶部工具栏固定在窗格上沿（不是 sticky，不参与滚动重排）。

v2 不是一个叠在宿主渲染器上的主题插件。它用 `markdown-it` 把文档解析成顶层块，只渲染轻量块外壳，把 KaTeX 公式和 highlight.js 代码高亮推迟到块接近视口时才做。目标很直接：**打开快、滚动稳、排版耐看**。v1 的批注、问 Agent 等不在 v2 范围内；v2 的顶部工具栏只保留目录、搜索、主题、设置与字号快捷按钮，目录里的标题公式也会正常排版。

- 当前版本：**2.0.9**（DSH 0.3.x–0.4.x，已在 0.4.0-rc.1 上验证；`engines.dsh` 为 `>=0.3.0-rc.1 <0.5.0-0`；2.0.9 将化学笔记中未定义的 `\heat` 简写归一为 `\Delta`，修复含 `\mathrm` 与加热箭头的公式回退为原始 TeX 的问题；2.0.8 修复目录中公式显示为原始 TeX、以及划词引用含公式文本时丢失原始 LaTeX 的问题）
- 许可证：MIT · 零运行时依赖（客户端依赖全部打进 `lib/client.js`）
- 架构说明：[docs/DESIGN.md](docs/DESIGN.md) · 实现契约：[docs/SPEC.md](docs/SPEC.md)

## 亮点

- **长文轻装**：一个 436,764 B 的基准文档（163 个标题、40 个代码块、194 个公式）在解析阶段只产生 878 个块外壳；屏幕外的块交给 `content-visibility: auto` 跳过布局与绘制，首屏不运行 194 次 KaTeX，也不运行 highlight.js。隔离环境实测阅读器 DOM 约 3,000 节点（水合后 3,340–3,548），旧版约 40,000。
- **滚动路径干净**：`scroll` 事件被动监听 → 一次 `requestAnimationFrame` → 直接写进度条 `transform`，**不调用 React setState**。当前章节由 `IntersectionObserver` 稀疏更新；顶部工具栏、目录、搜索、设置、提示、进度条全部是 `position: fixed` 的 `document.body` portal，滚动正文时不存在 sticky 布局。
- **舒服的排版**：暖纸（纸感）默认主题，另备暖褐、素白、墨夜；无衬线 / 衬线两种正文字体，字号 14–24 px、行距 1.5–2.2、版心 600–980 px，所有主题正文对比度均通过 WCAG AA 校验（≥ 4.5:1）。
- **目录 + 全文查找 + 键盘**：目录由 h1–h6 生成，标题内的公式在面板打开时用 KaTeX 排版；点击目录跳转并高亮目标块；查找按字面量、大小写不敏感、逐块匹配，Enter / Shift+Enter 逐条跳转；`Ctrl/⌘+F`、`/`、`Esc` 全键盘可用。
- **文内锚点与目录**：讲义里的 `<a id="s1"></a>` / `<a name="s1"></a>` 纯空锚点会解析为零高度、不可见的跳转目标，不再显示成 `<a id="s2"></a>` 这样的“乱码”；目录里的 `[1 文献卡片](#s1)` 点击后在当前阅读器内平滑滚动并高亮目标章节，不再打开新标签页。锚点仍是普通 HTML，安全边界的其余部分不变。
- **划词引用到对话**：在正文里用鼠标划选文字后，选区旁出现「引用文本」胶囊按钮；点一下即把选区插入当前会话的输入框。选区中的行内 / 块级公式会还原为 `$…$` / `$$…$$` 包裹的原始 `data-v2-tex`（而不是 KaTeX 排版后的字符），跨段、列表、引用与表格里的公式同样保留；部分划过公式时按整个公式引用，块级公式保持独立成块。复用宿主原生 `inputActions.insertQuote` 与 QuoteNode：保留已有草稿、一步撤销、发送时按宿主规则序列化为 `> …` 引用；阅读器不改写文档，也不写入 composer DOM。
- **流式友好**：流式追加时 160 ms 尾部防抖（最长等待 420 ms）合并重解析；重解析期间保留上一版块，不闪空白；文本未变绝不重复解析。
- **按需数学与代码**：`$…$`、`$$…$$`、`\(…\)`、`\[…\]`、Typora 多行 `$ … $` 块与 `\begin{equation}`/`align` 等公式，和代码块只在进入视口前 600 px 观察带后排队，用户滚动停下约 380 ms 才用 KaTeX / highlight.js 水合，并按 ≤5 ms 时间片分批执行（屏幕内块优先于缓冲带，每个时间片最多水合一个含公式 / 代码的块）；带语言标签与一键复制（含降级方案）。未知语言保持纯文本，公式出错回退为 TeX 原文，绝不把异常抛进 React 渲染。
- **安全与克制**：`html: false`（只识别纯空 `<a id/name="…"></a>` 锚点，其余原始 HTML 一律转义）、外链一律 `target="_blank" rel="noreferrer noopener"`、图片懒加载；插件自身不发起网络请求、没有遥测、不直接读取或改写源文件。本地图片只通过宿主已鉴权的 `/api/file` 路由加载，HTTP(S) 图片仍由浏览器直接加载；只有阅读偏好写入 `localStorage`。

## 安装

### 在 DSH 中从本地目录安装

1. 取得本项目目录（例如 `D:\dsh_reading_v2`）。仓库内已带构建产物 `lib/index.js` 与 `lib/client.js`，可直接使用；若改过源码，先运行 `node scripts/build.mjs` 重新构建。
2. 打开 DSH 的 **插件 / Plugins** 页面，选择 **添加插件 / Add plugin**，然后选中这个本地目录。
3. 确认 bundle 行与 `better-markdown-reading-v2` 插件行均已启用（如果查看器列表里仍显示内置 Markdown，请检查该行）。
4. 在右侧预览中打开任意 `.md` 或 `.markdown` 文件；它应由「**精读 2**」渲染。预览的查看器菜单可在「精读 2」与内置 Markdown 之间切换。

> 本地目录安装是**链接检出目录**：修改源码后重新执行 `node scripts/build.mjs`，再让插件重新加载或刷新 DSH 页面即可。修改 `lib/` 不会自动生效到已经打开的页面。安装前不需要在项目里安装运行时依赖。

### 从源码构建与检查

需要 Node.js 20+（检查脚本在 Node 24 上验证）与 npm（或 pnpm）。

```sh
npm install                      # 仅安装构建/检查所需的 devDependencies
node scripts/build.mjs           # 生成 lib/index.js + lib/client.js（内嵌 styles.css）
node scripts/check.mjs           # 零测试框架依赖的完整检查
node scripts/build.mjs --watch   # 监听源码变化并重建
```

也可以用 `npm run build`、`npm run build:watch`、`npm run check` / `npm test`。运行时不需要 `node_modules`：`lib/client.js` 已打包 markdown-it、KaTeX、highlight.js（含 core 语言）与样式；React / ReactDOM 使用宿主提供的外部依赖，没有任何 `@deepseek-ai/*` 运行时导入。

## 功能

### 阅读排版与主题

- **四套阅读主题**，全部用 CSS 自定义属性驱动：**纸感**（`paper`，暖纸）、**暖褐**（`sepia`）、**素白**（`light`）、**墨夜**（`dark`）。顶栏上的主题按钮按此顺序轮换，设置面板里可直接点选。
- **顶部工具栏**：固定在阅读窗格上沿（宿主标签 / 路径栏下方，`--v2-pane-top`），不随正文滚动；左侧显示当前文档标题，右侧依次是目录、搜索、主题、设置与 A− / A+ 字号快捷控制。它是 fixed portal，不参与滚动锚点；按窗格宽度自适应（< 600 px 只留图标，< 430 px 隐藏标题）。每个阅读器实例单独持有自己的窗格坐标与主题变量，因此把右侧栏分成左右两栏（或同时打开浮动预览）时，每个窗格都有自己的顶栏、进度条与面板，不再互相覆盖。阅读器浮层使用宿主安全层级（62–64），位于右栏内容/浮窗之上、`app-cast`（65）、DockKit 菜单（70/71）、设置弹窗（1000）与宿主菜单/提示（1100）之下；收起右侧栏时浮层整体隐藏，重新展开后自动恢复对齐。
- **划词引用**：在正文中用鼠标划选文字（或键盘选中）后，在选区附近显示带引用图标的「引用文本」按钮；点击后通过宿主公开 API 插入原生引用。选中文本取本阅读窗格 `.v2-blocks` 内的可见正文（保留换行和代码缩进）；公式占位符按 `data-v2-tex` 替换为原始 TeX（行内 `$…$`，块级 `$$…$$` 且独立成行），选区边界落在公式内部时自动扩到整个公式，代码块内不替换。取消选区、`Esc`、点击别处、滚动或失去布局时按钮会消失。对话框不可写时保留选区并提示，绝不直接改输入框 DOM。
- **排版可调**：正文字号 14–24 px、行距 1.5–2.2、版心宽度 600–980 px（每档 20 px）、正文字体「无衬线 / 衬线」；「恢复默认」一键回到 17 px / 1.8 / 760 / 无衬线。
- **自动记忆**：设置保存在当前浏览器 profile 的 `localStorage`（键 `dsh.bmr.v2.settings`），跨文档、跨会话复用；存储不可用、配额满或 JSON 损坏时安全回退到默认值并提示。
- **报道式头部**：标题取自文档地址（没有地址时回退到第一个标题），下方显示估算字数、预计阅读分钟数、标题数；流式生成时显示「生成中…」；文末有「完」标记。
- **空状态**：空文档 / 仅 frontmatter 的文档显示「暂无内容」，不渲染工具栏；标题、正文与目录区域都带中英文界面文案（按 `navigator.language` 自动选择 zh / en）。
- **响应式**：版心宽度取 `min(100%, var(--v2-content-width))`；在 1440×900 和约 600 px 宽的右侧预览栏都能舒适阅读；浮层按各自阅读器实测的窗格边界（`--v2-pane-left/width/right`）就地锚定，不会按整窗乱飘。
- **无障碍**：进度条带 `role="progressbar"` 与 `aria-valuenow`（仅在整数百分比变化时写入）；面板是带 `aria-label` 的 `role="dialog"`；顶栏按钮有 `aria-expanded`/`aria-pressed`；toast 为 `role="status"`；支持 `prefers-reduced-motion`（跳转改为瞬时）与 `:focus-visible`。
- **Markdown 支持**：GFM 表格、删除线、任务列表复选框（只读）、标题 h1–h6、段落、引用、有序 / 无序 / 嵌套列表、分隔线、行内代码、图片、链接、加粗 / 斜体、自动链接（`linkify`）；本地相对图片按当前文档所在目录解析（如 `images/fig.png`、`../shared/fig.png`），本地绝对路径与 HTTP(S)/data 图片也可用；纯空 `<a id/name>` 锚点（含独立成行、紧跟列表、多锚点同行及标题内嵌）渲染为不可见目标，`[文字](#锚点)` 在当前阅读器内滚动跳转；YAML frontmatter 被剥离，不计入正文与统计；除纯空锚点外的原始 HTML 一律转义显示。

### 数学公式与代码块

- **公式（KaTeX）**：解析阶段只输出占位符（`data-v2-tex` 带原始 TeX，block 的 `text` 也包含原始 TeX，因此可被全文查找命中）；块进入视口 600 px 内才调用 `katex.render`，输出 HTML + `aria-label` 原文；目录面板打开时对其中的标题公式调用 `hydrateMath`，不经过正文的滚动观察器。支持行内 `$…$` / `\(…\)`（也允许 `$ x $` 这种外侧带空格的写法）、块级 `$$…$$`、`\[…\]`、Typora 风格多行 `$ … $`（`$` 独占一行或 `$  公式` 开头、`$` 结束）以及裸 `\begin{equation}` / `\begin{align}` / `\begin{gather}` / `\begin{alignat}` / `align*` 等环境（`multline` 自动映射为 `gathered`，`eqnarray` 映射为 `aligned`）；支持行内 `$$…$$`、多行块公式与转义美元符；像 `$5`、`$x$2` 这类金额/边界写法保持普通文本。KaTeX 固定为 **0.18.7**，与当前宿主页面加载的 KaTeX CSS 版本一致，上下标、分式与 `\varphi_1^{\circ\prime}` 这类带上下标的公式都会使用原版 script 比例（0.16 的 HTML 与宿主 0.18 CSS 类名不匹配，会把上下标放大成 1em）；升级宿主时需同步核对版本。
- **公式排版与溢出**：行内公式默认 `overflow-x: visible`，短公式不会再出现滚动条；只有实测宽度超出可用行宽 6 px 以上才加 `.is-wide` 启用自身横向滚动。宽度测量在 rAF 中批量读取后统一写入（不占 5 ms 水合时间片），窗口 / 字号 / 版心变化后会重新判定；块级公式保留横向滚动。
- **化学式与单位（mhchem）**：已装载 KaTeX 的 mhchem 扩展，支持 `\ce{H2O + CO2 -> H2CO3}`、`\pu{123 kJ mol-1}`；对笔记中常见的轻微不合规 TeX 会在解析失败后自动修复重试（`F^-'` 会修成 `F^{-'}` 形式、`\text{PbI_2}` → `\text{PbI\_2}`）；`\label` / `\eqref` / `\ref` / `\nonumber` / `\notag` / `\bm` / `\degree` 等作为兼容宏提供（不维护跨公式编号索引）。对化学笔记中未定义的 `\heat` 简写会在渲染与划词引用时归一为标准 `\Delta`（加热箭头，例如 `\xrightarrow{\heat}` → `\xrightarrow{\Delta}`），避免整条含 `\mathrm` 的公式回退为原始 TeX；仍然无法解析的公式回退显示原始 TeX。
- **代码（highlight.js core）**：注册的常见语言包括 javascript、typescript、python、json、bash/shell、xml/html、css、markdown、cpp、c、java、go、rust、sql、yaml、diff 及常见别名（`js`、`ts`、`sh`、`py`、`yml`…）。未知语言保持纯文本；语言标签与 Copy 按钮在块水合时添加。
- **按需水合**：水合范围固定为视口外 600 px 的观察带。观察器只把命中的块按到视口距离排队（屏幕内块优先）；滚动停下约 380 ms 后，先按当下视口位置重排一次队列（滚动中早已划过的块可能在屏幕外），再以 ≤5 ms 时间片逐个调用 `hydrateBlock`，且每个时间片最多水合一个含公式 / 代码的块（普通文本块可连续水合）；只有用户滚动输入（wheel / touch / 拖动滚动条 / 翻页导航键）才会重置空闲计时，用户输入期间暂停、停稳后补齐；内容可见性测量、滚动锚定或程序化滚动引起的 `scroll` 事件不会阻塞水合；静态打开时立即开始。每个块只水合一次（`isBlockHydrated` 幂等）。水合失败有逐节点 `try/catch`，公式回退成 TeX 原文，代码回退成未高亮代码。
- **复制**：点击 Copy 复制原始代码文本（不是高亮后的 HTML），成功后按钮显示 `Copied` 并加 `is-copied` 约 1.4 秒；优先用 `navigator.clipboard`，不可用时退回隐藏 `textarea` + `execCommand('copy')`。语言标签显示的是小写语言名（别名会归一到实际高亮语言）。
- **没有预渲染**：解析结果里不会出现 KaTeX DOM 或 `hljs` 标记；这些只会在块靠近视口时出现。

### 目录与阅读统计

- 目录由 h1–h6 生成，按层级缩进（`v2-outline-level-1…6`）；标题里的公式以 `headings[].html` 中的惰性占位符渲染，面板打开时由 `hydrateMath` 用 KaTeX 排版（不把 Markdown 强调 / 链接标记嵌进按钮）。点击条目平滑跳转到对应块并闪一下目标块，同时立即把该标题标记为当前项，然后关闭目录。
- 当前标题由独立 `IntersectionObserver` 维护（观察带 `rootMargin: -8% 0px -82% 0px`，取最靠上的命中标题），**只有 id 真的变化时才 setState**；目录关闭时也会继续维护，重新打开直接定位到当前项。跳转动画期间目标标题保持激活，滚轮、触摸或翻页键会解除锁定。
- 没有标题时显示「此文档没有标题」，不渲染空列表；没有匹配或空查询有对应提示。
- 统计公式：`units = words + cjk`；`words` 是 ASCII 字母连续段（词内撇号如 `don't` 连成一个词，数字、连字符、标点会拆分）；`cjk` 统计 CJK 统一表意文字（每字 1 个）；`minutes = max(1, ceil(cjk / 350 + words / 220))`。统计只算可见正文（标题、段落、列表、表格、引用，含行内代码），**不计** frontmatter、围栏代码、块级公式、行内 TeX 与图片 alt。

### 全文查找

- `Ctrl/⌘+F` 或 `/` 打开查找面板并聚焦输入框；`/` 只在非输入状态下生效（不会抢聊天框、终端等的输入）；在宿主其他输入框里按 `Ctrl/⌘+F` 也不会被阅读器抢走。
- 输入即查找：`findMatches(blocks, query)` 对每个块的纯文本做**字面量、大小写不敏感、非重叠、从左到右**的匹配，查询首尾空白会被去掉；空查询不返回结果。正则元字符（`.`、`+`、`(`、`$`…）按普通字符处理，CJK 也能查。
- 搜索范围包括代码块原文与公式 TeX 原文，但**不包括** Markdown 链接目标地址与 HTML 属性；不匹配跨块短语。
- 面板显示全部命中数；结果列表最多渲染前 60 条（DOM 保护），其余仍可通过 Enter / 下一处逐条跳转；输入新查询自动跳到第一处。
- 跳转：点击结果会跳到对应块并闪烁，查找面板保持打开；`Esc` 关闭面板并把焦点还回顶栏按钮；点击面板外也会关闭。分屏时，快捷键与 `Esc` 只作用于当前聚焦（或最近操作）的阅读窗格，焦点也只回到同一窗格的对应顶栏按钮。

### 设置面板

- 主题卡片（4 套）、字号滑杆、行距滑杆、版心宽度滑杆、正文字体分段按钮、恢复默认。
- 每次修改即时应用（`buildCssVars` 输出 `--v2-*` 变量，直接作用于该实例的 `.v2-reader` 及其各个 portal 根节点，不写入共享的 `<html>`），并写入 `localStorage`；写入失败用 toast 明示，不会假装保存成功。分屏时切换其中一个窗格的主题，不会改动另一个窗格。

## 键盘与鼠标

| 操作 | 结果 |
| --- | --- |
| `Ctrl+F` / `⌘F` | 打开并聚焦文档查找（阅读器 / 面板 / 顶栏内；不抢宿主其他输入框） |
| `/` | 不在输入框时打开查找 |
| `Enter` / `Shift+Enter`（查找输入框内） | 下一处 / 上一处匹配，并跳转 + 闪烁目标块 |
| `Esc` | 关闭当前阅读窗格的面板；焦点回到同一窗格的对应顶栏按钮。没有面板打开时交给宿主处理（例如关闭预览） |
| 鼠标划选正文 | 选区旁出现「引用文本」胶囊；点击把引用插入当前会话对话框，`Esc` 或点击别处取消 |
| 点击顶栏：目录 / 搜索 / 主题 / 设置 / A−、A+ | 打开面板、轮换主题、打开设置或调整字号 |
| 点击目录项 | 跳到对应块、闪烁约 1.2 秒并关闭目录；平滑滚动跟随 reduced-motion |
| 点击搜索结果 | 跳到对应块并闪烁；查找面板保持打开，方便继续 Enter 步进 |
| 点击面板外 | 关闭面板 |
| 点击代码块 `Copy` | 复制原始代码，按钮短暂变为 `Copied` |

## 性能设计

完整的取舍见 [docs/DESIGN.md](docs/DESIGN.md)。要点：

1. **解析一次**：稳定的文本在 `useLayoutEffect` 中立即解析；流式更新走 160 ms 尾部防抖 + 420 ms 最大等待；相同文本复用解析缓存，Reader 也跳过未变化文本；全局复用一个 markdown-it 实例。
2. **块即虚拟化单位**：顶层 Markdown 块 → 878 个 `.v2-block` 包装器（每个里面是解析好的 HTML 字符串）→ `content-visibility: auto` + `contain-intrinsic-size: auto <估算>`。CSS 先按块类型给出基线估算（heading 56 / code 240 / math 96 / table 220 / list 120 / blockquote 120 / hr 40 px）；Reader 再按当前字号、行距、版心列宽和块内容（文字长度、代码行数、列表项数、表格行数）用 `estimateBlockHeight()` 算出更贴近真实高度的估算并内联到每个包装器，减少首次测量前的滚动条 / 进度漂移。在 436 KB 基准长文上，逐块估算给出的初始 `scrollHeight` 约 228.8k px，真实高度约 223.5k px（约 +2.4%），比纯类型估算接近得多。浏览器自己跳过屏幕外块的布局、绘制与命中测试；没有虚拟列表窗口、没有回收导致的白屏。
3. **按需、分片水合**：`IntersectionObserver`（根为宿主 scroller，`rootMargin: 600px 0px`）只把接近视口的块排队；滚动停下约 380 ms 后（静态打开立即）按当下视口位置重排队列，并以 ≤5 ms 时间片调用 `hydrateBlock`，屏幕内块优先于 overscan 缓冲，每个时间片最多水合一个含公式 / 代码的块；仅用户滚动输入（wheel / touch / 拖动滚动条 / 翻页导航键）会重置空闲计时，用户输入期间暂停，程序化滚动或锚定不阻塞水合；远处 194 个公式与 40 个代码块在首屏保持轻量占位。
4. **滚动零 React 状态**：被动 `scroll` → rAF → 直接写 `progressFill.style.transform`；`aria-valuenow` 只在整数百分比变化时改；没有 sticky 元素（顶部工具栏是 fixed portal），没有任何布局读取在滚动处理器里。
5. **当前章节稀疏提交**：独立 `IntersectionObserver` + 函数式 `setActiveId`，相同 id 返回旧值不触发渲染；目录是 fixed portal，该状态变化不会影响正文布局。
6. **浮层不占位**：进度条、顶部工具栏、目录 / 搜索 / 设置面板、toast 全部 `createPortal(…, document.body)` + `position: fixed`；`scripts/check.mjs` 会拒绝任何 `position: sticky` 或丢失 `content-visibility` 的回归。
7. **流式不闪空**：重解析提交前继续显示上一版块；切换文档时清理查询、高亮、面板、计时器等瞬时状态，不强制改动宿主滚动位置。

### 实测（bench-dev 最终基准）

环境：隔离 DSH Web（端口 59650）+ headless Edge 159、1440×900、3 次重复（18 次运行）、436,764 B 长文、0 页面错误；冻结构建 `lib/client.js` 1,149,060 B（sha256 `6fbfdf46…`）。原始结果：`bench/out/final-6FBFDF46/`；报告：[docs/BENCHMARKS.md](docs/BENCHMARKS.md)。

| 项目 | 最终实测 |
| --- | --- |
| 冷开（完整刷新） | wall 1,130 ms（含宿主启动）；795.5 ms 到阅读器 + 163 标题；settled 1,089 ms |
| 软开（宿主已加载，切回文档） | wall 497 ms；171 ms 到阅读器 + 163 标题；settled 462 ms |
| 5 s 原生滚轮 rAF p99 | burst 12.5 ms / rapid 12.5 ms / 打开大纲 burst 16.7 ms / rapid 15.5 ms；单轮 max ≤ 22.5 ms；>50 ms 帧 0；Long Task 0；LoAF 0（12 轮滚轮运行） |
| 阅读器 DOM 节点 | 3,003（水合后 3,340–3,548）；旧版约 40,000 |
| 水合 | 滚动进行中新增 0；停下后 11–17 次小切片（≤5 ms 预算、每切片 ≤1 个重块）；初始 `scrollHeight` 228,848 px（无逐块估算时 84,330 px） |
| 5 s 滚轮期间布局 | 42–48 次（`content-visibility` 揭示近视口块）；**未达到 SPEC ≤8 目标**；关闭 CV 的消融更差（9–10 次长任务、p99 66 ms），因此保留 CV auto；详见报告 |

**边界**：冷开 >600 ms（含完整宿主启动）未达 SPEC 首开目标，软开 462–497 ms 达标；打开大纲的 burst p99 中位 16.7 ms 略高于 <16 ms 拉伸目标（无长任务、无 >50 ms 帧）；滚动期布局次数高于 ≤8 是保留 `content-visibility: auto` 的代价（无长任务、无 >50 ms 帧）。功能验证（打开/计数、194 KaTeX、40 代码 + 复制、大纲、搜索、主题、设置、键盘、流式、水合等）的逐项结果与已知边界见 [docs/BENCHMARKS.md](docs/BENCHMARKS.md)，README 不重复；初测 57/59 中的 2 项失败已由复测 4/4 证实为测试用例假设问题（小文档未滚到代码 / 公式块、程序化 click 无用户激活），不是产品缺陷。

## 架构

```
content.text
  │  settled: immediate; streaming: 160 ms trailing / 420 ms max wait
  ▼
parseDocument(text) ──► blocks[{ id, index, type, html, text, level?, lang? }]
                        headings[{ id, level, text, html, blockIndex }]
                        stats{ words, cjk, units, minutes }
  ├─► BlockList (React.memo): 每块一个 .v2-block + dangerouslySetInnerHTML
  │      └─ IntersectionObserver (600px overscan) ─► hydrateBlock(el, block)
  │             └─ KaTeX / highlight.js / 语言标签 / Copy（每块一次，错误不外抛）
  ├─► headings ─► OutlinePanel（fixed portal）──► hydrateMath（打开面板时排版标题公式）
  ├─► stats ─► .v2-stats；findMatches(blocks, query) ─► SearchPanel + 跳转/闪烁
  └─► .v2-progress（fixed portal）：passive scroll → rAF → fill.style.transform
```

| 模块 | 职责 |
| --- | --- |
| [src/client/parser.js](src/client/parser.js) | `parseDocument` / `findMatches`：markdown-it、frontmatter 剥离、公式与代码占位、标题、纯文本投影、统计、查找 |
| [src/client/images.js](src/client/images.js) | 本地图片地址解析：相对路径按源文档目录拼接，经宿主 `/api/file` 加载；远程/data 图片保持原地址 |
| [src/client/hydrate.js](src/client/hydrate.js) | `hydrateBlock` / `hydrateMath` / `isBlockHydrated`：KaTeX（正文块与目录）、highlight.js core 语言、语言标签、Copy 按钮、错误降级 |
| [src/client/Reader.jsx](src/client/Reader.jsx) | 文档壳、解析调度、两个 IntersectionObserver、进度 rAF、跳转/闪烁、查找与键盘状态、进度条 portal |
| [src/client/ui.jsx](src/client/ui.jsx) | `FloatingDock`（顶部工具栏）、`OutlinePanel`、`SearchPanel`、`SettingsPanel`、`Toast`、`QuoteAction`（全部 fixed portal） |
| [src/client/settings.js](src/client/settings.js) | 4 套主题、默认设置、范围钳制、localStorage 安全读写、`buildCssVars` |
| [src/client/icons.jsx](src/client/icons.jsx) | 手绘 24 px 内联 SVG 图标（含引用图标），无图标依赖 |
| [src/client/vendor-css.js](src/client/vendor-css.js) | 水合后的 highlight.js token 配色（用 `--v2-syn-*` 变量适配主题），按需注入 `<style>` |
| [src/client/styles.css](src/client/styles.css) | 文章排版、主题、`content-visibility`、fixed chrome、响应式与 reduced-motion |
| [src/client/index.jsx](src/client/index.jsx) | 注册 `md/markdown` 文档查看器与 `sidebar.right.tab.document` 渲染器，导出 `Reader` |
| [src/index.js](src/index.js) | Host 侧空插件标记（name + 空 apply），无运行时逻辑 |
| [scripts/build.mjs](scripts/build.mjs) | esbuild：host 入口 `lib/index.js` 与包裹 CJS 的 `lib/client.js`（CSS 嵌入 `meta()`） |
| [scripts/check.mjs](scripts/check.mjs) | 零测试依赖的清单 / 构建 / 安全守卫 / CSS / 解析器 / 设置 / 文档检查 |

设计上的更多解释、失败模式与「为什么不这样做」见 [docs/DESIGN.md](docs/DESIGN.md)。

## 开发与验证

```sh
npm install
node scripts/build.mjs
node scripts/check.mjs
```

`node scripts/check.mjs` 需要 Node 24（使用内置 `node:assert`/`node:vm`/`node:test` 之外零测试框架；通过 ES module 直接导入 `parser.js`、`hydrate.js`、`settings.js`，所以运行前需 `npm install` 安装 markdown-it / katex / highlight.js）。它检查：

- **打包清单**：`package.json` 身份、`exports` 目标存在性、`files` 覆盖、npm scripts、`engines`、`cordis.patch.yml`、`dsh` bundle/client 注入、零运行时依赖、构建产物新鲜度；
- **构建产物**：`lib/client.js` 用 `vm.Script` 编译；在 `vm` 沙箱里执行 `window.__ModuleLoader__.load` 注册并取出内嵌 CSS 与 `src/client/styles.css` 逐字符比对；`lib/index.js` 作为 ESM 导入并断言导出；bundle 的外部 `require` 白名单；
- **架构守卫**：全仓库扫描禁止 `MarkdownText` / `dsh-client-ui-primitives` / `Shiki`；客户端源码 import 白名单（只允许本地模块与 react / katex / highlight.js / markdown-it，禁止 `@deepseek-ai/*`）；`position: sticky` 零出现；`content-visibility: auto` 与 8 类块基线估算值（含 0 px 锚点块），以及 Reader 的逐块高度估算（`estimateBlockHeight` / 内联 `containIntrinsicSize`）；固定定位的进度条 / dock / 面板 / toast；CSS 契约类与 reduced-motion；
- **解析器**：内联夹具（块序列、ID、标题 ID、公式 / 代码占位、任务列表、表格、链接 / 图片、转义、frontmatter、统计公式、字面量查找）与 436 KB 基准夹具（878 块、163 标题、40 代码块、194 个公式占位、58,153 词 / 265 分钟、`consensus` 1583 处 / `the` 4198 处等）；本地图片解析（相对 / 上级 / 百分号编码 / 中文目录 / 绝对路径 / 两种基址、远程与 data 放行、未解析时降级 alt、按文档目录区分缓存）以及 Reader 的 `useResource → absolutePath → imageContext` 接线；锚点（独立成行 / 紧跟列表 / 多锚点同行 / 标题与段落内嵌 / 大写、单引号、自闭合；`onclick`、`href`、`style`、非空 `<a>`、`<script>` 等仍转义；行内与围栏代码保持字面；hash-only 链接留在阅读器、外链与文件链接保留 `target="_blank"`）以及 Reader 的锚点点击委托、0 px 估算与 `#` 回到顶部接线；`findMatches` 大小写、非重叠、逐块、CJK、原文切片、snippet、代码 / 公式可搜索与链接目标不可搜索；目录标题 HTML（公式占位、原始 HTML 转义、强调扁平化、无预渲染 KaTeX）以及目录水合 / 划词引用公式还原（`data-v2-tex`、克隆块序列化、公式边界扩张）的静态检查；
- **设置**：`DEFAULT_SETTINGS` 精确值、四主题完整 token 与 WCAG AA 对比度、`buildCssVars` 变量、范围钳制、localStorage 往返、损坏 JSON / 抛错存储回退；
- **文档与资产**：README.zh.md / README.md / DESIGN.md 必要章节与本地链接可达、MIT LICENSE、自包含 36×36 的 icon.svg。

Reader 还暴露只读的 `window.__V2_BENCH__` 遥测（水合排队 / 时间片耗时、进度写入、滚动事件计数），供 `bench/` 与 devtools 读取，卸载时清理。

浏览器行为（真实 DSH Web、滚动 rAF、布局、交互、截图、流式、文档切换）由 `bench/` 下独立的隔离环境基准负责，不在 `check.mjs` 里假装测试。基准不会碰正在使用的 59723 会话。针对多窗格回归，`bench/scripts/verify-multipane.mjs` 会在隔离 DSH Web 中自动构造全屏双栏，逐项校验两栏顶栏 / 进度条 / 面板几何、主题与字号隔离、关闭标签与退出全屏后的重排，以及 Escape / 焦点恢复 / Ctrl+F 的实例归属；`--expect=bug` 用于确认它能识别旧版重叠缺陷。`bench/scripts/verify-layers-quote.mjs` 另外覆盖右侧栏收起/展开时的浮层隐藏与恢复、宿主设置弹窗下的层级和键盘让位，以及真实鼠标划词→原生引用→保留草稿→一次撤销与双栏引用归属。

## 数据、隐私与已知限制

- **全部本地**：插件自身没有网络请求、没有第三方服务、没有遥测；文档内容只在当前页面内存中解析与显示；阅读设置只写当前 profile 的 `localStorage`（`dsh.bmr.v2.settings`）。插件不直接读取、不修改源 Markdown 文件。
- **原始 HTML 不执行**：`html: false`，除纯空 `<a id/name="…"></a>` 外，尖括号与 & 一律转义；被识别的锚点只接受 `id` / `name` 属性，不能带 `href`、事件处理、样式或非空内容，也不能借它注入任意元素或属性。外链新标签页 + `noopener`；hash-only 链接由阅读器在当前窗格内滚动。本地图片的相对 / 绝对路径由宿主返回的 `absolutePath` 解析，并只能经已鉴权的 `/api/file` 路由加载；HTTP(S) 与 data 图片按常规浏览器方式加载。文档路径元数据未到、路径无法解析或传输方式不受支持时显示图片 alt 文本，不留下破图图标；这是“由浏览器直接解析相对 URL”与“完全禁用本地图片”之外的第三条路。
- **没有 v1 功能**：批注 / 高亮 / 选区问 Agent / 原位查找高亮 / 当前章节标签 / 自定义主题与字体全部不包含在 v2；顶部工具栏只提供目录、搜索、主题、设置与字号快捷控制（目录里的标题公式已支持）。目录和搜索结果只会跳转并闪烁目标块，不做正文内文本高亮。
- **查找边界**：字面量、逐块、非重叠；不支持正则与跨块短语；链接 URL 不参与；最多渲染前 60 条结果（总数与逐条跳转不受限）；结果列表只渲染前 60 条，超出部分通过 Enter / 下一处继续跳转。
- **性能边界**：冷开含宿主完整启动约 1.1 s（到阅读器约 0.8 s），软开约 0.5 s；5 s 快速滚轮期间 42–48 次 `content-visibility` 布局高于 SPEC ≤8 目标，但没有 >50 ms 的帧、Long Task 或 LoAF；关闭 CV 的消融更差，故保留 CV auto。详见 [docs/BENCHMARKS.md](docs/BENCHMARKS.md)。
- **按需渲染边界**：公式与代码在块进入视口前 600 px 观察带前是占位符；水合在用户滚动输入期间暂停，停下约 380 ms 后按 ≤5 ms 时间片（每个时间片最多一个含公式 / 代码的块）补齐，因此快速滚动时占位可能保持到停止后。缺少 `IntersectionObserver` 时不会水合（DSH Web 基于 Chromium，具备该能力）。`content-visibility` 的块高度在首次测量前使用逐块估算值（由字号 / 行距 / 列宽 / 内容量推导，通常很接近真实高度，但仍是估算），快速跳到未测量区域时滚动条或进度可能轻微归位；目录与查找跳转会在停下后校正一次。
- **解析在主线程**：单次解析是同步的 markdown-it；160 ms 防抖避免流式每个 token 都重解析，但极大的单次更新仍会在主线程花一次解析时间。没有 Worker。
- **语言与字体**：只内建 2 种正文字体、4 套主题；不做自定义字体 / 自定义底色；未知代码语言不高亮；复制依赖 clipboard 或 `execCommand` 降级；水合后才出现语言标签与 Copy 按钮。行内公式可跨同一段内的软换行；跨段请使用块级定界符。
- **文档类型**：只注册 `.md` / `.markdown`；YAML frontmatter 会被剥离（不显示原文）；没有脚注 / 目录 / mermaid / 通用 HTML 透传扩展（仅纯空 `<a id/name>` 锚点转为不可见跳转目标；其余原始 HTML 仍按文本转义显示）；数学定界符支持 `$…$`、`\(…\)`、`$$…$$`、`\[…\]`、Typora 多行 `$ … $` 块与常见 `\begin{equation}` / `align` 等环境；不支持整篇 `\begin{document}` LaTeX、`\newcommand` 宏定义、`\input` 或自定义宏包；除 mhchem 外未装载 physics / siunitx 等第三方宏包。
- **安装形态**：本地目录安装链接检出目录，重建后需让插件重载或刷新页面。插件管理页的 bundle 行使用包名与 `description` 作为回退显示（未导出 `./locale/*.json` 本地化元数据）；查看器标题为「精读 2」。

## 许可

[MIT](LICENSE) © 2026 Better Markdown Reading v2 contributors。
