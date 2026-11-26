<p align="center">
  <img src="icons/icon128.png" width="96" height="96" alt="指译 Pointra Logo" />
</p>

<h1 align="center">指译 Pointra</h1>

<p align="center">
  <strong>鼠标指哪翻哪，同时静默预翻后续段落——零延迟、低消耗、支持浏览器原生端侧离线的网页伴读扩展</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Manifest-V3-4f46e5?style=flat-square" alt="Manifest V3" />
  <img src="https://img.shields.io/badge/Build-Zero%20Build-10b981?style=flat-square" alt="Zero Build" />
  <img src="https://img.shields.io/badge/Engine-On--Device%20AI%20%2B%20OpenAI%20Compat-0ea5e9?style=flat-square" alt="Engine" />
  <img src="https://img.shields.io/badge/License-MIT-slate?style=flat-square" alt="MIT License" />
</p>

---

## 为什么做「指译 Pointra」？

传统整页翻译往往一打开网页就把侧边栏、页脚和根本不会看的段落全翻一遍——既浪费大量 AI Token，又容易把复杂网页的排版撑炸；而纯手动划词又太打断阅读心流。

**指译 Pointra** 走的是另一条路：**只在你视线停留的段落触发翻译，并在确认你正在阅读时，悄悄把下面 1~2 段提前译好藏在缓存里**。等你鼠标滑到下一段，译文 **0ms 瞬出**，同时相比整页翻译节省约 **80% ~ 95%** 的调用量。

---

## 核心功能

### 1. 0ms 体感预翻调度（Smart Lookahead）
- **指哪翻哪，不读不翻**：鼠标悬停触发（默认防抖 `260ms`，支持改为 `Alt / Shift / Ctrl + 悬停`），拖选文字时不误触，跳过导航栏、按钮、侧边栏与代码 Diff 区。
- **速度感知 + 提前偷跑**：检测鼠标减速意图自动缩短等待，并在 UI 展开前提前发起后台请求；滚屏停顿时开启「如影随形预热」，静默预翻视野内首段。
- **分语种隔离预翻**：单条未安装离线包的冷门语种评论不会连累整页已就绪语种（如 `en → zh`、`ja → zh`）的静默预翻。
- **跨标签页持久化缓存**：内置基于 IndexedDB 的全局缓存（最多 5,000 条 LRU），同段文本在不同标签页、甚至重启浏览器后依然 `0ms` / `0 Token` 直接命中。

### 2. 双引擎自由切换
- **端侧本地（默认 · 零成本 / 零联网 / 隐私不出本机）**
  - 原生调用 Chrome 138+ / Edge 148+ 内置的 `Translator API` 与 `LanguageDetector API`。
  - 弹窗内置多语种离线包管理（支持 `en / ja / ko / zh / fr / de / es` 按源语言查看状态与一键预下载）。
- **AI 极速接口（高质量精翻）**
  - 内置 **DeepSeek Flash、通义千问、Groq、Cerebras、Ollama 本地** 预设，并支持任意 OpenAI 兼容中转接口（每个预设独立保存 API Key）。
  - 支持 **「冷段端侧 20ms 秒出草稿 + AI 流式精修」** 混合模式。
  - 内置流式 `<think>...</think>` 清洗，使用推理模型时不会把思考过程泄露到译文框；自动适配服务端 `stream_options` 获取精确 Token 用量。

### 3. 反脆弱排版与沉浸交互
- **CSS 物理防重叠**：自动检测容器的 `overflow: hidden`、`line-clamp`、`grid`、`flex-row` 及悬浮定位——正文流中优雅嵌入段落下方，窄卡片/视频标题/Shorts 浮层则自动切换零排版跳动的 **悬浮气泡（Popover）**。
- **浮卡顺手关闭**：点击页面空白处立即关闭，鼠标离开锚点与浮卡后 `450ms` 自动收起（等待点击下载离线包时不会误关），也支持按 `Esc` 随时收起。
- **两种译文风格 & 明暗自适应**：提供 **「卡片框」** 与 **「极简纯文本」** 两种视觉风格，实时无损切换，自动识别所在元素背景明暗色。
- **复杂站点穿透 & 严格安全**：
  - 穿透多层 **Shadow DOM**（如 Bilibili 4 层评论区、新版 Reddit）及 **`iframe`**。
  - 支持 **划词「⚡ 释义」**（含 Shadow DOM 内选区，结合所在段落上下文精解生词术语）。
  - 行内 `<code>` 代码块占位符保护，避免翻译引擎破坏函数名、命令与变量。
  - 全链路严格 **零 `.innerHTML` / `outerHTML` / `insertAdjacentHTML`**，完美兼容 YouTube 等站点的 Trusted Types CSP 策略。
- **轻量可控**：支持按网站域名一键禁用；页面统计浮条（HUD）支持切换 **右下角 / 左下角 / 隐藏**，不遮挡视频小窗控件。

---

## 适用场景

| 场景 | 推荐配置 | 为什么好用 |
| :--- | :--- | :--- |
| **英文/外文技术文档、博客与论文网页**（MDN、GitHub README/Issues、Medium、Substack、arXiv 摘要） | `AI 极速接口`（DeepSeek Flash / Groq）+ `极简纯文本` + `静默预翻 1~2 段` | 只翻真在读的段落，省 80%+ Token；保护行内 `<code>` 不被译坏；连续往下读基本 0ms 瞬出 |
| **外网视频 & 社交评论区高频扫读**（YouTube 标题/评论/Shorts/Live Chat、Bilibili 多语评论、X、Reddit、Hacker News、Twitch） | `端侧本地` + `嵌入下方`（窄卡片自动转浮卡）+ `HUD 左下角或隐藏` | 零费用离线高速扫评论；穿透多层 Shadow DOM；标题与卡片自动弹浮卡不撑破布局 |
| **半自主外语阅读（查漏补缺）** | `Alt + 悬停` 或 `纯悬停` + `划词 ⚡ 释义` | 能看懂的直接读原文，遇到长难句指一下出译文，遇到生词划选结合段落语境秒懂 |
| **内网文档 / 邮件 / 隐私敏感页面** | `端侧本地` 或 `Ollama 本地` | 全程在本机推理，正文内容不上传任何第三方云端服务器 |

---

## 哪些场景还不可以使用（当前局限）

为了节省你的时间，以下场景**目前不支持或存在浏览器限制**：

1. **浏览器内置页与扩展商店页**
   - `chrome://`、`edge://`、`about:` 页面以及 Chrome Web Store / Edge Add-ons 商店页受浏览器安全沙箱限制，所有扩展均无法注入脚本。
2. **PDF / EPUB 电子书与本地文档阅读器**
   - 浏览器内置 PDF 查看器、Canvas 渲染的 PDF/文档、EPUB 电子书阅读器暂不支持段落抓取翻译。
   - 本地 `file://` 网页默认受扩展权限隔离，如需使用需在扩展详情页手动开启「允许访问文件网址」。
3. **视频内嵌双语字幕**
   - 目前专注网页正文、标题、简介与评论区伴读，暂不提供 YouTube / Netflix / Coursera 等视频播放器的实时双语字幕挂载。
4. **图片 / 漫画文字（OCR）与 Canvas / WebGL 画面**
   - 不包含光学字符识别（OCR），无法翻译图片内文字、漫画气泡、Figma 画布或游戏 Canvas 中绘制的文字。
5. **输入框边写边译 & GitHub PR 代码 Diff**
   - 插件主动跳过 `<input>`、`<textarea>`、`contenteditable` 富文本编辑器以及 GitHub 代码/Diff 表格（避免干扰打字与破坏代码阅读），暂不提供“输入框反译”功能。
6. **整页一键全量翻译与双语文档导出**
   - 产品定位是“按需焦点伴读”，暂不提供点击一下把整页几百段一次性全翻或导出双语 HTML/PDF。
7. **「端侧本地」引擎的环境限制**
   - 需要 **Chrome 138+** 或 **Edge 148+** 桌面端浏览器；旧版 Chromium、Firefox、Safari 及移动端暂不支持原生 `Translator API`（可改用「AI 极速接口」或本地 Ollama）。
   - 首次下载某语种离线语言包必须由用户手动点击授权，且依赖浏览器官方模型分发服务；在网络受限、磁盘空间不足或部分 Edge 区域策略下可能下载失败，此时建议切换至「AI 极速接口」或 Ollama 本地。
   - 端侧离线小模型更适合日常评论与资讯速读；对专业术语或文学润色要求极高的长难句，建议切到云端 AI 引擎。
8. **封闭 Shadow DOM (`mode: "closed"`) 与受限跨域 `iframe`**
   - 浏览器安全机制禁止扩展访问 `closed` 模式的 ShadowRoot；少数带严格 `Permissions-Policy` 的第三方跨域 `iframe` 可能阻止调用端侧 `Translator API`。

---

## 安装与使用（零构建，3 步即用）

本项目采用纯原生 HTML / CSS / JavaScript，无需 `npm install` 或打包构建：

1. 下载或克隆本仓库：
   ```bash
   git clone https://github.com/Anastakon/pointra.git
   ```
2. 打开 Chrome（`chrome://extensions`）或 Edge（`edge://extensions`），开启右上角的 **「开发者模式」**。
3. 点击 **「加载已解压的扩展程序」**，选择本仓库文件夹。

安装后点击浏览器工具栏的 **指译 Pointra** 图标，即可：
- 在「端侧本地」标签页选择源语言并预下载离线语言包，或切到「AI 极速接口」填入 API Key / 使用本地 Ollama；
- 点击 **「打开内置英文测试页」** 立即体验悬停翻译与 0ms 静默预翻。

---

## 项目结构

```text
pointra/
├── manifest.json         # Manifest V3 配置与模块化脚本注入顺序
├── core.js               # 纯逻辑核心（调度器、语种探测、跳过规则、代码占位符、<think> 清洗）
├── background.js         # Service Worker（OpenAI 流式代理、IndexedDB 跨标签页全局缓存）
├── content-local-ai.js   # 浏览器原生 Translator / LanguageDetector 模型池与分语种预翻守卫
├── content-dom.js        # 段落识别、多层 Shadow DOM 穿透与选区提取、CSS 物理防重叠检测
├── content-ui.js         # 内嵌译文框、自动浮卡、划词释义卡、HUD 与 Toast（严格零 innerHTML）
├── content.js            # 悬停防抖、速度感知、偷跑预热、SPA 路由监听与主调度编排
├── content.css           # 卡片框 / 极简纯文本 / 浮卡 / 明暗主题与 HUD 样式
├── popup.html / .css / .js # 扩展设置弹窗与多语种离线包管理
├── demo.html             # 内置英文交互体验页
├── icons/                # 16 / 48 / 128px 扩展图标
└── tests/core.test.js    # Node 原生单元测试（零依赖）
```

### 运行测试

需要 Node.js 18+（无第三方依赖）：

```bash
node tests/core.test.js
```

---

## License

[MIT](./LICENSE) © shiika
