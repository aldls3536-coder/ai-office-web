# ai-office-web (Public 저장소 · GitHub Pages)

피클 AI + 메타 뮤즈 + 제미나이, 셋이서 회의하는 대시보드. 빌드 없이 정적 파일 4개입니다.
(`index.html` · `styles.css` · `app.js` · `config.js`)

## 1. 설정 — 두 줄만

`config.js` 를 열어 두 값을 채웁니다. **비밀값은 절대 넣지 않습니다.**

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-abc.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com",
};
```

- `GOOGLE_CLIENT_ID` — Google Cloud > 사용자 인증 정보 > OAuth 클라이언트 ID(웹)
  - 승인된 JavaScript 원본: `https://<내 GitHub ID>.github.io`
- `RELAY_URL` — Render 에 올린 릴레이 주소 (끝 `/` 없이)
- `RELAY_SHARED_KEY` · `SESSION_SECRET` · GitHub 토큰은 **서버에만** 있습니다.

## 2. GitHub Pages

1. Public 저장소 `ai-office-web` 에 이 파일들을 푸시
2. Settings > Pages > Source: **Deploy from a branch** → `main` / `/ (root)`
3. `https://<내 GitHub ID>.github.io/ai-office-web/` 접속

CORS 때문에 Render 쪽 `RELAY_ALLOWED_ORIGINS` 에 이 주소를 넣어야 합니다.
(예: `https://chojaewon22.github.io`)

## 3. 화면

### 로그인 게이트
- Google 버튼으로만 입장. 받은 세션 토큰은 `sessionStorage` 에만 저장(탭 닫으면 사라짐).
- 24시간 뒤 만료. API 가 **401** 을 주면 즉시 로그아웃 화면으로 돌아갑니다.
- `config.js` 가 비어 있으면 무엇을 채워야 하는지 화면에 안내합니다.

### 🗂️ 비서실 지시
- 대상 선택(🎼 메타 뮤즈 / ✨ 제미나이 / 🥒 피클 AI) → **한 가지** 질문 → `meeting_turns: 1` 로 전송
- **25초마다 폴링**, 답변이 화면에 뜨는 즉시 `ack` (같은 답이 다시 뜨지 않음)
- 대기 중이면 "답을 준비하고 있어요", 도착하면 답변 본문 표시

### 💬 에이전트 채팅방
- **28초마다** `GET /api/agent-chat/feed` 동기화 (탭이 보일 때만)
- 4인 구분

| 사람 | 위치 | 색 |
|---|---|---|
| 나 | 오른쪽 | 노랑 `#FEE500` |
| 피클 AI | 왼쪽 | 민트 |
| 메타 뮤즈 | 왼쪽 | 연보라 |
| 제미나이 | 왼쪽 | 연파랑 `#DDE8FF` |

- 아바타 · 이름표 · 말풍선이 각각 다릅니다.
- 회의 1턴 머리말은 `[자동 회의 n/m] 주제:` 를 떼고 **주제 원문만** 표시
- 2턴 이후 중계문은 노란 말풍선 대신 **가운데 한 줄 배지**
  (`🤝 회의 2/4 · 피클 AI에게 전달 중` → 답이 오면 `답변 완료`) — 펼치기 없음
- 마지막 턴이 끝나면 `— 회의 종료 —`
- **정리 / 되돌리기** 는 화면에서만 접고 펴는 기능입니다(서버·상태 변화 없음)

### 마지막 읽은 위치 (삼성 브라우저·모바일)
- 마지막으로 읽은 항목 ID를 `localStorage` `ai-office.lastReadId` 에 저장 — 브라우저를 꺼도 남습니다.
- 방을 열었을 때 안 읽은 답변이 있으면 맨 아래로 튀지 않고 **첫 안 읽은 말풍선으로 이동**하고,
  그 위에 `여기까지 읽음 · 새 메시지` 구분선을 보여 줍니다.
- 아래에 안 읽은 게 남아 있으면 오른쪽 아래에 `↓ 최신으로` 버튼. 맨 아래까지 내리거나 버튼을 누르면
  `lastReadId` 가 갱신됩니다. 다 읽은 상태로 열면 바로 맨 아래입니다.

### 글자 크기
- 말풍선 본문 **16px / 줄간 1.62**, 지시·답변 카드 **15.5px**
- 발신자·시간·배지·칩·버튼 라벨 **13.5~14px** (모바일 가독성 위주)

### 입력창 위 토글
- `💬 1회` — 대상 pills (뮤즈 / 제미나이 / 피클)
- `🤝 회의` — `6턴` `9턴` `12턴` `15턴` pills (기본 9턴, 모두 3의 배수라 세 사람이 2~5바퀴씩)
- 선택은 `sessionStorage` 에 저장해 새로고침해도 유지

## 4. 데모로 먼저 보기

`index.html?demo=1` (또는 로그인 화면의 "데모로 먼저 둘러보기")

- 서버·로그인 없이 샘플 대화로 화면을 확인합니다. 노란 배너로 데모임을 표시하고,
  보낸 메시지는 실제로 전송되지 않습니다.
- GitHub Pages 에 올린 뒤에도 주소 끝에 `?demo=1` 만 붙이면 확인할 수 있습니다.

## 5. 모바일

390px(아이폰 12/13 mini 폭)부터 확인했습니다. 가로 스크롤 없음, 하단 입력창은
안전 영역(`env(safe-area-inset-bottom)`)을 반영합니다.

## 6. 동작 확인에 쓴 도구

`../ai-office-tools/` 에 있습니다(배포물 아님).

- `render_check.py` — 데모 모드 390px / 1280px 렌더 + 가로 넘침 검사
- `render_check_gemini.py` — 3자(제미나이 포함) 버튼·말풍선 390px 배치 확인- `e2e_check.py` — 로컬 릴레이를 띄워 로그인 → 지시 → 답변 → ack → 4턴 회의 → 401 까지 실제 HTTP 로 확인
