---
description: "面向使用、维护或审查 B站视频总结面板的用户与维护者：右侧栏标签页，把一个 B站 链接变成带时间戳的字幕稿、Agent 撰写的总结与 Markdown 笔记。"
kind: "package-reference"
---

# bili-video-summary-panel

[English](README.md) | 中文

## 概述

`bili-video-summary-panel` 在 Harness Web UI 的右侧栏加了一个 **B站总结** 标签页，并为 Agent 提供四个 `vsp_*` 工具，两者共用同一套实现。用户粘贴 BV 号或链接；面板打开视频，读取 UP 主上传的字幕轨，没有字幕则下载音频并用本机 `faster-whisper` 转写；Agent 读字幕稿，再把带时间戳的总结写回面板。一个视频产生的全部内容——元数据、字幕稿、总结、追问、缓存的音频——都放在同一个缓存目录里，所以同一个视频不会重复转写，Host 重启后面板也能接着用。

针对目标用法——一个 20–40 分钟的 B站 视频——总结在面板里与可点击的字幕稿、内嵌的官方播放器并排显示，并可作为带时间戳链接的 Markdown 笔记导出。

## 目录

- [使用本包](#use-this-package)
  - [安装](#install)
  - [使用面板](#using-the-panel)
  - [配置](#configuration)
  - [安装与模型下载的代理](#proxy)
  - [依赖与缓存布局](#requirements-and-cache-layout)
- [理解实现](#understand-the-implementation)
  - [架构](#architecture)
  - [源码地图](#source-map)
  - [HTTP 路由](#http-routes)
  - [缓存数据](#cache-data)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
  - [系统提示词](#system-prompt)
  - [工具 schema 与结果](#tool-schemas-and-results)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

<a id="install"></a>
### 安装

```bash
dsh plugin --profile web add link:/绝对路径/video-summary-panel
```

首次安装后需要重启 Harness：标签页类型与 Host 路由都是启动即生效的贡献。用 `plugin_manager` 的 `install_bundle`、以包目录为 `target` 也能完成同样的步骤；本 bundle 声明了一个依赖 `mediabunny`（锁定 `1.62.0`）。

插件管理器无需激活 bundle 即可从 `locale/en.json`、`locale/zh.json` 与 `icon.svg` 读取本地化标题、描述和图标；`npm run check` 会校验这些导出、`files` 清单、JavaScript 语法与文档链接。

插件不假设 Harness 安装在哪里。profile bundle 不是 Harness 各包的依赖，因此运行时需要的包（`defineTool`、`undici`）靠**发现**定位——依次来自运行中的 `Context`、`DSH_INSTALL_ROOT`、`DSH_PROFILE_DIR`、插件目录、运行入口，以及 `PATH` 上的 `dsh` 可执行文件——而不是某个固定路径（ADR-0009）。

任何一次重启之后，用一条命令确认插件已生效（SDD-0010）：

```bash
npm run selfcheck
```

它报告四个面——Host 代次（`/status` 返回 200）、Agent 工具（bundle 行已启用且 `TOOL_NAMES` 声明了四个 `vsp_*` 名字——这是从磁盘读到的配置，不是实时绑定）、右侧栏标签页（客户端注入）与缓存（每个已存 `summary.json` 都能解析）——任一面失败即退出码 1。只有第一个面会与运行中的 Host 通信；实时绑定请用 `cordis_inspect_query` 的 `Tool.listTools`，在重启后新开的会话里确认。这里出现 404 说明正在运行的 Host 是旧代次：请重启 DSH，而不是去查插件；并且要开**新会话**，因为重启前开始的会话会保留它启动时的工具清单。

<a id="using-the-panel"></a>
### 使用面板

1. 打开右侧栏，选择 **+ → B站总结**，或从右侧栏的引导页选对应入口。
2. 粘贴 BV 号、`av` 号、`bilibili.com` 链接或 `b23.tv` 短链。`Ctrl+V` 粘贴后立即打开，手输后按 `Enter` 打开。
3. 点击 **开始转写**。有 UP 主字幕就直接使用；否则下载音频并在本机转写。进度、当前阶段和逐步累积的字幕会就地显示。
4. 点击 **让 Agent 总结**。提示词会排进当前会话；Agent 先调用 `vsp_transcript`，再调用 `vsp_save_summary`，面板在下一次轮询（每 6 秒）后显示总结。

面板包含五个页面：

| 页面 | 内容 |
|---|---|
| 一句话总结 | 一段结论、要点列表、章节卡片 |
| 字幕稿 | 内嵌官方播放器、可搜索的字幕、当前播放行高亮 |
| 追问 | 针对某一句的提问，带该句时间点保存 |
| 历史 | 打开或转写过的全部视频，最新在前 |
| 状态 | 环境安装状态、`ffmpeg` 与 `cookies.txt` 是否具备、安装与任务日志（点 **刷新** 更新） |

要点与章节卡片可跳转播放器；某一句可复制、就地追问，或发到对话里。**导出** 在浏览器支持时经 File System Access API 写文件，否则下载。

<a id="configuration"></a>
### 配置

行上的 `config` 在激活时读取一次。默认值适用于中文 B站 内容：

```yaml
- id: bili-video-summary-panel
  name: bili-video-summary-panel
  config:
    model: small            # faster-whisper 档位：base | small | medium
    language: zh            # 转写语言；英文视频设为 en
    # cacheDir: /data/vsp   # 缓存根目录；默认 ~/.dsh/bili-summary-panel
    # initialPrompt: ""     # 术语提示，例如产品名、人名
    # pipPackage: faster-whisper
```

以下环境变量由 Host 进程读取：

| 变量 | 作用 |
|---|---|
| `VSP_CACHE_DIR` | 缓存根目录，同时覆盖 `cacheDir` 与默认值。 |
| `VSP_PYTHON` | 转写时优先尝试的 Python；指向一个已装 `faster_whisper` 的解释器。 |
| `VSP_PROXY` | 安装与模型下载所用的代理；优先于插件自己的配置文件。 |
| `VSP_META_TTL_MS` | 缓存的 B站 元数据在重新读取前的有效时长（默认 `21600000`，即六小时）。 |

<a id="proxy"></a>
### 安装与模型下载的代理

当 `pip` 安装或 Whisper 模型下载过慢、被阻断时，给插件配一个代理。配置存放在插件**自己的文件**
`<缓存根目录>/config.json` 里，不改 Harness 的配置：

```json
{
  "proxy": { "url": "http://127.0.0.1:7890" },
  "modelEndpoint": "https://hf-mirror.com"
}
```

「状态」页编辑的就是这个文件：填入 `127.0.0.1:7890`（可省略协议，也接受
`http://user:pass@host:port`），点 **保存并探测** 保存并测试经该代理访问 `pypi.org`，
或点 **保存并用此代理安装** 保存后立即开始安装。原因码与行为细节见
[SDD-0001](docs/sdd/0001-style-provisioning-proxy.md)。

- **作用于：** 安装 `faster-whisper` 的 `pip` 调用，以及 worker 中 `huggingface_hub`
  的模型下载（环境变量 `HF_ENDPOINT`、`HTTPS_PROXY`）。
- **不作用于：** B站 元数据、字幕与音频下载，它们保持直连（ADR-0002）。
- **优先级：** `VSP_PROXY` > `config.json` > `HTTPS_PROXY` / `HTTP_PROXY` /
  `ALL_PROXY` > 直连。环境变量覆盖会在面板里标注出来。
- **生效时机：** 下一次安装。保存新值会让现有的虚拟环境失效，避免用改动前的
  wheel 缓存「假成功」；安装进行中不允许修改代理。
- **凭据：** 存放于 `0600` 权限的文件，面板显示时一律打码（`http://user:***@…`）。

<a id="requirements-and-cache-layout"></a>
### 依赖与缓存布局

| 依赖 | 用途 | 缺失时 |
|---|---|---|
| Node（Harness 自带） | 全部功能 | — |
| `PATH` 上的 `ffmpeg` | 快速音频转换 | 退回 `mediabunny` 在 JavaScript 中解码 |
| 带 `venv` 的 `python3` | 自动安装 `faster-whisper` | 退回下载 `micromamba` 的策略 |
| 缓存根目录下的 `cookies.txt`（Netscape 格式） | 需登录才能拿到的字幕与音频流 | 公开视频通常可用；不可用时面板会说明补救办法 |

缓存根目录（默认 `~/.dsh/bili-summary-panel`）存放索引、每个视频一个目录、`venv-py3/` 下的 Python 环境，以及 `models/` 下的 Whisper 模型。删除该目录即可回收空间，下次转写会重新准备环境。首次转写最慢：它要创建虚拟环境、安装 `faster-whisper`，并从 `hf-mirror.com` 下载模型。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

<a id="architecture"></a>
### 架构

- **一个服务，两个调用方。** `Service`（`service.mjs`）掌握 B站 访问、音频流水线、Python 环境、一次只跑一个任务的队列与 JSON 持久化。标签页经 `/dsh-bili-summary/*` 路由访问它；Agent 经 `vsp_*` 工具访问同一批方法。标签页自己不算字幕。
- **字幕优先，其次靠缓存。** `open()` 解析引用，元数据在六小时内直接信任（离线时回退到缓存），并列出字幕轨。`startTranscription()` 对已有缓存字幕稿的视频不再排队，除非显式 `force`，所以重新打开是零成本的。
- **字幕只整形一次。** `shapeCues()` 先在句读处切开过长的分段，再按字数占比分配每段时间，最后合并相邻且时间相接、上一句尚未收尾的碎片。合并遇到句末字符即停止——这就是为什么 1–2 秒一段的 ASR 结果读起来是句子而不是碎片。
- **环境准备是可观察的。** `ensurePython()` 依次尝试 `VSP_PYTHON`、此前创建过的 `venv-*`、`python3`。都没有 `faster_whisper` 时，它在 venv 中安装（`venv` 不可用时退回 `micromamba`），并把安装器的每一行输出实时写进状态页展示的任务日志。`status()` 会重新探测该环境，因此 Host 重启后也能正确报告就绪状态；状态页在点击 **刷新** 或开始转写时取新快照。
- **不写会话事件。** 面板按 BV 号维护自己的存储，刻意不追加会话事件：无法识别的实时事件类型会让 Session 无法重新打开。

<a id="source-map"></a>
### 源码地图

| 文件 | 职责 |
|---|---|
| [`index.mjs`](index.mjs) | Host 入口：构建 `Service`，注册工具与路由，把 `node:child_process` 交给服务。 |
| [`service.mjs`](service.mjs) | 任务队列、字幕稿流水线、字幕整形、总结与批注存储、Markdown 导出、`vsp_ask` 提示词组装。 |
| [`bili.mjs`](bili.mjs) | URL 与 BV 解析（含 `b23.tv`）、元数据与章节、字幕发现与下载、DASH 音频直链、`cookies.txt` 解析、缓存根目录。 |
| [`audio.mjs`](audio.mjs) | 带进度的流式音频下载、`ffmpeg` 转换，以及 `mediabunny` 解码重采样兜底。 |
| [`python.mjs`](python.mjs) | Python 发现与探测、venv 与 `micromamba` 安装、命令执行器。 |
| [`transcribe-source.mjs`](transcribe-source.mjs) | 以字符串形式保存的 worker 脚本；Host 每次转写前写入缓存。可读版本见 [`transcribe.py`](transcribe.py)。 |
| [`tools.mjs`](tools.mjs) | `vsp_status`、`vsp_transcript`、`vsp_save_summary`、`vsp_ask`，以及 `harnessModuleSearchPaths()` / `loadHarnessModule()`——所有 Harness 包的定位入口（ADR-0009）。 |
| [`proxy.mjs`](proxy.mjs) | 插件配置文件：代理解析、打码、优先级、pip 参数、worker 环境、可达性探测。 |
| [`routes.mjs`](routes.mjs) | 面板的十个路由。 |
| [`client.js`](client.js) | 浏览器半边：注册标签页类型、渲染面板、桥接播放器、轮询任务与总结状态。 |
| [`test/contract.test.mjs`](test/contract.test.mjs) | 离线契约测试；运行 `node --test test/`。 |
| [`test/sdd-proxy.test.mjs`](test/sdd-proxy.test.mjs) | SDD-0001 的可执行规格，每条验收标准对应一个测试。 |
| [`docs/adr/`](docs/adr/README.md) | 上述选择的架构决策记录。 |

<a id="http-routes"></a>
### HTTP 路由

全部路由都在 `/dsh-bili-summary` 下精确匹配，返回 JSON。失败时为 `{ "ok": false, "error": "<message>" }`，状态码 400。

| 路由 | 方法 | 输入 | 结果 |
|---|---|---|---|
| `/status` | GET | `?input=`（可选） | `pythonReady`、`pythonVersion`、`provisioning`、`provisionLog`、`ffmpeg`、`model`、`cacheRoot`、`cookies`；带 `input` 时另返回 `videoId`、`title`、`page`、`pages`、`totalPages`、`transcribedPages` |
| `/open` | POST | `{ input, page? }` | `{ meta, transcript, summary, notes }`；`meta` 带 `pages`、`page`、`pageTitle`、`pageDuration` |
| `/history` | GET | — | `{ videos: [{ videoId, title, owner, cover, duration, updatedAt }] }` |
| `/transcribe` | POST | `{ input, page?, force? }` | `{ job }`（已有缓存字幕稿时直接返回已结束的快照） |
| `/transcript` | GET | `?videoId=&maxCues=` | 面板渲染所用的有界、分 P 视图，与 `vsp_transcript` 返回的形状一致 |
| `/job` | GET | `?videoId=` | `{ job }` 或 `{ job: null }` |
| `/notes` | GET / POST / DELETE | `?videoId=`、请求体、`?noteId=` | `{ notes }`、`{ note }`、`{ ok }` |
| `/reveal` | GET | `?videoId=` | `{ reveal: { videoId, at } \| null }`；带查询参数时同时为面板标记该视频 |
| `/proxy-prefs` | GET / POST | — / `{ proxy?, modelEndpoint? }` | `{ config }`：有效代理及其 `source`、`masked`、`editable`，加 `modelEndpoint` |
| `/proxy-test` | POST | `{ proxy? }`（未保存的值优先） | `{ ok, reached, ms, proxy, error? }` |
| `/export` | GET | `?videoId=` | `{ markdown }` |

任务运行期间浏览器每 1.2 秒轮询 `/job`，每 6 秒轮询 `/notes`（尚无总结时还轮询 `/open`）；没有额外的流式通道。

<a id="cache-data"></a>
### 缓存数据

```
<cacheRoot>/
  index.json                     最新在前的历史，最多 500 条
  config.json                    插件自己的配置（代理、模型端点），权限 0600
  cookies.txt                    可选，Netscape 格式，每次请求读取
  transcribe.py                  worker 脚本，每次转写前重写
  venv-py3/                      准备好的 Python 环境（或 mamba/env/py311）
  models/                        faster-whisper 的 download_root
  videos/<BV>/                   视频号中 [0-9A-Za-z_] 以外的字符替换为 _
    meta.json                    元数据、章节、字幕轨列表、fetchedAt
    transcript.json              { source: "subtitle" | "asr", cues: [{ start, end, text }] }
    summary.json                 { overview, points, chapters, model, createdAt }
    notes.json                   [{ id, start, end, quote, question, answer, kind }]
    media/                       audio.m4a 与 audio-16k.wav 中间文件
```

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- 本包实现的右侧栏标签页契约——`@deepseek-ai/dsh-client-ui-sidebar-right`（位于 Harness 安装目录：`node_modules/@deepseek-ai/dsh-client-ui-sidebar-right/README.zh.md`）：标签页类型、`sidebar.right.pane.tab` 席位与引导页。
- 工具定义与 schema 规则——`@deepseek-ai/dsh-tools`（安装目录内 `README.zh.md`）；模型收到的 schema 见[工具 schema 与结果](#tool-schemas-and-results)。
- Host 路由载体——`@deepseek-ai/dsh-host-webserver`（安装目录内 `README.zh.md`）。
- 本包遵循的 Harness 插件编写规则——`cordis-plugin-development` 技能：只用主题 token、不导入 Client 包、每一处注册都由 effect 持有。
- 本包为什么长这样——[`docs/adr/`](docs/adr/README.md)：七条简短决策记录，分别关于共用服务、字幕优先转写、缓存、用路由而非事件、Agent 撰写总结、样式边界、安装代理的作用范围。
- 功能规格与验收记录——[`docs/sdd/`](docs/sdd/README.md)（索引）：SDD-0001 代理、SDD-0002 `av` 19 故障、SDD-0003 多 P 与字幕限流（已验收）。
- 当前进展与下一步——[`docs/HANDOVER.md`](docs/HANDOVER.md)。

-----

<a id="model-experience"></a>
## 模型体验

### 系统提示词

<a id="system-prompt"></a>

#### 模型看到的内容

不添加任何内容。本包不注册提示词章节，也不注册上下文：工具自我描述；用户点击 **让 Agent 总结** 时，面板把总结用的提示词作为普通用户消息写进对话。

#### Token 影响

固定成本为零。每次由面板触发的请求会增加一条简短的用户消息，指出视频号与要用的两个工具。

#### KV Cache 影响

提示词前缀不变，因此不引入缓存失效。

### 工具 schema 与结果

<a id="tool-schemas-and-results"></a>

#### 模型看到的内容

| 工具 | 参数 | 结果 |
|---|---|---|
| `vsp_status(input?)` | 可选的视频引用 | JSON：环境是否就绪、模型、缓存根目录；带 `input` 时另返回分 P 列表与已转写的分 P |
| `vsp_transcript(input, page?, transcribe?, start?, end?, maxCues?)` | 视频引用、要读取的分 P、"缺失即转写"开关、时间窗、字幕条数上限（默认 400，最多 2000） | Markdown 文本：标题与 UP 主、`Part n/N «标题» · 本 P … · 全集 …` 行、分 P 列表、B站 章节、`[mm:ss] 文本` 字幕行，以及仍有余量时的 `nextStart: <秒>` |
| `vsp_save_summary(input, overview, points?, chapters?)` | `overview` 必填；章节为 `{ start, title, summary? }`，且 `additionalProperties: false` | JSON：`{ ok, videoId, title, chapters, points }` |
| `vsp_ask(input, question, quote?, start?, end?)` | `question` 必填；可选选中句与时间窗 | Markdown 文本：由该段字幕构造的有据提示词 |

每个工具主体都通过 `jsonSafe(...)` 返回，保证是无损 JSON：Harness 会拒绝取值为 `undefined` 的自有属性，而 `JSON.stringify` 会把它丢掉——所以缺失必须是缺少该键，而不是键值为 `undefined`。同一个净化器也会规整 `-0`、稀疏数组与 `BigInt`，它们同样会被校验拒绝（SDD-0005）。

`vsp_transcript` 可能等待整次转写，协作超时为一小时。视频没有字幕稿且 `transcribe` 为 `false` 时，它返回只含元数据、并说明情况的结果，而不是报错。它一次只处理一个分 P：`page` 指定分 P（粘贴带 `?p=3` 的链接会自动选中 P3），每个分 P 独立缓存，结果超过 `maxCues` 时以 `nextStart` 结尾，用 `start: nextStart` 继续读取。

#### Token 影响

章节起始时间保留字幕本身的精度（字幕在 `186.12` 就存 `186.12`，不会取整为 `186`），所以章节始终指向它所概括的那一行；显示标签与 `?t=` 深链也随之对齐（SDD-0006）。

四个工具的固定 schema 成本，加上每次 `vsp_transcript` 返回的字幕文本——30 分钟视频大约是 8–15 千字符的字幕行。`maxCues`（默认 400）为单次返回设上限，后续只关心某一段时再用 `start`/`end` 进一步收窄。

#### KV Cache 影响

插件启用期间 schema 稳定。字幕结果追加在可复用前缀之后，不会使更早的条目失效。

-----

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

以下是当前约束，不是待办清单。

- **没有总结编辑器。** 总结只在 Agent 用 `vsp_save_summary` 写入时存在；面板只负责展示、跳转和导出，不能编辑。
- **`vsp_ask` 返回提示词而非答案。** 该工具交出有据的提示词，由发起调用的 Agent 在自己的轮次里作答。面板把它呈现为 **在对话中问**；没有独立的答题模型，路由层的 `/ask` 是被有意移除的，而不是另造一条答题通道。
- **转写串行执行。** 每个 Host 进程同时只跑一个任务；第二个请求排在后面。
- **仅用 CPU。** worker 以 `compute_type="int8"` 在 CPU 上运行 `faster-whisper`。GPU 解码与多视频批处理都延期。
- **多 P 视频按「一次一个分 P」处理。** 所有分 P 都会列出，每个界面都标明当前是哪一个（`Part n/N`），`page` 可切换分 P，每个分 P 各自保留字幕稿、总结与历史记录。目前缺的是相反方向：没有「一键合并全部分 P 成一份字幕稿 / 一份总结」的功能——这是 [SDD-0003](docs/sdd/0003-style-multi-part-videos.md) 明确列出的非目标（N1）。
- **首次环境准备依赖可用的 PyPI 通路。** 它先试默认源，再直连 `pypi.org`；网络慢或受限时，请配置[代理](#proxy)，或把 `VSP_PYTHON` 指向现成的解释器。
- **`micromamba` 兜底策略不跟随代理。** 它的本体下载是不支持代理的普通 `fetch`，面板会如实记录代理状态而不假装生效；走代理的是 venv 策略。
- **不支持 SOCKS5。** 只接受 HTTP(S) 正向代理（SDD-0001）。
- **`av` 固定低于 19。** `av` 19 改动了 `av.open()`，faster-whisper 1.2.1 解码时会抛 `TypeError: open() got an unexpected keyword argument 'metadata_errors'`；转写依赖已写成 `faster-whisper "av<19"`（可用 `pipPackage` 覆盖）。已用 `av >= 19` 建好的环境会被判定为未就绪并自动重装（SDD-0002）。
- **长时间运行的 worker 可能被运行时拒绝。** 若 Host 进程报「无法把子进程管道交给 HTTP 服务」（io_uring 报错），请用 `UV_USE_IO_URING=0` 启动 DSH。这只是对一个已报故障的假设，**不是已确认原因**——真正的根因是上面的 `av` 版本不匹配。
- **本地化是内部的。** 标签页从自己的 `COPY` 表按当前 locale id 取文案，没有注册 `locale` 命名空间字典。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注不具权威性；当前状态以 [`docs/HANDOVER.md`](docs/HANDOVER.md) 为准。目前的验证：`npm test`（108 项离线测试，12 契约 + 96 SDD，覆盖代理优先级与打码、探测确实经代理、worker 环境隔离、`av` 就绪判定、字幕流水线、分P 披露、字幕返回限流、下载完整性校验、面板与 Host 之间每一处分P 身份往返、以 Harness 自带校验判定的工具输出无损性，以及章节时间精度），**13 个视频/分 P 的真实转写**（全部为 `source: asr`，从 30 条字幕的短片到 **176 条字幕、27 分钟、覆盖率 99.9%** 的长分 P），9 次真实的 `vsp_save_summary` 写回，`ffmpeg` 转换，代理文件优先级实测，以及运行中的 Host 正常提供分 P 感知的 `/transcript` 路由且返回中不含 `undefined` 键。一次**经已配置代理**的真实隔离安装（243 秒：venv + faster-whisper + `av<19`）。面板已由用户分别在浅色与深色主题下查看（含分P 选择器），Agent 总结链路也已端到端跑通。重启自检 `npm run selfcheck`（SDD-0010）已实现并有 9 项测试覆盖。**尚未验证：** 点击字幕后站内播放器是否跟随跳转——没有任何会话记录过成功或失败。其余待办见 [`docs/HANDOVER.md`](docs/HANDOVER.md) §4。

写这份文档前修正了两处实现与早先描述不符的地方：删掉了形同虚设的 `/save` 路由与 `/diagnostics` 路由（总结只经 `vsp_save_summary` 写入）；`status()` 现在会重新探测已准备好的 Python，使就绪状态在 Host 重启后依然正确。

发布检查：`npm run check`（语法检查与文档链接检查）、`npm test`，然后重装 bundle，并用 `cordis_inspect_query` 确认标签页与四个工具。

</details>
