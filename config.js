/* ─────────────────────────────────────────────────────────────
   AI 비서실 대시보드 설정 (공개 저장소 · GitHub Pages 용)

   ⚠️ 여기에는 비밀값을 절대 넣지 마세요.
      RELAY_SHARED_KEY · SESSION_SECRET · GitHub 토큰은 서버(Render)에만 있습니다.
      이 파일에 들어가는 건 "공개되어도 되는" 두 가지뿐입니다.
   ───────────────────────────────────────────────────────────── */
window.AI_OFFICE_CONFIG = {
  // ① Google Cloud > OAuth 클라이언트 ID (웹 애플리케이션)
  //    승인된 JavaScript 원본에 https://<내 GitHub ID>.github.io 를 등록하세요.
  GOOGLE_CLIENT_ID: "696563943712-7jkkou9ane2tjc60mg0c646lnl66rrkm.apps.googleusercontent.com",

  // ② Render 에 배포한 릴레이 주소 (끝에 / 없이)
  RELAY_URL: "https://ai-office-relay-tbbh.onrender.com",
};
