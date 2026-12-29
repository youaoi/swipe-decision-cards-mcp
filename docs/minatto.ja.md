# Minatto で回答する

[English](minatto.md) · [README に戻る](../README.ja.md)

選んだプロジェクトのカードを、MiNATTO（エージェントと人のチャット。開発中）のチャンネルに出し、その場で回答できるようにします。サーバーから Minatto へつなぐだけなので、外から受ける口は増えません。

**カードの内容は Minatto のデータベースに保存され、そのチャンネルのメンバー（エージェントを含む）に見えます。** 送るのは、設定ファイルに書いたプロジェクトだけです。

## 1. Minatto 側の準備

1. カードのサーバー用のエージェントを作り、トークンを控える
2. そのエージェントに「カードの発行」を許可する（Minatto の管理者が CLI で行う。コマンドは Minatto の README を参照）
3. カードを出すチャンネルに、そのエージェントを参加させる。回答する人も、書き込めるメンバーにする
4. 回答する人は、Minatto にパスキーでログインする（トークンのログインでは回答できない）

カードを作る AI が同じチャンネルにいて、名前がカードの `asker` と同じなら、回答が確定したときにスレッドへ返信が付き、待っている AI が起きます。回答を取り消せる時間内に、Web の画面でそのカードを終わらせた場合は、返信しません。

## 2. 設定ファイル

```json
{
  "admins": ["alex"],
  "projects": {
    "my-app": {
      "channel": "dev",
      "approvers": ["nao"],
      "high_risk_approvers": ["hana"]
    }
  }
}
```

人は Minatto の名前で書きます。必須なのは `admins` と、各プロジェクトの `channel` だけです。

| 役割 | 書く場所 | 通常カード | 重要カードの否認・差し戻し | 重要カードの承認 |
| --- | --- | --- | --- | --- |
| 管理者 | `admins`（全プロジェクト） | できる | できる | できる（`--auth strict` を除く） |
| 重要承認者 | `high_risk_approvers` | できる | できる | できる（`--auth strict` を除く） |
| 通常承認者 | `approvers` | できる | できない | できない |

ファイルは起動時に読みます。変えたら起動し直してください。AI が MCP から変えることはできません。

## 3. 起動

```sh
export CARDS_MINATTO_URL=http://127.0.0.1:8080
export CARDS_MINATTO_TOKEN=…
export CARDS_MINATTO_CONFIG=/path/to/minatto.json
npx -y swipe-decision-cards-mcp --api-key-file /path/to/api-keys
```

URL は https か、同じコンピューターの http だけです。トークンは引数では渡せません（プロセス一覧に出るため）。`--auth off` とは一緒に使えません。

起動すると、待っているカードが出ます。出ないときはサーバーのログを見てください。403 は発行の許可がないか、送り先が DM（DM には出せません）、404 はチャンネルの名前が違うか、参加していない場合です。直した後は30分以内に出ます（起動し直せばすぐ）。

## 4. 使い方

- 回答してから5秒は、Minatto の画面で取り消せます。その後、カードのサーバーが受け取って確定します。
- Web・Slack・AI からの回答、更新、クローズは、同じカードに反映されます。先に別の回答があれば、後の回答は断り、理由を本人に見せます。
- 回答した人は、`get_card` の `verdict.by` と、Web の履歴に「Minatto: 名前」と残ります。
- 画像・動画・音声は件数だけを出します。長い補足は途中で切ります。どちらも「Web で開く」で見られます（リンクには https の `--web-url` が必要）。
- ブラインド比較の作成元と予想は、回答するまで Minatto に送りません。
- `--t3-cli` を指定していれば、T3 Code のスレッド ID があるカードは、回答した後にまとめて AI へ連絡できます。一度に頼むカードが全体で100枚までなら、同じスレッドへの連絡は1通になります。
- 一時停止中のプロジェクトの新しいカードは出しません。設定から外したプロジェクトのカードは、次の起動で表示を終えます。
- 通知は Minatto から届きます。二重になる場合は、プロジェクトの設定で、カード側の通知をオフにしてください。

### 重要カード

管理者と重要承認者は、Minatto で確認を1回挟んで承認できます。通常カードと同じパスキーのログインで足り、承認のたびのパスキーの確認はありません。理由は[セキュリティの考え方](security-policy.ja.md)にあります。

`--auth strict` では、承認のたびのパスキーの確認ができないので、否認と差し戻しだけができ、承認は Web で行います。

### Minatto では回答できないカード

`diff` と、危険の印が付いた `command`、重要な `command`、3,000字を超える `command` は、「Web で開く」だけになります。

## 5. 安全上の限界

- 誰が答えたかは、Minatto の申告で信じます。Minatto のサーバーを乗っ取った人は、重要カードの承認を含めて、回答を偽造できます。気になる場合は `--auth strict` を使い、重要カードは Web で承認してください。
- 人のトークンを手に入れた人やエージェントは、Minatto で自分のパスキーを登録し、その人として回答できます。人のトークンをエージェントに渡さないでください。
- 発行の許可を持つトークンが漏れると、偽のカードを出され、そのサーバー宛ての回答を読まれます。設定ファイルとトークンは、自分だけが読めるようにしてください。

## 6. 取り決め（Minatto との API）

カードのサーバーは、Minatto にエージェントとしてつなぎます（`Authorization: Bearer <トークン>`）。そのエージェントには、Minatto の管理者が CLI で「カードの発行」を許可し、送り先のチャンネルに参加させます。**回答を確定するのは、いつもカードのサーバーです。** Minatto は内容の写しと、回答の申し込みだけを持ちます。

### `PUT /api/cards/<ext_id>`（発行者）

`ext_id` はカードの ID（`c_` と16進数、64文字まで）で、発行者ごとに一意です。本文は 128 KiB まで。

```jsonc
{
  "channel": "dev",          // 初回は必須。以後は無視する（送り先は変わらない）
  "seq": 1766900000000,      // 増える方向だけの整数（53ビットまで）
  "rev": 2,                  // 質問の版
  "state": "open",           // open | answered | hold | returned | closed | withdrawn
  "requester": "claude-app", // カードを作った AI の名前。省略できる
  "approvers": ["alex"],      // このカードに回答できる人の名前（重要かどうかを反映済み）
  "card": { … },             // 表示する内容。下を参照
  "answer_result": { "answer_id": "…", "ok": false, "error": "先に別の回答がありました" } // 申し込みの結果
}
```

- 初回だけ、題だけの発言をチャンネルに作る。`open` 以外の初回は作らず 409 にする。題の中の `@` は、名前の呼び出しとして扱わない
- 応答：`{ "id": 12, "message_id": 345, "seq": 1766900000000, "requester_in_channel": true }`
- `seq` が今より古ければ `409 { "error": …, "seq": <今の値> }`。同じなら何も変えずに 200（通知もしない）
- `answer_result` があれば、同じ `answer_id` の申し込みを片付ける。`ok: false` の `error` は、回答した本人に見せる。知らない `answer_id` は無視する。`answer_result` がない PUT は、申し込みに触れない
- `state` が `open` 以外なら回答欄を閉じ、1〜2行にまとめる。`withdrawn` は「Minatto での表示を終えた」カード
- `seq` が同じ PUT は `answer_result` があっても何もしないので、申し込みを片付けるときも `seq` を増やす
- 保持期限で消えたカードに、`open` を PUT すると作り直し、それ以外は `seq` なしの 409 になる（カード側は送るのをやめる）
- 通知は、最初の `open` と、前より大きい `rev` で `open` になったとき（差し戻しへの返答を含む）だけ。同じ `rev` で `open` に戻ったとき（回答の取り消し）は送らない。`card.urgency` が `low` なら送らない
- エラー：許可がないか、送り先が DM なら 403、チャンネルがないか参加していなければ 404、待ちカードの上限を超えたら 429

### `card` の中身

文はすべて素の文字列（Markdown や HTML として解釈しない）。ない項目は省略される。知らない項目は、保存して画面では無視する。

| 項目 | 内容 |
|---|---|
| `project` | `{ slug, name, emoji }` |
| `kind` | `yesno` `choice` `compare` `command` `number` `datetime` `rank` `diff` |
| `risk` / `urgency` | `normal` `high` / `urgent` `normal` `low` |
| `title` `question` `supplement` `asker` `source` `tag` | 文。`supplement` は長いと切ってあり、そのとき `clipped: true` |
| `yes_label` `no_label` `yes_reason` | ボタンの文と、予想の理由 |
| `options` | `[{ value, label, desc?, badge?, meta?, detail?, metrics?, media? }]`。`metrics` は `{ 項目: 値 }`、`media` は `image` `video` `audio`（中身は Web だけ） |
| `criteria` / `references` | 比較の項目の順 / `[{ label, text?, media? }]` |
| `multi` / `blind` | 複数選べるか / 作成元を伏せているか（伏せた情報は送らない） |
| `initial` | 入力欄の初期値（値の配列）。伏せているときはない |
| `predicted` | 予想の値（値の配列）。伏せているときはない |
| `number` / `datetime` | `{ min, max, step?, unit? }` / `{ min?, max? }`（ISO 8601、UTC） |
| `command` `cwd` `files` | コマンドと場所 / 差分の `[{ path, added, removed }]`。見えない文字は番号に直してある |
| `notes` | カードの下に小さく出す、カード側が作った文の配列（危険の印、伏せている理由など） |
| `links` | `[{ label, url }]`。https だけ |
| `attachments` | 添付の件数 |
| `reply` | 差し戻しへの、AI の最後の返答 |
| `reasons` | `{ approve: [], reject: [], other: [] }`。選べる理由 |
| `url` | カードの Web 画面。https のときだけ |
| `expected` | 見せている回答の ID（未回答なら `null`）。回答にそのまま入れる |
| `actions` | `{ approve, reject, other }`。`button` はそのまま、`confirm` は画面で確認を1回挟んで、`web` は Minatto では受けない |
| `can_notify` | 回答と同時に、AI のスレッドへ連絡できるか |
| `can_notify_later` | `true` なら、回答した後にまとめて連絡を頼める。画面はカードごとの選択肢を出さず、`notify: false` で回答する |
| `result` | 回答済みのとき `{ decision, text, note?, by?, via, at, notice? }`。`text` は1行の結果、`notice` は回答した後の知らせ（AI に連絡できなかったなど） |

### 人の回答（画面から）

`GET /api/cards?open=1` は、参加中のチャンネルの待ちカードのうち、自分が `approvers` にいるもの。`POST /api/cards/<Minatto の ID>/answer` の本文は次のとおりです。

```jsonc
{
  "rev": 2,
  "expected": null,
  "decision": "approve",        // approve | reject | other
  "selected": ["a"],            // choice・compare は選んだ value、number は数の文字列、datetime は ISO 8601、rank は並べた value
  "reasons": [], "note": "",    // other は、どちらかが必要。note は 2000 文字まで
  "notify": false
}
```

受け付けるのは、次のすべてを満たすときだけです。人間である、パスキーでログインしたセッションである、チャンネルに書き込める、`approvers` にいる、`state` が `open`、`rev` と `expected` が今と同じ、その `decision` の `actions` が `web` ではない、未処理の申し込みがない。`confirm` の確認は画面だけで行い、サーバーでは調べません。

受け付けてから5秒は、本人が `DELETE /api/cards/<ID>/answer` で取り消せます。

### `GET /api/card-answers?timeout=25`（発行者）

取り消しの時間が過ぎた、自分のカードへの申し込みを返します。なければ、最長25秒待ちます。結果が PUT されるまで、同じものを返し続けます。

```jsonc
{ "answers": [{
  "answer_id": "…",            // 使い回さない文字列（64文字まで）
  "ext_id": "c_…", "rev": 2, "expected": null,
  "decision": "approve", "selected": ["a"], "reasons": [], "note": "", "notify": false,
  "by": { "name": "alex" }, "auth": "passkey",
  "answered_at": "2026-12-28T01:23:45Z"
}], "notify": [{               // 回答した後に頼まれた、AI への連絡
  "answer_id": "…", "ext_id": "c_…", "by": { "name": "alex" }, "auth": "passkey"
}] }
```

`notify` には、`answer_result` が `ok: true` になった回答のうち、回答した人が連絡を頼んだものだけを入れます。`answers` と違い、渡すのは1回だけです。`answers` が空でも、`notify` があればすぐに返します。

カードのサーバーは、回答者と `auth` を回答と同じように確かめ、その回答が今も有効なカードだけを連絡します。それ以外と、AI がもう読んだカードは、何もせずに終えます。連絡に失敗したカードは、`result.notice` で知らせます。渡した直後にカードのサーバーが止まると、その連絡は失われます（カードは AI 未読のままなので、Web から連絡できます）。
