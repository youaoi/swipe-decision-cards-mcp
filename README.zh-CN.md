# swipe-decision-cards-mcp（决策卡片）

[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [한국어](README.ko.md) | [Changelog](CHANGELOG.md)

![swipe-decision-cards-mcp](./assets/cover.gif)

**AI 把需要决策的事项存成卡片，人在有空时滑动回答。**

一个 MCP 服务器加一个小型 Web 应用。AI agent 需要你做判断时，不是停下对话等待，而是创建一张卡片。你在手机上回答：右滑批准，左滑否决，上滑查看详情。

> **与 [Tailscale](https://tailscale.com/) 搭配使用会非常方便。** 在电脑和手机上安装后，执行 `tailscale serve` 并把得到的 URL 传给 `--web-url`，无论身在何处都能通过 HTTPS 回答卡片。页面不会公开到互联网，只有你的 Tailscale 网络中的设备可以访问。步骤见[在手机上打开](#在手机上打开)。

![演示：滑动回答决策卡片（英文界面）](./assets/demo.gif)

![流程：AI 创建卡片 → 收到通知 → 滑动 → AI 读取回答](./assets/flow.png)

![界面](./assets/screens.png)

## 支持的语言

| 语言 | 代码 |
| --- | --- |
| 简体中文 | `zh-CN` |
| English（英语） | `en` |
| 日本語（日语） | `ja` |
| 한국어（韩语） | `ko` |

界面、通知、错误信息、固定规则，以及创建方针和理由选项的初始值都使用所选语言，并会要求 AI 用该语言书写卡片。中文和韩文翻译尚未经母语者校对，欢迎指正。

语言按以下顺序决定：“设置”页面的选择 → `--lang` / `CARDS_LANG` → `LANG` → 英语。

---

## 理念

1. **“Yes” 永远是预测的回答。** AI 先预测你会怎么回答，让 *Yes* 对应该预测来提问，多数卡片一次滑动即可完成。
2. **一张卡片一个决定，一眼能读完。** 中文和日文的标题 30 字、问题 160 字、理由 60 字（韩语为 1.5 倍，英语为 2 倍）。长说明放在详情页。
3. **不是简单的是或否，也有去处。** 附条件批准、写明理由否决、退回（“前提不对”）、搁置，以及并排对比图片、视频、音频、文本差异或多个方案的对比决策卡片（`kind: "compare"`）。
4. **用颜色区分项目。** 每个项目有自己的颜色、写作方针和理由选项。
5. **降低安全性的功能默认关闭。**

---

## 运行要求

- Node.js 24 或更高版本
- 若要在手机上回答，需要一种只有你的设备能访问这台电脑的方式，例如 [Tailscale](https://tailscale.com/)

运行时依赖为 `@modelcontextprotocol/sdk`、`@simplewebauthn/server`（通行密钥）、`uqr`（二维码）和 `web-push`（Web Push）。数据用 `node:sqlite` 保存在 SQLite 中（每个项目一个文件）。

## 快速开始

```bash
openssl rand -hex 32 > api.key && chmod 600 api.key
npx -y swipe-decision-cards-mcp --api-key-file ./api.key --lang zh-CN
```

如需从源码运行，请 clone [本仓库](https://github.com/youaoi/swipe-decision-cards-mcp)，执行 `npm ci`，并将本 README 中的 `npx -y swipe-decision-cards-mcp` 替换为 `node bin/cli.mjs`。

- MCP：`http://127.0.0.1:8792/mcp`
- Web 界面：`http://127.0.0.1:8793/`

如果 API 密钥文件不存在或其中没有密钥，服务器不会启动。

这里的 shell 命令适用于 macOS 和 Linux（未在 Windows 上测试）。没有 `openssl` 时，可以用下面的命令生成密钥文件：`node -e "require('fs').writeFileSync('api.key', require('crypto').randomBytes(32).toString('hex'))"`

### 连接 AI agent

Claude Code：

```bash
claude mcp add --transport http swipe-decision-cards http://127.0.0.1:8792/mcp \
  --header "Authorization: Bearer $(cat api.key)"
```

任何支持带 Bearer 令牌的 Streamable HTTP 的 MCP 客户端都可以使用。连接后，请按下一步安装技能。

### 告诉智能体何时使用

卡片的写法由服务器告诉智能体。**何时使用**由你按项目决定。回答卡片并不会唤醒智能体，它会在下次查看时读取回答。

#### 安装全局技能（推荐）

技能只需安装一次，所有项目共用：

```bash
npx skills add youaoi/swipe-decision-cards-mcp --skill decision-cards -g
```

然后在每个要使用卡片的项目中运行 `/decision-cards setup`（也可以说“设置决策卡片”）。智能体会给出项目名的建议，并展示要写入 `AGENTS.md` 或 `CLAUDE.md` 的内容，得到你的同意后才写入。之后无论在哪个文件夹、工作树或智能体中，都会使用同一个名称。没有设置的项目不会使用卡片。

建议的名称取自 `origin` 的仓库名，因此工作树和另外的克隆也会得到相同的名称。要在某个项目中停用卡片，请删除从 `<!-- decision-cards:start -->` 到 `<!-- decision-cards:end -->` 的内容，包括这两行。

如果在 `~/.claude/CLAUDE.md` 等全局文件中写了决策卡片的规则，请先设置要使用卡片的项目，再删除这些规则。只要规则还在，所有项目都会使用卡片。

#### 不使用技能（写在仓库的 `CLAUDE.md` 或 `AGENTS.md` 中）

请把 `my-app` 换成自己的项目名。如果项目还不存在，请让智能体用 `update_project` 创建。

```markdown
## 决策卡片（swipe-decision-cards MCP）

需要我做决定时，不要在对话里停下来等待，而是在项目 `my-app` 中创建卡片。

- 需要建卡：选择方案、确认需求、发布、删除或付费之前的批准
- 使用 `kind: "compare"`：对比图片、视频、音频、文本差异或多个方案（每卡一问，相关卡片使用相同 `tag` 分组）
- 不需要建卡：自己查一下就能知道的事、很容易撤销的小决定
- 正在对话、我能马上回答的确认，直接在对话里问
- 这些工具不可用时，在对话里询问。不得省略批准

### 自主工作时（长时间任务、/goal、/loop）

假设我没有在看屏幕。不要默默决定，也不要停下来等待。

- 可以撤销但返工费事的决定（设计、文案、界面等）：创建卡片，按你预测的回答先行推进，并让改动便于撤销（例如单独提交）
- 无法撤销的操作（删除、发布、付费、向外部发送）：创建 `risk: high` 卡片，批准之前不执行。期间做其他工作
- 如果剩下的工作都在等回答，告诉我在等哪些卡片，然后结束。不要为了达成目标而执行未批准的操作

### 读取回答

在任务间隙和重新开始时，用带 `project` 和 `unread: true` 的 `list_cards` 查看（不要短间隔反复查询）。

- 被拒绝（`approved: false`）：不要执行。如果已先行推进，撤销改动
- 带条件（`has_conditions`）：用 `get_card` 读取条件并遵守
- 选择/对比（`choice` / `compare`）：读取 `verdict.selected`（`compare` 同时查看 `selected_labels` 和 `selected_meta`）
- 退回（`returned`）：用 `reply_card` 回复
- 搁置（`hold`）：不要推进。事情已处理完或不再需要时关闭
- 按回答处理完后，关闭卡片（`update_card` 的 `close_reason`）
```

如果用目标驱动智能体工作（如 `/goal`），请在目标中写明结束方式，以免等待回答被当作未完成的工作：

```text
/goal 所有测试通过。如果剩下的只是等待决策卡片的回答，列出这些卡片后即可结束。
```

### 在手机上打开

```bash
tailscale serve --bg --https=8445 http://127.0.0.1:8793
npx -y swipe-decision-cards-mcp --api-key-file ./api.key --web-url https://<machine>.<tailnet>.ts.net:8445
```

Web 界面只接受发给 `localhost` 和 `--web-url` 所指主机的请求。通行密钥绑定到一个主机名：指定 `--web-url` 后，在本机上也请用该网址打开（打开 `localhost` 会跳转过去）。`--web-url` 必须是带主机名的 `https` 网址，或 `localhost`。

---

## 使用通行密钥登录

Web 界面需要用通行密钥（Face ID、Touch ID 等）登录。

**注册第一台设备**：在运行服务器的电脑上执行下面的命令，在页面上输入显示的 6 位注册码（5 分钟内有效，仅可使用一次）。

```bash
npx -y swipe-decision-cards-mcp auth code    # 如果启动时指定了 --data-dir，请加上同样的参数
```

把注册码输入到页面上。当 `--web-url` 为 `https` 时，给 `auth code` 指定同样的 `--web-url`（或 `CARDS_WEB_URL`），还会显示二维码。用手机相机扫描后，会打开已填好注册码的注册页面，点按“创建通行密钥并注册”即可。加上 `--open`，二维码会在浏览器中放大显示（打开一个只有你能读取的临时文件，10 秒后删除）。

在没有任何已注册设备期间，AI agent 提交的卡片和项目仍会被接收，MCP 的返回内容会让 AI agent 请你执行 `auth code`。注册码和二维码不会通过 MCP 或通知发送，页面 API 只返回给已登录的设备。

只有在没有任何已注册设备时，`auth code` 才会给出注册码。添加更多设备时，请在已登录设备的“设置”中点按“添加其他设备”。页面会显示操作步骤、二维码和发送网址的按钮（隔空投送、信息或复制），点按“取消”可让注册码失效。签发注册码的通知只包含不带注册码的网址。同一 Apple 账户的设备可以直接用同步的通行密钥登录。

**如果所有设备都丢失了**：`npx -y swipe-decision-cards-mcp auth reset` 会删除已注册的设备和登录状态（卡片和设置保留）。然后再次执行 `auth code`。Slack 登录状态和推送通知订阅也会一并删除。

| 模式 | 要求 |
| --- | --- |
| `--auth on`（默认） | 每台设备登录一次。有效 30 天，使用时顺延，最长 90 天 |
| `--auth strict` | 此外，批准重要卡片、在页面上修改与安全相关的设置（创建方针、暂停、通知、免打扰时段）、添加或删除设备时，每次都需要通行密钥。无法滑动批准重要卡片，也无法在 Slack 中批准 |
| `--auth off` | 无需登录。有风险，见下文 |
| `--auth slack` | 用 Slack 登录代替通行密钥。登录有效 24 小时，能看到和能做什么由 Slack 中的角色决定（[docs/slack.md（英文）](docs/slack.md#6-logging-in-to-the-web-ui-with-slack---auth-slack)） |

**AI 发起的设置变更**：在 `on` 和 `strict` 下，AI 通过 MCP 修改暂停、通知、创建方针、免打扰时段，或开启重要卡片的滑动批准时，不会立即生效，而是作为“设置变更请求”显示在页面上。“变更前 → 变更后”的内容由服务器生成，批准后才生效。`slack` 下同样如此，且只有管理员可以批准。

**提醒**：注册或删除设备、重置、签发注册码会一直显示在页面上，直到你确认，同时通过 `CARDS_NTFY_URL` 发送通知。这些提醒和变更请求不受通知开关、项目暂停和免打扰时段的影响。

---

## 回答方式

| 手势 | 键盘 | 结果 |
| --- | --- | --- |
| 右滑 | → | 批准（AI 预测的回答） |
| 左滑 | ← | 否决 |
| 上滑 | ↑ | 详情和附件，可附理由回答 |
| — | ⌘/Ctrl+Z | 撤销（默认 5 秒内） |

一开始滑动，卡片就会被颜色覆盖并显示该选项的名称（例如“实现”／“暂不”）。每个手势也都有对应按钮，动作相同。

- 回答立即保存，5 秒后（可用 `--undo-seconds` 改为 0–60 秒）生效。生效前 AI 看不到。修改回答期间 `verdict.changing` 为 `true`，AI 不应执行，应重新读取
- `risk: high` 的卡片、`kind: "compare"`（对比决策卡片），以及内容超出屏幕的卡片，需要在详情/对比视图中批准
- `kind: "compare"` 每卡一问，支持并排对比图片、视频、音频或文本方案（基准参考、`focus_box` 等倍裁剪、全屏对比查看器（并排／滑动对比）、盲测模式、对比维度表和行级差异）
- 图片可以在全屏查看器中放大：点按附件图片，或在任意图片上双指张开即可打开。用双指、双击或滚轮缩放，拖动平移；对比的两张图片在滑动对比中也一起移动。页面本身无法用双指缩放，文字大小请在设置中选择（按设备保存）。点按下方的倍率标签，会按 1、2、4、8 倍、最大的顺序切换，再回到整张显示。
- 音频（wav、mp3、m4a、ogg）候选可以试听对比：波形在同一时间轴上排列，切换候选时保持播放位置，拖选的区间可循环播放，默认统一音量（卡片可用 `match_loudness: false` 关闭，也可在画面上切换）。可在同一画面直接选择。其他卡片附带的音频可直接播放
- 视频候选在同一全屏查看器中对比：并排或滑动对比时同步播放，支持定位、逐帧、0.25～2 倍速、缩放，并可选择播放哪一侧的声音
- 指定 `--allow-embeds` 后，可以在卡片中查看 Figma 和 Canva 设计（`embeds`，对比卡片用 `embed_url`）。点按“显示”后全屏加载。非公开的 Figma 需要登录查看；Canva 只能显示已公开的设计（非公开的请用“在应用中打开”或附上图片）。短链接（`canva.link`）只能在应用中打开。批准之后设计仍可能变化
- 回答页面会显示 AI 是否读过每条回答。AI 用 `get_card` 取得后即为已读（`list_cards` 和 `wait` 不计）。修改回答后会变回未读。给 `list_cards` 传 `unread: true` 只返回未读的卡片
- 指定 `--t3-cli` 后，当没有待回答的卡片且还有未读回答时，卡片标签页会显示“**通知 AI 已回答**”。它会把未读卡片的 ID 发送到提问的 T3 Code 线程（卡片的 `t3_thread`）。正在等待回复或已归档的线程不会发送，同一回答 10 分钟内不会重复发送。在回答还可以撤销期间，按钮会显示“**确定并通知 AI**”。按下后回答立即确定，即使发送失败也无法撤销。仅当 T3 Code 与本服务器在同一台电脑上运行时可用
- 附理由或备注的批准会标记 `has_conditions: true`
- 用“发送”左侧的按钮，每次回答最多可附 4 张图片（PNG、JPEG、GIF、WebP）。浏览器会将长边缩小到 1024px（可用 `--answer-image-edge` 修改），位置信息等 EXIF 会被去除。`get_card` 以 MCP image 的形式把图片交给 AI（修改回答期间不提供）。附图片的批准视为有条件（`has_conditions`），`gate` 不会执行命令。只能在网页界面附图，不能从 Slack 附图
- “其他”会把卡片退回给 AI（`returned`），或搁置（`hold`）
- 搁置或退回的卡片，可以在列表或详情中用“**关闭卡片**”结束。回答不会改变，因此既不是批准也不是拒绝（AI 看到的是 `status: closed`、`approved: false`）。可以在按下后立即撤销，也可以之后在详情中恢复。在可撤销时间内关闭时，回答会立即生效。已关闭的卡片不再包含在未读回答的通知中

## 卡片类型（命令、数值、日期时间、排序、差异）

除 `yesno`、`choice`、`compare` 外，还有以下 `kind`。这些类型都必须提供 `yes_label`、`no_label` 和 `yes_reason`，左滑为否决。

| `kind` | 传入内容 | 批准方式 | 回答（`verdict`） |
| --- | --- | --- | --- |
| `command` | `command`（最多 4,000 字）、`cwd`（可选） | 没有危险操作标记时可滑动批准，有标记时打开详情 | 原样执行 `get_card` 中的 `command` |
| `number` | `number: {min, max, step?, unit?}`、`predicted: ["5000"]` | 滑动批准预测的值。要修改时打开详情 | `value`、`unit`、`modified` |
| `datetime` | `predicted: ["2026-12-24T09:00:00+09:00"]`（必须带时差）、`datetime: {min?, max?}` | 同上。过去的时间和超出范围的值无法批准 | `value`（UTC 的 ISO 8601）、`modified` |
| `rank` | `options`（2–6 项）、`predicted`（按预测排列的全部项目） | 同上。用上移、下移按钮或拖动行首手柄调整顺序 | `selected`、`selected_labels`、`modified` |
| `diff` | `diff`（`git diff` 的输出，最多 50,000 字、30 个文件） | 打开详情后批准。点击行可添加评论（最多 20 条）。写好的评论显示为标签，点击可修改，按 × 删除 | `comments: [{file, line, side, code, text}]` |

- `approved` 为 true 但 `modified` 为 true 时，请遵循 `value` 或 `selected`，而不是预测的值。
- `command` 会原样保存。对删除、覆盖、Git 或数据库的破坏性操作、`sudo`、`curl … | sh`，以及不可见字符（显示为 `⟨U+202E⟩` 这样的形式），会加上标记。**标记仅供参考，没有标记也不代表安全。** `risk` 不会自动改变。
- 带标记的 `command` 和 `diff` 无法通过滑动或通知按钮批准，在 Slack 和 MiNATTO 中也无法否决或退回（服务器端会拒绝）。在 `--auth strict` 下，这两类的批准还需要通行密钥确认。
- `risk` 为 `high` 的 `command` 即使没有标记，也只能在详情页中批准。即使指定了 `--allow-high-risk-swipe` 或 `--allow-high-risk-slack`，也是如此。
- 标记还包括获取并执行、改写 Git 历史、覆盖、删除、`eval`、`base64 -d`，以及词中间的引号或 `\` 等难以阅读的写法。CR（换行符差异）也会作为不可见字符显示。
- `diff` 在折叠状态下，删除、重命名、权限变更和二进制文件也会在标题中显示；未展开的文件数量会显示在批准按钮上方。
- 更新前就已打开的页面无法批准 `command`、`diff`、`number`、`datetime`、`rank`。请重新加载页面。
- 通知按钮只适用于 `yesno`。在 Slack 中，`number` 和 `datetime` 可以在输入界面修改，`rank` 只能按预测的顺序批准。超过 3,000 字的 `command` 无法从 Slack 和 MiNATTO 回答。
- **回退到 0.12.0 或更早版本之前，请先结束所有打开中的新类型卡片。** 旧版会把它们显示为不显示内容的 `yesno`，并允许批准。

## 项目设置

可在“设置”页面修改，也可以让 AI 通过 MCP 修改。

- 每个项目：暂停、排序、名称、图标、颜色、汇总与紧急通知、汇总间隔和发送分钟（默认与全局相同）、重要卡片的滑动批准、创建方针、理由选项、是否返回等待命令（`wait_command`）
- 全局：语言、项目排序（最近添加卡片的优先、手动、按名称）、是否返回等待命令、通知（汇总间隔和发送分钟、AI 空闲时通知、免打扰时段、测试通知）

只有使用启动选项 `--wait-command` 时才会显示 `wait_command` 设置。默认开启。关闭全局设置后，任何项目都不再返回。关闭后仍可使用 `wait` 命令。

不带启动选项 `--allow-high-risk-swipe` 时，无法开启重要卡片的滑动批准。在 `--auth on` 和 `strict` 下，通过 MCP 修改与安全相关的设置需要你批准（[使用通行密钥登录](#使用通行密钥登录)）。

## MCP 工具

所有类型的卡片都共用**同一个 `/mcp` 端点**，以及 `create_card` / `create_upload` 工具。

| 工具 | 作用 |
| --- | --- |
| `get_project` | 读取项目的创建方针和版本号（`guidelines_rev`）、卡片语言、固定规则和字数上限；不带参数时返回项目列表 |
| `update_project` | 创建或修改项目：名称、颜色、图标、排序、暂停、通知、创建方针、理由选项 |
| `get_settings` / `update_settings` | 读取全部设置／修改全局设置（语言、免打扰时段、汇总间隔、AI 空闲时通知） |
| `create_upload` | 获取一次性上传 URL（10 分钟）。图片 20 MB，视频 95 MB，音频（wav、mp3、m4a、ogg）和其他文件 50 MB。`upload_id` 可传入 `attachments`，或 `kind: "compare"` 的 `options[].upload_id` / `references[].upload_id`（最多 12 个） |
| `create_card` | 创建卡片（`kind`：`"yesno"`、`"choice"`、`"compare"`、`"command"`、`"number"`、`"datetime"`、`"rank"` 或 `"diff"`）。`guidelines_rev` 过期时会拒绝，因此 AI 会先读方针 |
| `create_cards` | 一次创建 1–20 张卡片。要么全部创建，要么一张都不创建。`asker` 和 `tag` 为共用值（可按卡片覆盖） |
| `get_card` / `list_cards` | 读取回答（`choice` / `compare` 返回 `verdict.selected`，`compare` 同时返回 `selected_labels` 和 `selected_meta`，`number` / `datetime` 返回 `verdict.value`，`diff` 返回 `verdict.comments`，从 Slack 或 MiNATTO 回答时还会返回回答人 `verdict.by`）。回答所附的图片（`verdict.attachments`）由 `get_card` 返回。`get_card` 也可读取设置变更请求的状态。`list_cards` 可按 `project`、`tag`、`asker`、`status`、`unread` 筛选，按更新时间从新到旧最多返回 50 张（`limit` 最多 500）。只有指定 `status` 时才返回已关闭的卡片 |
| `search_cards` | 创建卡片前，查找已确定批准或否决的过去卡片（[查找过去的判断](#查找过去的判断)） |
| `update_card` | 修改卡片（`rev` 递增，之前的回答失效）或关闭 |
| `reply_card` | 回复被退回的卡片 |

没有任何工具可以产生回答。回答只能在 Web 界面完成。

## 批量提问并等待回答

`wait` 会等待卡片的回答，并以 JSON 输出结果。智能体在后台运行时，结束后即可恢复工作。下面的 `swipe-decision-cards-mcp` 与 `npx -y swipe-decision-cards-mcp` 效果相同。

```bash
swipe-decision-cards-mcp wait --card c_a                                  # 1 张
swipe-decision-cards-mcp wait --card c_a --card c_b --mode all            # 多张（最多 20 张）。any 表示任意一张
swipe-decision-cards-mcp wait --project my-app                            # 该项目中下一个确定的回答
swipe-decision-cards-mcp wait --project my-app --since 1766460000000      # 从上一次结果的 cursor 继续
swipe-decision-cards-mcp wait --url https://cards.example --api-key-file ./api.key --card c_a   # 通过 HTTP 等待
```

- 退出码：`0` 不再等待（已回答、保留、退回或关闭）；`2` 超时（`--timeout` 分钟，默认 30 分钟）；`1` 出错。**`0` 不代表批准。** 请通过 `verdict` 或 `get_card` 确认是否批准及其条件。
- 单张卡片时输出 `{done, card_id, rev, status, verdict}`，两张以上时输出 `{done, mode, cards, pending}`。
- `--project` 会返回开始等待后确定的回答、保留和退回（不计入没有回答的关闭；回答后关闭的卡片会返回）。使用 `--url` 等待时，起点为首次成功连接服务器的时刻。如果首次连接失败，不会重试，直接报错。将结果中的 `cursor` 传给下一次的 `--since`，即可捡回期间的回答。等待自己创建的卡片时请使用 `--card`。
- `--idle`（仅与 `--card` 一起使用）表示在收到回答之前没有别的事可做。如果设置中的“AI 空闲时立即通知”已开启（默认关闭），这些卡片尚未发送的通知会在约 1 分钟内发出，不再等待汇总。
- 指定 `--url`（`CARDS_URL`）后，可以从其他电脑或容器中等待。URL 只能是 `https`，或本机的 `http`。密钥通过 `--api-key-file`（`CARDS_API_KEY_FILE`）传入。连接断开、429 或 5xx 会在时限内重试（`--project` 的首次连接除外）。未指定时，以只读方式打开数据位置。数据不会被修改，但 SQLite 会创建临时工作文件，因此需要数据文件夹的写入权限。唯一的例外是 `--idle`：当对应设置开启时，它会修改尚未发送的通知的发送时间。优先级依次为 `--url`、`--data-dir`、`CARDS_URL`、`CARDS_DATA_DIR`。
- 刚更新服务器后若提示“数据格式过旧”，请先启动一次服务器。

`create` 会在运行中的服务器上批量创建卡片。JSON 与 `create_cards` 的输入相同，可以省略 `guidelines_rev`（以当前版本创建，不会检查是否已阅读方针）。

```bash
swipe-decision-cards-mcp create --api-key-file ./api.key --file cards.json --wait
```

```json
{ "project": "my-app", "asker": "release-bot", "cards": [
  { "title": "迁移数据库", "question": "今晚迁移吗？", "yes_label": "迁移", "no_label": "暂缓", "yes_reason": "这个时段访问量少" }
] }
```

未指定 `--file` 时从标准输入读取。连接目标为 `--url`（默认 `http://127.0.0.1:8792`）。加上 `--wait` 时，创建结果输出到标准错误，等待结果输出到标准输出，退出码与 `wait` 相同。创建失败不会自动重试。

`GET /wait`（MCP 端口，Bearer 认证）是 `wait --url` 使用的接口。指定 `card`（可多个）和 `mode`，或 `project` 和 `since`，并保持响应直到 `hold`（0–55 秒，默认 25）。它不能产生回答。与 `card` 一起使用的 `idle=1` 等同于 `--idle`，其他情况只读取。全局同时挂起的请求最多 50 个，超过时返回 429。

## 从 shell 提问：`ask` 与 `gate`

两者都会在运行中的服务器上创建卡片并等待回答。连接目标为 `--url`（`CARDS_URL`，默认 `http://127.0.0.1:8792`），密钥为 `--api-key-file`（`CARDS_API_KEY_FILE`）。`ask` 与 `gate` 必须作为第一个参数。

### `ask`：用退出码接收回答

```bash
swipe-decision-cards-mcp ask --project my-app --title "删除日志" \
  --question "要删除旧日志吗？" --yes 删除 --no 保留 --api-key-file ./api.key
```

标准输出为一行 `{done, card_id, rev, status, verdict}` JSON。选择类卡片使用 `--option value=标签`（两个以上）和 `--predicted value`（多选时加 `--multi`），并读取 `verdict.selected`。另有 `--yes-reason`、`--supplement`、`--risk high`、`--urgency`、`--tag`、`--asker`、`--timeout`（分钟，默认 30）。

| 退出码 | 含义 |
| --- | --- |
| `0` | 无条件批准 |
| `1` | 出错（包括项目已暂停、未注册设备的情况） |
| `2` | 超时。卡片保留，可用 `wait --card` 继续等待 |
| `3` | 否决 |
| `4` | **附条件批准**。请确认 `verdict.reasons` 和 `note` |
| `5` | 保留或退回 |
| `6` | 关闭，或内容已更新 |

### `gate`：获批后执行命令

```bash
swipe-decision-cards-mcp gate --project my-app --api-key-file ./api.key -- git push origin "$(git rev-parse HEAD)":refs/heads/main
```

- 卡片始终为**重要卡片**。需打开详情批准（`strict` 下还需通行密钥），不能通过通知按钮批准。通知默认为 `urgent`（可用 `--urgency normal` 更改）。
- 卡片为 `command` 类型，命令需在详情页中批准（即使设置允许滑动或 Slack 批准也一样）。命令不经过 shell 直接执行，如需管道等，请写成 `-- sh -c '…'`。完整命令都会显示在卡片上。可执行文件请使用 `PATH` 中的绝对路径，并直接启动卡片上显示的路径。卡片上以引号分隔参数的形式显示，不可见字符在回答页面中显示为 `⟨U+202E⟩` 这样。命令超过 4,000 字，或工作目录名称前后有空白或超过 500 字时，不会创建卡片，直接拒绝。
- 启动前会重新读取卡片，仅当为**无条件批准**、内容与发送时一致、没有追加的回复，并且在时限内（`--timeout` 分钟，默认 30）时才执行。附条件、保留、退回、修改回答中、通信错误时均不执行。
- 未执行即结束的卡片会被关闭。之后再批准也不会执行任何操作。每次批准都会重新创建卡片。

| 退出码 | 含义 |
| --- | --- |
| 命令自身的退出码 | 已执行（被信号终止时为 128+n） |
| `124` | 超时，未执行 |
| `125` | 未获批准而未执行，或 gate 自身出错 |
| `126` / `127` | 无法启动 / 命令不存在 |

命令本身也可能返回 124–127。未执行时，标准错误的最后一行会输出 `{"gate":"swipe-decision-cards","ran":false,"reason":"…","card_id":"…"}`。标准输出只留给命令使用。

**`gate` 的局限**

- 这是防止误操作的机制，不是沙箱。能使用 shell 的 AI 可以绕过 `gate` 直接执行，也可以把 `CARDS_URL` 指向伪造的服务器。要强制执行，请只让 CI 或其他操作系统用户拥有执行权限。
- `gate` 不会验证所连接服务器的身份。真正的服务器停止时，若其他进程占用了 8792 端口（`--url` 的连接目标），API 密钥会被发送给该进程，它声称的“已批准”也会被采信。请勿在与服务器使用不同操作系统用户的电脑上使用。
- 创建卡片的请求响应丢失时（如通信中断），`gate` 不会执行并结束，但由于不知道卡片 ID，无法关闭它。之后即使批准也不会执行任何操作，请在回答页面中确认并删除不需要的卡片。
- 批准的对象是命令字符串。不会检查将要执行的脚本内容、环境变量或 `PATH` 指向的内容。
- 命令会保存在卡片中，使用 Slack 或 MiNATTO 的项目中也会在那里显示（在那里无法回答）。请勿在参数中写入机密。
- Git 的 pre-push 钩子中，push 的内容通过标准输入传递，不会显示在卡片上。使用时，请在 `--supplement` 中写入 SHA，或像上例那样用 `gate` 执行 push 本身。

## 回答时的 Webhook

回答确定后（超过可撤销时间后），会 POST 到启动时指定的 URL。默认关闭。

```bash
export CARDS_ANSWER_WEBHOOK_URL=https://automation.example/hooks/cards
export CARDS_ANSWER_WEBHOOK_SECRET="whsec_$(openssl rand -base64 32)"
```

- 两者都设置时才启用。只设置一个或值不正确时不会启动。URL 必须是 `https`（发往本机时可用 `http`），且不能包含用户名或密码。密钥为 `whsec_` 加 24–64 字节的 base64，只能通过环境变量接收。发送目标仅由启动设置决定，AI、页面和卡片都无法更改。
- 正文只包含 ID 和状态，**不包含批准还是否决。** 接收方请通过 `get_card` 读取最新内容。

```json
{"type":"card.answered","timestamp":"2026-01-01T00:00:00.000Z","data":{"card_id":"c_…","project":"my-app","rev":1,"response_id":12,"status":"answered"}}
```

- `status` 为 `answered`、`hold` 或 `returned`。已撤销的回答、被修改前的旧回答、内容已更新的卡片，以及在回答生效前已关闭的卡片的回答，都不会发送。
- 非 2xx 响应会在 1、2、4、8 分钟后重发，5 次后放弃。不跟随重定向，10 秒后中断。因停止等原因延迟 24 小时以上的内容，会在启动时丢弃。偶尔可能遗漏，因此重要流程中请同时通过 `list_cards` 或 `wait` 确认。

格式遵循 [Standard Webhooks](https://www.standardwebhooks.com/)。接收方请以常数时间比较签名，将时间偏差限制在 5 分钟以内，并用 `webhook-id`（重发时不变）去除重复。

```js
import crypto from 'node:crypto';

const key = Buffer.from(process.env.CARDS_ANSWER_WEBHOOK_SECRET.slice('whsec_'.length), 'base64');
const seen = new Set(); // 实际使用时，请保存在重启后仍保留的位置

// headers 为小写的名称，body 为收到的原始字符串
export function verify(headers, body) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300)) return false;
  const expected = Buffer.from(`v1,${crypto.createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`);
  const actual = Buffer.from(String(headers['webhook-signature'] ?? ''));
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return false;
  if (seen.has(id)) return false;
  seen.add(id);
  return true;
}
```

## 查找过去的判断

MCP 工具 `search_cards` 会从已确定批准或否决的卡片（包括之后关闭的卡片）中查找相似内容。可指定 `query`（最多 200 字）、`project`、`tag`、`limit`（1–10，默认 5）。日语、中文、韩语按每两个字符匹配，其他语言按单词匹配（不判断语义相近程度）。

**过去的回答只是偏好的参考，并不是本次操作的批准。** 对于无法撤销的操作、结果中 `ask_again` 为 `true`（重要卡片、附条件、修改回答中）或前提不同的情况，请创建新卡片。

## 通知

将 `CARDS_NTFY_URL` 设为通知的发送目标。发送格式由 URL 决定。

| URL | 格式 |
| --- | --- |
| `https://hooks.slack.com/…` | Slack 传入 Webhook |
| `https://discord.com/api/webhooks/…` | Discord Webhook（禁用提及） |
| 带 `?format=json` 的 URL | JSON（`title`、`message`、`url`、`text`、`content`） |
| 其他 | [ntfy](https://ntfy.sh/) 主题（包括自建服务器） |

`urgent` 立即通知，`normal` 每 30 分钟汇总发送（整点和半点；可在设置的“通知”中统一修改，也可按项目单独修改），`low` 不通知。通知附带打开卡片的链接。

已暂停的项目，以及关闭了该类通知的项目不会收到通知。免打扰时段内的 `normal` 会等到时段结束（`urgent` 立即发送）。

在“设置”的“通知”中开启“AI 空闲时立即通知”（默认关闭）后，当智能体用 `wait --card … --idle` 表示“接下来只剩等待”时，会提前通知。通知内容会说明 AI 正在等待。只发送尚未通知过的卡片，在约 1 分钟内合并为一条；再次等待不会重复通知。免打扰时段和各项目的通知设置在这里同样生效。没有等待就结束的智能体不会发出信号，其卡片按通常的间隔发送。

通知正文包含问题内容，会发送到你指定的服务。Webhook URL 属于机密。使用公共 ntfy 服务器时，请使用无法被猜到的主题名。

### 推送通知（此设备）

已将回答界面添加到主屏幕的设备，可以不经过 ntfy 直接收到通知。请在“设置”的“通知”中的“此设备（推送通知）”里允许通知。在 iPhone（iOS 16.4 及以上）上，只有从主屏幕打开的界面才能使用。

- **与 `CARDS_NTFY_URL` 相互独立**：可以只用其中一个，也可以两个都用。设置按设备分别保存。
- `urgent` 一定会送达。`normal` 可按设备选择**逐张**、**汇总**（间隔同上）或**不接收**。暂停、各项目的通知设置和免打扰时段的效果与 ntfy 相同。
- 图标角标显示待回答卡片的数量。在 iPhone 上，会在通知送达时以及应用打开期间更新。
- 只发送**标题**，并以加密状态经过浏览器厂商（Apple、Google、Mozilla、Microsoft）的推送服务。不包含问题内容。
- 逐张接收的普通卡片，在支持的浏览器（Android 和电脑上的 Chrome）中，通知里会带有**批准/拒绝按钮**。iPhone 不会显示，请点按通知打开卡片。高风险卡片、选择题卡片和对比卡片不带按钮。按钮内含只对该卡片和该版本有效、24 小时内可用的令牌，从通知只能回答一次（在应用中打开卡片仍可修改回答）。使用 `--auth slack` 时，任何通知都没有按钮。
- 安全提醒（注册或删除设备、重置、签发注册码）和设置变更请求会在应用中显示并通过 `CARDS_NTFY_URL` 发送（不通过推送通知发送）。
- 在 `--auth slack` 下，每个人订阅自己的设备，只接收自己有角色的项目的通知。用通行密钥登录时创建的订阅在此模式下不会使用，反之亦然（[docs/slack.md（英文）](docs/slack.md#6-logging-in-to-the-web-ui-with-slack---auth-slack)）。
- 在设置中删除设备时，该设备的订阅也会一并删除。
- 回答界面的文件（脚本、样式、图标）会保存在浏览器中，因此打开很快。服务器端的文件变化后会自动替换。

---

## 在 Slack 中回答（团队）

可以把所选项目的卡片发到 Slack 频道，并且只有你指定的人（管理员、高风险审批人、审批人）可以回答。由服务器主动连接 Slack，不需要对互联网开放。步骤见 [docs/slack.md（英文）](docs/slack.md)。若要让成员也用 Slack 登录 Web 界面，请使用 `--auth slack`。

## 在 MiNATTO 中回答

所选项目的卡片也可以显示在 MiNATTO（agent 与人的聊天工具，开发中）的频道中，由你指定的人用通行密钥登录后直接回答。由服务器主动连接 MiNATTO，不需要对互联网开放。步骤见 [docs/minatto.md（英文）](docs/minatto.md)。

## 配置

| 选项 | 环境变量 | 默认值 |
| --- | --- | --- |
| `--mcp-port` | `CARDS_MCP_PORT` | `8792` |
| `--web-port` | `CARDS_WEB_PORT` | `8793` |
| `--data-dir` | `CARDS_DATA_DIR` | `~/.local/share/swipe-decision-cards` |
| `--api-key-file` | `CARDS_API_KEY_FILE` | 必填（每行一个密钥） |
| `--web-url` | `CARDS_WEB_URL` | 无。用于通知链接和允许的主机 |
| `--public-mcp-url` | `CARDS_PUBLIC_MCP_URL` | 无。上传 URL 根据请求的主机生成。当 MCP 位于隧道或代理之后时请指定 |
| `--ntfy-url` | `CARDS_NTFY_URL` | 无（不通知）。ntfy、Slack 或 Discord（[通知](#通知)）。URL 是机密，建议用环境变量 |
| `--lang` | `CARDS_LANG` | 根据 `LANG` 判断，否则为 `en`。可选 `en`、`ja`、`zh-CN`、`ko` |
| `--auth` | `CARDS_AUTH` | `on`。可选 `on`、`strict`、`off`、`slack`（[使用通行密钥登录](#使用通行密钥登录)） |
| `--undo-seconds` | `CARDS_UNDO_SECONDS` | `5`（0–60）。回答页面中可以撤销的秒数。无法通过页面或 MCP 修改。缩短后，误滑的回答会更快送达 AI。`0` 则无法撤销 |
| `--answer-image-edge` | `CARDS_ANSWER_IMAGE_EDGE` | `1024`（256–4096）。回答所附图片缩小后的长边像素数。数值越大细节越多，AI 消耗的 token 也越多；部分 AI 不接受超过 2000px 的图片 |
| `--wait-command-format` | `CARDS_WAIT_COMMAND_FORMAT` | `path`。`wait_command` 的形式。指定后 `--wait-command` 也会生效。`path` 为当前电脑的绝对路径，`npx` 为 `npx -y swipe-decision-cards-mcp@<版本>`，`name` 为 `swipe-decision-cards-mcp`（执行方需要与服务器相同或更高的版本）。`npx` 和 `name` 不包含数据位置，因此若不是默认位置，需在智能体侧设置 `CARDS_DATA_DIR`，或设置 `CARDS_URL` 和 `CARDS_API_KEY_FILE` |
| `--answer-webhook-url` | `CARDS_ANSWER_WEBHOOK_URL` | 无（不发送）。还需要 `CARDS_ANSWER_WEBHOOK_SECRET`（仅环境变量）（[回答时的 Webhook](#回答时的-webhook)） |
| `--t3-cli` | `CARDS_T3_CLI` | 无（未启用）。T3 Code 的 `t3` 命令（[有风险的选项](#有风险的选项)） |
| `--slack-config` | `CARDS_SLACK_CONFIG` | 无。还需要 `CARDS_SLACK_BOT_TOKEN` 和 `CARDS_SLACK_APP_TOKEN`（[在 Slack 中回答](#在-slack-中回答团队)） |
| — | `CARDS_SLACK_CLIENT_ID`、`CARDS_SLACK_CLIENT_SECRET` | 无。`--auth slack` 时必填，只能用环境变量（[docs/slack.md（英文）](docs/slack.md#6-logging-in-to-the-web-ui-with-slack---auth-slack)） |
| `--minatto-url` | `CARDS_MINATTO_URL` | 无。还需要 `CARDS_MINATTO_TOKEN` 和 `--minatto-config`（[在 MiNATTO 中回答](#在-minatto-中回答)） |
| `--minatto-config` | `CARDS_MINATTO_CONFIG` | 无。项目、频道和审批人（[docs/minatto.md（英文）](docs/minatto.md#2-write-the-configuration-file)） |

## 有风险的选项

| 选项 | 环境变量 | 你放弃的东西 |
| --- | --- | --- |
| `--allow-high-risk-swipe` | `CARDS_ALLOW_HIGH_RISK_SWIPE=1` | 配合项目设置 `allow_swipe_high_risk`，重要卡片可以一次滑动批准（`command` 卡片除外） |
| `--allow-high-risk-slack` | `CARDS_ALLOW_HIGH_RISK_SLACK=1` | 在 Slack 的重要卡片上显示批准和否决按钮。即使不指定，管理员和高风险审批人也可以在 Slack 的填写窗口中批准，且无需通行密钥确认（`diff` 卡片以及高风险或带标记的 `command` 卡片除外；`--auth strict` 下不可） |
| `--allow-embeds` | `CARDS_ALLOW_EMBEDS=1` | 在卡片中显示 Figma 和 Canva 设计。回答页面会加载 figma.com 和 canva.com 的页面（仅在点按“显示”之后），相应服务会知道你打开过 |
| `--t3-cli <path>` | `CARDS_T3_CLI` | 回答页面可以把未读卡片的 ID 发送到 T3 Code 线程。能看到卡片的人按下按钮时，服务器会执行该命令（`thread show` 和 `thread send`）。消息内容固定，只包含卡片 ID；目标线程由 AI 写在卡片上。保存卡片时也会执行 `thread show`，T3 Code 中不存在的线程 ID 会被拒绝 |
| `--undo-seconds`（短于 5 秒） | `CARDS_UNDO_SECONDS` | 发现误操作并撤销的时间。`0` 时回答会立即对 AI 可见 |
| `--wait-command` | `CARDS_WAIT_COMMAND=1` | `create_card` 和 `create_cards` 还会返回 `wait_command`。代理在后台运行它，卡片被回答时即可被唤醒（代理需在同一台电脑上运行。默认的 `path` 形式只以只读方式打开数据目录，不需要密钥；例外是上文的 `--idle`） |
| `--auth off` | `CARDS_AUTH=off` | 任何能访问 Web 端口的人（包括本机上的 AI agent）都能阅读、回答卡片并修改设置 |

---

## 更新与备份

以下命令请在服务器所在的电脑上，以**数据的所有者用户**运行（不要使用 `sudo`）。若启动时指定了 `--data-dir`，请加上同样的参数。输出为四种语言（取决于页面所选的语言或 `--lang`）。

### 备份与恢复

```bash
npx -y swipe-decision-cards-mcp backup                      # 服务器可以保持运行
npx -y swipe-decision-cards-mcp restore <备份文件夹>       # 仅检查内容（退出码 2）
npx -y swipe-decision-cards-mcp restore <备份文件夹> --yes # 执行恢复（需先停止服务器）
```

- 备份保存在 `<data-dir>-backups/cards-backup-YYYYMMDD-HHMMSS/`（可用 `--out` 指定备份文件夹）。包含卡片、附件、设置和已注册设备。为未压缩的文件夹，旧备份不会自动删除。
- 备份中包含**机密（推送密钥与订阅等）**，请勿给他人看。API 密钥文件以及 Slack、MiNATTO 的设置不包含在内，请另行保管。
- `data-dir` 以及 `files/`、`projects/` 下存在符号链接时，不会创建备份。找不到附件时，会在创建备份后显示列表。失败的备份不会保留。
- `restore` 会验证备份（manifest 与 sha256、数据库是否损坏、是否存在 trigger 和 view、版本是否过新），如果数据正在使用中则拒绝执行。请先停止常驻服务，并取消自动重启的设置后再执行。
- 恢复目标（`--data-dir`）只能是不存在或为空的文件夹，或包含 `system.sqlite` 的文件夹。拒绝备份文件夹本身或与备份重叠的位置。不加 `--yes` 运行时，可以先确认恢复目标。
- 当前数据库损坏、无法打开时，无法确认服务器已停止，需要自行确认停止后，加上 `--yes --force-damaged`。
- 当前数据不会被删除，而是移到 `<data-dir>/.before-restore-<日期时间>/`。
- 备份之后的回答会丢失，备份之后删除的设备会恢复。
- 所有登录状态都会被清除，需要通过通行密钥或 Slack 重新登录（可用 `--keep-sessions` 保留）。未发送的旧通知（包括发往 Slack 和 MiNATTO 的消息及其更新）不会再发送。仍在等待回答的卡片会在服务器启动时重新显示在 MiNATTO 中。

#### 手动恢复原状

先停止服务器。将 `<data-dir>` 和 `<日期时间>` 替换为你自己的路径和名称。

**恢复后，还原到恢复前的状态**（不存在 `<data-dir>/.restore-in-progress` 时）：先把当前数据移到别处，再放回移出位置的全部内容。`system.sqlite-wal` 等辅助文件若保留当前版本会损坏，因此必须一起移动。

```bash
cd <data-dir>
mkdir .undo-restore
for f in system.sqlite system.sqlite-wal system.sqlite-shm system.sqlite-journal projects files incoming; do
  [ -e "$f" ] && mv "$f" .undo-restore/
done
mv .before-restore-<日期时间>/* ./
```

**恢复中途停止**（`.restore-in-progress` 残留、服务器无法启动）：只还原**移出位置中存在的名称**。移出位置中没有的内容仍留在 `<data-dir>` 中，不要移动。

```bash
cd <data-dir>
cat .restore-in-progress          # 确认移出位置
mkdir .undo-restore
for f in .before-restore-<日期时间>/*; do
  name=${f##*/}
  [ -e "$name" ] && mv "$name" .undo-restore/
  mv "$f" "$name"
done
rm -rf .restore-in-progress .restore-tmp
```

还原后，请先用 `doctor` 确认，再启动服务器。

### 诊断

```bash
npx -y swipe-decision-cards-mcp doctor --api-key-file api.key
```

检查运行环境、设置、API 密钥文件、数据库、监听端口、正在运行的版本、通知目标和已注册设备，并以 `[OK|WARN|NG]` 显示问题及修复方法。不会修改任何内容，也不显示通知 URL 或 API 密钥。退出码：没有问题或仅有警告为 0，存在 `NG` 为 2。

设置项检查的是**运行本命令的环境**中的参数和环境变量。无法读取常驻服务配置文件中的值，因此请指定相同的值。`--send-test` 会向通知目标发送一条测试通知，`--check-latest` 会检查 npm 上的最新版本（仅在指定时才向外部查询）。

### 更新

```bash
npm install -g swipe-decision-cards-mcp@latest   # 0.x 版本有时无法通过 npm update 升级
```

除了手动更新，也可以一次性完成备份、更新、重启和确认。重启方式因环境而异，因此需要指定命令（也可以用 `CARDS_UPDATE_CMD`、`CARDS_RESTART_CMD` 设置）。`<标签>` 和 `<单元>` 请替换为你自己的名称。

```bash
# 全局安装的情况（macOS 的 launchd）
swipe-decision-cards-mcp upgrade --api-key-file api.key \
  --update-cmd 'npm install -g swipe-decision-cards-mcp@latest' \
  --restart-cmd 'launchctl kickstart -k gui/$(id -u)/<标签>'

# 安装在文件夹中的情况（Linux 的 systemd）
npx swipe-decision-cards-mcp upgrade --api-key-file api.key \
  --update-cmd 'npm install swipe-decision-cards-mcp@latest' \
  --restart-cmd 'systemctl --user restart <单元>'

# 常驻服务以 npx -y swipe-decision-cards-mcp@latest 启动的情况（仅重启即可升级。需指定升级后的版本）
npx -y swipe-decision-cards-mcp@latest upgrade --api-key-file api.key --expect-version <版本> \
  --restart-cmd 'systemctl --user restart <单元>'
```

- 确认指定的 `--data-dir` 正由运行中的服务器使用，并显示其位置。若未被使用，则不执行任何操作，退出码为 1。
- 先创建备份（与 `backup` 相同，版本中记录运行中的版本），然后执行 `--update-cmd`（可选）和 `--restart-cmd`，并等待服务器以期望的版本响应（`--health-timeout`，默认 60 秒）。期望版本由 `--expect-version` 指定，省略时为更新后本命令的版本。
- 退出码：0 成功；1 前提检查或备份失败（未做任何更改）；2 更新命令失败（未重启）；3 重启或确认失败。
- **失败时不会自动回退。** 退出码 2 时服务器未重启，数据未改变，无需恢复。退出码 3 时，仅在数据有问题的情况下，才需要对输出的备份执行 `restore`（备份之后的回答会丢失）。回退版本的操作请根据安装方式自行处理。
- 采用[安全安装指南（英文）](docs/secure-install.md)中的结构（独立的操作系统用户）时，请不要使用 `upgrade`，而是按指南中的步骤更新。

---

## 能防住什么，不能防住什么

卡片是与愿意配合的 AI 达成一致的机制，不是沙箱。恶意的 AI 可以不创建卡片就直接执行。重要卡片的定位见[安全策略（英文）](docs/security-policy.md)。

两个监听端口都只接受来自本机（`127.0.0.1`）的连接。页面端口同时监听 `::1`，因此其他程序无法把 `localhost` 从服务器手中抢走。

| 监听 | 提供内容 | 可以公开到 |
| --- | --- | --- |
| MCP（8792） | `/mcp` 与 `/wait`（Bearer 令牌）、`/uploads/<一次性令牌>`、`/healthz` | 可以公开到互联网（例如通过 Cloudflare Tunnel）。没有频率限制 |
| Web（8793） | Web 界面和回答 API | **只限你自己的设备** |

**Web 界面及其 API 需要用通行密钥登录**（`--auth off` 除外）。本机上的 AI agent 即使直接调用 API，也无法回答卡片或修改设置。除 `--auth slack` 外，切勿把 Web 端口公开到互联网。在 `--auth slack` 下，改为用 Slack 账户登录，有角色的成员也会使用；如果他们没有其他访问途径，可以只公开 Web 端口（[docs/slack.md（英文）](docs/slack.md#6-logging-in-to-the-web-ui-with-slack---auth-slack)）。

仍然防不住的情况：

- 以**同一操作系统用户**运行并拥有 shell 的 AI agent 可以直接修改数据库或代码，也可以执行 `auth reset` 和 `auth code` 注册自己的设备（你会被登出并看到提醒）。要防止这种情况，请在另一台机器上运行服务器，或用 AI agent 无法触及其文件的另一个操作系统用户运行。具体步骤见[安全安装指南（英文）](docs/secure-install.md)。
- 在第一台设备注册之前，任何能执行 `auth code` 的人都可以注册。启动后请立即注册。
- 二维码中包含注册码。5 分钟内看到它的人都可以注册，请不要让它出现在屏幕共享或录屏中。
- 能操作你已登录浏览器的 AI agent 可以冒充你操作。请在不用的浏览器上退出登录。在 `on` 模式下，批准重要卡片不再额外确认。
- tailnet 内未登录的设备可以连续输错 5 次使注册码失效（你会看到提醒）。
- Safari 标签页超过 7 天未打开时，登录状态可能会消失。

已经做到的：

- 卡片文字和附件视为不可信输入。界面从不把它们当作 HTML 渲染，页面内只显示或播放图片、视频和音频。仅在指定 `--allow-embeds` 时，还会在框架中显示 figma.com 和 canva.com 的页面
- 拒绝来自其他网页的请求（CSRF、DNS rebinding）
- 上传 URL 只能使用一次
- 无需登录即可使用的 Web API 只有通知按钮使用的 `/api/push/act`。它只接受绑定到某一张卡片及其版本的签名令牌（24 小时），仅适用于普通风险的 yes/no 卡片，每张卡片只能回答一次。推送订阅只接受 Apple、Google、Mozilla 和 Microsoft 的推送服务。使用 `--auth slack` 时该 API 一律拒绝，登录前可用的只有 Slack 登录入口（`/auth/slack/start`、`/auth/slack/callback`、`/api/auth/slack/session`）。

## 尚未支持

iPhone 通知内的回答按钮（只能点按）、Telegram。

## 开发

```bash
npm test
```

## 许可证

[MIT](LICENSE)
