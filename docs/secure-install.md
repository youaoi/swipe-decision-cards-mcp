# Secure install

[日本語](secure-install.ja.md) · [Back to the README](../README.md)

The answers on these cards are meant to be yours. If an AI agent runs as the same OS user as the server, it can edit the database or the code and get around the passkey login. This guide runs the server where the agent cannot reach its files.

> **Status:** the Linux steps were run on Ubuntu 24.04 (systemd, inside a container; the Tailscale, phone and agent-connection steps were not run). The macOS account, permission and LaunchDaemon steps **have not been run on a real Mac yet**. Please [open an issue](https://github.com/youaoi/swipe-decision-cards-mcp/issues) if something does not work.

## 1. Choose a level

| Level | Stops the agent from | Does not stop |
| --- | --- | --- |
| Same user with `--auth strict` (the [quick start](../README.md#quick-start)) | answering through the web API | editing the database or code, resetting devices |
| **Separate OS user** (this guide) | also reading or changing the data and settings, or changing the code | [what is listed below](#8-what-still-remains) |
| Separate machine | also anything that needs access to the server computer | using what you expose to the agent over the network (MCP) |

For a separate machine, follow the quick start on it, share the MCP port inside your tailnet (`tailscale serve --bg --https=8446 http://127.0.0.1:8792`) and set `CARDS_PUBLIC_MCP_URL` to that URL. The rest of this page is about a separate OS user.

In this guide, the **agent account** is the OS user your agents run in. The **admin account** is another account that only you use.

## 2. Before you start

- **Work from an admin account that agents never use.** Switch to it with the login screen. Do not use `su` or `sudo` from the agent account, and type the admin password nowhere else: an agent can edit that account's shell settings or show a fake password dialog.
- **Read this page on GitHub**, not from a local clone that an agent can edit.
- **The agent account** is best a standard (non-admin) account. In any case:
  - no passwordless `sudo`
  - if it may use `sudo`, no Touch ID for `sudo` (`grep -hs '^[^#]*pam_tid' /etc/pam.d/sudo /etc/pam.d/sudo_local` prints nothing). Otherwise a prompt the agent triggers can be approved by your finger
  - Linux: not in the `docker`, `lxd`, `incus-admin`, `libvirt` or `disk` groups (they give root or raw disk access), nor `adm` or `systemd-journal` (they read the service log)
- You need `curl`, `tar` and `openssl`. Node.js is installed by the steps below. Do not reuse a Node.js that the agent account owns (Homebrew, nvm and so on), because the agent could change it.

## 3. Install

Log in to the admin account and open a root shell. Run every command in this section in that shell.

```sh
sudo -i
```

Set the variables. Replace `alice` with the name of the agent account. If you close the shell, set them again.

Linux:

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

macOS:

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

Check the ground first:

```sh
ls -ld / /opt/ /etc/
ls -d $APP $ETC $DATA
```

Each folder in the first list must be owned by root and not writable by group or others (if `/opt` does not exist yet, that is fine). The second command must say that none of them exists. If one does, find out who made it before you go on.

### 3.1 Create a user that cannot log in

Linux:

```sh
useradd --system --user-group --no-create-home --home-dir "$DATA" --shell /usr/sbin/nologin "$SVC"
```

macOS. The first two commands must print nothing. If they print a line, pick another number.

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

### 3.2 Put Node.js and the server in a root-owned folder

Everything is downloaded into a folder only root can write to, so the agent account cannot swap files on the way. Apart from that you trust nodejs.org and GitHub as with any download: the checksum catches a broken download, not a compromised server. Set `V` to the [latest release](https://github.com/youaoi/swipe-decision-cards-mcp/releases/latest).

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

If the checksum line does not say `OK`, stop here.

### 3.3 Settings and the API key

The settings file holds secrets (the ntfy topic), so only root can change it and only the service user can read it. Values with spaces or shell characters need quotes.

```sh
mkdir -p $ETC $DATA
chmod 700 $ETC
openssl rand -hex 32 > $ETC/api.key
cat > $ETC/env <<EOF
CARDS_DATA_DIR=$DATA
CARDS_API_KEY_FILE=$ETC/api.key
CARDS_LANG=en
# Recommended if you decide risky things here:
#CARDS_AUTH=strict
#CARDS_WEB_URL=https://<machine>.<tailnet>.ts.net:8445
#CARDS_NTFY_URL=https://ntfy.sh/<a-new-secret-topic>
EOF
chown -R root:$SVC $ETC
chmod 750 $ETC
chmod 640 $ETC/env $ETC/api.key
chown $SVC:$SVC $DATA
chmod 700 $DATA
```

One small script starts the server with these settings. The service and `auth code` both use it.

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

### 3.4 Start it as a service

If you already run the server in the agent account, stop it first, including anything that starts it automatically. Both use ports 8792 and 8793.

Linux (systemd):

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

macOS (LaunchDaemon):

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

Check that it answers. This prints `200`:

```sh
sleep 3
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8792/healthz
```

To restart after changing the settings: `systemctl restart swipe-decision-cards` (Linux) or `launchctl kickstart -k system/local.swipe-decision-cards` (macOS).

### 3.5 Give the agent its API key

The key only opens MCP. Make a copy that the agent account can read:

```sh
install -m 400 -o "$AGENT_USER" $ETC/api.key $APP/agent.key
```

Then, **in the agent account**, connect the agent. For Claude Code:

```sh
claude mcp add --transport http swipe-decision-cards http://127.0.0.1:8792/mcp \
  --header "Authorization: Bearer $(cat /opt/swipe-decision-cards/agent.key)"
```

## 4. Phone access and the first device

1. Share the web port in your tailnet: `tailscale serve --bg --https=8445 http://127.0.0.1:8793`
   - Linux: run it as root, and do **not** give the agent account control of Tailscale (`tailscale set --operator=...`).
   - macOS: run it in the account where the Tailscale app runs (see [what still remains](#8-what-still-remains)).
2. In `/etc/swipe-decision-cards/env`, remove the `#` before `CARDS_WEB_URL` and enter that URL. Restart the service. From then on open only that URL, not `http://localhost:8793`: the server listens on `127.0.0.1` only, so another program on this computer can listen on `[::1]:8793` and get in between.
3. From the admin account, show the code and QR code, and register your phone:

```sh
sudo -u decisioncards /opt/swipe-decision-cards/run auth code    # macOS: -u _decisioncards
```

`--open` does not work here, because the service user has no screen. Scan the QR code in the terminal. `auth reset` is run the same way.

## 5. Check the separation

Run these **from the admin account**. Do not check from inside the agent account: an agent can fake what its own shell shows.

First, as the agent account. Replace `alice`. Expected: two "Permission denied", then `401`.

```sh
sudo -u alice /usr/bin/env -i PATH=/usr/bin:/bin /bin/sh -c '
cd /
cat /etc/swipe-decision-cards/env
ls /var/lib/swipe-decision-cards   # macOS: /var/db/swipe-decision-cards
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8793/api/state
'
```

Then as yourself:

```sh
# Prints nothing: everything is owned by root and only root can write it.
# macOS: replace the last path with /Library/LaunchDaemons/local.swipe-decision-cards.plist
sudo find /opt/swipe-decision-cards /etc/swipe-decision-cards /etc/systemd/system/swipe-decision-cards.service \
  ! -type l ! -name agent.key \( ! -user root -o -perm -g+w -o -perm -o+w \)
# "not allowed to run sudo", or a list without NOPASSWD
sudo -l -U alice
# None of the groups listed in section 2
id alice
```

Last, check that the service user is the one listening on the ports:

- Linux: `sudo ss -ltnp | grep -E ':879[23] '`, then `ps -o user:20= -p <pid>`
- macOS: `sudo lsof -nP -iTCP:8792 -iTCP:8793 -sTCP:LISTEN`

## 6. Moving from an existing setup

**Starting empty is the safe choice**, and needs nothing from this section. The old data was writable by the agent, so it may have been tampered with.

To keep it anyway, do this right after section 3, with the old server stopped, in the root shell. It **replaces everything** in `$DATA`. The files are read with the agent account's rights and written with the service user's, so nothing planted in the old folder can make root read or write elsewhere.

```sh
OLD=$HOMES/$AGENT_USER/.local/share/swipe-decision-cards
cards_stop
cd /
find $DATA -mindepth 1 -delete
sudo -u $AGENT_USER tar -C "$OLD" -cf - . | sudo -u $SVC tar -C $DATA -xf -
find $DATA -type l -delete
chmod -R go-rwx $DATA
```

The server never creates database triggers or views, so any that exist were planted. This must print only `clean`:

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

If it prints anything else, do not use this data: run `find $DATA -mindepth 1 -delete`. Then remove the old logins and start:

```sh
test -f $DATA/system.sqlite && sudo -u $SVC $APP/run auth reset
cards_start
```

Then:

- Register your devices again (`auth reset` removed them on purpose).
- Check every project's guidelines and settings, the global settings and any pending change request. Past answers could have been changed too.
- Use a new ntfy topic and the new API key. The old ones were readable by the agent.
- Delete the old data folder once you are sure.

## 7. Update, back up, remove

Open a root shell and set the variables as in section 3.

**Update** (back up first, then swap the folder):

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

To update Node.js, run the Node.js part of 3.2 again into an empty `$APP/node` while the service is stopped.

**Remove.** This deletes every card. Back up first if you need them.

Linux:

```sh
systemctl disable --now swipe-decision-cards
rm /etc/systemd/system/swipe-decision-cards.service && systemctl daemon-reload
rm -rf $APP $ETC $DATA
userdel $SVC
```

macOS:

```sh
launchctl bootout system/local.swipe-decision-cards
rm /Library/LaunchDaemons/local.swipe-decision-cards.plist /var/log/swipe-decision-cards.log
rm -rf $APP $ETC $DATA
dscl . -delete /Users/$SVC
dscl . -delete /Groups/$SVC
```

## 8. What still remains

- **Tailscale Serve on macOS.** The account that runs the Tailscale app can change where your URL points, without `sudo`. An agent in that account could put its own proxy in front of the server and act with your login. `--auth strict` does not stop this. Check `tailscale serve status`, or use Linux or a separate machine for decisions where this matters. On Linux this is prevented as long as the agent account has no `sudo` and is not the Tailscale operator.
- **While the service is stopped or restarting**, another program can listen on its port and receive the requests sent to your URL.
- **The agent can still get in your way**: flood you with cards or notifications, or fill the disk.
- **Do not log in to the web UI from a browser in the agent account.** The login is stored in that browser's files, which the agent can read. Answer from your phone or the admin account.
- The agent still holds the MCP key: it can create cards and write anything in them. Read the card before you approve it.
- An OS vulnerability, or anything else that gives the agent root, gets around all of this.
