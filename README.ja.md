# swipe-decision-cards-mcp（判断カード）

[English](README.md) | [日本語](README.ja.md) | [Changelog](CHANGELOG.md)

![swipe-decision-cards-mcp](./assets/screens.png)

**AI は判断事項をカードに溜める。人は空き時間にスワイプして答える。**

MCP サーバーと小さな Web アプリです。AI エージェントは判断が必要になると、会話を止めて待つ代わりにカードを作ります。人はスマートフォンで、右＝承認、左＝否認、上＝詳細、で回答します。

---

## コンセプト

1. **「Yes」が常に予想どおりの回答。** AI はあなたの回答を予想し、*Yes* がその予想になる形で質問を書きます。多くのカードは1回のスワイプで終わります。
2. **1枚に1つの判断を、ひと目で読める長さで。** 件名30文字、質問160文字、理由60文字。長い説明は詳細シートに書きます。
3. **単純な Yes／No で済まない場合も受けられる。** 条件つき承認、理由つきの否認、差し戻し（「前提が違う」など）、保留。
4. **プロジェクトは色で見分ける。** 色、カードの作成方針、理由の候補をプロジェクトごとに持てます。
5. **安全性を下げる機能は、既定でオフ。**

---

## 必要なもの

- Node.js 24 以上
- スマートフォンから回答する場合は、[Tailscale](https://tailscale.com/) など、自分の端末だけで Mac などに届く手段

依存は `@modelcontextprotocol/sdk` のみです。保存には `node:sqlite` を使います（プロジェクトごとに1ファイル）。

## 起動

```bash
git clone https://github.com/youaoi/swipe-decision-cards-mcp.git
cd swipe-decision-cards-mcp
npm ci
openssl rand -hex 32 > api.key && chmod 600 api.key
node bin/cli.mjs --api-key-file ./api.key
```

- MCP：`http://127.0.0.1:8792/mcp`
- 回答画面：`http://127.0.0.1:8793/`

API キーのファイルがないか空の場合は起動しません。

### AI をつなぐ

Claude Code の場合：

```bash
claude mcp add --transport http swipe-decision-cards http://127.0.0.1:8792/mcp \
  --header "Authorization: Bearer $(cat api.key)"
```

Streamable HTTP と Bearer トークンに対応した MCP クライアントなら使えます。つないだら「`my-app` というプロジェクトを作って、判断が必要なことは判断カードで聞いて」などと頼みます。

### スマートフォンで開く

```bash
tailscale serve --bg --https=8445 http://127.0.0.1:8793
node bin/cli.mjs --api-key-file ./api.key --web-url https://<machine>.<tailnet>.ts.net:8445
```

回答画面は、`localhost` と `--web-url` のホストへのリクエストだけを受け付けます。

---

## 回答のしかた

| 操作 | キーボード | 結果 |
| --- | --- | --- |
| 右スワイプ | → | 承認（AI の予想どおり） |
| 左スワイプ | ← | 否認 |
| 上スワイプ | ↑ | 詳細と添付。理由つきで回答 |
| — | ⌘/Ctrl+Z | 元に戻す（5秒以内） |

スワイプしかけた時点で、カードが色で覆われ、選択肢の名前（例「実装する」／「見送る」）が表示されます。すべての操作にボタンもあり、押すと同じ動きをします。

- 回答は即時に保存し、5秒後に確定します。確定前は AI から見えません
- `risk: high` のカードと、本文が画面に収まらないカードは、詳細を開いて承認します
- 理由や入力つきの承認は `has_conditions: true`（条件つき承認）になります
- 「その他」は差し戻し（`returned`）、理由が「保留」なら `hold` です

## プロジェクトの設定

画面の「設定」で、次の項目を変えられます。AI に MCP で依頼することもできます。

- プロジェクトごと：一時停止、並び順、名前、アイコン、色、通常と急ぎの通知、まとめ通知の間隔と「毎時何分」、重要カードのスワイプ承認、作成方針、理由の候補
- 全体：通知しない時間帯、テスト通知

重要カードのスワイプ承認は、起動オプション `--allow-high-risk-swipe` がなければ変えられません。

## MCP ツール

| ツール | 内容 |
| --- | --- |
| `get_project` | 作成方針と版番号（`guidelines_rev`）を読む。省略するとプロジェクト一覧 |
| `update_project` | プロジェクトの作成・変更（名前、色、アイコン、並び順、一時停止、通知、作成方針、理由の候補） |
| `get_settings` / `update_settings` | 設定の一覧を読む／全体の設定（通知しない時間帯）を変える |
| `create_upload` | 添付用の使い捨て URL（10分間有効）。画像20MB、動画95MB、その他50MBまで |
| `create_card` | カードを作る。`guidelines_rev` が古いと拒否するので、AI は方針を読んでから作る |
| `get_card` / `list_cards` | 回答を読む |
| `update_card` | 直す（`rev` が上がり、前の回答は無効）／終了にする |
| `reply_card` | 差し戻されたカードに返事をする |

回答を作るツールはありません。回答は画面から行います。

## 通知

`CARDS_NTFY_URL` に [ntfy](https://ntfy.sh/) のトピック URL を指定します。`urgent` はすぐに、`normal` は30分ごと（毎時00分と30分）にまとめて通知し（間隔はプロジェクトの `digest_minutes` で変更できます）、`low` は通知しません。通知を開くとカードが表示されます。

一時停止中のプロジェクトと、その種類の通知をオフにしたプロジェクトは通知しません。通知しない時間帯の `normal` は、明けてから送ります（`urgent` はすぐ送ります）。

通知の本文には質問文が入ります。公開の ntfy サーバーを使う場合は、推測されないトピック名にしてください。

---

## 設定

| 引数 | 環境変数 | 既定値 |
| --- | --- | --- |
| `--mcp-port` | `CARDS_MCP_PORT` | `8792` |
| `--web-port` | `CARDS_WEB_PORT` | `8793` |
| `--data-dir` | `CARDS_DATA_DIR` | `~/.local/share/swipe-decision-cards` |
| `--api-key-file` | `CARDS_API_KEY_FILE` | 必須（1行に1つの鍵） |
| `--web-url` | `CARDS_WEB_URL` | なし。通知のリンクと、受け付ける Host に使う |
| `--public-mcp-url` | `CARDS_PUBLIC_MCP_URL` | なし。添付の URL はリクエストの Host から作る |
| `--ntfy-url` | `CARDS_NTFY_URL` | なし（通知しない）。トピックは秘密なので環境変数を推奨 |

## 危険なオプション

| 引数 | 環境変数 | 失うもの |
| --- | --- | --- |
| `--allow-high-risk-swipe` | `CARDS_ALLOW_HIGH_RISK_SWIPE=1` | プロジェクト設定 `allow_swipe_high_risk` と合わせて、重要カードを1回のスワイプで承認できるようになる |

---

## 守れること・守れないこと

どちらの待受口も `127.0.0.1` だけで待ち受けます。

| 待受口 | 内容 | 公開先 |
| --- | --- | --- |
| MCP（8792） | `/mcp`（Bearer 認証）、`/uploads/<使い捨てトークン>`、`/healthz` | インターネットに公開できる（Cloudflare Tunnel など）。回数制限はありません |
| 画面（8793） | 回答画面と回答の API | **自分の端末だけ** |

**回答画面には認証がありません。** 届く人は誰でもカードを読み、回答できます。インターネットには公開しないでください。共有の tailnet では、到達できる人を制限してください。

**同じ Mac でシェルを使える AI エージェントは、画面の API を直接呼んで、重要カードを含めて自分のカードに回答できます。作成方針や通知などの設定も変えられます。** MCP に回答のツールがないことは、そうしたエージェントへの防御にはなりません。端末登録を入れれば難しくできますが、未実装です。完全に防ぐには、サーバーを別の OS ユーザーで動かしてください。

守っていること：

- カードの文章と添付は、信頼できない入力として扱います。画面では HTML として解釈せず、画面内に表示するのは画像と動画だけです
- 別の Web ページからのリクエスト（CSRF、DNS rebinding）は拒否します
- アップロード用の URL は1回しか使えません

## まだ無いもの

通知内の回答ボタン、AI のセッションへの結果の返却（Webhook）、Telegram、日本語以外の画面。

## 開発

```bash
npm test
```

## ライセンス

[MIT](LICENSE)
