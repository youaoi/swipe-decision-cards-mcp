# 安全な導入ガイド

[English](secure-install.md) · [README に戻る](../README.ja.md)

判断カードの回答は、あなた自身が行う前提です。AI エージェントがサーバーと同じ OS ユーザーで動いていると、データベースやコードを書き換えて、パスキーのログインを回避できます。このガイドでは、AI がファイルに触れない場所でサーバーを動かします。

> **確認の状況**：Linux の手順は Ubuntu 24.04（コンテナ内の systemd）で実行しました（Tailscale、スマートフォン、エージェントの接続の手順は除く）。macOS のユーザー作成、権限、LaunchDaemon の手順は、**まだ Mac の実機で実行していません**。動かない箇所があれば [issue](https://github.com/youaoi/swipe-decision-cards-mcp/issues) で知らせてください。

## 1. 段階を選ぶ

| 段階 | AI にできなくなること | 防げないこと |
| --- | --- | --- |
| 同じユーザー＋`--auth strict`（[起動](../README.ja.md#起動)） | 回答の API を使って回答する | データベースやコードの書き換え、端末の登録のリセット |
| **別の OS ユーザー**（このガイド） | 加えて、データと設定を読み書きする、コードを書き換える | [下の一覧](#8-それでも残ること) |
| 別のマシン | 加えて、サーバーのコンピューターへのアクセスが必要なことすべて | ネットワーク越しに AI に公開した機能（MCP）の利用 |

別のマシンにする場合は、そのマシンで「起動」の手順を行い、MCP のポートを tailnet 内に公開して（`tailscale serve --bg --https=8446 http://127.0.0.1:8792`）、`CARDS_PUBLIC_MCP_URL` にその URL を指定します。以下は、別の OS ユーザーで動かす手順です。

このガイドでは、AI エージェントを動かす OS ユーザーを **AI のアカウント**、あなただけが使う別のアカウントを**管理用アカウント**と呼びます。

## 2. 始める前に

- **AI が使わない管理用アカウントで作業します。** ログイン画面からユーザーを切り替えてください。AI のアカウントから `su` や `sudo` をしないでください。管理用のパスワードは、ほかの場所では入力しません。AI はそのアカウントのシェル設定を書き換えたり、偽のパスワード入力画面を出したりできます。
- **このページは GitHub の画面で読んでください。** 手元の複製は、AI が書き換えられます。
- **AI のアカウント**は、管理者ではない標準のアカウントが最適です。どの場合も、次を満たしてください。
  - パスワードなしの `sudo` がない
  - `sudo` を使えるアカウントなら、`sudo` に Touch ID を使わない（`grep -hs '^[^#]*pam_tid' /etc/pam.d/sudo /etc/pam.d/sudo_local` が何も表示しない）。使っていると、AI が出した確認を、あなたの指紋で承認してしまう可能性があります
  - Linux：`docker`、`lxd`、`incus-admin`、`libvirt`、`disk` グループ（root の権限やディスクの直接アクセスが得られる）と、`adm`、`systemd-journal` グループ（サービスのログを読める）に入っていない
- `curl`、`tar`、`openssl` が必要です。Node.js は以下の手順で入れます。AI のアカウントが所有する Node.js（Homebrew、nvm など）は、AI が書き換えられるので使わないでください。

## 3. 導入

管理用アカウントにログインし、root のシェルを開きます。この章のコマンドは、すべてそのシェルで実行します。

```sh
sudo -i
```

変数を設定します。`alice` は AI のアカウント名に置き換えてください。シェルを閉じたら、設定し直します。

Linux：

```sh
PATH=/usr/bin:/bin:/usr/sbin:/sbin
umask 022
APP=/opt/swipe-decision-cards
ETC=/etc/swipe-decision-cards
DATA=/var/lib/swipe-decision-cards
OS=linux
SVC=decisioncards
SHA="sha256sum"
HOMES=/home
cards_start() { systemctl start swipe-decision-cards; }
cards_stop() { systemctl stop swipe-decision-cards; }
AGENT_USER=alice
```

macOS：

```sh
PATH=/usr/bin:/bin:/usr/sbin:/sbin
umask 022
APP=/opt/swipe-decision-cards
ETC=/etc/swipe-decision-cards
DATA=/var/db/swipe-decision-cards
OS=darwin
SVC=_decisioncards
SHA="shasum -a 256"
HOMES=/Users
cards_start() { launchctl bootstrap system /Library/LaunchDaemons/local.swipe-decision-cards.plist; }
cards_stop() { launchctl bootout system/local.swipe-decision-cards; sleep 5; }
AGENT_USER=alice
```

まず、置き場所を確かめます。

```sh
ls -ld / /opt/ /etc/
ls -d $APP $ETC $DATA
```

1つ目の一覧のフォルダは、すべて持ち主が root で、グループや他のユーザーが書けないことが必要です（`/opt` がまだない場合は問題ありません）。2つ目のコマンドは、どれも存在しないと表示するはずです。存在する場合は、誰が作ったものかを確かめてから進んでください。

### 3.1 ログインできないユーザーを作る

Linux：

```sh
useradd --system --user-group --no-create-home --home-dir "$DATA" --shell /usr/sbin/nologin "$SVC"
```

macOS。最初の2つのコマンドは、何も表示しないはずです。行が表示された場合は、別の番号にします。

```sh
ID=450
dscl . -list /Users UniqueID | awk -v id=$ID '$2==id'
dscl . -list /Groups PrimaryGroupID | awk -v id=$ID '$2==id'
```

```sh
dscl . -create /Groups/$SVC
dscl . -create /Groups/$SVC PrimaryGroupID $ID
dscl . -create /Groups/$SVC Password '*'
dscl . -create /Users/$SVC
dscl . -create /Users/$SVC UniqueID $ID
dscl . -create /Users/$SVC PrimaryGroupID $ID
dscl . -create /Users/$SVC UserShell /usr/bin/false
dscl . -create /Users/$SVC NFSHomeDirectory /var/empty
dscl . -create /Users/$SVC Password '*'
dscl . -create /Users/$SVC IsHidden 1
```

### 3.2 root 所有のフォルダに Node.js とサーバーを置く

root だけが書けるフォルダにダウンロードするので、途中で AI のアカウントがファイルを差し替えることはできません。それ以外は、通常のダウンロードと同じく nodejs.org と GitHub を信頼します。チェックサムで分かるのは壊れたダウンロードで、配布元の改ざんは分かりません。`V` には[最新のリリース](https://github.com/youaoi/swipe-decision-cards-mcp/releases/latest)の版を指定します。

```sh
V=0.7.0
mkdir -p $APP/node $APP/app && cd $APP

ARCH=$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/')
BASE=https://nodejs.org/dist/latest-v24.x
curl -fsSLO $BASE/SHASUMS256.txt
FILE=$(grep -o "node-v[0-9.]*-$OS-$ARCH\.tar\.gz" SHASUMS256.txt)
curl -fsSLO "$BASE/$FILE"
grep " $FILE\$" SHASUMS256.txt | $SHA -c - && tar -xzf "$FILE" -C node --strip-components=1 --no-same-owner
rm "$FILE" SHASUMS256.txt

curl -fsSL "https://github.com/youaoi/swipe-decision-cards-mcp/archive/refs/tags/v$V.tar.gz" \
  | tar -xz -C app --strip-components=1 --no-same-owner
(cd app && PATH=$APP/node/bin:$PATH npm ci --omit=dev --ignore-scripts)
chmod -R go-w $APP
```

チェックサムの行に `OK` が出ない場合は、ここで止めてください。

### 3.3 設定と API キー

設定ファイルには秘密（ntfy のトピック）が入るので、書けるのは root だけ、読めるのはサービス用ユーザーだけにします。空白やシェルの記号を含む値は、引用符で囲みます。

```sh
mkdir -p $ETC $DATA
chmod 700 $ETC
openssl rand -hex 32 > $ETC/api.key
cat > $ETC/env <<EOF
CARDS_DATA_DIR=$DATA
CARDS_API_KEY_FILE=$ETC/api.key
CARDS_LANG=ja
# 影響の大きい判断を扱う場合のおすすめ：
#CARDS_AUTH=strict
#CARDS_WEB_URL=https://<machine>.<tailnet>.ts.net:8445
#CARDS_NTFY_URL=https://ntfy.sh/<新しい秘密のトピック>
EOF
chown -R root:$SVC $ETC
chmod 750 $ETC
chmod 640 $ETC/env $ETC/api.key
chown $SVC:$SVC $DATA
chmod 700 $DATA
```

この設定でサーバーを起動する小さなスクリプトを1つ置きます。常駐と `auth code` の両方で使います。

```sh
cat > $APP/run <<'EOF'
#!/bin/sh
cd /
set -a
. /etc/swipe-decision-cards/env
set +a
exec /opt/swipe-decision-cards/node/bin/node /opt/swipe-decision-cards/app/bin/cli.mjs "$@"
EOF
chmod 755 $APP/run
```

### 3.4 常駐させる

AI のアカウントでサーバーを動かしている場合は、自動起動の設定も含めて、先に止めてください。どちらもポート 8792 と 8793 を使います。

Linux（systemd）：

```sh
cat > /etc/systemd/system/swipe-decision-cards.service <<'EOF'
[Unit]
Description=Swipe Decision Cards
After=network.target

[Service]
User=decisioncards
Group=decisioncards
ExecStart=/opt/swipe-decision-cards/run
Restart=always
RestartSec=10
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=/var/lib/swipe-decision-cards

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now swipe-decision-cards
```

macOS（LaunchDaemon）：

```sh
cat > /Library/LaunchDaemons/local.swipe-decision-cards.plist <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.swipe-decision-cards</string>
  <key>UserName</key><string>_decisioncards</string>
  <key>GroupName</key><string>_decisioncards</string>
  <key>ProgramArguments</key><array><string>/opt/swipe-decision-cards/run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>/var/log/swipe-decision-cards.log</string>
  <key>StandardErrorPath</key><string>/var/log/swipe-decision-cards.log</string>
</dict>
</plist>
EOF
touch /var/log/swipe-decision-cards.log
chown $SVC /var/log/swipe-decision-cards.log
chmod 600 /var/log/swipe-decision-cards.log
launchctl bootstrap system /Library/LaunchDaemons/local.swipe-decision-cards.plist
```

応答を確かめます。`200` が表示されます。

```sh
sleep 3
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8792/healthz
```

設定を変えた後の再起動は、`systemctl restart swipe-decision-cards`（Linux）か `launchctl kickstart -k system/local.swipe-decision-cards`（macOS）です。

### 3.5 AI に API キーを渡す

このキーで使えるのは MCP だけです。AI のアカウントが読める写しを作ります。

```sh
install -m 400 -o "$AGENT_USER" $ETC/api.key $APP/agent.key
```

次に、**AI のアカウントで**エージェントを接続します。Claude Code の場合は次のとおりです。

```sh
claude mcp add --transport http swipe-decision-cards http://127.0.0.1:8792/mcp \
  --header "Authorization: Bearer $(cat /opt/swipe-decision-cards/agent.key)"
```

## 4. スマートフォンからの利用と最初の端末

1. 画面のポートを tailnet 内に公開します：`tailscale serve --bg --https=8445 http://127.0.0.1:8793`
   - Linux：root で実行します。AI のアカウントに Tailscale の操作権を**渡さないでください**（`tailscale set --operator=...`）。
   - macOS：Tailscale アプリを動かしているアカウントで実行します（[それでも残ること](#8-それでも残ること)を参照）。
2. `/etc/swipe-decision-cards/env` の `CARDS_WEB_URL` の行の `#` を外して、その URL を書き、サービスを再起動します。以後はその URL だけを開き、`http://localhost:8793` は開かないでください。サーバーは `127.0.0.1` でだけ待ち受けるので、このコンピューターの別のプログラムが `[::1]:8793` で待ち受けて、間に入れます。
3. 管理用アカウントで、コードと QR コードを表示して、スマートフォンを登録します。

```sh
sudo -u decisioncards /opt/swipe-decision-cards/run auth code    # macOS は -u _decisioncards
```

サービス用ユーザーには画面がないので、`--open` は使えません。ターミナルの QR コードを読み取ってください。`auth reset` も同じ方法で実行します。

## 5. 分離できているか確かめる

**管理用アカウントから**実行します。AI のアカウントの中で確かめないでください。AI は、そのシェルに表示される内容を偽れます。

まず、AI のアカウントの権限で実行します。`alice` は置き換えてください。「Permission denied」が2つ出て、次に `401` が表示されれば正常です。

```sh
sudo -u alice /usr/bin/env -i PATH=/usr/bin:/bin /bin/sh -c '
cd /
cat /etc/swipe-decision-cards/env
ls /var/lib/swipe-decision-cards   # macOS は /var/db/swipe-decision-cards
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8793/api/state
'
```

次に、あなた自身の権限で実行します。

```sh
# 何も表示されない：すべて root 所有で、書けるのは root だけ
# macOS は最後のパスを /Library/LaunchDaemons/local.swipe-decision-cards.plist にする
sudo find /opt/swipe-decision-cards /etc/swipe-decision-cards /etc/systemd/system/swipe-decision-cards.service \
  ! -type l ! -name agent.key \( ! -user root -o -perm -g+w -o -perm -o+w \)
# 「sudo を実行できない」か、NOPASSWD のない一覧
sudo -l -U alice
# 2章に挙げたグループがないこと
id alice
```

最後に、ポートで待ち受けているのがサービス用ユーザーであることを確かめます。

- Linux：`sudo ss -ltnp | grep -E ':879[23] '` の後、`ps -o user:20= -p <pid>`
- macOS：`sudo lsof -nP -iTCP:8792 -iTCP:8793 -sTCP:LISTEN`

## 6. 今の環境から移す

**空の状態から始めるのが安全です。**その場合、この章の作業はありません。古いデータは AI が書き換えられたので、改ざんされている可能性があります。

それでも引き継ぐ場合は、3章の直後に、古いサーバーを止めた状態で、root のシェルで実行します。`$DATA` の中身は**すべて置き換わります**。ファイルは AI のアカウントの権限で読み、サービス用ユーザーの権限で書くので、古いフォルダに仕掛けがあっても、root が別の場所を読み書きすることはありません。

```sh
OLD=$HOMES/$AGENT_USER/.local/share/swipe-decision-cards
cards_stop
cd /
find $DATA -mindepth 1 -delete
sudo -u $AGENT_USER tar -C "$OLD" -cf - . | sudo -u $SVC tar -C $DATA -xf -
find $DATA -type l -delete
chmod -R go-rwx $DATA
```

サーバーはデータベースにトリガーやビューを作りません。あれば仕込まれたものです。次のコマンドは `clean` だけを表示するはずです。

```sh
sudo -u $SVC $APP/node/bin/node -e '
const fs = require("fs"), { DatabaseSync } = require("node:sqlite");
const dir = process.argv[1];
let found = 0;
for (const file of ["system.sqlite", ...fs.readdirSync(dir + "/projects").map((n) => "projects/" + n)]) {
  if (!file.endsWith(".sqlite")) continue;
  const db = new DatabaseSync(dir + "/" + file);
  for (const r of db.prepare("SELECT type, name FROM sqlite_master WHERE type IN (?, ?)").all("trigger", "view")) console.log(file, r.type, r.name, ++found);
  db.close();
}
if (!found) console.log("clean");' $DATA
```

それ以外が表示された場合は、このデータを使わないでください。`find $DATA -mindepth 1 -delete` を実行して、空から始めます。問題がなければ、古いログインを消して起動します。

```sh
test -f $DATA/system.sqlite && sudo -u $SVC $APP/run auth reset
cards_start
```

その後、次を行います。

- 端末を登録し直します（`auth reset` で意図的に消しています）。
- すべてのプロジェクトの作成方針と設定、全体の設定、保留中の変更リクエストを確かめます。過去の回答も書き換えられていた可能性があります。
- ntfy のトピックと API キーは新しいものを使います。古いものは AI が読めました。
- 問題がないと確かめたら、古いデータのフォルダを削除します。

## 7. 更新・バックアップ・削除

root のシェルを開き、3章と同じように変数を設定します。

**更新**（控えを取ってから、フォルダを入れ替えます）：

```sh
V=x.y.z
rm -rf $APP/app.new $APP/app.old && mkdir $APP/app.new
curl -fsSL "https://github.com/youaoi/swipe-decision-cards-mcp/archive/refs/tags/v$V.tar.gz" \
  | tar -xz -C $APP/app.new --strip-components=1 --no-same-owner
(cd $APP/app.new && PATH=$APP/node/bin:$PATH npm ci --omit=dev --ignore-scripts)
chmod -R go-w $APP/app.new
cards_stop
(umask 077; tar -czf ~/cards-data-$(date +%Y%m%d-%H%M%S).tar.gz -C $DATA .)
mv $APP/app $APP/app.old && mv $APP/app.new $APP/app
cards_start
```

Node.js を更新するときは、サービスを止め、空にした `$APP/node` に対して 3.2 の Node.js の部分をもう一度実行します。

**削除**。カードはすべて消えます。必要なら、先に控えを取ってください。

Linux：

```sh
systemctl disable --now swipe-decision-cards
rm /etc/systemd/system/swipe-decision-cards.service && systemctl daemon-reload
rm -rf $APP $ETC $DATA
userdel $SVC
```

macOS：

```sh
launchctl bootout system/local.swipe-decision-cards
rm /Library/LaunchDaemons/local.swipe-decision-cards.plist /var/log/swipe-decision-cards.log
rm -rf $APP $ETC $DATA
dscl . -delete /Users/$SVC
dscl . -delete /Groups/$SVC
```

## 8. それでも残ること

- **macOS の Tailscale Serve。** Tailscale アプリを動かしているアカウントは、`sudo` なしで URL の転送先を変えられます。そのアカウントの AI が、サーバーの手前に自分の中継を置き、あなたのログインで操作できる可能性があります。`--auth strict` でも防げません。`tailscale serve status` で確かめるか、これが問題になる判断には Linux か別のマシンを使ってください。Linux では、AI のアカウントに `sudo` がなく、Tailscale の operator でもなければ防げます。
- **サービスの停止中や再起動中**は、別のプログラムがポートで待ち受けて、あなたの URL に届くリクエストを受け取れます。
- **妨害はできます。** 大量のカードや通知を送ったり、ディスクを使い切ったりできます。
- **AI のアカウントのブラウザで、回答画面にログインしないでください。** ログイン情報はそのブラウザのファイルに残り、AI が読めます。回答は、スマートフォンか管理用アカウントから行ってください。
- AI は MCP のキーを持つので、カードを作り、自由に文章を書けます。承認する前に、内容を読んでください。
- OS の脆弱性など、AI が root の権限を得る方法があれば、ここまでの対策はすべて回避されます。
