# AGENTS.md

## 情報管理（Obsidian）

このリポジトリの設計・構成・運用の情報は、Obsidian Vault で体系化して管理しています。

- **Vault**: `okasy`（Obsidian MCP の `vault` に指定する ID）
- **ルート**: `mac-local-webservices-and-mcps/`
- **入口**: `mac-local-webservices-and-mcps/00_mac-local_MOC.md`
- **使うツール**: Obsidian MCP（`obsidian_read_note` / `obsidian_search_vault` / `obsidian_create_note` / `obsidian_edit_note` など）

### ツリー

```text
mac-local-webservices-and-mcps/
├── 00_mac-local_MOC.md     # 入口・全体図・ポート早見表
├── 01_全体構成/            # ディレクトリ構成とランタイム配置、ポートと公開経路
├── 02_サービス/            # usage-bridge、obsidian-livesync
├── 03_MCP/                 # MCP共通基盤、agy / obsidian / playwright / godot / swipe-decision-cards
└── 04_運用/                # launchd管理スクリプト、Cloudflare-Tunnel、シークレットと公開ルール
```

### このリポジトリに対応するノート

関連プロジェクト: [mac-local-webservices-and-mcps](https://github.com/youaoi/mac-local-webservices-and-mcps)（この MCP を常駐させる側）。

- 常駐構成・待受口・公開範囲・設定・更新手順 → `03_MCP/swipe-decision-cards-mcp`
- 共通の起動方法 → `03_MCP/MCP共通基盤`
- 公開してよいものの線引き → `04_運用/シークレットと公開ルール`
- このリポジトリの本体の仕様や設定項目を変えたら、常駐側のノートの「設定」「管理コマンド」も更新する。

### ルール

1. 作業の前に、MOC と対応するノートを読んで現状を確認する。
2. 構成・ポート・公開範囲・設定項目・手順を変えたら、**同じ作業の中で**対応するノートも更新する。
3. 新しいノートは該当フォルダに作り、frontmatter（`title` / `aliases` / `tags` / `category` / `status` / `updated` / `source_docs`）を付け、MOC からリンクする。
4. 編集の前に `obsidian_read_note` で読み、返された `etag` を `if_match` に渡す。
5. **秘密情報（鍵・パスワード・トークン・通知先 URL）は書かない。** 置き場のパスと変数名だけを書く。
6. ノートの削除と移動は、ユーザーに確認してから行う。
7. README とノートが食い違うときは、コードを確かめて両方を直す。

> Obsidian MCP が使えないときは、その旨を伝えて指示を仰ぐ。Vault の中身を推測で書かない。

<!-- decision-cards:start -->
## 判断カード（swipe-decision-cards MCP）

- カードのプロジェクト名: `swipe-decision-cards-mcp`。フォルダ名やワークツリー名が違っても、必ずこの名前を使う
- 私の判断が必要になったら、チャットで止まって待たずに、スキル `decision-cards` に従って判断カードを作る。スキルがなければ、MCP サーバーの説明に従う
- 元に戻せない操作（削除、公開、課金、外部への送信）の前に `risk: high` のカードを作り、承認されるまで実行しない
- 作業の区切りと次の開始時に、このプロジェクトの回答を確認する（`list_cards` の `unread: true`）
- 会話中ですぐ答えが返るときと、MCP が使えないときは、チャットで聞く。承認は省略しない
<!-- decision-cards:end -->
