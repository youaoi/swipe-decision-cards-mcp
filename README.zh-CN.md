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
3. **不是简单的是或否，也有去处。** 附条件批准、写明理由否决、退回（“前提不对”）、搁置。
4. **用颜色区分项目。** 每个项目有自己的颜色、写作方针和理由选项。
5. **降低安全性的功能默认关闭。**

---

## 运行要求

- Node.js 24 或更高版本
- 若要在手机上回答，需要一种只有你的设备能访问这台电脑的方式，例如 [Tailscale](https://tailscale.com/)

唯一的运行时依赖是 `@modelcontextprotocol/sdk`。数据用 `node:sqlite` 保存在 SQLite 中（每个项目一个文件）。

## 快速开始

```bash
git clone https://github.com/youaoi/swipe-decision-cards-mcp.git
cd swipe-decision-cards-mcp
npm ci
openssl rand -hex 32 > api.key && chmod 600 api.key
node bin/cli.mjs --api-key-file ./api.key --lang zh-CN
```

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

### 在手机上打开

```bash
tailscale serve --bg --https=8445 http://127.0.0.1:8793
node bin/cli.mjs --api-key-file ./api.key --web-url https://<machine>.<tailnet>.ts.net:8445
```

Web 界面只接受发给 `localhost` 和 `--web-url` 所指主机的请求。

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
- `risk: high` 的卡片，以及内容超出屏幕的卡片，需要在详情页批准
- 附理由或备注的批准会标记 `has_conditions: true`
- “其他”会把卡片退回给 AI（`returned`），或搁置（`hold`）

## 项目设置

可在“设置”页面修改，也可以让 AI 通过 MCP 修改。

- 每个项目：暂停、排序、名称、图标、颜色、汇总与紧急通知、汇总间隔和发送分钟、重要卡片的滑动批准、创建方针、理由选项
- 全局：语言、免打扰时段、测试通知

不带启动选项 `--allow-high-risk-swipe` 时，无法开启重要卡片的滑动批准。

## MCP 工具

| 工具 | 作用 |
| --- | --- |
| `get_project` | 读取项目的创建方针和版本号（`guidelines_rev`）、卡片语言、固定规则和字数上限；不带参数时返回项目列表 |
| `update_project` | 创建或修改项目：名称、颜色、图标、排序、暂停、通知、创建方针、理由选项 |
| `get_settings` / `update_settings` | 读取全部设置／修改全局设置（语言、免打扰时段） |
| `create_upload` | 获取一次性上传 URL（10 分钟）。图片 20 MB，视频 95 MB，其他文件 50 MB |
| `create_card` | 创建卡片。`guidelines_rev` 过期时会拒绝，因此 AI 会先读方针 |
| `get_card` / `list_cards` | 读取回答 |
| `update_card` | 修改卡片（`rev` 递增，之前的回答失效）或关闭 |
| `reply_card` | 回复被退回的卡片 |

没有任何工具可以产生回答。回答只能在 Web 界面完成。

## 通知

将 `CARDS_NTFY_URL` 设为 [ntfy](https://ntfy.sh/) 主题 URL。`urgent` 立即通知，`normal` 每 30 分钟汇总发送（整点和半点，可用项目的 `digest_minutes` 修改），`low` 不通知。点击通知即可打开卡片。

已暂停的项目，以及关闭了对应类型通知的项目不会发送通知。免打扰时段内的 `normal` 卡片在时段结束后发送（`urgent` 立即发送）。

通知正文包含问题内容。使用公共 ntfy 服务器时，请使用无法被猜到的主题名。

---

## 配置

| 选项 | 环境变量 | 默认值 |
| --- | --- | --- |
| `--mcp-port` | `CARDS_MCP_PORT` | `8792` |
| `--web-port` | `CARDS_WEB_PORT` | `8793` |
| `--data-dir` | `CARDS_DATA_DIR` | `~/.local/share/swipe-decision-cards` |
| `--api-key-file` | `CARDS_API_KEY_FILE` | 必填（每行一个密钥） |
| `--web-url` | `CARDS_WEB_URL` | 无。用于通知链接和允许的主机 |
| `--public-mcp-url` | `CARDS_PUBLIC_MCP_URL` | 无。上传 URL 根据请求的主机生成。当 MCP 位于隧道或代理之后时请指定 |
| `--ntfy-url` | `CARDS_NTFY_URL` | 无（不通知）。主题名是机密，建议用环境变量 |
| `--lang` | `CARDS_LANG` | 根据 `LANG` 判断，否则为 `en`。可选 `en`、`ja`、`zh-CN`、`ko` |

## 有风险的选项

| 选项 | 环境变量 | 你放弃的东西 |
| --- | --- | --- |
| `--allow-high-risk-swipe` | `CARDS_ALLOW_HIGH_RISK_SWIPE=1` | 配合项目设置 `allow_swipe_high_risk`，重要卡片可以一次滑动批准 |

---

## 能防住什么，不能防住什么

两个监听端口都只绑定 `127.0.0.1`。

| 监听 | 提供内容 | 可以公开到 |
| --- | --- | --- |
| MCP（8792） | `/mcp`（Bearer 令牌）、`/uploads/<一次性令牌>`、`/healthz` | 可以公开到互联网（例如通过 Cloudflare Tunnel）。没有频率限制 |
| Web（8793） | Web 界面和回答 API | **只限你自己的设备** |

**Web 界面没有身份验证。** 任何能访问它的人都能阅读并回答卡片。切勿公开到互联网。在共享的 tailnet 上，请限制可访问的人。

**在同一台机器上拥有 shell 权限的 AI agent 可以直接调用 Web API 回答自己的卡片（包括重要卡片），也能修改创建方针、通知等设置。** MCP 中没有回答工具并不能阻止这样的 agent。设备注册可以提高门槛，但尚未实现。用另一个操作系统用户运行服务器也防不住，因为同一台机器上的所有用户都能连接到同一个 `127.0.0.1` 端口。要防止这种情况，请把服务器运行在 AI agent 无法操作的另一台机器上。让 agent 只能通过隧道或代理访问 MCP 端口，并限制访问，使 Web 界面只有手机能打开（例如使用 Tailscale ACL）。

已经做到的：

- 卡片文字和附件视为不可信输入。界面从不把它们当作 HTML 渲染，页面内只显示图片和视频
- 拒绝来自其他网页的请求（CSRF、DNS rebinding）
- 上传 URL 只能使用一次

## 尚未支持

通知内的回答按钮、把结果返回到 AI 会话（webhook）、Telegram。

## 开发

```bash
npm test
```

## 许可证

[MIT](LICENSE)
