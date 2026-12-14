/* AI 비서실 대시보드 — 로그인 게이트 · 비서실 지시 · 에이전트 채팅방 */
(function () {
  "use strict";

  /* ── 설정 ────────────────────────────────────────────── */
  const CONFIG = window.AI_OFFICE_CONFIG || {};
  const RELAY = String(CONFIG.RELAY_URL || "").replace(/\/+$/, "");
  const CLIENT_ID = String(CONFIG.GOOGLE_CLIENT_ID || "");

  const KEYS = {
    session: "ai-office.session",
    tab: "ai-office.tab",
    mode: "ai-office.mode",
    turns: "ai-office.turns",
    target: "ai-office.target",
    roomTarget: "ai-office.roomTarget",
    lastRead: "ai-office.lastReadId"
  };

  const DESK_POLL_MS = 25000; // 비서실 지시: 25초
  const ROOM_POLL_MS = 28000; // 에이전트 채팅방: 28초
  const TURN_OPTIONS = [6, 9, 12, 15]; // 3의 배수 — 세 사람이 꼭 2~5바퀴씩
  const TIDY_KEEP = 8; // 정리했을 때 남기는 최근 항목 수

  const SPEAKERS = {
    muse: { name: "메타 뮤즈", emoji: "🎼", cls: "muse" },
    gemini: { name: "제미나이", emoji: "✨", cls: "gemini" },
    pickle: { name: "피클 AI", emoji: "🥒", cls: "pickle" }
  };

  const SOURCE_SPEAKER = { "agent-room": "muse", web: "muse", gemini: "gemini", pickle: "pickle" };
  const TARGETS = ["muse", "gemini", "pickle"];

  const state = {
    demo: false,
    token: null,
    email: "",
    tab: "desk",
    target: "muse",
    mode: "single",
    turns: 9,
    roomTarget: "muse",
    items: [],
    tidyBefore: null,
    lastReadId: "",
    roomOpenFresh: false,
    atBottom: true,
    timers: { poll: null },
    gsiReady: false,
    sending: false
  };

  const $ = (id) => document.getElementById(id);

  /* ── 작은 도구들 ─────────────────────────────────────── */
  const escapeHtml = (value) =>
    String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  function timeLabel(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
  }

  function stripHeader(text) {
    return String(text || "")
      .replace(/^\[자동 회의 \d+\/\d+\][^\n]*\n+/, "")
      .trim();
  }

  function store(key, value) {
    try { sessionStorage.setItem(key, String(value)); } catch (e) { /* 사생활 보호 모드 */ }
  }
  function read(key, fallback) {
    try { return sessionStorage.getItem(key) || fallback; } catch (e) { return fallback; }
  }
  function drop(key) {
    try { sessionStorage.removeItem(key); } catch (e) { /* noop */ }
  }
  /* 마지막 읽은 위치는 브라우저를 꺼도 남도록 localStorage 에 둔다 */
  function storeLocal(key, value) {
    try { localStorage.setItem(key, String(value)); } catch (e) { /* 사생활 보호 모드 */ }
  }
  function readLocal(key, fallback) {
    try { return localStorage.getItem(key) || fallback; } catch (e) { return fallback; }
  }

  let toastTimer = null;
  function toast(message) {
    const node = $("toast");
    node.textContent = message;
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.hidden = true; }, 2800);
  }

  function setBusy(node, busy) {
    if (!node) return;
    node.disabled = busy;
  }

  function autoGrow(textarea) {
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight, 120) + "px";
  }

  const isConfigured = () =>
    Boolean(RELAY) && !RELAY.includes("YOUR-RELAY") &&
    Boolean(CLIENT_ID) && !CLIENT_ID.startsWith("YOUR_GOOGLE_CLIENT_ID");

  /* ── 세션 ───────────────────────────────────────────── */
  function saveSession(session) {
    store(KEYS.session, JSON.stringify(session));
  }
  function loadSession() {
    try { return JSON.parse(read(KEYS.session, "null")); } catch (e) { return null; }
  }
  function clearSession() {
    drop(KEYS.session);
    state.token = null;
    state.email = "";
  }

  /* ── API ────────────────────────────────────────────── */
  function errorMessage(data, status) {
    const detail = (data && data.detail) || "";
    if (typeof detail === "string") {
      if (detail === "invalid_api_key" || detail === "auth_required") return "인증이 필요해요. 다시 로그인해 주세요.";
      if (detail === "rate_limited") return "요청이 너무 많아요. 잠시 뒤에 다시 시도해 주세요.";
      if (detail === "item_not_found") return "이미 사라진 항목이에요.";
      if (detail === "reply_required") return "답변이 비어 있어요.";
      if (detail === "email_not_allowed") return "이 계정은 허용 목록에 없어요.";
    }
    if (status === 429) return "요청이 너무 많아요. 잠시 뒤에 다시 시도해 주세요.";
    if (status >= 500) return "서버가 잠깐 쉬고 있어요. 30초 뒤 다시 시도해 주세요.";
    return "요청을 처리하지 못했어요. (" + status + ")";
  }

  async function api(path, options) {
    const opts = options || {};
    if (state.demo) return demoApi(path, opts);

    const headers = {};
    if (opts.body) headers["Content-Type"] = "application/json";
    if (state.token) headers["Authorization"] = "Bearer " + state.token;

    let response;
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 45000) : null;
    try {
      response = await fetch(RELAY + path, {
        method: opts.method || "GET",
        headers: headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        cache: "no-store",
        signal: controller ? controller.signal : undefined
      });
    } catch (e) {
      if (e && e.name === "AbortError") {
        throw new Error("서버가 자고 있었어요. 10초 뒤 다시 시도해 주세요.");
      }
      throw new Error("서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.");
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (response.status === 401) {
      clearSession();
      showLogin("세션이 만료됐어요. 다시 로그인해 주세요.");
      throw new Error("unauthorized");
    }

    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(errorMessage(data, response.status));
    return data;
  }

  /* ── 로그인 화면 ─────────────────────────────────────── */
  function showLogin(message) {
    if (TTS_SUPPORTED) ttsHalt(true);
    stopPolling();
    $("main-view").hidden = true;
    $("login-view").hidden = false;
    $("login-error").hidden = !message;
    $("login-error").textContent = message || "";

    const missing = !isConfigured();
    $("config-warning").hidden = !missing;
    $("gsi-button").hidden = missing;
    if (!missing) initGoogle();
  }

  function initGoogle(attempt) {
    const tries = attempt || 0;
    if (state.gsiReady) return;
    if (!window.google || !window.google.accounts || !window.google.accounts.id) {
      if (tries < 40) setTimeout(() => initGoogle(tries + 1), 250);
      return;
    }
    window.google.accounts.id.initialize({
      client_id: CLIENT_ID,
      callback: onGoogleCredential,
      auto_select: false,
      cancel_on_tap_outside: true
    });
    window.google.accounts.id.renderButton($("gsi-button"), {
      type: "standard",
      theme: "filled_black",
      size: "large",
      shape: "pill",
      text: "signin_with",
      locale: "ko"
    });
    state.gsiReady = true;
  }

  async function onGoogleCredential(response) {
    if (!response || !response.credential) return;
    $("login-error").hidden = true;
    try {
      const res = await fetch(RELAY + "/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential: response.credential })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(errorMessage(data, res.status));
      const session = { token: data.token, email: data.email, expires_at: data.expires_at };
      saveSession(session);
      startApp(session);
    } catch (err) {
      $("login-error").hidden = false;
      $("login-error").textContent = err.message;
    }
  }

  function logout(message) {
    clearSession();
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try { window.google.accounts.id.disableAutoSelect(); } catch (e) { /* noop */ }
    }
    if (state.demo) {
      location.href = location.pathname;
      return;
    }
    showLogin(message || "");
  }

  /* ── 앱 시작 ─────────────────────────────────────────── */
  function startApp(session) {
    state.token = session.token;
    state.email = session.email || "";
    state.demo = false;
    $("login-view").hidden = true;
    $("main-view").hidden = false;
    $("demo-banner").hidden = true;
    $("me-email").textContent = state.email;
    $("me-email").title = state.email;
    setTab(state.tab);
    startPolling();
  }

  function startDemo() {
    state.demo = true;
    state.token = null;
    state.email = "데모 화면";
    state.items = sampleItems();
    $("login-view").hidden = true;
    $("main-view").hidden = false;
    $("demo-banner").hidden = false;
    $("me-email").textContent = "로그인 없이 둘러보는 중";
    setTab(state.tab);
    startPolling();
    if (location.search) {
      try { history.replaceState(null, "", location.pathname); } catch (e) { /* file:// */ }
    }
  }

  /* ── 탭 ─────────────────────────────────────────────── */
  function setTab(name) {
    state.tab = name === "room" ? "room" : "desk";
    store(KEYS.tab, state.tab);
    document.querySelectorAll(".tab").forEach((button) => {
      const active = button.dataset.tab === state.tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    $("tab-desk").hidden = state.tab !== "desk";
    $("tab-room").hidden = state.tab !== "room";
    if (state.tab === "room") state.roomOpenFresh = true;
    refreshActive();
    if (!$("main-view").hidden) startPolling();
  }

  function refreshActive() {
    if ($("main-view").hidden) return;
    if (state.tab === "desk") refreshDesk().catch(handleSoftError);
    else refreshRoom().catch(handleSoftError);
  }

  function handleSoftError(err) {
    if (err && err.message === "unauthorized") return;
    toast(err && err.message ? err.message : "동기화에 실패했어요.");
  }

  function startPolling() {
    stopPolling();
    state.timers.poll = setInterval(refreshActive, state.tab === "desk" ? DESK_POLL_MS : ROOM_POLL_MS);
  }

  function stopPolling() {
    if (state.timers.poll) clearInterval(state.timers.poll);
    state.timers.poll = null;
  }

  /* ── 비서실 지시 ─────────────────────────────────────── */
  async function refreshDesk() {
    const data = await api("/api/agent-chat/feed?limit=200");
    state.items = data.items || [];
    renderDesk();
  }

  function deskItems() {
    return state.items
      .filter((item) => !item.meeting_id)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, 30);
  }

  function renderDesk() {
    const list = deskItems();
    const wrap = $("desk-list");
    $("desk-empty").hidden = list.length > 0;
    $("desk-status").textContent = list.length ? list.length + "건" : "";

    wrap.innerHTML = list.map((item) => {
      const speaker = speakerOf(item);
      const done = item.status === "done" && item.reply;
      const question = item.user_text || stripHeader(item.message);
      const when = timeLabel(item.replied_at || item.created_at);
      return [
        '<li class="desk-item" data-tts-item="' + escapeHtml(item.id) + '">',
        '<div class="desk-top">',
        '<span class="who who--' + speaker.cls + '">' + speaker.emoji + " " + speaker.name + "</span>",
        '<span class="status ' + (done ? "status--done" : "status--pending") + '">' + (done ? "답변 완료" : "답변 대기") + "</span>",
        done ? ttsTools(item, true) : "",
        '<span class="desk-time">' + escapeHtml(when) + "</span>",
        "</div>",
        '<p class="desk-q">' + escapeHtml(question) + "</p>",
        done
          ? '<div class="desk-a">' + escapeHtml(item.reply) + "</div>"
          : '<div class="desk-a desk-a--waiting">' + speaker.name + " 답변을 준비하고 있어요. 25초마다 확인합니다.</div>",
        "</li>"
      ].join("");
    }).join("");

    ttsAfterRender();

    // 화면에 띄운 답변은 즉시 ack (다음에 또 뜨지 않게)
    const unacked = list.filter((item) => item.status === "done" && item.reply && !item.acked).map((item) => item.id);
    if (unacked.length) {
      api("/api/muse-chat/ack", { method: "POST", body: { ids: unacked } })
        .then(() => { state.items.forEach((item) => { if (unacked.includes(item.id)) item.acked = true; }); })
        .catch(() => { /* 실패해도 화면은 유지 */ });
    }
  }

  async function sendDesk(event) {
    event.preventDefault();
    const input = $("desk-input");
    const text = input.value.trim();
    if (!text || state.sending) return;

    state.sending = true;
    setBusy($("desk-send"), true);
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: { message: text, target: state.target, meeting_turns: 1 }
      });
      input.value = "";
      autoGrow(input);
      toast("보냈어요. 답이 오면 이 화면에 떠요.");
      await refreshDesk();
    } catch (err) {
      if (err.message !== "unauthorized") toast(err.message);
    } finally {
      state.sending = false;
      setBusy($("desk-send"), false);
    }
  }

  /* ── 에이전트 채팅방 ─────────────────────────────────── */
  async function refreshRoom() {
    const data = await api("/api/agent-chat/feed?limit=200");
    state.items = data.items || [];
    renderRoom();
    $("room-sync").textContent = "28초마다 동기화 · " + timeLabel(new Date().toISOString()) + " 기준";
  }

  function speakerOf(item) {
    if (item.speaker && SPEAKERS[item.speaker]) return SPEAKERS[item.speaker];
    return SPEAKERS[SOURCE_SPEAKER[item.source]] || SPEAKERS.muse;
  }

  function userBubble(item) {
    const text = item.user_text || stripHeader(item.message);
    return [
      '<div class="msg msg--me">',
      '<div class="msg-col">',
      '<div class="bubble bubble--me">' + escapeHtml(text) + "</div>",
      '<div class="msg-time">' + escapeHtml(timeLabel(item.created_at)) + "</div>",
      "</div>",
      "</div>"
    ].join("");
  }

  function aiBubble(item, text) {
    const speaker = speakerOf(item);
    return [
      '<div class="msg msg--ai" data-tts-item="' + escapeHtml(item.id) + '">',
      '<div class="avatar avatar--' + speaker.cls + '">' + speaker.emoji + "</div>",
      '<div class="msg-col">',
      '<div class="msg-name"><span>' + speaker.name + "</span>" + ttsTools(item) + "</div>",
      '<div class="bubble bubble--' + speaker.cls + '">' + escapeHtml(text) + "</div>",
      '<div class="msg-time">' + escapeHtml(timeLabel(item.replied_at || item.created_at)) + "</div>",
      "</div>",
      "</div>"
    ].join("");
  }

  function pendingBubble(item) {
    const speaker = speakerOf(item);
    return [
      '<div class="msg msg--ai">',
      '<div class="avatar avatar--' + speaker.cls + '">' + speaker.emoji + "</div>",
      '<div class="msg-col">',
      '<div class="msg-name">' + speaker.name + "</div>",
      '<div class="bubble bubble--' + speaker.cls + ' bubble--pending">답변을 준비하고 있어요…</div>',
      "</div>",
      "</div>"
    ].join("");
  }

  function relayBadge(item) {
    const speaker = speakerOf(item);
    const done = item.status === "done";
    const label = done
      ? "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + speaker.name + " 답변 완료"
      : "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + speaker.name + "에게 전달 중";
    return '<div class="relay-badge relay-badge--' + speaker.cls + (done ? " relay-badge--done" : "") + '">' + label + "</div>";
  }

  function meetingHead(item, continued) {
    const topic = item.topic || "주제 없음";
    return (
      '<div class="meeting-head" title="' + escapeHtml(topic) + '">🤝 자동 회의 · ' +
      escapeHtml(topic) + " · " + item.max_turns + "턴" + (continued ? " (이어서)" : "") + "</div>"
    );
  }

  function visibleItems() {
    if (!state.tidyBefore) return state.items;
    return state.items.filter(
      (item) => String(item.created_at) >= state.tidyBefore || item.status !== "done"
    );
  }

  /* ── 마지막 읽은 위치 ────────────────────────────────── */
  function newestItemId() {
    const items = visibleItems();
    return items.length ? items[items.length - 1].id : "";
  }

  function markRead(id) {
    if (!id || state.lastReadId === id) return;
    state.lastReadId = id;
    storeLocal(KEYS.lastRead, id);
  }

  function firstUnreadId(items) {
    if (!state.lastReadId) return null;
    const index = items.findIndex((item) => item.id === state.lastReadId);
    if (index < 0) return null; // 지워졌거나 목록 밖이면 다 읽은 것으로 본다
    return index + 1 < items.length ? items[index + 1].id : null;
  }

  function jumpLog(top) {
    const log = $("chat-log");
    const previous = log.style.scrollBehavior;
    log.style.scrollBehavior = "auto";
    log.scrollTop = top;
    log.style.scrollBehavior = previous;
  }

  function scrollLogToBottom() {
    const log = $("chat-log");
    jumpLog(log.scrollHeight);
    updateScrollState();
  }

  function updateScrollState() {
    const log = $("chat-log");
    if (!log) return;
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    state.atBottom = atBottom;
    const button = $("btn-latest");
    if (button) button.hidden = atBottom;
    if (atBottom) markRead(newestItemId());
  }

  function renderRoom() {
    const log = $("chat-log");
    const items = visibleItems();
    if (!items.length) {
      log.innerHTML = '<p class="empty">아직 대화가 없어요. 아래에서 첫 메시지를 보내 보세요.</p>';
      if ($("btn-latest")) $("btn-latest").hidden = true;
      return;
    }

    const firstRender = log.dataset.rendered !== "1";
    const freshOpen = state.roomOpenFresh;
    const unreadId = freshOpen ? firstUnreadId(items) : null;
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
    const parts = [];
    let currentMeeting = null;

    if (state.tidyBefore) {
      parts.push('<div class="tidy-note">정리됨 · 이전 대화는 접혀 있어요</div>');
    }

    items.forEach((item) => {
      const meetingId = item.meeting_id || null;

      if (unreadId && item.id === unreadId) {
        parts.push('<div class="unread-divider"><span>여기까지 읽음 · 새 메시지</span></div>');
      }

      if (!meetingId) {
        currentMeeting = null;
        parts.push(userBubble(item));
        if (item.reply) parts.push(aiBubble(item, item.reply));
        else parts.push(pendingBubble(item));
        return;
      }

      if (meetingId !== currentMeeting) {
        currentMeeting = meetingId;
        parts.push(meetingHead(item, item.turn_index > 1));
      }

      if (item.turn_index === 1) {
        parts.push(userBubble(item));
      } else {
        parts.push(relayBadge(item));
      }

      if (item.reply) {
        parts.push(aiBubble(item, item.reply));
        if (item.turns_left === 0) {
          parts.push('<div class="meeting-end">— 회의 종료 —</div>');
          currentMeeting = null;
        }
      } else if (item.turn_index === 1) {
        parts.push(pendingBubble(item));
      }
    });

    log.innerHTML = parts.join("");
    log.dataset.rendered = "1";
    state.roomOpenFresh = false;

    if (unreadId) {
      const divider = log.querySelector(".unread-divider");
      if (divider) {
        const offset = divider.getBoundingClientRect().top - log.getBoundingClientRect().top + log.scrollTop;
        jumpLog(Math.max(0, offset - 10));
      } else {
        jumpLog(log.scrollHeight);
      }
    } else if (firstRender || freshOpen || nearBottom) {
      jumpLog(log.scrollHeight);
    }
    updateScrollState();
    ttsAfterRender();
  }

  async function sendRoom(event) {
    event.preventDefault();
    const input = $("chat-input");
    const text = input.value.trim();
    if (!text || state.sending) return;

    const meeting = state.mode === "meeting";
    const body = meeting
      ? { message: text, meeting_turns: state.turns }
      : { message: text, target: state.roomTarget, meeting_turns: 1 };

    state.sending = true;
    setBusy($("chat-send"), true);
    try {
      await api("/api/muse-chat/send", { method: "POST", body: body });
      input.value = "";
      autoGrow(input);
      await refreshRoom();
      scrollLogToBottom();
      if (meeting) toast(state.turns + "턴 자동 회의를 시작했어요.");
    } catch (err) {
      if (err.message !== "unauthorized") toast(err.message);
    } finally {
      state.sending = false;
      setBusy($("chat-send"), false);
    }
  }

  function tidy() {
    const done = state.items.filter((item) => item.status === "done");
    if (done.length <= TIDY_KEEP) {
      toast("접을 대화가 아직 없어요.");
      return;
    }
    state.tidyBefore = String(done[done.length - TIDY_KEEP].created_at);
    $("btn-undo").disabled = false;
    renderRoom();
    scrollLogToBottom();
  }

  function undo() {
    state.tidyBefore = null;
    $("btn-undo").disabled = true;
    renderRoom();
  }

  /* ── 데모 데이터 ─────────────────────────────────────── */
  function sampleItems() {
    const now = Date.now();
    const at = (minutesAgo) => new Date(now - minutesAgo * 60000).toISOString();
    const finished = "demo-meeting-done";
    const running = "demo-meeting-live";

    return [
      /* 끝난 회의 (4턴) */
      {
        id: "dm1", message: "[자동 회의 1/4] 주제: 12월 3주 쇼츠 기획\n\n12월 3주 쇼츠 3편 기획 회의하자",
        user_text: "12월 3주 쇼츠 3편 기획 회의하자", source: "agent-room", speaker: "muse", status: "done",
        reply: "주제는 '연말 카드값'으로 가자. 1편 카드값, 2편 구독료, 3편 배달비. 각 45초면 충분해.",
        created_at: at(240), replied_at: at(239), acked: true, meeting_id: finished, topic: "12월 3주 쇼츠 기획",
        turn_index: 1, max_turns: 4, turns_left: 3
      },
      {
        id: "dm2", message: "[자동 회의 2/4] 주제: 12월 3주 쇼츠 기획\n\n직전 답변 …",
        source: "gemini", speaker: "gemini", status: "done",
        reply: "숫자 검증: '월 30만 원'은 근거가 약해. 미국 평균 배달·외식비로 바꾸거나, 숫자를 빼고 '카드값의 몇 %'처럼 비율로 말하는 게 안전해.",
        created_at: at(238), replied_at: at(237), acked: true, meeting_id: finished, topic: "12월 3주 쇼츠 기획",
        turn_index: 2, max_turns: 4, turns_left: 2
      },
      {
        id: "dm3", message: "[자동 회의 3/4] 주제: 12월 3주 쇼츠 기획\n\n직전 답변 …",
        source: "pickle", speaker: "pickle", status: "done",
        reply: "촬영은 1인칭 + 손 클로즈업 위주로. 화요일 밤 촬영, 수요일 편집이면 금요일 업로드 가능해.",
        created_at: at(236), replied_at: at(235), acked: true, meeting_id: finished, topic: "12월 3주 쇼츠 기획",
        turn_index: 3, max_turns: 4, turns_left: 1
      },
      {
        id: "dm4", message: "[자동 회의 4/4] 주제: 12월 3주 쇼츠 기획\n\n직전 답변 …",
        source: "agent-room", speaker: "muse", status: "done",
        reply: "자막은 4줄 이내, 마지막 줄은 '이번 주는 배달 끊는다'로 고정. 3편 모두 같은 템플릿으로 금·토·일 저녁 7시 예약.",
        created_at: at(234), replied_at: at(233), acked: true, meeting_id: finished, topic: "12월 3주 쇼츠 기획",
        turn_index: 4, max_turns: 4, turns_left: 0
      },
      /* 1회 질문 (답변 완료, 확인됨) */
      {
        id: "dd1", message: "이번 주 쇼츠 3편 중 뭘 먼저 올릴까?", user_text: "이번 주 쇼츠 3편 중 뭘 먼저 올릴까?",
        source: "agent-room", speaker: "muse", status: "done",
        reply: "'월급 전날 냉장고' 편을 먼저. 제목에 숫자(3끼)를 넣고, 첫 3초에 냉장고 문 여는 컷을 박아 둬.",
        created_at: at(96), replied_at: at(95), acked: true, meeting_id: null, topic: null,
        turn_index: 1, max_turns: 1, turns_left: 0
      },
      /* 진행 중인 회의 (2턴 대기) */
      {
        id: "dr1", message: "[자동 회의 1/4] 주제: 크몽 상세페이지 다듬기\n\n크몽 상세페이지 문구 좀 더 세게 바꿔 줄래?",
        user_text: "크몽 상세페이지 문구 좀 더 세게 바꿔 줄래?", source: "agent-room", speaker: "muse", status: "done",
        reply: "첫 문장을 결과 중심으로. '3일 만에 가계부 템플릿 완성'처럼 숫자를 넣으면 클릭이 붙어.",
        created_at: at(20), replied_at: at(19), acked: true, meeting_id: running, topic: "크몽 상세페이지 다듬기",
        turn_index: 1, max_turns: 4, turns_left: 3
      },
      {
        id: "dr2", message: "[자동 회의 2/4] 주제: 크몽 상세페이지 다듬기\n\n직전 답변 …",
        source: "gemini", speaker: "gemini", status: "pending",
        reply: null, created_at: at(18), replied_at: null, acked: false, meeting_id: running,
        topic: "크몽 상세페이지 다듬기", turn_index: 2, max_turns: 4, turns_left: 2
      },
      /* 1회 질문 (대기) */
      {
        id: "dd2", message: "크몽 서비스 소개 문구 3줄로 다듬어 줘", user_text: "크몽 서비스 소개 문구 3줄로 다듬어 줘",
        source: "pickle", speaker: "pickle", status: "pending", reply: null,
        created_at: at(6), replied_at: null, acked: false, meeting_id: null, topic: null,
        turn_index: 1, max_turns: 1, turns_left: 0
      }
    ];
  }

  const DEMO_REPLIES = [
    "확인했어. 우선순위대로 정리하면 ① 대본 마무리 ② 촬영 ③ 업로드야. 오늘은 ①까지만 해도 충분해.",
    "좋아. 세 줄로 줄이면 이렇게 돼. 1) 3일 만에 완성 2) 엑셀 그대로 사용 3) 수정 무료. 이 중 첫 줄에 숫자를 넣어.",
    "실행 순서로 바꿔 볼게. 오늘 밤 대본 → 내일 촬영 → 모레 편집·업로드. 각 단계 40분이면 끝나."
  ];

  function demoApi(path, opts) {
    if (path.indexOf("/api/agent-chat/feed") === 0) {
      return Promise.resolve({ ok: true, items: state.items.slice() });
    }
    if (path === "/api/muse-chat/ack") {
      const ids = (opts.body && opts.body.ids) || [];
      state.items.forEach((item) => { if (ids.indexOf(item.id) >= 0) item.acked = true; });
      return Promise.resolve({ ok: true, acked: ids, missing: [] });
    }
    if (path === "/api/muse-chat/send") {
      const body = opts.body || {};
      const total = body.meeting_turns || 1;
      const source = total >= 2 ? "agent-room" : (TARGETS.indexOf(body.target) >= 0 ? body.target : "muse");
      const speaker = SOURCE_SPEAKER[source] || "muse";
      const item = {
        id: "demo-" + Math.random().toString(36).slice(2, 9),
        message: body.message,
        user_text: body.message,
        source: source,
        speaker: speaker,
        status: "pending",
        reply: null,
        created_at: new Date().toISOString(),
        replied_at: null,
        acked: false,
        meeting_id: total >= 2 ? "demo-" + Date.now() : null,
        topic: total >= 2 ? body.message.slice(0, 24) : null,
        turn_index: 1,
        max_turns: total,
        turns_left: total - 1
      };
      state.items.push(item);
      setTimeout(() => {
        item.status = "done";
        item.replied_at = new Date().toISOString();
        item.reply = DEMO_REPLIES[Math.floor(Math.random() * DEMO_REPLIES.length)];
        if (state.tab === "room") renderRoom();
      }, 2600);
      return Promise.resolve({ ok: true, item: item, meeting: null });
    }
    return Promise.resolve({ ok: true, items: state.items.slice() });
  }

  /* ── 음성 이어듣기 (Web Speech API · TTS) ─────────────── */
  const TTS_SYNTH = typeof window !== "undefined" ? window.speechSynthesis : null;
  const TTS_SUPPORTED =
    Boolean(TTS_SYNTH) && typeof window.SpeechSynthesisUtterance === "function";
  const TTS_KEYS = { rate: "ai-office.ttsRate", auto: "ai-office.ttsAuto" };
  const TTS_RATES = [1, 1.2, 1.5];

  /* 화자마다 목소리·높낮이·속도를 조금씩 달리해 구분감을 준다.
     브라우저에 한국어 음성이 하나뿐이어도 pitch/rate 차이로 구분된다. */
  const TTS_SPEAKERS = {
    muse: { label: "메타 뮤즈", slot: 0, pitch: 1.12, rate: 1.0 },
    gemini: { label: "제미나이", slot: 1, pitch: 0.9, rate: 1.05 },
    pickle: { label: "피클", slot: 2, pitch: 0.97, rate: 0.95 },
    me: { label: "질문", slot: 3, pitch: 0.82, rate: 1.0 }
  };

  const tts = {
    rate: 1,
    auto: false,
    voices: [],
    queue: [],
    pos: 0,
    session: 0,
    speaking: false,
    activeItemId: "",
    seen: null
  };

  function ttsTools(item, compact) {
    if (!TTS_SUPPORTED || !item.reply) return "";
    const id = escapeHtml(item.id);
    const button = (mode, label, title) =>
      '<button type="button" class="tts-mini" data-tts="' + mode + '" data-tts-item="' + id +
      '" title="' + title + '" aria-label="' + title + '">' + label + "</button>";
    return [
      '<div class="msg-tools' + (compact ? " msg-tools--desk" : "") + '">',
      button("only", "🔊", "이 답변만 듣기"),
      compact ? "" : button("from", "▶ 여기부터", "여기부터 끝까지 이어 듣기"),
      "</div>"
    ].join("");
  }

  function ttsSpeakerKey(item) {
    if (item.speaker && SPEAKERS[item.speaker]) return item.speaker;
    return SOURCE_SPEAKER[item.source] || "muse";
  }

  /* 마크다운·URL·이모지를 걷어내 읽기 좋은 문장만 남긴다 */
  function speakable(raw) {
    let text = String(raw == null ? "" : raw);
    text = text.replace(/```[\s\S]*?```/g, " 코드 예시. ");
    text = text.replace(/`([^`]*)`/g, "$1");
    text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
    text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
    text = text.replace(/https?:\/\/\S+/g, " 링크 ");
    text = text.replace(/^\s{0,3}#{1,6}\s*/gm, "");
    text = text.replace(/\*\*|__|~~|\*/g, "");
    text = text.replace(/^\s*[-–—•]\s+/gm, "");
    text = text.replace(/^\s*>\s?/gm, "");
    text = text.replace(/^\s*\|(?:[^|\n]*\|)+\s*$/gm, " ");
    text = text.replace(/^\s*[-:|\s]{3,}\s*$/gm, " ");
    text = text.replace(/\|/g, " ");
    text = text.replace(/…/g, " ");
    text = text.replace(/[·•]/g, ", ");
    text = text.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200D}]/gu, " ");
    text = text.replace(/[<>"“”]/g, " ");
    text = text.replace(/\s*,\s*,+/g, ",");
    text = text.replace(/,\s*([.!?])/g, "$1");
    text = text.replace(/^[,\s]+|[,\s]+$/g, "");
    text = text.replace(/\s+([.!?,])/g, "$1");
    text = text.replace(/\s+/g, " ").trim();
    return text;
  }

  /* 긴 답변은 문장 단위로 잘라 읽는다 (모바일에서 문장이 잘리는 것 방지) */
  function ttsChunk(text, limit) {
    const max = limit || 200;
    if (text.length <= max) return [text];
    const out = [];
    let rest = text.trim();
    while (rest.length > max) {
      const head = rest.slice(0, max);
      let cut = -1;
      const ends = head.match(/[.!?。！？]\s/g);
      if (ends) cut = head.lastIndexOf(ends[ends.length - 1]);
      if (cut < max * 0.4) {
        const space = head.lastIndexOf(" ");
        cut = space > max * 0.4 ? space : max - 1;
      }
      out.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) out.push(rest);
    return out.filter((chunk) => chunk.length > 0);
  }

  function ttsSegments(items, opts) {
    const options = opts || {};
    const segments = [];
    items.forEach((item) => {
      if (!item || item.status !== "done" || !item.reply) return;
      const meText = item.user_text || stripHeader(item.message);
      if (!options.aiOnly && item.turn_index === 1 && meText) {
        segments.push({ key: item.id + ":me", itemId: item.id, speaker: "me", text: meText });
      }
      segments.push({
        key: item.id + ":ai",
        itemId: item.id,
        speaker: ttsSpeakerKey(item),
        text: item.reply
      });
    });
    return segments;
  }

  function ttsExpand(segments) {
    const out = [];
    segments.forEach((seg) => {
      const clean = speakable(seg.text);
      if (!clean) return;
      ttsChunk(clean).forEach((chunk, index) => {
        out.push({
          key: seg.key,
          itemId: seg.itemId,
          speaker: seg.speaker,
          text: chunk,
          first: index === 0
        });
      });
    });
    return out;
  }

  /* 지금 화면에 보이는 순서 — 지시 탭은 시간순, 채팅방은 대화 순서 */
  function ttsList() {
    if (state.tab === "desk") {
      return deskItems()
        .slice()
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    }
    return visibleItems();
  }

  function ttsRefreshVoices() {
    if (!TTS_SUPPORTED) return;
    let list = [];
    try { list = TTS_SYNTH.getVoices() || []; } catch (e) { list = []; }
    if (!list.length) return;
    const korean = list.filter(
      (voice) => /^ko/i.test(voice.lang || "") || /korean|한국/i.test(voice.name || "")
    );
    tts.voices = korean.length ? korean : list;
  }

  function ttsVoiceFor(speakerKey) {
    const profile = TTS_SPEAKERS[speakerKey] || TTS_SPEAKERS.pickle;
    if (!tts.voices.length) return null;
    return tts.voices[profile.slot % tts.voices.length];
  }

  function ttsUpdateBar() {
    if (!TTS_SUPPORTED) return;
    const play = $("tts-play");
    const stop = $("tts-stop");
    const status = $("tts-status");
    const auto = $("tts-auto");
    const playing = tts.speaking;
    if (play) {
      play.textContent = playing ? "🔊 처음부터" : "🔊 전체 듣기";
      play.classList.toggle("is-playing", playing);
    }
    if (stop) stop.disabled = !playing;
    if (auto) auto.setAttribute("aria-pressed", tts.auto ? "true" : "false");
    if (!status) return;
    if (playing && tts.queue.length) {
      const seg = tts.queue[Math.min(tts.pos, tts.queue.length - 1)];
      const profile = TTS_SPEAKERS[seg.speaker] || TTS_SPEAKERS.pickle;
      const at = Math.min(tts.pos + 1, tts.queue.length);
      status.textContent = profile.label + " 읽는 중 · " + at + "/" + tts.queue.length;
      status.hidden = false;
    } else if (tts.auto) {
      status.textContent = "자동 읽기 켜짐 · 새 답변이 오면 이어서 읽어요";
      status.hidden = false;
    } else {
      status.textContent = "";
      status.hidden = true;
    }
  }

  function ttsHighlight() {
    document.querySelectorAll(".msg.is-speaking, .desk-item.is-speaking").forEach((node) => {
      node.classList.remove("is-speaking");
    });
    if (!tts.activeItemId) return;
    document.querySelectorAll('[data-tts-item="' + tts.activeItemId + '"]').forEach((node) => {
      if (node.classList.contains("msg") || node.classList.contains("desk-item")) {
        node.classList.add("is-speaking");
      }
    });
  }

  function ttsScrollToItem(itemId) {
    if (state.tab !== "room") return;
    const log = $("chat-log");
    if (!log) return;
    const node = log.querySelector('.msg[data-tts-item="' + itemId + '"]');
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const box = log.getBoundingClientRect();
    if (rect.top < box.top + 8 || rect.bottom > box.bottom - 8) {
      jumpLog(log.scrollTop + (rect.top - box.top) - 16);
    }
  }

  function ttsStep(session) {
    if (!tts.speaking || session !== tts.session) return;
    if (tts.pos >= tts.queue.length) { ttsEnd(); return; }
    const seg = tts.queue[tts.pos];
    const profile = TTS_SPEAKERS[seg.speaker] || TTS_SPEAKERS.pickle;
    const spoken = (seg.first ? profile.label + ". " : "") + seg.text;
    const utter = new window.SpeechSynthesisUtterance(spoken);
    utter.lang = "ko-KR";
    const voice = ttsVoiceFor(seg.speaker);
    if (voice) utter.voice = voice;
    utter.pitch = profile.pitch;
    utter.rate = Math.min(3, Math.max(0.5, profile.rate * tts.rate));
    utter.volume = 1;
    utter.onend = () => {
      if (session !== tts.session) return;
      tts.pos += 1;
      setTimeout(() => { if (session === tts.session) ttsStep(session); }, 90);
    };
    utter.onerror = (event) => {
      if (session !== tts.session) return;
      const reason = event && event.error;
      if (reason === "interrupted" || reason === "canceled") return;
      tts.pos += 1;
      setTimeout(() => { if (session === tts.session) ttsStep(session); }, 90);
    };
    if (tts.activeItemId !== seg.itemId) {
      tts.activeItemId = seg.itemId;
      ttsScrollToItem(seg.itemId);
    }
    ttsHighlight();
    ttsUpdateBar();
    try {
      if (TTS_SYNTH.paused) TTS_SYNTH.resume();
      TTS_SYNTH.speak(utter);
    } catch (e) {
      ttsEnd();
      toast("음성 재생을 시작하지 못했어요.");
    }
  }

  function ttsStart(segments) {
    if (!TTS_SUPPORTED) return;
    if (!segments.length) { toast("아직 읽을 답변이 없어요."); return; }
    tts.session += 1;
    const session = tts.session;
    try { TTS_SYNTH.cancel(); } catch (e) { /* noop */ }
    tts.queue = segments;
    tts.pos = 0;
    tts.speaking = true;
    tts.activeItemId = "";
    ttsUpdateBar();
    setTimeout(() => { if (session === tts.session) ttsStep(session); }, 160);
  }

  function ttsEnd() {
    tts.session += 1;
    tts.speaking = false;
    tts.queue = [];
    tts.pos = 0;
    tts.activeItemId = "";
    ttsHighlight();
    ttsUpdateBar();
  }

  function ttsHalt(clearQueue) {
    tts.session += 1;
    tts.speaking = false;
    try { TTS_SYNTH.cancel(); } catch (e) { /* noop */ }
    if (clearQueue !== false) { tts.queue = []; tts.pos = 0; }
    tts.activeItemId = "";
    ttsHighlight();
    ttsUpdateBar();
  }

  function ttsPlayAll() {
    ttsStart(ttsExpand(ttsSegments(ttsList())));
  }

  function ttsPlayItem(itemId, mode) {
    const list = ttsList();
    if (mode === "only") {
      const one = list.filter((item) => item.id === itemId);
      ttsStart(ttsExpand(ttsSegments(one, { aiOnly: true })));
      return;
    }
    const start = list.findIndex((item) => item.id === itemId);
    const from = start > 0 ? list.slice(start) : list;
    ttsStart(ttsExpand(ttsSegments(from)));
  }

  /* 자동 읽기: 처음 본 답변은 기억만 하고, 그 뒤에 도착한 답변만 이어 읽는다 */
  function ttsTrackNew() {
    const done = state.items.filter((item) => item.status === "done" && item.reply);
    if (!tts.seen) { tts.seen = new Set(done.map((item) => item.id)); return; }
    const fresh = done.filter((item) => !tts.seen.has(item.id));
    done.forEach((item) => tts.seen.add(item.id));
    if (!fresh.length || !tts.auto) return;
    fresh.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    const segments = ttsExpand(ttsSegments(fresh, { aiOnly: true }));
    if (!segments.length) return;
    if (tts.speaking) {
      tts.queue = tts.queue.concat(segments);
      ttsUpdateBar();
    } else {
      ttsStart(segments);
    }
  }

  function ttsAfterRender() {
    if (!TTS_SUPPORTED) return;
    ttsTrackNew();
    if (tts.activeItemId) ttsHighlight();
  }

  function ttsInit() {
    const bar = $("tts-bar");
    const notice = $("tts-unsupported");
    if (bar) bar.hidden = !TTS_SUPPORTED;
    if (notice) notice.hidden = TTS_SUPPORTED;
    if (!TTS_SUPPORTED) return;
    const savedRate = Number(read(TTS_KEYS.rate, "1"));
    tts.rate = TTS_RATES.indexOf(savedRate) >= 0 ? savedRate : 1;
    tts.auto = read(TTS_KEYS.auto, "0") === "1";
    const rateSelect = $("tts-rate");
    if (rateSelect) rateSelect.value = String(tts.rate);
    ttsRefreshVoices();
    if (typeof TTS_SYNTH.addEventListener === "function") {
      TTS_SYNTH.addEventListener("voiceschanged", ttsRefreshVoices);
    } else {
      TTS_SYNTH.onvoiceschanged = ttsRefreshVoices;
    }
    ttsUpdateBar();
  }

  function ttsBind() {
    if (!TTS_SUPPORTED) return;
    $("tts-play").addEventListener("click", ttsPlayAll);
    $("tts-stop").addEventListener("click", () => ttsHalt(true));
    $("tts-rate").addEventListener("change", (event) => {
      tts.rate = Number(event.target.value) || 1;
      store(TTS_KEYS.rate, tts.rate);
    });
    $("tts-auto").addEventListener("click", () => {
      tts.auto = !tts.auto;
      store(TTS_KEYS.auto, tts.auto ? "1" : "0");
      ttsUpdateBar();
      toast(tts.auto ? "새 답변이 오면 이어서 읽어요." : "자동 읽기를 껐어요.");
    });
    const onTtsClick = (event) => {
      const button = event.target.closest ? event.target.closest("[data-tts]") : null;
      if (!button) return;
      ttsPlayItem(button.getAttribute("data-tts-item"), button.getAttribute("data-tts"));
    };
    $("chat-log").addEventListener("click", onTtsClick);
    $("desk-list").addEventListener("click", onTtsClick);
  }

  /* 개발 확인용 훅 — ?debug=1 로 열었을 때만 마크다운 정리 함수를 내보낸다 */
  if (typeof location !== "undefined" && /(?:^|[?&])debug=1(?:&|$)/.test(location.search)) {
    window.__aiOfficeTts = { speakable: speakable, chunk: ttsChunk };
  }

  /* ── 이벤트 연결 ─────────────────────────────────────── */
  function bind() {
    ttsBind();

    document.querySelectorAll(".tab").forEach((button) => {
      button.addEventListener("click", () => setTab(button.dataset.tab));
    });

    $("desk-form").addEventListener("submit", sendDesk);
    $("desk-input").addEventListener("input", (event) => autoGrow(event.target));

    $("target-seg").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-target]");
      if (!button) return;
      state.target = button.dataset.target;
      store(KEYS.target, state.target);
      $("target-seg").querySelectorAll("button").forEach((node) => {
        node.classList.toggle("is-active", node === button);
      });
    });

    $("mode-seg").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-mode]");
      if (!button) return;
      state.mode = button.dataset.mode === "meeting" ? "meeting" : "single";
      store(KEYS.mode, state.mode);
      $("mode-seg").querySelectorAll("button").forEach((node) => {
        node.classList.toggle("is-active", node === button);
      });
      $("turn-pills").hidden = state.mode !== "meeting";
      $("target-pills").hidden = state.mode === "meeting";
    });

    $("turn-pills").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-turns]");
      if (!button) return;
      state.turns = Number(button.dataset.turns) || 4;
      store(KEYS.turns, state.turns);
      $("turn-pills").querySelectorAll("button").forEach((node) => {
        node.classList.toggle("is-active", node === button);
      });
    });

    $("target-pills").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-room-target]");
      if (!button) return;
      state.roomTarget = button.dataset.roomTarget;
      store(KEYS.roomTarget, state.roomTarget);
      $("target-pills").querySelectorAll("button").forEach((node) => {
        node.classList.toggle("is-active", node === button);
      });
    });

    $("chat-form").addEventListener("submit", sendRoom);
    $("chat-input").addEventListener("input", (event) => autoGrow(event.target));
    $("chat-input").addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        $("chat-form").requestSubmit();
      }
    });

    $("btn-tidy").addEventListener("click", tidy);
    $("btn-undo").addEventListener("click", undo);
    $("chat-log").addEventListener("scroll", updateScrollState);
    $("btn-latest").addEventListener("click", () => {
      const log = $("chat-log");
      markRead(newestItemId());
      log.scrollTo({ top: log.scrollHeight, behavior: "smooth" });
    });
    $("logout-button").addEventListener("click", () => logout(""));
    $("demo-link").addEventListener("click", startDemo);
    $("demo-exit").addEventListener("click", () => { location.href = location.pathname; });

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && !$("main-view").hidden) refreshActive();
    });
  }

  /* ── 부팅 ───────────────────────────────────────────── */
  function restorePrefs() {
    state.tab = read(KEYS.tab, "desk") === "room" ? "room" : "desk";
    state.lastReadId = readLocal(KEYS.lastRead, "");
    state.mode = read(KEYS.mode, "single") === "meeting" ? "meeting" : "single";
    const turns = Number(read(KEYS.turns, "9"));
    state.turns = TURN_OPTIONS.indexOf(turns) >= 0 ? turns : 9;
    state.target = TARGETS.indexOf(read(KEYS.target, "muse")) >= 0 ? read(KEYS.target, "muse") : "muse";
    state.roomTarget = TARGETS.indexOf(read(KEYS.roomTarget, "muse")) >= 0 ? read(KEYS.roomTarget, "muse") : "muse";

    $("turn-pills").hidden = state.mode !== "meeting";
    $("target-pills").hidden = state.mode === "meeting";
    document.querySelectorAll("#mode-seg button").forEach((node) => {
      node.classList.toggle("is-active", node.dataset.mode === state.mode);
    });
    document.querySelectorAll("#turn-pills button").forEach((node) => {
      node.classList.toggle("is-active", Number(node.dataset.turns) === state.turns);
    });
    document.querySelectorAll("#target-seg button").forEach((node) => {
      node.classList.toggle("is-active", node.dataset.target === state.target);
    });
    document.querySelectorAll("#target-pills button").forEach((node) => {
      node.classList.toggle("is-active", node.dataset.roomTarget === state.roomTarget);
    });
  }

  function boot() {
    bind();
    restorePrefs();
    ttsInit();

    const params = new URLSearchParams(location.search);
    if (params.get("demo") === "1") {
      startDemo();
      return;
    }

    const session = loadSession();
    const fresh = session && session.token && Number(session.expires_at) * 1000 > Date.now();
    if (fresh) {
      startApp(session);
    } else {
      clearSession();
      showLogin("");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
