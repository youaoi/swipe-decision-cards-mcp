# swipe-decision-cards-mcp（决策卡片）

[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [한국어](README.ko.md) | [Changelog](CHANGELOG.md)

![swipe-decision-cards-mcp](./assets/cover.jpg)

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
3. **不是简单的是或否，也有去处。** 附条件批准、写明理由否决、退回（“前提不对”）、搁置，以及并排对比图片、文本差异或多个方案的对比决策卡片（`kind: "compare"`）。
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

任何支持带 Bearer 令牌的 Streamable HTTP 的 MCP 客户端都可以使用。连接后可以说：“创建项目 `my-app`，需要我判断的事情请用决策卡片问我。”

### 告诉智能体何时使用

卡片的写法由服务器告诉智能体。**何时使用**由你决定，请把下面任一示例写进智能体的指令文件。回答卡片并不会唤醒智能体，它会在下次查看时读取回答。

#### 按项目设置（仓库中的 `CLAUDE.md` 或 `AGENTS.md`）

```markdown
## 决策卡片（swipe-decision-cards MCP）

需要我做决定时，不要在对话里停下来等待，而是在项目 `my-app` 中创建卡片。

- 需要建卡：选择方案、确认需求、发布、删除或付费之前的批准
- 使用 `kind: "compare"`：对比图片、文本差异或多个方案（每卡一问，相关卡片使用相同 `tag` 分组）
- 不需要建卡：自己查一下就能知道的事、很容易撤销的小决定
- 正在对话、我能马上回答的确认，直接在对话里问
- 这些工具不可用时，在对话里询问。不得省略批准

### 自主工作时（长时间任务、/goal、/loop）

假设我没有在看屏幕。不要默默决定，也不要停下来等待。

- 可以撤销但返工费事的决定（设计、文案、界面等）：创建卡片，按你预测的回答先行推进，并让改动便于撤销（例如单独提交）
- 无法撤销的操作（删除、发布、付费、向外部发送）：创建 `risk: high` 卡片，批准之前不执行。期间做其他工作
- 如果剩下的工作都在等回答，告诉我在等哪些卡片，然后结束。不要为了达成目标而执行未批准的操作

### 读取回答

在任务间隙和重新开始时用 `list_cards` 查看（不要短间隔反复查询）。

- 被拒绝（`approved: false`）：不要执行。如果已先行推进，撤销改动
- 带条件（`has_conditions`）：用 `get_card` 读取条件并遵守
- 选择/对比（`choice` / `compare`）：读取 `verdict.selected`（`compare` 同时查看 `selected_labels` 和 `selected_meta`）
- 退回（`returned`）：用 `reply_card` 回复
- 搁置（`hold`）：不要推进
- 按回答处理完后，关闭卡片（`update_card` 的 `close_reason`）
```

#### 所有项目通用（`~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md` 等）

```markdown
## 决策卡片（swipe-decision-cards MCP）

需要我做决定时，不要在对话里停下来等待，而是创建决策卡片。

卡片的项目名使用仓库（或文件夹）名称：小写字母、数字和连字符，最多 40 个字符。如果还没有，用 `update_project` 创建。只处理该项目的卡片。

- 需要建卡：选择方案、确认需求、发布、删除或付费之前的批准
- 使用 `kind: "compare"`：对比图片、文本差异或多个方案（每卡一问，相关卡片使用相同 `tag` 分组）
- 不需要建卡：自己查一下就能知道的事、很容易撤销的小决定
- 正在对话、我能马上回答的确认，直接在对话里问
- 这些工具不可用时，在对话里询问。不得省略批准
- 项目自己的指令文件优先

### 自主工作时（长时间任务、/goal、/loop）

假设我没有在看屏幕。不要默默决定，也不要停下来等待。

- 可以撤销但返工费事的决定（设计、文案、界面等）：创建卡片，按你预测的回答先行推进，并让改动便于撤销（例如单独提交）
- 无法撤销的操作（删除、发布、付费、向外部发送）：创建 `risk: high` 卡片，批准之前不执行。期间做其他工作
- 如果剩下的工作都在等回答，告诉我在等哪些卡片，然后结束。不要为了达成目标而执行未批准的操作

### 读取回答

在任务间隙和重新开始时用 `list_cards` 查看本项目（不要短间隔反复查询）。

- 被拒绝（`approved: false`）：不要执行。如果已先行推进，撤销改动
- 带条件（`has_conditions`）：用 `get_card` 读取条件并遵守
- 选择/对比（`choice` / `compare`）：读取 `verdict.selected`（`compare` 同时查看 `selected_labels` 和 `selected_meta`）
- 退回（`returned`）：用 `reply_card` 回复
- 搁置（`hold`）：不要推进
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

**如果所有设备都丢失了**：`npx -y swipe-decision-cards-mcp auth reset` 会删除已注册的设备和登录状态（卡片和设置保留）。然后再次执行 `auth code`。

| 模式 | 要求 |
| --- | --- |
| `--auth on`（默认） | 每台设备登录一次。有效 30 天，使用时顺延，最长 90 天 |
| `--auth strict` | 此外，批准重要卡片、在页面上修改与安全相关的设置（创建方针、暂停、通知、免打扰时段）、添加或删除设备时，每次都需要通行密钥。无法滑动批准重要卡片 |
| `--auth off` | 无需登录。有风险，见下文 |

**AI 发起的设置变更**：在 `on` 和 `strict` 下，AI 通过 MCP 修改暂停、通知、创建方针、免打扰时段，或开启重要卡片的滑动批准时，不会立即生效，而是作为“设置变更请求”显示在页面上。“变更前 → 变更后”的内容由服务器生成，批准后才生效。

**提醒**：注册或删除设备、重置、签发注册码会一直显示在页面上，直到你确认，同时通过 `CARDS_NTFY_URL` 发送通知。这些提醒和变更请求不受通知开关、项目暂停和免打扰时段的影响。

---

## 回答方式

| 手势 | 键盘 | 结果 |
| --- | --- | --- |
| 右滑 | → | 批准（AI 预测的回答） |
| 左滑 | ← | 否决 |
| 上滑 | ↑ | 详情和附件，可附理由回答 |
| — | ⌘/Ctrl+Z | 撤销（5 秒内） |

一开始滑动，卡片就会被颜色覆盖并显示该选项的名称（例如“实现”／“暂不”）。每个手势也都有对应按钮，动作相同。

- 回答立即保存，5 秒后生效。生效前 AI 看不到
- `risk: high` 的卡片、`kind: "compare"`（对比决策卡片），以及内容超出屏幕的卡片，需要在详情/对比视图中批准
- `kind: "compare"` 每卡一问，支持并排对比图片或文本方案（基准参考、`focus_box` 等倍裁剪、同步缩放/滑动对比弹窗、盲测模式、对比维度表和行级差异）
- 附理由或备注的批准会标记 `has_conditions: true`
- “其他”会把卡片退回给 AI（`returned`），或搁置（`hold`）

## 项目设置

可在“设置”页面修改，也可以让 AI 通过 MCP 修改。

- 每个项目：暂停、排序、名称、图标、颜色、汇总与紧急通知、汇总间隔和发送分钟、重要卡片的滑动批准、创建方针、理由选项
- 全局：语言、项目排序（最近添加卡片的优先、手动、按名称）、免打扰时段、测试通知

不带启动选项 `--allow-high-risk-swipe` 时，无法开启重要卡片的滑动批准。在 `--auth on` 和 `strict` 下，通过 MCP 修改与安全相关的设置需要你批准（[使用通行密钥登录](#使用通行密钥登录)）。

## MCP 工具

`yesno`、`choice`、`compare` 均共用**同一个 `/mcp` 端点**以及 `create_card` / `create_upload` 工具。

| 工具 | 作用 |
| --- | --- |
| `get_project` | 读取项目的创建方针和版本号（`guidelines_rev`）、卡片语言、固定规则和字数上限；不带参数时返回项目列表 |
| `update_project` | 创建或修改项目：名称、颜色、图标、排序、暂停、通知、创建方针、理由选项 |
| `get_settings` / `update_settings` | 读取全部设置／修改全局设置（语言、免打扰时段） |
| `create_upload` | 获取一次性上传 URL（10 分钟）。图片 20 MB，视频 95 MB，其他文件 50 MB。`upload_id` 可传入 `attachments`，或 `kind: "compare"` 的 `options[].upload_id` / `references[].upload_id`（最多 12 个） |
| `create_card` | 创建卡片（`kind`: `"yesno"`、`"choice"` 或 `"compare"`）。`guidelines_rev` 过期时会拒绝，因此 AI 会先读方针 |
| `get_card` / `list_cards` | 读取回答（`choice` / `compare` 返回 `verdict.selected`，`compare` 同时返回 `selected_labels` 和 `selected_meta`，从 Slack 回答时还会返回回答人 `verdict.by`）。`get_card` 也可读取设置变更请求的状态 |
| `update_card` | 修改卡片（`rev` 递增，之前的回答失效）或关闭 |
| `reply_card` | 回复被退回的卡片 |

没有任何工具可以产生回答。回答只能在 Web 界面完成。

## 通知

将 `CARDS_NTFY_URL` 设为通知的发送目标。发送格式由 URL 决定。

| URL | 格式 |
| --- | --- |
| `https://hooks.slack.com/…` | Slack 传入 Webhook |
| `https://discord.com/api/webhooks/…` | Discord Webhook（禁用提及） |
| 带 `?format=json` 的 URL | JSON（`title`、`message`、`url`、`text`、`content`） |
| 其他 | [ntfy](https://ntfy.sh/) 主题（包括自建服务器） |

`urgent` 立即通知，`normal` 每 30 分钟汇总发送（整点和半点，可用项目的 `digest_minutes` 修改），`low` 不通知。通知附带打开卡片的链接。

已暂停的项目，以及关闭了该类通知的项目不会收到通知。免打扰时段内的 `normal` 会等到时段结束（`urgent` 立即发送）。

通知正文包含问题内容，会发送到你指定的服务。Webhook URL 属于机密。使用公共 ntfy 服务器时，请使用无法被猜到的主题名。

### 推送通知（此设备）

已将回答界面添加到主屏幕的设备，可以不经过 ntfy 直接收到通知。请在“设置”的“推送通知（此设备）”中允许通知。在 iPhone（iOS 16.4 及以上）上，只有从主屏幕打开的界面才能使用。

- **与 `CARDS_NTFY_URL` 相互独立**：可以只用其中一个，也可以两个都用。设置按设备分别保存。
- `urgent` 一定会送达。`normal` 可按设备选择**逐张**、**汇总**（间隔同上）或**不接收**。暂停、各项目的通知设置和免打扰时段的效果与 ntfy 相同。
- 图标角标显示待回答卡片的数量。在 iPhone 上，会在通知送达时以及应用打开期间更新。
- 只发送**标题**，并以加密状态经过浏览器厂商（Apple、Google、Mozilla、Microsoft）的推送服务。不包含问题内容。
- 逐张接收的普通卡片，在支持的浏览器（Android 和电脑上的 Chrome）中，通知里会带有**批准/拒绝按钮**。iPhone 不会显示，请点按通知打开卡片。高风险卡片、选择题卡片和对比卡片不带按钮。按钮内含只对该卡片和该版本有效、24 小时内可用的令牌，从通知只能回答一次（在应用中打开卡片仍可修改回答）。
- 安全提醒（注册或删除设备、重置、签发注册码）和设置变更请求会在应用中显示并通过 `CARDS_NTFY_URL` 发送（不通过推送通知发送）。
- 在设置中删除设备时，该设备的订阅也会一并删除。
- 回答界面的文件（脚本、样式、图标）会保存在浏览器中，因此打开很快。服务器端的文件变化后会自动替换。

---

## 在 Slack 中回答（团队）

可以把所选项目的卡片发到 Slack 频道，并且只有你指定的人（管理员、高风险审批人、审批人）可以回答。由服务器主动连接 Slack，不需要对互联网开放。步骤见 [docs/slack.md（英文）](docs/slack.md)。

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
| `--auth` | `CARDS_AUTH` | `on`。可选 `on`、`strict`、`off`（[使用通行密钥登录](#使用通行密钥登录)） |
| `--slack-config` | `CARDS_SLACK_CONFIG` | 无。还需要 `CARDS_SLACK_BOT_TOKEN` 和 `CARDS_SLACK_APP_TOKEN`（[在 Slack 中回答](#在-slack-中回答团队)） |

## 有风险的选项

| 选项 | 环境变量 | 你放弃的东西 |
| --- | --- | --- |
| `--allow-high-risk-swipe` | `CARDS_ALLOW_HIGH_RISK_SWIPE=1` | 配合项目设置 `allow_swipe_high_risk`，重要卡片可以一次滑动批准 |
| `--allow-high-risk-slack` | `CARDS_ALLOW_HIGH_RISK_SLACK=1` | 管理员和高风险审批人可以不经通行密钥确认，在 Slack 中批准高风险卡片 |
| `--wait-command` | `CARDS_WAIT_COMMAND=1` | `create_card` 还会返回 `wait_command`。代理在后台运行它，卡片被回答时即可被唤醒（代理需在同一台电脑上运行；只打开数据目录，不需要密钥） |
| `--auth off` | `CARDS_AUTH=off` | 任何能访问 Web 端口的人（包括本机上的 AI agent）都能阅读、回答卡片并修改设置 |

---

## 能防住什么，不能防住什么

两个监听端口都只接受来自本机（`127.0.0.1`）的连接。页面端口同时监听 `::1`，因此其他程序无法把 `localhost` 从服务器手中抢走。

| 监听 | 提供内容 | 可以公开到 |
| --- | --- | --- |
| MCP（8792） | `/mcp`（Bearer 令牌）、`/uploads/<一次性令牌>`、`/healthz` | 可以公开到互联网（例如通过 Cloudflare Tunnel）。没有频率限制 |
| Web（8793） | Web 界面和回答 API | **只限你自己的设备** |

**Web 界面及其 API 需要用通行密钥登录**（`--auth off` 除外）。本机上的 AI agent 即使直接调用 API，也无法回答卡片或修改设置。切勿把 Web 端口公开到互联网。

仍然防不住的情况：

- 以**同一操作系统用户**运行并拥有 shell 的 AI agent 可以直接修改数据库或代码，也可以执行 `auth reset` 和 `auth code` 注册自己的设备（你会被登出并看到提醒）。要防止这种情况，请在另一台机器上运行服务器，或用 AI agent 无法触及其文件的另一个操作系统用户运行。具体步骤见[安全安装指南（英文）](docs/secure-install.md)。
- 在第一台设备注册之前，任何能执行 `auth code` 的人都可以注册。启动后请立即注册。
- 二维码中包含注册码。5 分钟内看到它的人都可以注册，请不要让它出现在屏幕共享或录屏中。
- 能操作你已登录浏览器的 AI agent 可以冒充你操作。请在不用的浏览器上退出登录。在 `on` 模式下，批准重要卡片不再额外确认。
- tailnet 内未登录的设备可以连续输错 5 次使注册码失效（你会看到提醒）。
- Safari 标签页超过 7 天未打开时，登录状态可能会消失。

已经做到的：

- 卡片文字和附件视为不可信输入。界面从不把它们当作 HTML 渲染，页面内只显示图片和视频
- 拒绝来自其他网页的请求（CSRF、DNS rebinding）
- 上传 URL 只能使用一次
- 无需登录即可使用的 Web API 只有通知按钮使用的 `/api/push/act`。它只接受绑定到某一张卡片及其版本的签名令牌（24 小时），仅适用于普通风险的 yes/no 卡片，每张卡片只能回答一次。推送订阅只接受 Apple、Google、Mozilla 和 Microsoft 的推送服务。

## 尚未支持

iPhone 通知内的回答按钮（只能点按）、把结果返回到 AI 会话（webhook）、Telegram。

## 开发

```bash
npm test
```

## 许可证

[MIT](LICENSE)
