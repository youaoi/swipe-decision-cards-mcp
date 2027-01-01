# swipe-decision-cards-mcp (판단 카드)

[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [한국어](README.ko.md) | [Changelog](CHANGELOG.md)

![swipe-decision-cards-mcp](./assets/cover.gif)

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
3. **단순한 예/아니요가 아닌 경우도 받습니다.** 조건부 승인, 이유를 붙인 반려, 되돌림(“전제가 다름”), 보류, 그리고 이미지·동영상·오디오·텍스트 차이·여러 안을 나란히 비교하는 비교 판단 카드(`kind: "compare"`).
4. **프로젝트는 색으로 구분합니다.** 프로젝트마다 색, 작성 방침, 이유 선택지를 따로 가집니다.
5. **안전성을 낮추는 기능은 기본적으로 꺼져 있습니다.**

---

## 필요한 것

- Node.js 24 이상
- 스마트폰에서 답하려면 [Tailscale](https://tailscale.com/)처럼 본인의 기기만 이 컴퓨터에 접속할 수 있는 수단

실행에 필요한 의존성은 `@modelcontextprotocol/sdk`, `@simplewebauthn/server`(패스키), `uqr`(QR 코드), `web-push`(웹 푸시)입니다. 데이터는 `node:sqlite`로 SQLite에 저장합니다 (프로젝트마다 파일 하나).

## 시작하기

```bash
openssl rand -hex 32 > api.key && chmod 600 api.key
npx -y swipe-decision-cards-mcp --api-key-file ./api.key --lang ko
```

소스에서 실행하려면 [저장소](https://github.com/youaoi/swipe-decision-cards-mcp)를 clone하고 `npm ci`를 실행한 뒤, 이 README의 `npx -y swipe-decision-cards-mcp`를 `node bin/cli.mjs`로 바꿔 사용하세요.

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

Bearer 토큰을 쓰는 Streamable HTTP를 지원하는 MCP 클라이언트라면 사용할 수 있습니다. 연결한 뒤 다음 단계에서 스킬을 설치합니다.

### 언제 사용할지 에이전트에게 알려 주기

카드를 쓰는 방법은 서버가 에이전트에게 알려 줍니다. **언제 사용할지**는 사용자가 프로젝트마다 정합니다. 카드에 답해도 에이전트가 자동으로 다시 시작하지는 않습니다. 다음에 확인할 때 답을 읽습니다.

#### 전역 스킬 설치 (권장)

스킬은 모든 프로젝트에 공통으로 한 번만 설치합니다.

```bash
npx skills add youaoi/swipe-decision-cards-mcp --skill decision-cards -g
```

그다음 카드를 사용할 프로젝트마다 `/decision-cards setup`을 실행합니다(“결정 카드를 설정해 줘”라고 부탁해도 됩니다). 에이전트가 프로젝트 이름 후보와 `AGENTS.md` 또는 `CLAUDE.md`에 쓸 내용을 보여 주고, 동의를 받은 뒤에 씁니다. 이후에는 어떤 폴더, 워크트리, 에이전트에서도 같은 이름을 사용합니다. 설정하지 않은 프로젝트에서는 카드를 사용하지 않습니다.

이름 후보는 `origin`의 저장소 이름에서 정하므로 워크트리나 따로 만든 클론에서도 같습니다. 카드를 그만 쓰려면 `<!-- decision-cards:start -->`부터 `<!-- decision-cards:end -->`까지 두 줄을 포함해 지우세요.

`~/.claude/CLAUDE.md` 같은 전역 파일에 결정 카드 규칙을 적어 두었다면, 카드를 사용할 프로젝트를 먼저 설정한 뒤 그 규칙을 지우세요. 규칙이 남아 있는 동안에는 모든 프로젝트에서 카드를 사용합니다.

#### 스킬 없이 사용 (저장소의 `CLAUDE.md` 또는 `AGENTS.md`에 작성)

`my-app`은 자신의 프로젝트 이름으로 바꾸세요. 프로젝트가 아직 없으면 에이전트에게 `update_project`로 만들어 달라고 부탁하세요.

```markdown
## 결정 카드 (swipe-decision-cards MCP)

내 판단이 필요하면 채팅에서 멈춰 기다리지 말고 `my-app` 프로젝트에 카드를 만든다.

- 카드로 만들 것: 방침 선택, 사양 확인, 공개·삭제·과금 전 승인
- `kind: "compare"` 사용: 이미지·동영상·오디오 비교, 텍스트 차이, 여러 안의 나란한 비교(1장 1질문, 관련 카드는 같은 `tag` 로 묶기)
- 카드로 만들지 않을 것: 직접 조사하면 알 수 있는 것, 쉽게 되돌릴 수 있는 작은 판단
- 대화 중이라 바로 답할 수 있는 확인은 채팅에서 묻는다
- 이 도구를 쓸 수 없으면 채팅에서 묻는다. 승인은 생략하지 않는다

### 자율 작업 중 (긴 작업, /goal, /loop)

내가 화면을 보고 있지 않다고 가정한다. 말없이 정하지 말고, 멈춰서 기다리지도 않는다.

- 되돌릴 수 있지만 다시 하려면 손이 가는 판단(설계, 문구, UI 등): 카드를 만들고 예상한 답으로 먼저 진행한다. 되돌리기 쉽게 나눠 둔다(커밋 분리 등)
- 되돌릴 수 없는 작업(삭제, 공개, 과금, 외부 전송): `risk: high` 카드를 만들고 승인 전에는 실행하지 않는다. 그동안 다른 작업을 한다
- 남은 일이 모두 답변 대기라면, 기다리는 카드를 알리고 끝낸다. 목표를 달성하기 위해서라도 승인되지 않은 작업은 하지 않는다

### 답변 확인

작업 단락과 다음 시작 때 `list_cards`에 `project`와 `unread: true`를 붙여 확인한다(짧은 간격으로 반복하지 않는다).

- 거절(`approved: false`): 실행하지 않는다. 먼저 진행했다면 되돌린다
- 조건부(`has_conditions`): `get_card`로 조건을 읽고 따른다
- 선택/비교(`choice` / `compare`): `verdict.selected`(`compare`는 `selected_labels`·`selected_meta` 포함)를 확인한다
- 반려(`returned`): `reply_card`로 답한다
- 보류(`hold`): 진행하지 않는다. 용건이 끝났거나 필요 없어지면 닫는다
- 답변에 대한 처리가 끝나면 카드를 닫는다(`update_card`의 `close_reason`)
```

`/goal`처럼 목표를 주고 작업시키는 경우에는 끝내는 방법도 목표에 적어 주세요. 답변 대기가 끝나지 않은 작업으로 취급되지 않도록 하기 위해서입니다.

```text
/goal 모든 테스트가 통과한다. 남은 것이 결정 카드의 답변 대기뿐이면 그 카드를 알리고 끝내도 된다
```

### 스마트폰에서 열기

```bash
tailscale serve --bg --https=8445 http://127.0.0.1:8793
npx -y swipe-decision-cards-mcp --api-key-file ./api.key --web-url https://<machine>.<tailnet>.ts.net:8445
```

웹 화면은 `localhost`와 `--web-url`의 호스트로 온 요청만 받습니다. 패스키는 하나의 호스트 이름에 묶입니다. `--web-url`을 지정하면 이 컴퓨터에서도 그 URL로 여세요(`localhost`를 열면 그쪽으로 이동합니다). `--web-url`은 호스트 이름이 있는 `https` URL이거나 `localhost`여야 합니다.

---

## 패스키로 로그인

웹 화면은 패스키(Face ID, Touch ID 등)로 로그인해서 사용합니다.

**첫 기기 등록**: 서버를 실행 중인 컴퓨터에서 다음 명령을 실행하고, 표시된 6자리 코드(5분 동안 1회만 유효)를 화면에 입력합니다.

```bash
npx -y swipe-decision-cards-mcp auth code    # --data-dir을 지정해 시작했다면 같은 값을 붙이세요
```

코드는 화면에 입력합니다. `--web-url`이 `https`일 때 `auth code`에도 같은 `--web-url`(또는 `CARDS_WEB_URL`)을 지정하면 QR 코드도 표시됩니다. 휴대전화 카메라로 읽으면 코드가 입력된 등록 화면이 열리므로 “패스키를 만들고 등록”을 누르세요. `--open`을 붙이면 QR 코드를 브라우저에 크게 표시합니다(본인만 읽을 수 있는 임시 파일을 열고 10초 뒤 삭제합니다).

등록한 기기가 하나도 없는 동안에도 AI 에이전트의 카드와 프로젝트 등록은 받으며, MCP 응답에서 사용자에게 `auth code` 실행을 요청하라고 AI 에이전트에게 알립니다. 코드와 QR 코드는 MCP나 알림으로 보내지 않으며, 화면 API는 로그인한 기기에만 돌려줍니다.

`auth code`는 등록된 기기가 하나도 없을 때만 코드를 냅니다. 두 번째 기기부터는 로그인한 기기의 “설정”에서 “다른 기기 추가”를 누르세요. 다음 순서와 QR 코드, URL을 보내는 버튼(AirDrop, 메시지, 복사)이 나오며, “그만두기”로 코드를 사용할 수 없게 할 수 있습니다. 코드 발급 알림에는 코드가 없는 URL만 넣습니다. 같은 Apple 계정의 기기는 동기화된 패스키로 바로 로그인할 수 있습니다.

**기기를 모두 잃어버린 경우**: `npx -y swipe-decision-cards-mcp auth reset`으로 등록한 기기와 로그인을 삭제합니다(카드와 설정은 남습니다). 그다음 `auth code`를 다시 실행합니다. Slack 로그인과 푸시 알림 구독도 삭제됩니다.

| 모드 | 요구하는 것 |
| --- | --- |
| `--auth on`(기본값) | 기기마다 한 번 로그인. 30일 유지(사용할 때마다 연장, 최대 90일) |
| `--auth strict` | 추가로 중요 카드 승인, 화면에서의 안전 관련 설정 변경(작성 방침, 일시 중지, 알림, 알림 끄는 시간대), 기기 추가·삭제 때마다 패스키. 중요 카드는 스와이프로 승인할 수 없고, Slack에서도 승인할 수 없습니다 |
| `--auth off` | 로그인 없음. 위험합니다(아래 참조) |
| `--auth slack` | 패스키 대신 Slack으로 로그인. 로그인은 24시간 유지되며, Slack의 역할에 따라 보이는 것과 할 수 있는 일이 정해집니다([docs/slack.md(영어)](docs/slack.md#6-logging-in-to-the-web-ui-with-slack---auth-slack)) |

**AI가 요청한 설정 변경**: `on`과 `strict`에서는 AI가 MCP로 일시 중지, 알림, 작성 방침, 알림 끄는 시간대를 바꾸거나 중요 카드의 스와이프 승인을 켜도 바로 반영하지 않습니다. “설정 변경 요청”으로 화면에 표시됩니다. “변경 전 → 변경 후”는 서버가 만들며, 승인하면 반영합니다. `slack`에서도 같으며, 관리자만 승인할 수 있습니다.

**알림**: 기기 등록·삭제, 초기화, 코드 발급은 확인할 때까지 화면에 표시하고 `CARDS_NTFY_URL`로도 보냅니다. 이 알림과 변경 요청은 알림 끄기, 일시 중지, 알림 끄는 시간대와 관계없이 보냅니다.

---

## 답하는 방법

| 제스처 | 키보드 | 결과 |
| --- | --- | --- |
| 오른쪽 스와이프 | → | 승인 (AI가 예상한 답) |
| 왼쪽 스와이프 | ← | 반려 |
| 위로 스와이프 | ↑ | 상세와 첨부, 이유를 붙여 답하기 |
| — | ⌘/Ctrl+Z | 되돌리기 (기본은 5초 이내) |

스와이프를 시작하면 카드가 색으로 덮이고 선택지 이름(예: “구현” / “넘기기”)이 표시됩니다. 모든 제스처에는 버튼도 있으며 같은 동작을 합니다.

- 답은 바로 저장되고 5초 뒤(`--undo-seconds`로 0~60초까지 변경 가능)에 확정됩니다. 확정 전에는 AI가 볼 수 없습니다. 답을 바꾸는 동안에는 `verdict.changing`이 `true`이므로, AI는 실행하지 말고 다시 읽어야 합니다
- `risk: high` 카드, `kind: "compare"`(비교 판단 카드), 본문이 화면에 다 들어가지 않는 카드는 상세/비교 화면에서 승인합니다
- `kind: "compare"` 카드는 1장 1질문으로 이미지, 동영상, 오디오, 텍스트 안을 나란히 비교할 수 있으며, 기준 항목, 동일 배율 `focus_box` 크롭, 전체 화면 비교 뷰어(나란히 / 전후 슬라이더), 블라인드 모드, 비교 기준 표, 줄 단위 차이를 지원합니다
- 이미지는 전체 화면 뷰어에서 확대할 수 있습니다. 첨부 이미지는 탭하고, 모든 이미지는 핀치 아웃으로 엽니다. 핀치, 더블 탭, 휠로 확대하고 드래그로 이동합니다. 비교하는 두 이미지는 전후 슬라이더에서도 함께 움직입니다. 핀치로 페이지 전체를 확대할 수 없으므로 글자 크기는 설정에서 선택하세요(기기별 저장). 아래의 배율 표시를 누르면 1배, 2배, 4배, 8배, 최대 순으로 바뀌고 전체 보기로 돌아갑니다.
- 오디오(wav, mp3, m4a, ogg) 후보는 들어보고 비교할 수 있습니다. 파형을 같은 시간축에 나란히 표시하고, 재생 위치를 유지한 채 후보를 전환하며, 드래그한 구간을 반복합니다. 음량은 기본으로 맞춥니다(카드의 `match_loudness: false` 로 끌 수 있고, 화면에서도 전환할 수 있습니다). 같은 화면에서 바로 선택할 수 있습니다. 다른 카드에 첨부한 오디오는 그 자리에서 재생됩니다
- 동영상 후보는 같은 전체 화면 뷰어에서 비교합니다. 나란히 또는 슬라이더로 동기 재생하며, 위치 이동, 프레임 이동, 0.25~2배속, 확대, 소리를 낼 쪽 선택이 가능합니다
- `--allow-embeds` 를 지정하면 Figma와 Canva 디자인을 카드에서 볼 수 있습니다(`embeds`, 비교 카드는 `embed_url`). “표시”를 누르면 전체 화면으로 불러옵니다. 비공개 Figma는 로그인해서 봅니다. Canva는 이미 공개된 디자인만 표시합니다(비공개는 “앱에서 열기”나 이미지 첨부로). 단축 링크(`canva.link`)는 “앱에서 열기”만 됩니다. 승인한 뒤에도 디자인은 바뀔 수 있습니다
- 응답 화면에는 AI가 각 답변을 읽었는지 표시됩니다. AI가 `get_card` 로 가져가면 읽음이 됩니다(`list_cards` 와 `wait` 는 세지 않습니다). 답변을 바꾸면 다시 읽지 않음이 됩니다. `list_cards` 에 `unread: true` 를 지정하면 읽지 않은 것만 돌려줍니다
- `--t3-cli` 를 지정하면, 답변 대기 카드가 없고 읽지 않은 답변이 있을 때 카드 탭에 “**AI에 답변 알리기**” 버튼이 나옵니다. 질문한 T3 Code 스레드(카드의 `t3_thread`)에 읽지 않은 카드 ID를 보냅니다. 답장을 기다리는 스레드와 보관된 스레드에는 보내지 않으며, 같은 답변은 10분 동안 다시 보내지 않습니다. 답변을 취소할 수 있는 동안에는 버튼이 “**확정하고 AI에 알리기**”가 됩니다. 누르면 그 시점에 답변이 확정되며, 보내지 못해도 되돌릴 수 없습니다. 이 서버와 같은 컴퓨터에서 T3 Code가 실행 중일 때만 동작합니다
- 이유나 메모를 붙인 승인은 `has_conditions: true`가 됩니다
- “보내기” 왼쪽 버튼으로 답에 이미지(PNG, JPEG, GIF, WebP)를 4장까지 붙일 수 있습니다. 브라우저가 긴 변을 1024px(`--answer-image-edge`로 변경 가능)로 줄이므로 위치 정보 같은 EXIF는 남지 않습니다. `get_card`는 이미지를 MCP image 콘텐츠로 AI에게 전달합니다(답을 바꾸는 동안에는 전달하지 않습니다). 이미지를 붙인 승인은 조건부(`has_conditions`)가 되어 `gate`는 명령을 실행하지 않습니다. 첨부는 웹 화면에서만 할 수 있고 Slack에서는 할 수 없습니다
- “기타”는 카드를 AI에게 되돌리거나(`returned`) 보류합니다(`hold`)
- 보류하거나 되돌린 카드는 목록이나 상세 화면의 “**종료하기**”로 끝낼 수 있습니다. 답은 바뀌지 않으므로 승인도 거절도 아닙니다(AI에게는 `status: closed`, `approved: false`로 보입니다). 누른 직후에 되돌리거나, 나중에 상세 화면에서 되돌릴 수 있습니다. 답을 취소할 수 있는 시간 안에 누르면 답이 그 시점에 확정됩니다. 종료한 카드는 읽지 않은 답변 알림에서 제외됩니다

## 카드 종류 (명령·수치·날짜·순위·차이)

`yesno`·`choice`·`compare` 외에 다음 `kind`가 있습니다. 모두 `yes_label`·`no_label`·`yes_reason`이 필수이며, 왼쪽 스와이프는 반려입니다.

| `kind` | 전달하는 값 | 승인 방법 | 답변 (`verdict`) |
| --- | --- | --- | --- |
| `command` | `command`(4,000자까지), `cwd`(선택) | 위험 표시가 없으면 스와이프 가능. 있으면 상세를 엽니다 | `get_card`의 `command`를 그대로 실행 |
| `number` | `number: {min, max, step?, unit?}`, `predicted: ["5000"]` | 예상 값을 스와이프로 승인. 바꾸려면 상세를 엽니다 | `value`, `unit`, `modified` |
| `datetime` | `predicted: ["2026-12-24T09:00:00+09:00"]`(시차 필수), `datetime: {min?, max?}` | 위와 같음. 과거와 범위 밖은 승인할 수 없습니다 | `value`(UTC의 ISO 8601), `modified` |
| `rank` | `options`(2~6개), `predicted`(전체를 나열한 순서) | 위와 같음. 순서 변경은 위·아래 버튼이나 행의 손잡이 드래그로 합니다 | `selected`, `selected_labels`, `modified` |
| `diff` | `diff`(`git diff` 출력. 50,000자, 30개 파일까지) | 상세를 열어 승인. 줄을 탭해 댓글을 달 수 있습니다(20개까지). 쓴 댓글은 라벨로 표시되며, 탭해서 고치고 ×로 지웁니다 | `comments: [{file, line, side, code, text}]` |

- `approved`가 true여도 `modified`가 true이면 예상이 아니라 `value` 또는 `selected`를 따릅니다
- `command`는 원문 그대로 저장합니다. 삭제・덮어쓰기, Git이나 데이터베이스의 파괴적 작업, `sudo`, `curl … | sh`, 보이지 않는 문자(`⟨U+202E⟩`처럼 표시)에 표시를 붙입니다. **표시는 참고용이며, 표시가 없다고 안전한 것은 아닙니다.** `risk`는 자동으로 바뀌지 않습니다
- `diff`와 표시가 있는 `command`는 스와이프・알림 버튼으로 승인할 수 없고, Slack과 MiNATTO에서는 거부나 반려도 할 수 없습니다(서버에서 거부합니다). `--auth strict`에서는 이 두 가지 승인에도 패스키 확인이 필요합니다
- `risk`가 `high`인 `command`는 표시가 없어도 상세 시트에서만 승인합니다. `--allow-high-risk-swipe`, `--allow-high-risk-slack`를 지정해도 마찬가지입니다
- 표시 대상에는 실행을 위한 내려받기, Git 이력의 재작성・덮어쓰기・삭제 외에도 `eval`, `base64 -d`, 단어 중간의 따옴표나 `\` 등 읽기 어려운 표기가 포함됩니다. CR(줄바꿈 코드의 차이)도 보이지 않는 문자로 표시합니다
- `diff`는 삭제・이름 변경・권한 변경・바이너리(내용은 표시할 수 없음)에 대해서도 접힌 상태의 제목을 표시하고, 열지 않은 파일 수를 승인 버튼 위에 나타냅니다
- 업데이트 전부터 열어 둔 화면에서는 `command`・`diff`・`number`・`datetime`・`rank`를 승인할 수 없습니다. 화면을 다시 불러오세요
- 알림 버튼은 `yesno`에만 있습니다. Slack에서는 `number`・`datetime`을 입력 화면에서 바꿀 수 있고, `rank`는 예상 순서로만 승인할 수 있습니다. 3,000자를 넘는 `command`는 Slack과 MiNATTO에서 답변할 수 없습니다
- **0.12.0 이전 버전으로 되돌리기 전에, 열려 있는 새 종류의 카드는 종료하세요.** 이전 버전은 내용을 보여 주지 않고 `yesno`처럼 표시하므로 승인이 가능해집니다

## 프로젝트 설정

설정 화면에서 바꾸거나 MCP를 통해 AI에게 요청할 수 있습니다.

- 프로젝트별: 일시 중지, 순서, 이름, 아이콘, 색, 일반/긴급 알림, 모아 보내는 간격과 분(기본은 전체와 같음), 중요 카드의 스와이프 승인, 작성 방침, 이유 선택지, 답변 대기 명령(`wait_command`)을 반환할지
- 전체: 언어, 프로젝트 순서(최근 카드가 추가된 순, 수동, 이름순), 답변 대기 명령을 반환할지, 알림(모아 보내는 간격과 분, AI가 할 일이 없을 때의 알림, 알림 끄는 시간대, 테스트 알림)

`wait_command` 설정은 시작 옵션 `--wait-command`가 있을 때만 표시됩니다. 기본값은 켜짐입니다. 전체를 끄면 어떤 프로젝트에서도 반환하지 않습니다. `wait` 명령은 꺼도 사용할 수 있습니다.

`--allow-high-risk-swipe` 시작 옵션 없이는 중요 카드의 스와이프 승인을 켤 수 없습니다. `--auth on`과 `strict`에서는 MCP로 요청한 안전 관련 변경은 승인을 기다립니다([패스키로 로그인](#패스키로-로그인)).

## MCP 도구

모든 종류의 카드가 **같은 `/mcp` 엔드포인트**와 `create_card` / `create_upload` 도구를 함께 사용합니다.

| 도구 | 하는 일 |
| --- | --- |
| `get_project` | 프로젝트의 작성 방침과 버전(`guidelines_rev`), 카드 언어, 고정 규칙, 글자 수 제한을 읽습니다. 생략하면 프로젝트 목록 |
| `update_project` | 프로젝트 생성·변경: 이름, 색, 아이콘, 순서, 일시 중지, 알림, 작성 방침, 이유 선택지 |
| `get_settings` / `update_settings` | 모든 설정 읽기 / 전체 설정(언어, 알림 끄는 시간대, 모아 보내는 간격, AI가 할 일이 없을 때의 알림) 변경 |
| `create_upload` | 일회용 업로드 URL(10분). 이미지 20MB, 동영상 95MB, 오디오(wav, mp3, m4a, ogg)와 기타 50MB. `upload_id`는 `attachments` 또는 `kind: "compare"`의 `options[].upload_id` / `references[].upload_id`에 전달(최대 12개) |
| `create_card` | 카드 만들기(`kind`: `"yesno"`, `"choice"`, `"compare"`, `"command"`, `"number"`, `"datetime"`, `"rank"`, `"diff"`). `guidelines_rev`가 오래되면 거절하므로 AI는 먼저 방침을 읽습니다 |
| `create_cards` | 1~20장을 한꺼번에 만듭니다. 전부 만들거나, 한 장도 만들지 않습니다. `asker`와 `tag`는 공통 값이며 카드마다 덮어쓸 수 있습니다 |
| `get_card` / `list_cards` | 답 읽기(`choice` / `compare`는 `verdict.selected`, `compare`는 `selected_labels` / `selected_meta`, `number` / `datetime`은 `verdict.value`, `diff`는 `verdict.comments`, Slack・MiNATTO 답변 시 답변자 `verdict.by` 포함). 답에 붙인 이미지(`verdict.attachments`)는 `get_card`가 반환합니다. `get_card`는 설정 변경 요청의 상태도 읽습니다. `list_cards`는 `project`, `tag`, `asker`, `status`, `unread`로 좁힐 수 있고, 최근에 갱신된 순서로 50장까지 반환합니다(`limit`로 500장까지). 닫힌 카드는 `status`를 지정할 때만 반환합니다 |
| `search_cards` | 카드를 만들기 전에, 승인・반려가 확정된 과거 카드를 찾습니다([과거 판단 찾기](#과거-판단-찾기)) |
| `update_card` | 카드 수정(`rev`가 올라가고 이전 답은 무효) 또는 종료 |
| `reply_card` | 되돌아온 카드에 답장 |

답을 만드는 도구는 없습니다. 답은 웹 화면에서만 합니다.

## 여러 카드를 모아 묻고 답 기다리기

`wait`는 카드의 답을 기다렸다가 결과를 JSON으로 출력합니다. 에이전트가 백그라운드에서 실행하면 끝났을 때 다시 시작할 수 있습니다. 아래의 `swipe-decision-cards-mcp`는 `npx -y swipe-decision-cards-mcp`로 바꿔도 같습니다.

```bash
swipe-decision-cards-mcp wait --card c_a                                  # 카드 1장
swipe-decision-cards-mcp wait --card c_a --card c_b --mode all            # 여러 장(최대 20장). any는 그중 한 장이면 끝
swipe-decision-cards-mcp wait --project my-app                            # 그 프로젝트에서 다음으로 확정되는 답
swipe-decision-cards-mcp wait --project my-app --since 1766460000000      # 이전 결과의 cursor부터
swipe-decision-cards-mcp wait --url https://cards.example --api-key-file ./api.key --card c_a   # HTTP로 기다리기
```

- 종료 코드: `0` 더 이상 답을 기다리지 않음(답변・보류・되돌림・종료), `2` 시간 초과(`--timeout` 분, 기본 30분), `1` 오류. **`0`은 승인이 아닙니다.** `verdict` 또는 `get_card`로 승인 여부와 조건을 확인하세요
- 카드 1장이면 `{done, card_id, rev, status, verdict}`, 2장 이상이면 `{done, mode, cards, pending}`을 출력합니다
- `--project`는 시작한 뒤에 확정된 답변・보류・되돌림을 반환합니다(답변 없이 닫은 카드는 세지 않습니다. 답변 후에 닫은 카드는 반환합니다). `--url`로 기다릴 때의 기준 시점은 서버에 처음 연결된 시점입니다. 처음 연결에 실패하면 재시도 없이 오류가 됩니다. 결과의 `cursor`를 다음 `--since`에 넘기면 그사이의 답변도 놓치지 않습니다. 내가 만든 카드를 기다릴 때는 `--card`를 쓰세요
- `--idle`(`--card`와 함께만)은 답이 올 때까지 달리 할 일이 없다는 신호입니다. 설정의 “AI가 할 일이 없으면 바로 알림”이 켜져 있으면(기본은 꺼짐), 해당 카드의 아직 보내지 않은 알림을 모아 보내기를 기다리지 않고 1분 정도 안에 보냅니다
- `--url`(`CARDS_URL`)을 지정하면 다른 컴퓨터나 컨테이너에서 기다릴 수 있습니다. URL은 `https`이거나 이 컴퓨터를 가리키는 `http`만 허용합니다. 키는 `--api-key-file`(`CARDS_API_KEY_FILE`)로 전달합니다. 연결이 끊기거나 429・5xx가 나오면 시간 안에서 재시도합니다(`--project`의 처음 연결은 제외). 지정하지 않으면 데이터 위치를 읽기 전용으로 엽니다. 데이터는 바꾸지 않지만 SQLite가 작업용 파일을 만들기 때문에 데이터 폴더에 쓰기 권한이 필요합니다. 예외는 `--idle`로, 해당 설정이 켜져 있으면 아직 보내지 않은 알림의 예정 시각을 바꿉니다. 우선순위는 `--url`, `--data-dir`, `CARDS_URL`, `CARDS_DATA_DIR` 순입니다
- 서버를 업데이트한 직후 "데이터 형식이 오래됨"이라고 나오면 서버를 한 번 시작하세요

`create`는 실행 중인 서버에 카드를 한꺼번에 만듭니다. JSON은 `create_cards`의 입력과 같고, `guidelines_rev`는 생략할 수 있습니다(현재 버전으로 만들어집니다. 작성 방침을 읽었는지는 확인하지 않습니다).

```bash
swipe-decision-cards-mcp create --api-key-file ./api.key --file cards.json --wait
```

```json
{ "project": "my-app", "asker": "release-bot", "cards": [
  { "title": "DB 이전", "question": "오늘 밤에 이전할까요?", "yes_label": "이전하기", "no_label": "보류하기", "yes_reason": "이용이 적은 시간입니다" }
] }
```

`--file`이 없으면 표준 입력을 읽습니다. 연결 대상은 `--url`(기본값 `http://127.0.0.1:8792`)입니다. `--wait`를 붙이면 생성 결과는 표준 오류로, 기다린 결과는 표준 출력으로 내보내며, 종료 코드는 `wait`와 같습니다. 생성은 자동으로 재시도하지 않습니다.

`GET /wait`(MCP 포트, Bearer 인증)는 `wait --url`이 사용하는 경로입니다. `card`(여러 개 가능)와 `mode`, 또는 `project`와 `since`를 지정하면 `hold`(0~55초, 기본 25)까지 응답을 보류합니다. 답은 만들 수 없습니다. `card`와 함께 쓰는 `idle=1`은 `--idle`과 같고, 그 밖에는 읽기만 합니다. 동시에 보류할 수 있는 요청은 전체 50건까지이며, 초과하면 429를 반환합니다.

## 셸에서 묻기: `ask`와 `gate`

두 명령 모두 실행 중인 서버에서 카드를 만들고 답을 기다립니다. 연결 대상은 `--url`(`CARDS_URL`, 기본 `http://127.0.0.1:8792`), 키는 `--api-key-file`(`CARDS_API_KEY_FILE`)입니다. `ask`와 `gate`는 첫 번째 인수로 써 주세요.

### `ask`: 답을 종료 코드로 받기

```bash
swipe-decision-cards-mcp ask --project my-app --title "로그 삭제" \
  --question "오래된 로그를 삭제할까요?" --yes 삭제 --no 유지 --api-key-file ./api.key
```

표준 출력은 `{done, card_id, rev, status, verdict}`를 담은 JSON 한 줄입니다. 선택형은 `--option value=라벨`(2개 이상)과 `--predicted value`를 지정하고(복수 선택은 `--multi`), `verdict.selected`를 읽습니다. 그 밖에 `--yes-reason`, `--supplement`, `--risk high`, `--urgency`, `--tag`, `--asker`, `--timeout`(분, 기본 30)이 있습니다.

| 종료 코드 | 의미 |
| --- | --- |
| `0` | 조건 없는 승인 |
| `1` | 오류(프로젝트가 일시 중지 중이거나 기기가 등록되지 않은 경우를 포함) |
| `2` | 시간 초과. 카드는 남아 있으며, `wait --card`로 이어서 기다릴 수 있습니다 |
| `3` | 반려 |
| `4` | **조건부 승인**. `verdict.reasons`와 `note`를 확인하세요 |
| `5` | 보류・되돌림 |
| `6` | 종료, 또는 내용 업데이트 |

### `gate`: 승인되면 명령 실행하기

```bash
swipe-decision-cards-mcp gate --project my-app --api-key-file ./api.key -- git push origin "$(git rev-parse HEAD)":refs/heads/main
```

- 카드는 항상 **중요 카드**입니다. 상세 화면을 열어 승인하며(`strict`에서는 패스키도 필요), 알림 버튼으로는 승인할 수 없습니다. 알림은 기본이 `urgent`입니다(`--urgency normal`로 변경 가능).
- 카드는 `command` 종류이며, 명령은 상세 시트를 열어 승인합니다(스와이프나 Slack을 허용하는 설정이 있어도 마찬가지입니다). 명령은 셸을 거치지 않고 실행합니다. 파이프 등이 필요하면 `-- sh -c '…'`로 쓰세요. 전체 내용이 카드에 표시됩니다. 실행 파일은 `PATH`에서 절대 경로로 바꾸고, 카드에 표시한 경로 그대로 실행합니다. 카드에는 인수를 따옴표로 구분한 형태로 싣고, 보이지 않는 문자는 답변 화면에 `⟨U+202E⟩`처럼 표시합니다. 4,000자를 넘는 명령이나, 작업 폴더 이름의 앞뒤에 공백이 있거나 500자를 넘는 경우에는 카드를 만들지 않고 중단합니다.
- 실행 직전에 카드를 다시 읽고, **조건 없는 승인**이며 내용이 보낸 그대로이고 추가 답변이 없으며 기한(`--timeout` 분, 기본 30) 안일 때만 실행합니다. 조건부, 보류, 되돌림, 답을 고치는 중, 통신 오류에서는 실행하지 않습니다.
- 실행하지 않고 끝난 카드는 닫습니다. 나중에 승인해도 아무것도 실행되지 않습니다. 승인은 매번 새 카드로 받습니다.

| 종료 코드 | 의미 |
| --- | --- |
| 명령 자체의 종료 코드 | 실행함(시그널로 끝나면 128+n) |
| `124` | 시간 초과로 실행하지 않음 |
| `125` | 승인되지 않아 실행하지 않음, 또는 gate 오류 |
| `126` / `127` | 시작할 수 없음 / 명령이 없음 |

명령 자체가 124~127을 반환할 수도 있습니다. 실행하지 않은 경우에는 표준 오류의 마지막 줄에 `{"gate":"swipe-decision-cards","ran":false,"reason":"…","card_id":"…"}`를 출력합니다. 표준 출력은 명령만 사용합니다.

**`gate`의 한계**

- 사고를 막기 위한 장치이며 샌드박스가 아닙니다. 셸을 쓸 수 있는 AI는 `gate`를 거치지 않고 실행할 수 있고, `CARDS_URL`을 가짜 서버로 향하게 할 수도 있습니다. 강제하려면 실행 권한을 CI나 별도의 OS 사용자에게만 주세요.
- `gate`는 연결 대상 서버를 인증하지 않습니다. 진짜 서버가 멈춰 있는 동안 다른 프로세스가 8792번 포트(`--url`의 연결 대상)를 쓰면, 그 프로세스에 API 키가 전송되고 승인되었다는 응답도 믿게 됩니다. 서버와 다른 OS 사용자가 쓰는 컴퓨터에서는 사용하지 마세요.
- 카드를 만드는 요청의 응답이 유실된 경우(통신 끊김 등) `gate`는 실행하지 않고 끝나지만, 그 카드의 ID를 알 수 없어 닫을 수 없습니다. 나중에 승인해도 아무것도 실행되지 않으므로, 답변 화면에서 불필요한 카드를 확인하세요.
- 승인의 대상은 명령 문자열입니다. 실행되는 스크립트의 내용, 환경 변수, `PATH`의 끝에 있는 것은 확인하지 않습니다.
- 명령은 카드에 저장되며, Slack이나 MiNATTO를 쓰는 프로젝트에서는 그곳에도 표시됩니다(그곳에서는 답변할 수 없습니다). 인수에 비밀 정보를 쓰지 마세요.
- git의 pre-push 훅에서는 push 내용이 표준 입력으로 전달되므로 카드에 나타나지 않습니다. 사용하려면 `--supplement`에 SHA를 넣거나, 위 예시처럼 push 자체를 `gate`로 실행하세요.

## 답변 시 Webhook

답변이 확정되면(되돌릴 수 있는 시간이 지나면), 시작할 때 지정한 URL로 POST합니다. 기본은 꺼져 있습니다.

```bash
export CARDS_ANSWER_WEBHOOK_URL=https://automation.example/hooks/cards
export CARDS_ANSWER_WEBHOOK_SECRET="whsec_$(openssl rand -base64 32)"
```

- 두 값이 모두 있을 때만 켜집니다. 한쪽만 있거나 잘못된 값이면 시작하지 않습니다. URL은 `https`(이 컴퓨터를 가리키는 경우 `http`도 가능)여야 하며, 사용자 이름이나 비밀번호는 넣을 수 없습니다. 비밀은 `whsec_`에 24~64바이트의 base64를 붙인 값이며, 환경 변수로만 받습니다. 보내는 곳은 시작 설정으로만 정해지며, AI・화면・카드에서는 바꿀 수 없습니다.
- 본문에는 ID와 상태만 들어갑니다. **승인인지 반려인지는 들어가지 않습니다.** 받는 쪽은 `get_card`로 최신 내용을 읽으세요.

```json
{"type":"card.answered","timestamp":"2026-01-01T00:00:00.000Z","data":{"card_id":"c_…","project":"my-app","rev":1,"response_id":12,"status":"answered"}}
```

- `status`는 `answered`・`hold`・`returned`입니다. 취소한 답변, 답을 고치기 전의 답변, 내용이 업데이트된 카드와, 답변이 확정되기 전에 닫힌 카드의 답변은 보내지 않습니다.
- 2xx 이외의 응답에는 1・2・4・8분 뒤에 다시 보내며, 5회 후에는 포기합니다. 리다이렉트는 따라가지 않으며 10초에 중단합니다. 정지 등으로 24시간 이상 늦은 것은 시작할 때 버립니다. 드물게 누락될 수 있으니, 중요한 흐름에서는 `list_cards`나 `wait`로도 확인하세요.

형식은 [Standard Webhooks](https://www.standardwebhooks.com/)입니다. 받는 쪽은 서명을 상수 시간으로 비교하고, 시각 차이를 5분 이내로 제한하며, `webhook-id`(재전송에도 같음)로 중복을 제거하세요.

```js
import crypto from 'node:crypto';

const key = Buffer.from(process.env.CARDS_ANSWER_WEBHOOK_SECRET.slice('whsec_'.length), 'base64');
const seen = new Set(); // 실제로는 재시작해도 남는 곳에 저장하세요

// headers는 소문자 이름, body는 받은 그대로의 문자열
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

## 과거 판단 찾기

MCP 도구 `search_cards`는 승인・반려가 확정된 카드(대응 후에 닫은 카드를 포함)에서 비슷한 내용을 찾습니다. `query`(200자까지), `project`, `tag`, `limit`(1~10, 기본 5)을 지정합니다. 일본어・중국어・한글은 2글자씩, 그 밖의 언어는 단어 단위로 일치를 확인합니다(의미의 유사성은 확인하지 않습니다).

**과거 답변은 취향의 참고이며, 이번 작업의 승인이 아닙니다.** 되돌릴 수 없는 작업, 결과의 `ask_again`이 `true`인 경우(중요 카드, 조건부, 답을 고치는 중), 전제가 다른 경우에는 새 카드를 만드세요.

## 알림

`CARDS_NTFY_URL`에 알림을 보낼 곳을 지정합니다. 보내는 형식은 URL로 정해집니다.

| URL | 형식 |
| --- | --- |
| `https://hooks.slack.com/…` | Slack 수신 Webhook |
| `https://discord.com/api/webhooks/…` | Discord Webhook (멘션은 끕니다) |
| `?format=json`을 붙인 URL | JSON (`title`, `message`, `url`, `text`, `content`) |
| 그 밖의 URL | [ntfy](https://ntfy.sh/) 토픽 (직접 운영하는 서버 포함) |

`urgent`는 바로, `normal`은 30분마다 모아서(정각과 30분. 설정의 「알림」에서 전체를, 각 프로젝트에서 따로 변경 가능) 보내고, `low`는 알리지 않습니다. 알림에는 카드를 여는 링크가 붙습니다.

일시 중지한 프로젝트와 해당 종류의 알림을 끈 프로젝트는 알리지 않습니다. 알림 끄는 시간대의 `normal`은 시간대가 끝날 때까지 기다립니다(`urgent`는 바로 보냅니다).

설정의 「알림」에서 “AI가 할 일이 없으면 바로 알림”(기본은 꺼짐)을 켜면, 에이전트가 `wait --card … --idle`로 “이제 기다리기만 한다”고 알릴 때 일찍 알립니다. 알림 문구로 AI가 기다리고 있음을 알 수 있습니다. 아직 알리지 않은 카드만 1분 정도 안에 모아서 한 건으로 보내며, 다시 기다려도 두 번 알리지 않습니다. 알림 끄는 시간대와 프로젝트별 알림 설정은 여기에도 적용됩니다. 기다리지 않고 끝나는 에이전트는 신호를 보내지 않으므로 평소 간격으로 도착합니다.

알림 본문에는 질문이 들어가며, 지정한 서비스로 전달됩니다. Webhook URL은 비밀로 다루세요. 공개 ntfy 서버를 쓴다면 추측할 수 없는 토픽 이름을 사용하세요.

### 푸시 알림 (이 기기)

웹 화면을 홈 화면에 추가한 기기는 ntfy 없이 직접 알림을 받을 수 있습니다. 설정의 "알림"에 있는 "이 기기 (푸시 알림)"에서 알림을 허용하세요. iPhone(iOS 16.4 이상)에서는 홈 화면에서 연 화면에서만 동작합니다.

- **`CARDS_NTFY_URL`과 독립**입니다. 한쪽만 써도, 둘 다 써도 됩니다. 설정은 기기별입니다.
- `urgent`는 항상 도착합니다. `normal`은 기기별로 **한 장씩**, **모아서**(위와 같은 간격), **받지 않음** 중에서 고릅니다. 일시 중지, 프로젝트별 알림 설정, 알림 끄는 시간대는 ntfy와 같게 적용됩니다.
- 아이콘 배지에 답변 대기 카드 수가 표시됩니다. iPhone에서는 알림이 도착할 때와 앱을 열어 둔 동안 갱신됩니다.
- 보내는 것은 **제목뿐**이며, 브라우저 제공사(Apple, Google, Mozilla, Microsoft)의 푸시 서비스를 암호화된 채로 거칩니다. 질문은 포함하지 않습니다.
- 한 장씩 받는 일반 카드의 알림에는, 지원하는 브라우저(Android·컴퓨터의 Chrome)에서 **승인·거부 버튼**이 붙습니다. iPhone에는 표시되지 않으므로 알림을 탭해 카드를 여세요. 중요 카드, 선택형 카드, 비교 카드에는 붙지 않습니다. 버튼에는 그 카드와 버전에만 쓸 수 있는 24시간짜리 토큰이 들어 있어 알림에서는 한 번만 답할 수 있습니다(앱에서 카드를 열면 답을 바꿀 수 있습니다). `--auth slack`에서는 어떤 알림에도 버튼이 붙지 않습니다.
- 보안 알림(기기 등록·삭제, 초기화, 등록 코드 발급)과 설정 변경 요청은 앱 화면에 표시하고 `CARDS_NTFY_URL`로 보냅니다(푸시 알림으로는 보내지 않습니다).
- `--auth slack`에서는 각자 자신의 기기를 구독하며, 역할이 있는 프로젝트의 알림만 받습니다. 패스키 로그인으로 만든 구독은 이 모드에서 사용하지 않으며, 그 반대도 마찬가지입니다([docs/slack.md(영어)](docs/slack.md#6-logging-in-to-the-web-ui-with-slack---auth-slack)).
- 설정에서 기기를 삭제하면 그 기기의 구독도 삭제됩니다.
- 웹 화면의 파일(스크립트·스타일·아이콘)은 브라우저에 저장되어 빠르게 열립니다. 서버의 파일이 바뀌면 교체됩니다.

---

## Slack에서 답하기 (팀)

선택한 프로젝트의 카드를 Slack 채널에 올리고, 지정한 사람(관리자, 고위험 승인자, 일반 승인자)만 답할 수 있게 할 수 있습니다. 서버가 Slack에 접속하므로 인터넷에 공개할 필요가 없습니다. 절차는 [docs/slack.md(영어)](docs/slack.md)에 있습니다. 웹 화면에도 Slack으로 로그인하게 하려면 `--auth slack`을 사용하세요.

## MiNATTO에서 답하기

선택한 프로젝트의 카드를 MiNATTO(에이전트와 사람의 채팅, 개발 중) 채널에도 표시할 수 있습니다. 지정한 사람이 패스키로 로그인해 그 자리에서 답합니다. 서버가 MiNATTO에 접속하므로 인터넷에 공개할 필요가 없습니다. 절차는 [docs/minatto.md(영어)](docs/minatto.md)에 있습니다.

## 구성

| 옵션 | 환경 변수 | 기본값 |
| --- | --- | --- |
| `--mcp-port` | `CARDS_MCP_PORT` | `8792` |
| `--web-port` | `CARDS_WEB_PORT` | `8793` |
| `--data-dir` | `CARDS_DATA_DIR` | `~/.local/share/swipe-decision-cards` |
| `--api-key-file` | `CARDS_API_KEY_FILE` | 필수 (한 줄에 키 하나) |
| `--web-url` | `CARDS_WEB_URL` | 없음. 알림 링크와 허용 호스트에 사용 |
| `--public-mcp-url` | `CARDS_PUBLIC_MCP_URL` | 없음. 업로드 URL은 요청의 호스트로 만듭니다. MCP가 터널이나 프록시 뒤에 있으면 지정하세요 |
| `--ntfy-url` | `CARDS_NTFY_URL` | 없음(알림 안 함). ntfy, Slack, Discord([알림](#알림)). URL은 비밀이므로 환경 변수를 권장 |
| `--lang` | `CARDS_LANG` | `LANG`에서 판단, 없으면 `en`. `en`, `ja`, `zh-CN`, `ko` 중 하나 |
| `--auth` | `CARDS_AUTH` | `on`. `on`, `strict`, `off`, `slack`([패스키로 로그인](#패스키로-로그인)) |
| `--undo-seconds` | `CARDS_UNDO_SECONDS` | `5`(0~60). 답변 화면에서 되돌릴 수 있는 초입니다. 화면이나 MCP에서는 바꿀 수 없습니다. 짧게 하면 잘못 스와이프한 답변이 더 빨리 AI에게 전달됩니다. `0`이면 되돌릴 수 없습니다 |
| `--answer-image-edge` | `CARDS_ANSWER_IMAGE_EDGE` | `1024`(256~4096). 답에 붙이는 이미지를 줄이는 긴 변의 픽셀 수입니다. 크게 하면 세부가 더 남지만 AI가 쓰는 토큰이 늘어납니다. 2000px를 넘는 이미지를 받지 않는 AI도 있습니다 |
| `--wait-command-format` | `CARDS_WAIT_COMMAND_FORMAT` | `path`. `wait_command`의 형식입니다. 지정하면 `--wait-command`도 유효해집니다. `path`는 이 컴퓨터의 절대 경로, `npx`는 `npx -y swipe-decision-cards-mcp@<버전>`, `name`은 `swipe-decision-cards-mcp`입니다(실행하는 쪽에 서버와 같거나 더 새 버전이 필요합니다). `npx`와 `name`에는 데이터 위치가 들어가지 않으므로, 기본값이 아니라면 에이전트 쪽에 `CARDS_DATA_DIR`, 또는 `CARDS_URL`과 `CARDS_API_KEY_FILE`을 설정하세요 |
| `--answer-webhook-url` | `CARDS_ANSWER_WEBHOOK_URL` | 없음(보내지 않음). `CARDS_ANSWER_WEBHOOK_SECRET`(환경 변수로만)도 필요합니다([답변 시 Webhook](#답변-시-webhook)) |
| `--t3-cli` | `CARDS_T3_CLI` | 없음(꺼짐). T3 Code의 `t3` 명령([위험한 옵션](#위험한-옵션)) |
| `--slack-config` | `CARDS_SLACK_CONFIG` | 없음. `CARDS_SLACK_BOT_TOKEN`과 `CARDS_SLACK_APP_TOKEN`도 필요([Slack에서 답하기](#slack에서-답하기-팀)) |
| — | `CARDS_SLACK_CLIENT_ID`, `CARDS_SLACK_CLIENT_SECRET` | 없음. `--auth slack` 에 필요하며 환경 변수로만 지정합니다([docs/slack.md(영어)](docs/slack.md#6-logging-in-to-the-web-ui-with-slack---auth-slack)) |
| `--minatto-url` | `CARDS_MINATTO_URL` | 없음. `CARDS_MINATTO_TOKEN`과 `--minatto-config`도 필요([MiNATTO에서 답하기](#minatto에서-답하기)) |
| `--minatto-config` | `CARDS_MINATTO_CONFIG` | 없음. 프로젝트, 채널, 승인자([docs/minatto.md(영어)](docs/minatto.md#2-write-the-configuration-file)) |

## 위험한 옵션

| 옵션 | 환경 변수 | 포기하는 것 |
| --- | --- | --- |
| `--allow-high-risk-swipe` | `CARDS_ALLOW_HIGH_RISK_SWIPE=1` | 프로젝트 설정 `allow_swipe_high_risk`와 함께, 중요 카드를 한 번의 스와이프로 승인할 수 있게 됩니다(`command` 카드는 제외) |
| `--allow-high-risk-slack` | `CARDS_ALLOW_HIGH_RISK_SLACK=1` | Slack의 고위험 카드에 승인·거부 버튼을 표시합니다. 지정하지 않아도 관리자와 고위험 승인자는 Slack 입력 화면에서 패스키 확인 없이 승인할 수 있습니다(`diff` 카드와 고위험이거나 표시가 있는 `command` 카드는 제외, `--auth strict`에서는 불가) |
| `--allow-embeds` | `CARDS_ALLOW_EMBEDS=1` | 카드 안에서 Figma와 Canva 디자인을 표시합니다. 응답 화면이 figma.com과 canva.com의 페이지를 불러오며(“표시”를 누른 뒤에만), 열었다는 사실이 해당 서비스에 전달됩니다 |
| `--t3-cli <path>` | `CARDS_T3_CLI` | 응답 화면에서 읽지 않은 카드 ID를 T3 Code 스레드로 보낼 수 있게 됩니다. 카드를 볼 수 있는 사람이 버튼을 누르면 서버가 이 명령(`thread show` 와 `thread send`)을 실행합니다. 문구는 고정이며 카드 ID만 담고, 보낼 스레드는 AI가 카드에 지정한 것입니다. 카드를 저장할 때도 `thread show` 를 실행하며, T3 Code에 없는 스레드 ID는 거부합니다 |
| `--undo-seconds`(5보다 짧게) | `CARDS_UNDO_SECONDS` | 잘못 누른 답변을 되돌리는 시간이 짧아집니다. `0`이면 답변이 바로 AI에게 보입니다 |
| `--wait-command` | `CARDS_WAIT_COMMAND=1` | `create_card`와 `create_cards`가 `wait_command`도 반환합니다. 에이전트가 백그라운드에서 실행하면 카드에 답이 달릴 때 다시 시작됩니다(에이전트가 같은 컴퓨터에서 실행되어야 합니다. 기본 `path` 형식은 데이터 폴더를 읽기 전용으로 여는 것뿐이며 키는 필요 없습니다. 예외는 위의 `--idle`입니다) |
| `--auth off` | `CARDS_AUTH=off` | 이 컴퓨터의 AI 에이전트를 포함해 웹 포트에 접속할 수 있는 누구나 카드를 읽고 답하며 설정을 바꿀 수 있습니다 |

---

## 업데이트와 백업

다음 명령은 서버와 같은 컴퓨터에서, **데이터의 소유자 사용자**로 실행합니다(`sudo`는 쓰지 마세요). `--data-dir`을 지정해 시작했다면 같은 값을 붙이세요. 출력은 4개 언어로 표시됩니다(화면에서 고른 언어 또는 `--lang`).

### 백업을 만들고 복원하기

```bash
npx -y swipe-decision-cards-mcp backup                      # 서버는 실행한 채로 둬도 됨
npx -y swipe-decision-cards-mcp restore <백업 폴더>       # 내용만 확인(종료 코드 2)
npx -y swipe-decision-cards-mcp restore <백업 폴더> --yes # 복원(먼저 서버를 중지)
```

- 백업은 `<data-dir>-backups/cards-backup-YYYYMMDD-HHMMSS/`에 만듭니다(`--out`으로 백업 폴더를 지정할 수 있습니다). 카드, 첨부, 설정, 등록 기기를 포함합니다. 압축하지 않은 폴더이며, 오래된 백업은 자동으로 삭제하지 않습니다.
- 백업에는 **비밀 정보(푸시 키와 구독 등)가 들어 있으므로** 남에게 보여 주지 마세요. API 키 파일과 Slack・MiNATTO 설정은 포함되지 않으니 따로 보관하세요.
- `data-dir`과 `files/`・`projects/` 아래에 심볼릭 링크가 있으면 백업을 만들지 않습니다. 첨부 파일을 찾지 못한 경우에는 백업을 만든 뒤 목록을 표시합니다. 실패한 백업은 남기지 않습니다.
- `restore`는 백업을 검증하며(manifest와 sha256, 데이터베이스 손상과 trigger・view 유무, 버전이 너무 새롭지 않은지), 데이터가 사용 중이면 거부합니다. 상주 프로세스를 중지하고, 자동으로 다시 시작하는 설정을 해제한 뒤 실행하세요.
- 복원 대상(`--data-dir`)은 존재하지 않거나 빈 폴더, 또는 `system.sqlite`가 있는 폴더만 가능합니다. 백업 폴더나 백업과 겹치는 위치는 거부합니다. `--yes` 없이 실행하면 복원 대상을 확인만 합니다.
- 현재 데이터베이스가 손상되어 열 수 없는 경우에는 서버 중지를 확인할 수 없으므로, 직접 중지를 확인한 뒤 `--yes --force-damaged`를 붙이세요.
- 현재 데이터는 삭제하지 않고 `<data-dir>/.before-restore-<일시>/`로 옮겨 둡니다.
- 백업 이후의 답변은 사라지며, 백업 후에 삭제한 기기는 다시 살아납니다.
- 로그인은 모두 지워지므로 패스키 또는 Slack으로 다시 로그인해야 합니다(`--keep-sessions`로 유지할 수 있습니다). 보내지 않은 오래된 알림(Slack・MiNATTO 게시와 업데이트 포함)은 보내지 않습니다. 답변을 기다리는 카드는 서버가 시작될 때 MiNATTO에 다시 표시됩니다.

#### 수동으로 되돌리기

먼저 서버를 중지하세요. `<data-dir>`은 자신의 경로, `<일시>`는 대피 폴더 이름으로 바꿔 주세요.

**복원한 뒤 복원 전 상태로 되돌리기**(`<data-dir>/.restore-in-progress`가 없는 경우): 현재 데이터를 다른 곳으로 옮긴 다음 대피 폴더의 내용을 모두 되돌립니다. `system.sqlite-wal` 등의 보조 파일은 현재 것을 남겨 두면 손상되므로 반드시 함께 옮기세요.

```bash
cd <data-dir>
mkdir .undo-restore
for f in system.sqlite system.sqlite-wal system.sqlite-shm system.sqlite-journal projects files incoming; do
  [ -e "$f" ] && mv "$f" .undo-restore/
done
mv .before-restore-<일시>/* ./
```

**복원이 도중에 멈춘 경우**(`.restore-in-progress`가 남아 서버가 시작되지 않는 경우): **대피 폴더에 있는 이름만** 되돌립니다. 대피 폴더에 없는 것은 원래대로 `<data-dir>`에 남아 있으므로 건드리지 않습니다.

```bash
cd <data-dir>
cat .restore-in-progress          # 대피 폴더 확인
mkdir .undo-restore
for f in .before-restore-<일시>/*; do
  name=${f##*/}
  [ -e "$name" ] && mv "$name" .undo-restore/
  mv "$f" "$name"
done
rm -rf .restore-in-progress .restore-tmp
```

되돌린 뒤에는 `doctor`로 확인한 다음 서버를 시작하세요.

### 점검하기

```bash
npx -y swipe-decision-cards-mcp doctor --api-key-file api.key
```

실행 환경, 설정, API 키 파일, 데이터베이스, 대기 포트, 실행 중인 버전, 알림 대상, 등록 기기를 점검하고 `[OK|WARN|NG]`와 해결 방법을 표시합니다. 아무것도 바꾸지 않으며, 알림 URL이나 API 키는 표시하지 않습니다. 종료 코드는 문제가 없거나 경고만 있으면 0, `NG`가 있으면 2입니다.

설정 항목은 **이 명령을 실행한 환경**의 인수와 환경 변수를 점검합니다. 상주 설정 파일에 쓴 값은 읽을 수 없으니 같은 값을 지정하세요. `--send-test`는 알림 대상에 테스트 알림을 1건 보내고, `--check-latest`는 npm의 최신 버전도 확인합니다(지정했을 때만 외부에 문의합니다).

### 업데이트하기

```bash
npm install -g swipe-decision-cards-mcp@latest   # 0.x 버전은 npm update로는 올라가지 않는 경우가 있음
```

수동으로 업데이트하는 대신, 백업・업데이트・재시작・확인을 한 번에 실행할 수 있습니다. 재시작 방법은 환경마다 다르므로 명령을 지정합니다(`CARDS_UPDATE_CMD`, `CARDS_RESTART_CMD`로도 지정할 수 있습니다). `<라벨>`과 `<유닛>`은 자신의 이름으로 바꿔 주세요.

```bash
# 전역으로 설치한 경우(macOS의 launchd)
swipe-decision-cards-mcp upgrade --api-key-file api.key \
  --update-cmd 'npm install -g swipe-decision-cards-mcp@latest' \
  --restart-cmd 'launchctl kickstart -k gui/$(id -u)/<라벨>'

# 폴더에 설치한 경우(Linux의 systemd)
npx swipe-decision-cards-mcp upgrade --api-key-file api.key \
  --update-cmd 'npm install swipe-decision-cards-mcp@latest' \
  --restart-cmd 'systemctl --user restart <유닛>'

# 상주가 npx -y swipe-decision-cards-mcp@latest로 실행 중인 경우(재시작만으로 올라감. 올라갈 버전을 지정)
npx -y swipe-decision-cards-mcp@latest upgrade --api-key-file api.key --expect-version <버전> \
  --restart-cmd 'systemctl --user restart <유닛>'
```

- 지정한 `--data-dir`을 실행 중인 서버가 사용하고 있는지 확인하고, 위치를 표시합니다. 사용하고 있지 않으면 아무것도 하지 않고 종료 코드 1로 끝납니다.
- 백업(`backup`과 같음. 버전에는 실행 중인 버전을 기록합니다)을 만든 뒤 `--update-cmd`(생략 가능)와 `--restart-cmd`를 실행하고, 서버가 기대한 버전으로 응답할 때까지 기다립니다(`--health-timeout`, 기본 60초). 기대 버전은 `--expect-version`으로 지정하며, 생략하면 업데이트 후 이 명령의 버전입니다.
- 종료 코드: 0 성공, 1 사전 확인이나 백업 실패(아무것도 바꾸지 않음), 2 업데이트 명령 실패(재시작하지 않음), 3 재시작이나 확인 실패.
- **실패해도 자동으로 되돌리지 않습니다.** 종료 코드 2는 서버를 재시작하지 않았으므로 데이터는 바뀌지 않았고 복원도 필요 없습니다. 3은 데이터에 문제가 있을 때만, 표시된 백업을 `restore`하세요(백업 이후의 답변은 사라집니다). 버전을 되돌리는 작업은 설치 형태에 맞춰 직접 하세요.
- [보안 설치 가이드(영어)](docs/secure-install.md)의 구성(별도 OS 사용자)에서는 `upgrade`를 쓰지 말고, 가이드의 절차로 업데이트하세요.

---

## 지키는 것과 지키지 못하는 것

카드는 협조적인 AI와의 합의 수단이며 샌드박스가 아닙니다. 악의적인 AI는 카드를 만들지 않고 실행할 수 있습니다. 중요 카드의 의미는 [보안 정책(영어)](docs/security-policy.md)에 있습니다.

두 대기 포트 모두 이 컴퓨터(`127.0.0.1`)에서 오는 연결만 받습니다. 화면 포트는 `::1`에서도 대기하므로 다른 프로그램이 `localhost`를 가로챌 수 없습니다.

| 포트 | 제공하는 것 | 공개 범위 |
| --- | --- | --- |
| MCP (8792) | `/mcp`와 `/wait`(Bearer 토큰), `/uploads/<일회용 토큰>`, `/healthz` | 인터넷 공개 가능(예: Cloudflare Tunnel). 요청 수 제한은 없습니다 |
| 웹 (8793) | 웹 화면과 답변 API | **본인의 기기만** |

**웹 화면과 API는 패스키로 로그인해야 사용할 수 있습니다**(`--auth off` 제외). 이 컴퓨터의 AI 에이전트가 API를 직접 호출해도 카드에 답하거나 설정을 바꿀 수 없습니다. `--auth slack`인 경우를 제외하고 웹 포트를 인터넷에 공개하지 마세요. `--auth slack`에서는 로그인이 Slack 계정으로 바뀌며, 역할이 있는 사람도 사용합니다. 다른 방법으로 접속할 수 없으면 웹 포트만 공개할 수 있습니다([docs/slack.md(영어)](docs/slack.md#6-logging-in-to-the-web-ui-with-slack---auth-slack)).

그래도 막을 수 없는 것:

- **같은 OS 사용자**로 셸을 쓸 수 있는 AI 에이전트는 데이터베이스나 코드를 직접 고칠 수 있습니다. `auth reset`과 `auth code`를 실행해 자신의 기기를 등록할 수도 있습니다(로그아웃되고 알림이 표시됩니다). 막으려면 다른 컴퓨터에서 실행하거나, AI가 파일에 접근할 수 없는 다른 OS 사용자로 실행하세요. 절차는 [보안 설치 가이드(영어)](docs/secure-install.md)에 있습니다.
- 첫 기기를 등록하기 전에는 `auth code`를 실행할 수 있는 누구나 등록할 수 있습니다. 서버를 시작하면 바로 등록하세요.
- QR 코드에는 등록 코드가 들어 있습니다. 5분 안에 본 사람은 누구나 등록할 수 있으니 화면 공유나 녹화에 담기지 않게 하세요.
- 로그인된 브라우저를 조작할 수 있는 AI는 당신으로서 조작할 수 있습니다. 쓰지 않는 브라우저에서는 로그아웃하세요. `on`에서는 중요 카드 승인에 추가 확인이 없습니다.
- tailnet 안의 로그인하지 않은 기기는 등록 코드를 5번 틀려 쓸 수 없게 만들 수 있습니다(알림이 표시됩니다).
- Safari 탭은 7일 동안 열지 않으면 로그인이 사라질 수 있습니다.

지키는 것:

- 카드의 글과 첨부는 신뢰할 수 없는 입력으로 다룹니다. 화면에서 HTML로 해석하지 않으며, 화면 안에는 이미지, 동영상, 오디오만 표시·재생합니다. `--allow-embeds` 를 지정한 경우에만 figma.com과 canva.com의 페이지도 프레임 안에 표시합니다
- 다른 웹 페이지에서 온 요청(CSRF, DNS rebinding)은 거절합니다
- 업로드 URL은 한 번만 쓸 수 있습니다
- 로그인 없이 쓸 수 있는 웹 API는 알림 버튼이 쓰는 `/api/push/act` 하나뿐입니다. 카드 한 장과 버전에 묶인 서명 토큰(24시간)만 받으며, 일반 중요도의 yes/no 카드에만 쓸 수 있고 카드당 한 번만 답할 수 있습니다. 푸시 구독은 Apple, Google, Mozilla, Microsoft의 푸시 서비스만 받습니다. `--auth slack`에서는 이 API가 항상 거부되며, 로그인 전에 쓸 수 있는 것은 Slack 로그인 경로(`/auth/slack/start`, `/auth/slack/callback`, `/api/auth/slack/session`)입니다.

## 아직 없는 것

iPhone 알림 안의 답변 버튼(탭만 표시됨), Telegram.

## 개발

```bash
npm test
```

## 라이선스

[MIT](LICENSE)
