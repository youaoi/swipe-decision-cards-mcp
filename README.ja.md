# swipe-decision-cards-mcp（判断カード）

[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [한국어](README.ko.md) | [Changelog](CHANGELOG.md)

![swipe-decision-cards-mcp](./assets/cover.ja.gif)

**AI は判断事項をカードに溜める。人は空き時間にスワイプして答える。**

MCP サーバーと小さな Web アプリです。AI エージェントは判断が必要になると、会話を止めて待つ代わりにカードを作ります。人はスマートフォンで、右＝承認、左＝否認、上＝詳細、で回答します。

> **[Tailscale](https://tailscale.com/) と組み合わせると、とても便利です。** パソコンとスマートフォンに入れておけば、`tailscale serve` を実行してその URL を `--web-url` に指定するだけで、外出先からも HTTPS でカードに答えられます。インターネットには公開せず、画面に届くのは自分の Tailscale ネットワーク内の端末だけです。手順は[スマートフォンで開く](#スマートフォンで開く)を見てください。

![デモ：判断カードをスワイプで回答する](./assets/demo.ja.gif)

![流れ：AI がカードを作る → 通知が届く → スワイプする → AI が回答を読む](./assets/flow.ja.png)

![画面](./assets/screens.ja.png)

## 対応言語

| 言語 | コード |
| --- | --- |
| 日本語 | `ja` |
| English（英語） | `en` |
| 简体中文（簡体字中国語） | `zh-CN` |
| 한국어（韓国語） | `ko` |

画面、通知、エラー、固定ルール、作成方針と理由の候補の初期値は、選んだ言語になります。AI にはその言語でカードを書くように伝えます。中国語と韓国語は母語話者の校正を受けていないため、直したほうがよい表現があれば教えてください。

言語は「設定」画面の選択 → `--lang` / `CARDS_LANG` → `LANG` → 英語、の順で決まります。

---

## コンセプト

1. **「Yes」が常に予想どおりの回答。** AI はあなたの回答を予想し、*Yes* がその予想になる形で質問を書きます。多くのカードは1回のスワイプで終わります。
2. **1枚に1つの判断を、ひと目で読める長さで。** 日本語と中国語では件名30文字、質問160文字、理由60文字です（韓国語は1.5倍、英語は2倍）。長い説明は詳細シートに書きます。
3. **単純な Yes／No で済まない場合も受けられる。** 条件つき承認、理由つきの否認、差し戻し（「前提が違う」など）、保留に加えて、画像・動画・音声・文章差分・複数案を並べて比べる比較判断カード（`kind: "compare"`）に対応しています。
4. **プロジェクトは色で見分ける。** 色、カードの作成方針、理由の候補をプロジェクトごとに持てます。
5. **安全性を下げる機能は、既定でオフ。**

---

## 必要なもの

- Node.js 24 以上
- スマートフォンから回答する場合は、[Tailscale](https://tailscale.com/) など、自分の端末だけでサーバーのコンピューターに届く手段

依存は `@modelcontextprotocol/sdk`、`@simplewebauthn/server`（パスキー）、`uqr`（QR コード）、`web-push`（プッシュ通知）です。保存には `node:sqlite` を使います（プロジェクトごとに1ファイル）。

## 起動

```bash
openssl rand -hex 32 > api.key && chmod 600 api.key
npx -y swipe-decision-cards-mcp --api-key-file ./api.key
```

ソースから動かす場合は、[リポジトリ](https://github.com/youaoi/swipe-decision-cards-mcp)を clone して `npm ci` を実行し、この README の `npx -y swipe-decision-cards-mcp` を `node bin/cli.mjs` に読み替えてください。

- MCP：`http://127.0.0.1:8792/mcp`
- 回答画面：`http://127.0.0.1:8793/`

API キーのファイルがないか、キーが1つも書かれていない場合は起動しません。

シェルのコマンドは macOS と Linux 向けです（Windows は未確認）。`openssl` がない環境では、次の形でキーのファイルを作れます：`node -e "require('fs').writeFileSync('api.key', require('crypto').randomBytes(32).toString('hex'))"`

### AI をつなぐ

Claude Code の場合：

```bash
claude mcp add --transport http swipe-decision-cards http://127.0.0.1:8792/mcp \
  --header "Authorization: Bearer $(cat api.key)"
```

Streamable HTTP と Bearer トークンに対応した MCP クライアントなら使えます。つないだら、次の手順でスキルを入れます。

### いつ使うかをエージェントに指示する

カードの書き方はサーバーがエージェントに伝えます。**いつ使うか**は、利用者がプロジェクトごとに決めます。カードに回答しても、エージェントは自動では再開しません。次に確認したときに回答を読みます。

#### グローバルスキルを入れる（おすすめ）

スキルは、全プロジェクト共通で一度だけ入れます。

```bash
npx skills add youaoi/swipe-decision-cards-mcp --skill decision-cards -g
```

次に、カードを使うプロジェクトごとに `/decision-cards setup` を実行します（「判断カードをセットアップして」と頼んでもかまいません）。エージェントがプロジェクト名の候補と、`AGENTS.md` や `CLAUDE.md` に書き込む文を見せ、了承を得てから書き込みます。以後は、どのフォルダ、ワークツリー、エージェントでも同じ名前を使います。セットアップしていないプロジェクトでは、カードを使いません。

名前の候補は `origin` のリポジトリ名から決めるので、ワークツリーや別に作ったクローンでも同じになります。カードをやめるときは、`<!-- decision-cards:start -->` から `<!-- decision-cards:end -->` までを、この2行も含めて消してください。

`~/.claude/CLAUDE.md` などの全体の指示に判断カードの決まりを書いている場合は、カードを使うプロジェクトを先にセットアップし、その後で消してください。残っている間は、どのプロジェクトでもカードを使います。

#### スキルを使わない（リポジトリの `CLAUDE.md` や `AGENTS.md` に書く）

`my-app` は自分のプロジェクト名に置き換えてください。プロジェクトがまだなければ、エージェントに `update_project` で作るよう頼みます。

```markdown
## 判断カード（swipe-decision-cards MCP）

私の判断が必要になったら、チャットで止まって待たずに、プロジェクト `my-app` にカードを作る。

- カードにする: 方針の選択、仕様の確認、公開・削除・課金の前の承認
- `kind: "compare"` を使う: 画像・動画・音声の比較、文章差分、複数案の比較（1枚1問。関連するカードは同じ `tag` を付けてまとめる）
- カードにしない: 自分で調べれば分かること、すぐ元に戻せる小さな判断
- 会話中ですぐ答えが返る確認は、チャットで聞く
- このツールが使えないときは、チャットで聞く。承認は省略しない

### 自律作業中（長い作業、/goal、/loop）

私は画面を見ていない前提で動く。黙って決めず、止まって待つこともしない。

- 元に戻せるが、やり直しに手間がかかる判断（設計、文言、UI など）: カードを作り、予想した答えで仮に進める。戻しやすいように分けておく（コミットを分けるなど）
- 元に戻せない操作（削除、公開、課金、外部への送信）: `risk: high` のカードを作り、承認されるまで実行しない。待つ間はほかの作業を進める
- 残りがすべて回答待ちになったら、待っているカードを報告して終える。目標を達成するためでも、未承認の操作はしない

### 回答の確認

作業の区切りと次の開始時に、`list_cards` に `project` と `unread: true` を付けて確認する（短い間隔で繰り返さない）。

- 却下（`approved: false`）: 実行しない。仮に進めていたら元に戻す
- 条件付き（`has_conditions`）: `get_card` で条件を読んで従う
- 選択式・比較（`choice` / `compare`）: `verdict.selected`（`compare` は `selected_labels`・`selected_meta` も）を読む
- 差し戻し（`returned`）: `reply_card` で返答する
- 保留（`hold`）: 進めない。用件が済んだか不要になったら閉じる
- 回答への対応が済んだら、カードを閉じる（`update_card` の `close_reason`）
```

`/goal` のように目標を渡して作業させる場合は、目標に終わり方も書いてください。回答待ちが「未完了の作業」と扱われないようにするためです。

```text
/goal テストがすべて通る。残りが判断カードの回答待ちだけなら、待っているカードを報告して終了してよい
```

### スマートフォンで開く

```bash
tailscale serve --bg --https=8445 http://127.0.0.1:8793
npx -y swipe-decision-cards-mcp --api-key-file ./api.key --web-url https://<machine>.<tailnet>.ts.net:8445
```

回答画面は、`localhost` と `--web-url` のホストへのリクエストだけを受け付けます。パスキーは1つのホスト名に結びつくため、`--web-url` を指定した場合は、このコンピューターでもその URL で開きます（`localhost` を開くと移ります）。`--web-url` は、ホスト名の `https` URL か `localhost` にしてください。

---

## パスキーでログイン

回答画面は、パスキー（Face ID、Touch ID など）でログインして使います。

**最初の端末を登録する**：サーバーを動かしているコンピューターで次を実行します。6桁のコード（5分間、1回だけ）が表示されます。

```bash
npx -y swipe-decision-cards-mcp auth code    # --data-dir を指定して起動した場合は、同じものを付ける
```

コードは画面に入力します。`--web-url` が `https` のときは、`auth code` にも同じ `--web-url`（または `CARDS_WEB_URL`）を指定すると QR コードも表示されます。スマートフォンのカメラで読み取ると、コードが入力済みの登録画面が開くので、「パスキーを作って登録」を押してください。`--open` を付けると、QR コードをブラウザに大きく表示します（本人だけが読める一時ファイルを開き、10秒後に消します）。

端末を1台も登録していない間は、AI からのカードとプロジェクトの登録は受け付けたまま、MCP の応答で、ユーザーに `auth code` の実行を頼むよう AI に伝えます。コードと QR コードは、MCP と通知には出しません。画面の API は、ログイン中の端末にだけ返します。

`auth code` がコードを出すのは、登録した端末が1台もないときだけです。2台目以降は、ログイン中の端末の「設定」→「別の端末も追加」を押します。QR コードと、URL を送るボタン（AirDrop、メッセージ、コピー）を手順と一緒に表示し、「やめる」でコードを使えなくできます。コード発行の通知には、コードを含まない URL だけを載せます。同じ Apple アカウントの端末は、同期されたパスキーでそのままログインできます。

**端末をすべてなくした場合**：`npx -y swipe-decision-cards-mcp auth reset` で端末の登録とログインを消します（カードと設定は残ります）。その後、`auth code` でやり直します。Slack のログインとプッシュ通知の購読も消えます。

| モード | 求めること |
| --- | --- |
| `--auth on`（既定） | 端末ごとに一度ログイン。30日間（使うたびに延長、最長90日） |
| `--auth strict` | 加えて、重要カードの承認、画面からの安全に関わる設定の変更（作成方針、一時停止、通知、通知しない時間帯）、端末の追加と削除に、毎回パスキー。重要カードのスワイプ承認は使えません。Slack から重要カードは承認できません |
| `--auth off` | ログインなし。危険です（下を参照） |
| `--auth slack` | パスキーの代わりに Slack でログイン。ログインは24時間有効で、Slack の役割で見えるものとできることが決まります（[docs/slack.ja.md](docs/slack.ja.md#6-web-にも-slack-でログインする--auth-slack)） |

**AI からの設定変更**：`on` と `strict` では、AI が MCP から一時停止、通知、作成方針、通知しない時間帯を変えたり、重要カードのスワイプ承認を有効にしたりしても、すぐには反映しません。「設定の変更リクエスト」として画面に出ます。内容（変更前 → 変更後）はサーバーが作り、承認すると反映します。`slack` でも同じで、承認できるのは管理者だけです。

**お知らせ**：端末の登録と削除、リセット、コードの発行は、確認するまで画面に表示し、`CARDS_NTFY_URL` にも送ります。これらと変更リクエストは、通知の停止、一時停止、通知しない時間帯に関係なく送ります。

---

## 回答のしかた

| 操作 | キーボード | 結果 |
| --- | --- | --- |
| 右スワイプ | → | 承認（AI の予想どおり） |
| 左スワイプ | ← | 否認 |
| 上スワイプ | ↑ | 詳細と添付。理由つきで回答 |
| — | ⌘/Ctrl+Z | 元に戻す（既定は5秒以内） |

スワイプしかけた時点で、カードが色で覆われ、選択肢の名前（例「実装する」／「見送る」）が表示されます。すべての操作にボタンもあり、押すと同じ動きをします。

- 回答は即時に保存し、5秒後（`--undo-seconds` で 0〜60 秒に変更可）に確定します。確定前は AI から見えません。回答し直している途中は `verdict.changing` が `true` になるので、AI は実行せずに読み直します
- `risk: high` のカード、`kind: "compare"`（比較判断カード）、本文が画面に収まらないカードは、詳細・比較シートを開いて承認します
- `kind: "compare"` は1枚1問で、画像・動画・音声・文章案を並べて比較できます（基準項目・`focus_box` の等倍切り出し・全画面の拡大比較（並列／ワイプ）・ブラインドモード・比較軸表・行差分に対応）
- 画像は全画面で拡大できます。添付画像はタップ、どの画像もピンチアウトで開きます。ピンチ、ダブルタップ、ホイールで拡大し、ドラッグで移動します。比較の2枚は、ワイプ比較でも一緒に動きます。ページ全体はピンチで拡大できないため、文字の大きさは設定で選んでください（端末ごとに保存）。下の倍率表示を押すと、1倍、2倍、4倍、8倍、最大の順に切り替わり、全体表示に戻ります。
- 音声（wav・mp3・m4a・ogg）の候補は聴き比べできます。波形を同じ時間軸で並べ、再生位置を保ったまま候補を切り替え、ドラッグした区間を繰り返せます。音量は既定でそろえます（カードの `match_loudness: false` でオフにでき、画面でも切り替えられます）。そのまま同じ画面で選べます。ほかのカードに添付した音声は、その場で再生できます
- 動画の候補は、同じ全画面の拡大比較で見比べます。並列でもワイプでも再生位置がそろい、位置の移動、コマ送り、0.25〜2倍の速度、拡大、音を出す側の選択ができます
- `--allow-embeds` を指定すると、Figma と Canva のデザインをカードで見られます（`embeds`、比較は `embed_url`）。「表示する」を押すと全画面で読み込みます。非公開の Figma はログインして見ます。Canva は公開済みのデザインだけ表示できます（非公開のものは「アプリで開く」か、画像の添付で）。短縮リンク（`canva.link`）は「アプリで開く」だけになります。承認した後でもデザインは変わります
- 回答画面には、AI が各回答を読んだかが出ます。AI が `get_card` で取得すると既読です（`list_cards` と `wait` は数えません）。回答を変えると未読に戻ります。`list_cards` に `unread: true` を指定すると、未読だけが返ります
- `--t3-cli` を指定すると、回答待ちがなくなって未読の回答があるとき、カードのタブに「**回答済みを連絡**」が出ます。質問した T3 Code のスレッド（カードの `t3_thread`）に、未読のカード ID を送ります。返事を待っているスレッドとアーカイブ済みのスレッドには送らず、同じ回答は10分間は再送しません。回答を取り消せる時間の間は、ボタンが「**確定してAIに連絡**」になります。押すとその時点で回答が確定し、送れなかった場合も元に戻せません。このサーバーと同じコンピューターで T3 Code が起動している間だけ使えます
- 理由や入力つきの承認は `has_conditions: true`（条件つき承認）になります
- 送信ボタンの左のボタンで、回答に画像（PNG・JPEG・GIF・WebP）を4枚まで添付できます。画面側で長辺1024px（`--answer-image-edge` で変更可）に縮めるため、位置情報などの EXIF は残りません。`get_card` は画像そのものを MCP の image として AI に渡します（答え直し中は渡しません）。画像つきの承認は条件つき（`has_conditions`）になり、`gate` はコマンドを実行しません。添付できるのは画面からだけで、Slack からはできません
- 「その他」は差し戻し（`returned`）、理由が「保留」なら `hold` です
- 保留と差し戻しのカードは、一覧と詳細の「**終わらせる**」で終了にできます。回答は変わらないので、承認にも否認にもなりません（AI には `status: closed`、`approved: false` と見えます）。押した直後の「元に戻す」か、後から詳細の「保留に戻す」で戻せます。取り消し可能な時間内に押すと、回答はその時点で確定します。終わらせたカードは未読の連絡の対象から外れます

## カードの種類（コマンド・数値・日時・順位・差分）

`yesno`・`choice`・`compare` のほかに、次の `kind` があります。どれも `yes_label`・`no_label`・`yes_reason` が必須で、左スワイプは否認です。

| `kind` | 渡すもの | 承認のしかた | 回答（`verdict`） |
| --- | --- | --- | --- |
| `command` | `command`（4,000字まで）、`cwd`（任意） | 危険な操作の印がなければスワイプ可。あれば詳細を開く | `get_card` の `command` をそのまま実行する |
| `number` | `number: {min, max, step?, unit?}`、`predicted: ["5000"]` | 予想の値をスワイプで承認。変えるときは詳細 | `value`、`unit`、`modified` |
| `datetime` | `predicted: ["2026-12-24T09:00:00+09:00"]`（時差が必須）、`datetime: {min?, max?}` | 同上。過去と範囲外は承認できない | `value`（UTC の ISO 8601）、`modified` |
| `rank` | `options`（2〜6件）、`predicted`（全件を並べた順） | 同上。並べ替えは上へ・下へのボタンか、行のつまみのドラッグ | `selected`、`selected_labels`、`modified` |
| `diff` | `diff`（`git diff` の出力。50,000字、30ファイルまで） | 詳細を開いて承認。行をタップしてコメント（20件まで）。書いたコメントはラベルになり、タップで直し、×で消せる | `comments: [{file, line, side, code, text}]` |

- `approved` が true でも `modified` が true なら、予想ではなく `value` か `selected` に従います
- `command` は原文のまま保存します。削除・上書き、Git やデータベースの破壊的な操作、`sudo`、`curl … | sh`、見えない文字（`⟨U+202E⟩` のように表示）に印を付けます。**印は目安で、印がなくても安全とは限りません**。`risk` は自動では変わりません
- `diff` と、印のある `command` は、スワイプと通知のボタンでは承認できず、Slack と Minatto からは否認や差し戻しもできません（サーバー側で拒否します）。`--auth strict` では、この2つの承認にもパスキーの確認が必要です
- `risk` が `high` の `command` は、印がなくても詳細シートだけで承認します。`--allow-high-risk-swipe`、`--allow-high-risk-slack` を指定していても同じです
- 印には、取得して実行・Git の履歴の書き換え・上書き・消去のほか、`eval`、`base64 -d`、語の途中の引用符や `\` などの読みにくい書き方も含みます。CR（改行コードの違い）も見えない文字として表示します
- `diff` は、削除・名前変更・権限の変更・バイナリ（中身は表示できません）を閉じた状態の見出しにも出し、開いていないファイルの件数を承認ボタンの上に出します
- 更新前から開いたままの画面からは、`command`・`diff`・`number`・`datetime`・`rank` を承認できません。画面を読み込み直してください
- 通知のボタンは `yesno` だけです。Slack では `number`・`datetime` を入力画面で変えられ、`rank` は予想の順での承認だけです。3,000字を超える `command` は Slack と Minatto から回答できません
- **0.12.0 以前に戻す前に、新しい種類の開いているカードは終了してください。** 古い版は中身を出さない `yesno` のように表示し、承認できてしまいます

## プロジェクトの設定

画面の「設定」で、次の項目を変えられます。AI に MCP で依頼することもできます。

- プロジェクトごと：一時停止、並び順、名前、アイコン、色、通常と緊急の通知、まとめ通知の間隔と「毎時何分」（既定は全体と同じ）、重要カードのスワイプ承認、作成方針、理由の候補、回答待ちのコマンド（`wait_command`）を返すか
- 全体：言語、プロジェクトの並び順（カード追加が新しい順・手動・名前順）、回答待ちのコマンドを返すか、通知（まとめ通知の間隔と「毎時何分」、AI の手が空いたときの通知、通知しない時間帯、テスト通知）

`wait_command` の設定は、起動オプション `--wait-command` があるときだけ出ます。既定はオンです。全体をオフにすると、どのプロジェクトでも返しません。`wait` コマンドはオフでも使えます。

重要カードのスワイプ承認は、起動オプション `--allow-high-risk-swipe` がなければ変えられません。`--auth on` と `strict` では、MCP からの安全に関わる変更は承認を待ちます（[パスキーでログイン](#パスキーでログイン)）。

## MCP ツール

どの種類のカードも**同じ `/mcp` エンドポイント**と、`create_card` / `create_upload` ツールを共用します。

| ツール | 内容 |
| --- | --- |
| `get_project` | 作成方針と版番号（`guidelines_rev`）、カードを書く言語、固定ルール、文字数の上限を読む。省略するとプロジェクト一覧 |
| `update_project` | プロジェクトの作成・変更（名前、色、アイコン、並び順、一時停止、通知、作成方針、理由の候補） |
| `get_settings` / `update_settings` | 設定の一覧を読む／全体の設定（言語、通知しない時間帯、まとめ通知の間隔、AI の手が空いたときの通知）を変える |
| `create_upload` | 添付用の使い捨て URL（10分間有効）。画像20MB、動画95MB、音声（wav・mp3・m4a・ogg）とその他は50MBまで。`upload_id` は `attachments`、または `kind: "compare"` の `options[].upload_id` / `references[].upload_id` に渡す（最大12件） |
| `create_card` | カードを作る（`kind`: `"yesno"` / `"choice"` / `"compare"` / `"command"` / `"number"` / `"datetime"` / `"rank"` / `"diff"`）。`guidelines_rev` が古いと拒否するので、AI は方針を読んでから作る |
| `create_cards` | 1〜20枚をまとめて作る。全部作るか、1枚も作らない。`asker` と `tag` は共通の値（カードごとに上書き可） |
| `get_card` / `list_cards` | 回答を読む（`choice` / `compare` は `verdict.selected`、`compare` は `selected_labels` / `selected_meta`、`number` / `datetime` は `verdict.value`、`diff` は `verdict.comments`、Slack・Minatto で回答したときは回答者 `verdict.by` も返す）。回答に添えた画像（`verdict.attachments`）は `get_card` が返す。`get_card` は設定の変更リクエストの状態も返す。`list_cards` は `project`・`tag`・`asker`・`status`・`unread` で絞り込め、更新が新しい順に50枚まで返す（`limit` で500枚まで）。閉じたカードは `status` を指定したときだけ返す |
| `search_cards` | カードを作る前に、承認・否認が確定した過去のカードを探す（[過去の判断を探す](#過去の判断を探す)） |
| `update_card` | 直す（`rev` が上がり、前の回答は無効）／終了にする |
| `reply_card` | 差し戻されたカードに返事をする |

回答を作るツールはありません。回答は画面から行います。

## まとめて聞いて、答えを待つ

`wait` はカードの回答を待って、結果を JSON で出します。エージェントがバックグラウンドで実行すると、終わったときに再開できます。以下の `swipe-decision-cards-mcp` は、`npx -y swipe-decision-cards-mcp` でも同じです。

```bash
swipe-decision-cards-mcp wait --card c_a                                  # 1枚
swipe-decision-cards-mcp wait --card c_a --card c_b --mode all            # 複数（20枚まで）。any はどれか1枚
swipe-decision-cards-mcp wait --project my-app                            # そのプロジェクトで次に確定する回答
swipe-decision-cards-mcp wait --project my-app --since 1766460000000      # 前の結果の cursor から
swipe-decision-cards-mcp wait --url https://cards.example --api-key-file ./api.key --card c_a   # HTTP で待つ
```

- 終了コード：`0` 回答待ちでなくなった（回答・保留・差し戻し・クローズ）、`2` 時間切れ（`--timeout` 分、既定30分）、`1` エラー。**`0` は承認ではありません。** `verdict` か `get_card` で、承認かどうかと条件を確かめてください。
- 1枚のときは `{done, card_id, rev, status, verdict}`、2枚以上では `{done, mode, cards, pending}` を出します。
- `--project` は、始めた後に確定した回答・保留・差し戻しを返します（回答のないクローズは数えません。回答の後に閉じたカードは返します）。`--url` で待つ場合の起点は、最初にサーバーへ接続できた時点です。最初の接続に失敗すると、再試行せずにエラーになります。結果の `cursor` を次の `--since` に渡すと、間の回答も拾えます。自分が作ったカードを待つときは `--card` を使ってください。
- `--idle`（`--card` のときだけ）は、回答が来るまでほかにすることがない、という合図です。設定の「AI の手が空いたら、すぐ通知する」がオン（既定はオフ）なら、そのカードのまだ送っていない通知を、まとめ通知を待たずに1分ほどで送ります。
- `--url`（`CARDS_URL`）を指定すると、別のコンピューターやコンテナから待てます。URL は `https` か、このコンピューター宛ての `http` だけです。鍵は `--api-key-file`（`CARDS_API_KEY_FILE`）で渡します。接続が切れた場合や 429・5xx は、時間内で再試行します（`--project` の最初の接続を除く）。指定がなければ、データの場所を読み取り専用で開きます。データは変えませんが、SQLite が作業用のファイルを作るため、データのフォルダーへの書き込み権限が必要です。例外は `--idle` です。その設定がオンのときは、まだ送っていない通知の予定を書き換えます。優先順は `--url`、`--data-dir`、`CARDS_URL`、`CARDS_DATA_DIR` です。
- サーバーを更新した直後で「データの形が古い」と出る場合は、サーバーを一度起動してください。

`create` は、動作中のサーバーでカードをまとめて作ります。JSON は `create_cards` の入力と同じで、`guidelines_rev` は省略できます（今の版で作ります。作成方針を読んだかの確認は働きません）。

```bash
swipe-decision-cards-mcp create --api-key-file ./api.key --file cards.json --wait
```

```json
{ "project": "my-app", "asker": "release-bot", "cards": [
  { "title": "DB を移行する", "question": "今夜、移行しますか？", "yes_label": "移行する", "no_label": "見送る", "yes_reason": "利用が少ない時間です" }
] }
```

`--file` がなければ標準入力を読みます。接続先は `--url`（既定 `http://127.0.0.1:8792`）です。`--wait` を付けると、作成結果を標準エラーに、待ちの結果を標準出力に出し、終了コードは `wait` と同じになります。作成は自動で再試行しません。

`GET /wait`（MCP のポート、Bearer 認証）は `wait --url` が使う口です。`card`（複数可）と `mode`、または `project` と `since` を指定し、`hold`（0〜55 秒、既定25）まで応答を保留します。回答は作れません。`card` を指定したときの `idle=1` は `--idle` と同じで、それ以外は読むだけです。同時に保留できるのは全体で50件までで、超えると 429 を返します。

## シェルから聞く：`ask` と `gate`

どちらも動作中のサーバーでカードを作り、回答を待ちます。接続先は `--url`（`CARDS_URL`、既定 `http://127.0.0.1:8792`）、鍵は `--api-key-file`（`CARDS_API_KEY_FILE`）です。`ask` と `gate` は、最初の引数にしてください。

### `ask`：答えを終了コードで受け取る

```bash
swipe-decision-cards-mcp ask --project my-app --title "ログの削除" \
  --question "古いログを削除しますか？" --yes 削除する --no 残す --api-key-file ./api.key
```

標準出力は `{done, card_id, rev, status, verdict}` の JSON 1行です。選択式は `--option value=ラベル`（2つ以上）と `--predicted value`（複数選択は `--multi`）を指定し、`verdict.selected` を読みます。ほかに `--yes-reason`、`--supplement`、`--risk high`、`--urgency`、`--tag`、`--asker`、`--timeout`（分、既定30）があります。

| 終了コード | 意味 |
| --- | --- |
| `0` | 条件なしの承認 |
| `1` | エラー（プロジェクトが一時停止中、端末が未登録の場合を含む） |
| `2` | 時間切れ。カードは残り、`wait --card` で続きを待てます |
| `3` | 否認 |
| `4` | **条件付きの承認**。`verdict.reasons` と `note` を確認してください |
| `5` | 保留・差し戻し |
| `6` | クローズ、または内容の更新 |

### `gate`：承認されたらコマンドを実行する

```bash
swipe-decision-cards-mcp gate --project my-app --api-key-file ./api.key -- git push origin "$(git rev-parse HEAD)":refs/heads/main
```

- カードは常に**重要カード**です。詳細を開いて承認し（`strict` ではパスキーも必要）、通知のボタンでは承認できません。通知は既定で `urgent` です（`--urgency normal` で変更）。
- カードは `command` の種類で、コマンドは詳細シートを開いて承認します（スワイプや Slack を許可する設定があっても同じです）。コマンドはシェルを通さずに実行します。パイプなどが必要なら `-- sh -c '…'` と書いてください。全体がカードに表示されます。実行ファイルは `PATH` から絶対パスにし、カードに表示したパスをそのまま起動します。カードには引数を引用符で区切った形で載せ、見えない文字は回答画面で `⟨U+202E⟩` のように表示します。4,000字を超えるコマンドと、作業フォルダーの名前の前後に空白があるか500字を超える場合は、カードを作らずに断ります。
- 起動の直前にカードを読み直し、**条件なしの承認**で、内容が送ったままで、返事の追記がなく、期限内（`--timeout` 分、既定30）の場合だけ実行します。条件付き、保留、差し戻し、答え直し中、通信エラーでは実行しません。
- 実行しないまま終わったカードは閉じます。後から承認しても何も実行されません。承認は毎回新しいカードで取ります。

| 終了コード | 意味 |
| --- | --- |
| コマンド自身のコード | 実行した（シグナルで終わったら 128+n） |
| `124` | 時間切れで未実行 |
| `125` | 承認されず未実行、または gate のエラー |
| `126` / `127` | 起動できない / コマンドがない |

コマンド自身が 124〜127 を返すこともあります。実行しなかったときは、標準エラーの最後の行に `{"gate":"swipe-decision-cards","ran":false,"reason":"…","card_id":"…"}` を出します。標準出力はコマンドだけが使います。

**`gate` の限界**

- 事故を防ぐ仕組みで、サンドボックスではありません。シェルを使える AI は `gate` を通さずに実行でき、`CARDS_URL` を偽のサーバーに向けることもできます。強制するには、実行の権限を CI や別の OS ユーザーだけに持たせてください。
- `gate` は接続先のサーバーを認証しません。本物のサーバーが止まっている間に、別のプロセスが 8792 番（`--url` の接続先）を使うと、そのプロセスに API キーが送られ、承認したという応答も信じます。サーバーと別の OS ユーザーが使うコンピューターでは使わないでください。
- カードを作る要求の応答が失われた場合（通信断など）は、`gate` は実行せずに終わりますが、そのカードの ID がわからないため閉じられません。後から承認しても何も実行されないので、回答画面で不要なカードを確認してください。
- 承認の対象はコマンドの文字列です。実行するスクリプトの中身、環境変数、`PATH` の先の内容は確かめません。
- コマンドはカードに保存し、Slack や Minatto を使うプロジェクトではそこにも表示します（そこからは回答できません）。引数に秘密を書かないでください。
- git の pre-push フックでは、push の内容は標準入力で渡るため、カードに出ません。使う場合は `--supplement` に SHA を入れるか、上の例のように push 自体を `gate` で実行してください。

## 回答時の Webhook

回答が確定したら（取り消せる時間が過ぎたら）、起動時に指定した URL へ POST します。既定は無効です。

```bash
export CARDS_ANSWER_WEBHOOK_URL=https://automation.example/hooks/cards
export CARDS_ANSWER_WEBHOOK_SECRET="whsec_$(openssl rand -base64 32)"
```

- 両方そろうときだけ有効です。片方だけ、または不正な値では起動しません。URL は `https`（このコンピューター宛ては `http` も可）で、ユーザー名やパスワードは入れられません。秘密は `whsec_` に 24〜64 バイトの base64 を付けたもので、環境変数だけで受け取ります。送り先は起動設定だけで決まり、AI・画面・カードからは変えられません。
- 本文は ID と状態だけです。**承認か否認かは入りません。** 受け取る側が `get_card` で最新の内容を読んでください。

```json
{"type":"card.answered","timestamp":"2026-01-01T00:00:00.000Z","data":{"card_id":"c_…","project":"my-app","rev":1,"response_id":12,"status":"answered"}}
```

- `status` は `answered`・`hold`・`returned` です。取り消した回答、答え直した前の回答、内容が更新されたカードと、確定する前に閉じたカードの回答は送りません。
- 2xx 以外は 1・2・4・8 分後に再送し、5回で諦めます。リダイレクトは追わず、10秒で打ち切ります。停止などで24時間以上遅れた分は、起動時に捨てます。まれに取りこぼすことがあるため、重要な流れでは `list_cards` や `wait` でも確認してください。

形式は [Standard Webhooks](https://www.standardwebhooks.com/) です。受け取る側は、署名を定数時間で比較し、時刻のずれを5分以内にして、`webhook-id`（再送でも同じ）で重複を除いてください。

```js
import crypto from 'node:crypto';

const key = Buffer.from(process.env.CARDS_ANSWER_WEBHOOK_SECRET.slice('whsec_'.length), 'base64');
const seen = new Set(); // 実際には、再起動しても残る場所に保存する

// headers は小文字の名前、body は受け取ったままの文字列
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

## 過去の判断を探す

MCP ツール `search_cards` は、承認・否認が確定したカード（対応の後で閉じたものを含む）から、似た内容を探します。`query`（200文字まで）、`project`、`tag`、`limit`（1〜10、既定5）を指定します。日本語・中国語・ハングルは2文字ずつ、ほかは単語で一致を調べます（意味の近さは調べません）。

**過去の回答は好みの参考で、今回の操作の承認ではありません。** 取り消せない操作、結果の `ask_again` が `true`（重要カード、条件付き、答え直し中）、前提が違う場合は、新しいカードを作ります。

## 通知

`CARDS_NTFY_URL` に通知の送り先を指定します。送る形式は URL で決まります。

| URL | 形式 |
| --- | --- |
| `https://hooks.slack.com/…` | Slack の Incoming Webhook |
| `https://discord.com/api/webhooks/…` | Discord の Webhook（メンションは無効にします） |
| `?format=json` を付けた URL | JSON（`title`、`message`、`url`、`text`、`content`） |
| それ以外 | [ntfy](https://ntfy.sh/) のトピック（自前のサーバーを含む） |

`urgent` はすぐに、`normal` は30分ごと（毎時00分と30分）にまとめて通知し（間隔は、設定の「通知」で全体を、各プロジェクトで個別に変更できます）、`low` は通知しません。通知には、カードを開くリンクが付きます。

一時停止中のプロジェクトと、その種類の通知をオフにしたプロジェクトは通知しません。通知しない時間帯の `normal` は時間帯が終わるまで待ちます（`urgent` はすぐに送ります）。

設定の「通知」の「AI の手が空いたら、すぐ通知する」（既定はオフ）をオンにすると、エージェントが `wait --card … --idle` で「あとは待つだけ」と伝えたときに、早めに通知します。通知の文で、AI が待っていることが分かります。送るのは未通知のカードだけで、1分ほどの間にまとめて1件にします。もう一度待っても、二重には通知しません。通知しない時間帯とプロジェクトごとの通知設定は、ここでも効きます。待たずに終わるエージェントからは合図が出ないので、いつもの間隔で届きます。

通知の本文には質問文が入り、指定したサービスに送られます。Webhook の URL は秘密として扱ってください。公開の ntfy サーバーを使う場合は、推測されないトピック名にしてください。

### プッシュ通知（この端末）

回答画面をホーム画面に追加した端末には、ntfy を使わずに直接通知できます。設定の「通知」にある「この端末（プッシュ通知）」で通知を許可してください。iPhone（iOS 16.4 以降）では、ホーム画面から開いた画面でだけ使えます。

- **`CARDS_NTFY_URL` とは独立**しています。どちらか一方でも、両方でも使えます。設定は端末ごとです。
- `urgent` は必ず届きます。`normal` は、端末ごとに **1枚ずつ**・**まとめて**（上と同じ間隔）・**受け取らない** から選べます。一時停止、プロジェクトごとの通知設定、通知しない時間帯は、ntfy と同じように効きます。
- アイコンのバッジに、回答待ちの枚数が出ます。iPhone では、通知が届いたときと、アプリを開いている間に更新されます。
- 送るのは**件名だけ**です。ブラウザの提供元（Apple・Google・Mozilla・Microsoft）の通知サービスを、暗号化されたまま通ります。質問文は含みません。
- 1枚ずつ受ける通常カードの通知には、対応するブラウザ（Android・パソコンの Chrome）で**承認・否認のボタン**が付きます。iPhone では表示されないので、通知をタップしてカードを開いてください。重要カード・選択式のカード・比較カードには付きません。ボタンはそのカードと版だけに使える 24 時間のトークンを持ち、通知からの回答は 1 回だけです（アプリでカードを開けば回答を変えられます）。`--auth slack` では、どの通知にもボタンは付きません。
- セキュリティのお知らせ（端末の登録・削除、リセット、登録コードの発行）と設定の変更リクエストは、画面への表示と `CARDS_NTFY_URL` で知らせます（プッシュ通知では送りません）。
- `--auth slack` では、各自が自分の端末を購読し、役割のあるプロジェクトの通知だけを受け取ります。パスキーのログインで登録した購読はこのモードでは使わず、逆も同じです（[docs/slack.ja.md](docs/slack.ja.md#6-web-にも-slack-でログインする--auth-slack)）。
- 設定で端末を削除すると、その端末の購読も消えます。
- 回答画面のファイル（スクリプト・スタイル・アイコン）はブラウザに保存するので、速く開きます。サーバー側のファイルが変わると入れ替わります。

---

## Slack で回答する（チーム向け）

選んだプロジェクトのカードを Slack のチャンネルに出し、指定した人（管理者、重要承認者、通常承認者）だけが回答できるようにできます。サーバーから Slack へ接続するので、インターネットに公開する必要はありません。手順は [docs/slack.ja.md](docs/slack.ja.md) にあります。Web にも Slack でログインさせる場合は `--auth slack` を使います。

## Minatto で回答する

選んだプロジェクトのカードを、MiNATTO（エージェントと人のチャット。開発中）のチャンネルにも出せます。指定した人が、パスキーでログインしてその場で回答します。サーバーから Minatto へ接続するので、インターネットに公開する必要はありません。手順は [docs/minatto.ja.md](docs/minatto.ja.md) にあります。

## 設定

| 引数 | 環境変数 | 既定値 |
| --- | --- | --- |
| `--mcp-port` | `CARDS_MCP_PORT` | `8792` |
| `--web-port` | `CARDS_WEB_PORT` | `8793` |
| `--data-dir` | `CARDS_DATA_DIR` | `~/.local/share/swipe-decision-cards` |
| `--api-key-file` | `CARDS_API_KEY_FILE` | 必須（1行に1つの鍵） |
| `--web-url` | `CARDS_WEB_URL` | なし。通知のリンクと、受け付ける Host に使う |
| `--public-mcp-url` | `CARDS_PUBLIC_MCP_URL` | なし。添付の URL はリクエストの Host から作る。MCP をトンネルやプロキシの後ろに置く場合は指定する |
| `--ntfy-url` | `CARDS_NTFY_URL` | なし（通知しない）。ntfy・Slack・Discord（[通知](#通知)）。URL は秘密なので環境変数を推奨 |
| `--lang` | `CARDS_LANG` | `LANG` から判定し、なければ `en`。`en`、`ja`、`zh-CN`、`ko` |
| `--auth` | `CARDS_AUTH` | `on`。`on`、`strict`、`off`、`slack`（[パスキーでログイン](#パスキーでログイン)） |
| `--undo-seconds` | `CARDS_UNDO_SECONDS` | `5`（0〜60）。回答画面で取り消せる秒数。画面や MCP からは変えられません。短くすると、誤ってスワイプした回答が早く AI に届きます。`0` では取り消せません |
| `--answer-image-edge` | `CARDS_ANSWER_IMAGE_EDGE` | `1024`（256〜4096）。回答に添える画像を縮める長辺のピクセル数。大きくすると細部が残りますが、AI が使うトークンが増えます。2000 を超える画像は受け付けない AI があります |
| `--wait-command-format` | `CARDS_WAIT_COMMAND_FORMAT` | `path`。`wait_command` の形。指定すると `--wait-command` も有効になります。`path` は今のコンピューターの絶対パス、`npx` は `npx -y swipe-decision-cards-mcp@<版>`、`name` は `swipe-decision-cards-mcp`（実行する側に、サーバーと同じ版以上が必要です）。`npx` と `name` はデータの場所を含まないので、既定以外の場合はエージェント側に `CARDS_DATA_DIR`、または `CARDS_URL` と `CARDS_API_KEY_FILE` を設定します |
| `--answer-webhook-url` | `CARDS_ANSWER_WEBHOOK_URL` | なし（送らない）。`CARDS_ANSWER_WEBHOOK_SECRET`（環境変数だけ）も必要（[回答時の Webhook](#回答時の-webhook)） |
| `--t3-cli` | `CARDS_T3_CLI` | なし（無効）。T3 Code の `t3` コマンド（[危険なオプション](#危険なオプション)） |
| `--slack-config` | `CARDS_SLACK_CONFIG` | なし。`CARDS_SLACK_BOT_TOKEN` と `CARDS_SLACK_APP_TOKEN` も必要（[Slack で回答する](#slack-で回答するチーム向け)） |
| — | `CARDS_SLACK_CLIENT_ID`、`CARDS_SLACK_CLIENT_SECRET` | なし。`--auth slack` で必要。環境変数のみ（[docs/slack.ja.md](docs/slack.ja.md#6-web-にも-slack-でログインする--auth-slack)） |
| `--minatto-url` | `CARDS_MINATTO_URL` | なし。`CARDS_MINATTO_TOKEN` と `--minatto-config` も必要（[Minatto で回答する](#minatto-で回答する)） |
| `--minatto-config` | `CARDS_MINATTO_CONFIG` | なし。プロジェクト、チャンネル、承認者（[docs/minatto.ja.md](docs/minatto.ja.md#2-設定ファイル)） |

## 危険なオプション

| 引数 | 環境変数 | 失うもの |
| --- | --- | --- |
| `--allow-high-risk-swipe` | `CARDS_ALLOW_HIGH_RISK_SWIPE=1` | プロジェクト設定 `allow_swipe_high_risk` と合わせて、重要カードを1回のスワイプで承認できるようになる（`command` のカードは除く） |
| `--allow-high-risk-slack` | `CARDS_ALLOW_HIGH_RISK_SLACK=1` | Slack の重要カードに「承認」「否認」ボタンを出す。指定しなくても、管理者と重要承認者は Slack の入力画面から、パスキーの確認なしに承認できる（`diff` のカードと、重要または印のある `command` のカードは除く。`--auth strict` では不可） |
| `--allow-embeds` | `CARDS_ALLOW_EMBEDS=1` | カードの中で Figma と Canva のデザインを表示する。回答画面が figma.com と canva.com の画面を読み込む（「表示する」を押した後だけ）。開いたことは各サービスに伝わる |
| `--t3-cli <path>` | `CARDS_T3_CLI` | 回答画面から、未読のカード ID を T3 Code のスレッドに送れるようになる。カードを見られる人がボタンを押すと、サーバーがこのコマンド（`thread show` と `thread send`）を実行する。文面は固定でカード ID だけを含み、送り先は AI がカードに指定したスレッド。カードの保存時にも `thread show` を実行し、T3 Code にないスレッド ID は拒否する |
| `--undo-seconds`（5 より短く） | `CARDS_UNDO_SECONDS` | 誤った回答に気づいて取り消す時間。`0` では、回答がその場で AI に見える |
| `--wait-command` | `CARDS_WAIT_COMMAND=1` | `create_card` と `create_cards` が `wait_command` も返す。エージェントがバックグラウンドで実行すると、カードに回答が付いたときに再開される（エージェントが同じコンピューターで動いている必要がある。既定の `path` の形は、データの場所を読み取り専用で開くだけで、鍵は不要。例外は上の `--idle`） |
| `--auth off` | `CARDS_AUTH=off` | このコンピューターの AI を含め、画面のポートに届く人は誰でもカードを読み、回答し、設定を変えられる |

---

## 更新とバックアップ

次のコマンドは、サーバーと同じコンピューターで、**データの持ち主のユーザー**（`sudo` は使わない）で実行します。`--data-dir` を指定して起動している場合は、同じものを付けてください。表示は4言語です（画面で選んだ言語、または `--lang`）。

### 控えを取る・戻す

```bash
npx -y swipe-decision-cards-mcp backup                      # サーバーは動かしたままでよい
npx -y swipe-decision-cards-mcp restore <控えのフォルダ>       # 内容を確認するだけ（終了コード 2）
npx -y swipe-decision-cards-mcp restore <控えのフォルダ> --yes # 復元する（先にサーバーを停止する）
```

- 控えは `<data-dir>-backups/cards-backup-YYYYMMDD-HHMMSS/` に作ります（`--out` で控えのフォルダを指定できます）。カード、添付、設定、登録端末を含みます。圧縮しないフォルダで、古い控えは自動では消しません。
- 控えには **秘密（Push の鍵と購読など）が入る** ので、人に見せないでください。API キーのファイルと、Slack・Minatto の設定は入らないので、別に保管してください。
- `data-dir` と `files/`・`projects/` の下にシンボリックリンクがあると、控えは作りません。添付ファイルが見つからない場合は、控えを作ったうえで一覧を表示します。失敗した控えは残しません。
- `restore` は、控えを検証し（manifest と sha256、データベースの破損と trigger・view の有無、版が新しすぎないか）、データが使われていれば拒否します。常駐を停止し、自動で起動し直す設定は解除してから実行してください。
- 復元先（`--data-dir`）は、存在しないか空のフォルダ、または `system.sqlite` があるフォルダだけです。控えのフォルダや、控えと重なる場所は拒否します。`--yes` なしで実行すると、復元先を確認できます。
- 今のデータベースが壊れていて開けない場合は、サーバーの停止を確認できないので、自分で停止を確かめて `--yes --force-damaged` を付けます。
- 今のデータは削除せず、`<data-dir>/.before-restore-<日時>/` に退避します。
- 控えより後の回答は失われ、控えの後に削除した端末は復活します。
- ログインはすべて消えるので、パスキーまたは Slack でログインし直します（`--keep-sessions` で残せます）。未送信の古い通知（Slack・Minatto への投稿と更新を含む）は送りません。回答待ちのカードは、起動時に Minatto へ出し直します。

#### 手で元に戻す

先にサーバーを停止します。`<data-dir>` は自分の場所、`<日時>` は退避先の名前に置き換えてください。

**復元した後に、復元前の状態へ戻す**（`<data-dir>/.restore-in-progress` がない場合）：今のデータを別の場所へ移してから、退避先の中身をすべて戻します。`system.sqlite-wal` などの補助ファイルは、今のものを残すと壊れるので、必ず一緒に移してください。

```bash
cd <data-dir>
mkdir .undo-restore
for f in system.sqlite system.sqlite-wal system.sqlite-shm system.sqlite-journal projects files incoming; do
  [ -e "$f" ] && mv "$f" .undo-restore/
done
mv .before-restore-<日時>/* ./
```

**復元が途中で止まった場合**（`.restore-in-progress` が残り、サーバーが起動しない）：**退避先にある名前だけ**を戻します。退避先にないものは、元のまま `<data-dir>` に残っているので動かしません。

```bash
cd <data-dir>
cat .restore-in-progress          # 退避先を確認する
mkdir .undo-restore
for f in .before-restore-<日時>/*; do
  name=${f##*/}
  [ -e "$name" ] && mv "$name" .undo-restore/
  mv "$f" "$name"
done
rm -rf .restore-in-progress .restore-tmp
```

戻したら `doctor` で確認してから、サーバーを起動します。

### 調べる

```bash
npx -y swipe-decision-cards-mcp doctor --api-key-file api.key
```

実行環境、設定、API キーのファイル、データベース、待受口、稼働中の版、通知先、登録端末を調べ、`[OK|WARN|NG]` と直し方を表示します。何も書き換えず、通知の URL や API キーは表示しません。終了コードは、問題なしか警告だけなら 0、`NG` があれば 2 です。

設定の項目は、**このコマンドを実行した環境**の引数と環境変数を調べます。常駐の設定ファイルに書いた値は読めないので、同じ値を指定してください。`--send-test` は通知先へテストを1通送り、`--check-latest` は npm の最新版も確認します（指定したときだけ外に問い合わせます）。

### 更新する

```bash
npm install -g swipe-decision-cards-mcp@latest   # 0.x の版は npm update では上がらないことがある
```

手で更新する代わりに、控え、更新、再起動、確認をまとめて実行できます。再起動の方法は環境ごとに違うので、コマンドを指定します（`CARDS_UPDATE_CMD`、`CARDS_RESTART_CMD` でも指定できます）。`<ラベル>` と `<ユニット>` は自分の名前に置き換えてください。

```bash
# グローバルに入れている場合（macOS の launchd）
swipe-decision-cards-mcp upgrade --api-key-file api.key \
  --update-cmd 'npm install -g swipe-decision-cards-mcp@latest' \
  --restart-cmd 'launchctl kickstart -k gui/$(id -u)/<ラベル>'

# フォルダに入れている場合（Linux の systemd）
npx swipe-decision-cards-mcp upgrade --api-key-file api.key \
  --update-cmd 'npm install swipe-decision-cards-mcp@latest' \
  --restart-cmd 'systemctl --user restart <ユニット>'

# 常駐が npx -y swipe-decision-cards-mcp@latest で起動している場合（再起動だけで上がる。上がる版を指定する）
npx -y swipe-decision-cards-mcp@latest upgrade --api-key-file api.key --expect-version <版> \
  --restart-cmd 'systemctl --user restart <ユニット>'
```

- 指定の `--data-dir` を稼働中のサーバーが使っていることを確かめ、場所を表示します。使っていなければ何もせず終了コード 1 です。
- 控え（`backup` と同じ。版には稼働中の版を記録します）を取ってから、`--update-cmd`（省略可）と `--restart-cmd` を実行し、サーバーが期待する版で応答するまで待ちます（`--health-timeout`、既定60秒）。期待する版は `--expect-version` で、省略すると更新後のこのコマンドの版です。
- 終了コード：0 成功、1 前提の確認か控えに失敗（何も変えていない）、2 更新コマンドが失敗（再起動しない）、3 再起動か確認に失敗。
- **失敗しても自動では戻しません。** 終了コード 2 はサーバーを再起動していないので、データは変わっておらず、復元は不要です。3 は、データに問題がある場合だけ、表示される控えを `restore` してください（控えより後の回答は失われます）。版を戻す作業は、導入の形に合わせて自分で行います。
- [安全な導入ガイド](docs/secure-install.ja.md)の構成（別の OS ユーザー）では `upgrade` を使わず、ガイドの手順で更新してください。

---

## 守れること・守れないこと

カードは、協力的な AI との合意の仕組みで、サンドボックスではありません。悪意のある AI は、カードを作らずに実行できます。重要カードの位置づけは[セキュリティの考え方](docs/security-policy.ja.md)にあります。

どちらの待受口も、このコンピューターの中（`127.0.0.1`）からの接続だけを受けます。画面のポートは `::1` でも待ち受けるので、別のプログラムに `localhost` を取られません。

| 待受口 | 内容 | 公開先 |
| --- | --- | --- |
| MCP（8792） | `/mcp` と `/wait`（Bearer 認証）、`/uploads/<使い捨てトークン>`、`/healthz` | インターネットに公開できる（Cloudflare Tunnel など）。回数制限はありません |
| 画面（8793） | 回答画面と回答の API | **自分の端末だけ** |

**回答画面とその API は、パスキーでログインしないと使えません**（`--auth off` を除く）。同じコンピューターの AI が API を直接呼んでも、回答や設定の変更はできません。画面のポートは、`--auth slack` の場合を除き、インターネットには公開しないでください。`--auth slack` では、ログインが Slack のアカウントになり、役割のある人も使います。ほかの方法で届かない場合は、画面のポートだけを公開できます（[docs/slack.ja.md](docs/slack.ja.md#6-web-にも-slack-でログインする--auth-slack)）。

それでも防げないこと：

- **同じ OS ユーザー**でシェルを使える AI は、データベースやコードを直接書き換えられます。`auth reset` と `auth code` を実行して、自分の端末を登録することもできます（あなたはログアウトされ、お知らせが出ます）。防ぐには、別のマシンで動かすか、AI がファイルに触れない別の OS ユーザーで動かしてください。手順は[安全な導入ガイド](docs/secure-install.ja.md)にあります。
- 最初の端末を登録するまでは、`auth code` を実行できる者なら誰でも登録できます。起動したら、すぐ登録してください。
- QR コードには登録コードが入っています。表示している画面を5分以内に見た人は登録できます。画面共有や録画に写らないようにしてください。
- ログインしたままのブラウザを操作できる AI は、あなたとして操作できます。使わないブラウザはログアウトしてください。`on` では、重要カードの承認に追加の確認はありません。
- tailnet 内のログインしていない端末は、登録コードを5回間違えて使えなくできます（お知らせが出ます）。
- Safari のタブは、7日間開かないとログインが消えることがあります。

守っていること：

- カードの文章と添付は、信頼できない入力として扱います。画面では HTML として解釈せず、画面内に表示・再生するのは画像・動画・音声だけです。`--allow-embeds` を指定したときだけ、figma.com と canva.com の画面も枠の中に表示します
- 別の Web ページからのリクエスト（CSRF、DNS rebinding）は拒否します
- アップロード用の URL は1回しか使えません
- ログインなしで使える Web API は、通知のボタンが使う `/api/push/act` だけです。1枚のカードと版に結びついた署名つきのトークン（24 時間）だけを受け付け、通常の重要度の yes/no カードにだけ使えて、1枚につき 1 回しか回答できません。プッシュ通知の購読は、Apple・Google・Mozilla・Microsoft の通知サービスのものだけを受け付けます。`--auth slack` ではこの API は常に拒否し、ログイン前に使えるのは Slack ログインの入口（`/auth/slack/start`、`/auth/slack/callback`、`/api/auth/slack/session`）です。

## まだ無いもの

iPhone の通知内の回答ボタン（タップだけの表示になります）、Telegram。

## 開発

```bash
npm test
```

## ライセンス

[MIT](LICENSE)
