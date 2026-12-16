# swipe-decision-cards-mcp (판단 카드)

[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [한국어](README.ko.md) | [Changelog](CHANGELOG.md)

![swipe-decision-cards-mcp](./assets/cover.jpg)

**AI는 판단할 일을 카드로 쌓아 두고, 사람은 시간이 날 때 스와이프해서 답합니다.**

MCP 서버와 작은 웹 앱입니다. AI 에이전트는 판단이 필요하면 대화를 멈추고 기다리는 대신 카드를 만듭니다. 사람은 스마트폰에서 답합니다. 오른쪽은 승인, 왼쪽은 반려, 위는 상세입니다.

> **[Tailscale](https://tailscale.com/)과 함께 쓰면 아주 편리합니다.** 컴퓨터와 스마트폰에 설치해 두면 `tailscale serve`를 실행하고 그 URL을 `--web-url`에 지정하기만 하면 밖에서도 HTTPS로 카드에 답할 수 있습니다. 인터넷에 공개되지 않으며, 내 Tailscale 네트워크에 있는 기기만 화면에 접속할 수 있습니다. 방법은 [스마트폰에서 열기](#스마트폰에서-열기)를 보세요.

![데모: 판단 카드를 스와이프로 답하기 (영어 화면)](./assets/demo.gif)

![흐름: AI가 카드 작성 → 알림 도착 → 스와이프 → AI가 답변 확인](./assets/flow.png)

![화면](./assets/screens.png)

## 지원 언어

| 언어 | 코드 |
| --- | --- |
| 한국어 | `ko` |
| English (영어) | `en` |
| 日本語 (일본어) | `ja` |
| 简体中文 (중국어 간체) | `zh-CN` |

화면, 알림, 오류 메시지, 고정 규칙, 작성 방침과 이유 선택지의 초깃값은 선택한 언어로 표시되며, AI에게도 그 언어로 카드를 쓰라고 알려 줍니다. 중국어와 한국어 번역은 원어민 교정을 받지 않았습니다. 어색한 표현이 있으면 알려 주세요.

언어는 다음 순서로 정해집니다: 설정 화면에서 고른 값 → `--lang` / `CARDS_LANG` → `LANG` → 영어.

---

## 콘셉트

1. **“Yes”는 항상 예상한 답입니다.** AI가 사용자의 답을 먼저 예상하고 *Yes*가 그 예상이 되도록 질문을 씁니다. 그래서 대부분의 카드는 한 번의 스와이프로 끝납니다.
2. **카드 한 장에 판단 하나, 한눈에 읽히는 길이.** 일본어와 중국어는 제목 30자, 질문 160자, 이유 60자입니다 (한국어는 1.5배, 영어는 2배). 긴 설명은 상세 화면에 씁니다.
3. **단순한 예/아니요가 아닌 경우도 받습니다.** 조건부 승인, 이유를 붙인 반려, 되돌림(“전제가 다름”), 보류.
4. **프로젝트는 색으로 구분합니다.** 프로젝트마다 색, 작성 방침, 이유 선택지를 따로 가집니다.
5. **안전성을 낮추는 기능은 기본적으로 꺼져 있습니다.**

---

## 필요한 것

- Node.js 24 이상
- 스마트폰에서 답하려면 [Tailscale](https://tailscale.com/)처럼 본인의 기기만 이 컴퓨터에 접속할 수 있는 수단

실행에 필요한 의존성은 `@modelcontextprotocol/sdk` 하나뿐입니다. 데이터는 `node:sqlite`로 SQLite에 저장합니다 (프로젝트마다 파일 하나).

## 시작하기

```bash
git clone https://github.com/youaoi/swipe-decision-cards-mcp.git
cd swipe-decision-cards-mcp
npm ci
openssl rand -hex 32 > api.key && chmod 600 api.key
node bin/cli.mjs --api-key-file ./api.key --lang ko
```

- MCP: `http://127.0.0.1:8792/mcp`
- 웹 화면: `http://127.0.0.1:8793/`

API 키 파일이 없거나 키가 하나도 없으면 서버가 시작되지 않습니다.

여기의 셸 명령은 macOS와 Linux용입니다(Windows에서는 확인하지 않았습니다). `openssl`이 없으면 다음 명령으로 키 파일을 만들 수 있습니다: `node -e "require('fs').writeFileSync('api.key', require('crypto').randomBytes(32).toString('hex'))"`

### AI 에이전트 연결

Claude Code:

```bash
claude mcp add --transport http swipe-decision-cards http://127.0.0.1:8792/mcp \
  --header "Authorization: Bearer $(cat api.key)"
```

Bearer 토큰을 쓰는 Streamable HTTP를 지원하는 MCP 클라이언트라면 사용할 수 있습니다. 연결한 뒤 “`my-app` 프로젝트를 만들고, 판단이 필요한 일은 판단 카드로 물어봐”라고 부탁하면 됩니다.

### 스마트폰에서 열기

```bash
tailscale serve --bg --https=8445 http://127.0.0.1:8793
node bin/cli.mjs --api-key-file ./api.key --web-url https://<machine>.<tailnet>.ts.net:8445
```

웹 화면은 `localhost`와 `--web-url`의 호스트로 온 요청만 받습니다.

---

## 답하는 방법

| 제스처 | 키보드 | 결과 |
| --- | --- | --- |
| 오른쪽 스와이프 | → | 승인 (AI가 예상한 답) |
| 왼쪽 스와이프 | ← | 반려 |
| 위로 스와이프 | ↑ | 상세와 첨부, 이유를 붙여 답하기 |
| — | ⌘/Ctrl+Z | 되돌리기 (5초 이내) |

스와이프를 시작하면 카드가 색으로 덮이고 선택지 이름(예: “구현” / “넘기기”)이 표시됩니다. 모든 제스처에는 버튼도 있으며 같은 동작을 합니다.

- 답은 바로 저장되고 5초 뒤에 확정됩니다. 확정 전에는 AI가 볼 수 없습니다
- `risk: high` 카드와 본문이 화면에 다 들어가지 않는 카드는 상세 화면에서 승인합니다
- 이유나 메모를 붙인 승인은 `has_conditions: true`가 됩니다
- “기타”는 카드를 AI에게 되돌리거나(`returned`) 보류합니다(`hold`)

## 프로젝트 설정

설정 화면에서 바꾸거나 MCP를 통해 AI에게 요청할 수 있습니다.

- 프로젝트별: 일시 중지, 순서, 이름, 아이콘, 색, 일반/긴급 알림, 모아 보내는 간격과 분, 중요 카드의 스와이프 승인, 작성 방침, 이유 선택지
- 전체: 언어, 알림 끄는 시간대, 테스트 알림

`--allow-high-risk-swipe` 시작 옵션 없이는 중요 카드의 스와이프 승인을 켤 수 없습니다.

## MCP 도구

| 도구 | 하는 일 |
| --- | --- |
| `get_project` | 프로젝트의 작성 방침과 버전(`guidelines_rev`), 카드 언어, 고정 규칙, 글자 수 제한을 읽습니다. 생략하면 프로젝트 목록 |
| `update_project` | 프로젝트 생성·변경: 이름, 색, 아이콘, 순서, 일시 중지, 알림, 작성 방침, 이유 선택지 |
| `get_settings` / `update_settings` | 모든 설정 읽기 / 전체 설정(언어, 알림 끄는 시간대) 변경 |
| `create_upload` | 일회용 업로드 URL(10분). 이미지 20MB, 동영상 95MB, 기타 50MB |
| `create_card` | 카드 만들기. `guidelines_rev`가 오래되면 거절하므로 AI는 먼저 방침을 읽습니다 |
| `get_card` / `list_cards` | 답 읽기 |
| `update_card` | 카드 수정(`rev`가 올라가고 이전 답은 무효) 또는 종료 |
| `reply_card` | 되돌아온 카드에 답장 |

답을 만드는 도구는 없습니다. 답은 웹 화면에서만 합니다.

## 알림

`CARDS_NTFY_URL`에 [ntfy](https://ntfy.sh/) 토픽 URL을 지정합니다. `urgent`는 바로, `normal`은 30분마다 모아서(정각과 30분, 프로젝트의 `digest_minutes`로 변경 가능) 보내고, `low`는 알리지 않습니다. 알림을 누르면 카드가 열립니다.

일시 중지한 프로젝트와 해당 종류의 알림을 끈 프로젝트는 알리지 않습니다. 알림 끄는 시간대의 `normal`은 시간대가 끝난 뒤 보냅니다 (`urgent`는 바로 보냅니다).

알림 본문에는 질문이 들어갑니다. 공개 ntfy 서버를 쓴다면 추측할 수 없는 토픽 이름을 사용하세요.

---

## 구성

| 옵션 | 환경 변수 | 기본값 |
| --- | --- | --- |
| `--mcp-port` | `CARDS_MCP_PORT` | `8792` |
| `--web-port` | `CARDS_WEB_PORT` | `8793` |
| `--data-dir` | `CARDS_DATA_DIR` | `~/.local/share/swipe-decision-cards` |
| `--api-key-file` | `CARDS_API_KEY_FILE` | 필수 (한 줄에 키 하나) |
| `--web-url` | `CARDS_WEB_URL` | 없음. 알림 링크와 허용 호스트에 사용 |
| `--public-mcp-url` | `CARDS_PUBLIC_MCP_URL` | 없음. 업로드 URL은 요청의 호스트로 만듭니다. MCP가 터널이나 프록시 뒤에 있으면 지정하세요 |
| `--ntfy-url` | `CARDS_NTFY_URL` | 없음(알림 안 함). 토픽은 비밀이므로 환경 변수를 권장 |
| `--lang` | `CARDS_LANG` | `LANG`에서 판단, 없으면 `en`. `en`, `ja`, `zh-CN`, `ko` 중 하나 |

## 위험한 옵션

| 옵션 | 환경 변수 | 포기하는 것 |
| --- | --- | --- |
| `--allow-high-risk-swipe` | `CARDS_ALLOW_HIGH_RISK_SWIPE=1` | 프로젝트 설정 `allow_swipe_high_risk`와 함께, 중요 카드를 한 번의 스와이프로 승인할 수 있게 됩니다 |

---

## 지키는 것과 지키지 못하는 것

두 대기 포트 모두 `127.0.0.1`에만 바인딩합니다.

| 포트 | 제공하는 것 | 공개 범위 |
| --- | --- | --- |
| MCP (8792) | `/mcp`(Bearer 토큰), `/uploads/<일회용 토큰>`, `/healthz` | 인터넷 공개 가능(예: Cloudflare Tunnel). 요청 수 제한은 없습니다 |
| 웹 (8793) | 웹 화면과 답변 API | **본인의 기기만** |

**웹 화면에는 인증이 없습니다.** 접속할 수 있는 사람은 누구나 카드를 읽고 답할 수 있습니다. 인터넷에 공개하지 마세요. 공유 tailnet에서는 접속할 수 있는 사람을 제한하세요.

**같은 컴퓨터에서 셸을 쓸 수 있는 AI 에이전트는 웹 API를 직접 호출해 중요 카드를 포함한 자신의 카드에 답할 수 있고, 작성 방침이나 알림 같은 설정도 바꿀 수 있습니다.** MCP에 답변 도구가 없다는 것은 이런 에이전트를 막아 주지 않습니다. 기기 등록을 넣으면 어렵게 만들 수 있지만 아직 구현하지 않았습니다. 서버를 다른 OS 사용자로 실행해도 막을 수 없습니다. 같은 컴퓨터의 사용자는 모두 같은 `127.0.0.1` 포트에 접속할 수 있기 때문입니다. 막으려면 AI가 조작할 수 없는 별도의 컴퓨터에서 서버를 실행하세요. AI는 터널이나 프록시를 통해 MCP 포트에만 접속하게 하고, 웹 화면은 스마트폰에서만 접속할 수 있도록 제한합니다(예: Tailscale ACL).

지키는 것:

- 카드의 글과 첨부는 신뢰할 수 없는 입력으로 다룹니다. 화면에서 HTML로 해석하지 않으며, 화면 안에는 이미지와 동영상만 표시합니다
- 다른 웹 페이지에서 온 요청(CSRF, DNS rebinding)은 거절합니다
- 업로드 URL은 한 번만 쓸 수 있습니다

## 아직 없는 것

알림 안의 답변 버튼, AI 세션으로 결과 돌려주기(webhook), Telegram.

## 개발

```bash
npm test
```

## 라이선스

[MIT](LICENSE)
