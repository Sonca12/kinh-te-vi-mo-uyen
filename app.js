(() => {
  "use strict";

  const BOOK_QS = window.BOOK_QUESTIONS || [];
  const PHAT_QS = window.PHAT_QUESTIONS || [];
  const ALL_QS = [...BOOK_QS, ...PHAT_QS];
  const CHEATSHEET = window.CHEATSHEET_DATA || { milestones: [], quotes: [], traps: [] };

  const STORAGE_KEY = "cnxhkh_master_studio_v1";

  const TUTOR_PERSONAS = [
    { id: "female", label: "Cô Minh Anh", icon: "👩‍🏫", pitch: 1.06, rateOffset: 0 },
    { id: "male", label: "Thầy Quang Minh", icon: "👨‍🏫", pitch: 0.9, rateOffset: -0.04 },
  ];
  const SPEED_OPTIONS = [0.85, 1.0, 1.15, 1.3];

  const PRAISE_PHRASES = [
    "Tuyệt vời! Bạn đã chọn đáp án đúng rồi.",
    "Chính xác! Bạn đã chọn đáp án đúng.",
    "Xuất sắc! Đáp án bạn chọn hoàn toàn chính xác.",
    "Rất tốt! Bạn đã nắm chắc ý câu này rồi.",
  ];

  // -------------------- State Management --------------------
  function todayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function defaultState() {
    return {
      theme: "light",
      fontScale: 1,
      dailyGoal: 30,
      streak: 1,
      lastStudyDate: todayStr(),
      todayCount: 0,
      tutorMode: true,
      personaIdx: 0,
      speedIdx: 1,
      autoReadQ: false,
      readOptions: false,
      kwQuestion: true,
      cramMode: false,
      shuffleOpts: false,
      shuffleQs: false,
      deck: "book",
      chapter: "all",
      filterMode: "all",
      bookmarks: {},
      mistakes: {},
      srs: {}, // id -> { reps, interval, ease, due, correct, wrong, streak }
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const st = Object.assign(defaultState(), parsed);
      // Roll over daily count / streak
      const today = todayStr();
      if (st.lastStudyDate !== today) {
        const last = new Date(st.lastStudyDate + "T00:00:00");
        const now = new Date(today + "T00:00:00");
        const diffDays = Math.round((now - last) / 86400000);
        if (diffDays === 1 && st.todayCount > 0) {
          st.streak = (st.streak || 1) + 1;
        } else if (diffDays > 1) {
          st.streak = 1;
        }
        st.todayCount = 0;
        st.lastStudyDate = today;
      }
      return st;
    } catch {
      return defaultState();
    }
  }

  let state = loadState();
  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }
  }

  // Runtime session state
  let studyList = [];
  let studyIdx = 0;
  let sessionAnswers = {}; // id -> { chosenDisplayKey, chosenOrigKey, isCorrect, displayOpts }
  let shuffledOptCache = {}; // id -> [{ key, origKey, text }]

  // Exam state
  let examState = null;
  let examTimerHandle = null;

  // Flashcard & Match state
  let fcList = [];
  let fcIdx = 0;
  let matchState = null;
  let matchTimerHandle = null;

  // Pomodoro state
  let pomoSeconds = 25 * 60;
  let pomoHandle = null;

  // -------------------- Helpers --------------------
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function stripDiacritics(str) {
    return String(str)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D")
      .toLowerCase();
  }

  function highlightKeywords(text, keywords) {
    if (!keywords || !keywords.length) return escapeHtml(text);
    const lower = text.toLowerCase();
    const sorted = [...new Set(keywords.filter(Boolean))].sort((a, b) => b.length - a.length);
    const ranges = [];
    for (const kw of sorted) {
      const kwLow = kw.toLowerCase();
      let from = 0;
      while (from < lower.length) {
        const idx = lower.indexOf(kwLow, from);
        if (idx === -1) break;
        const end = idx + kw.length;
        const overlaps = ranges.some(([s, e]) => !(end <= s || idx >= e));
        if (!overlaps) {
          ranges.push([idx, end]);
        }
        from = end;
      }
    }
    ranges.sort((a, b) => a[0] - b[0]);
    let out = "";
    let cursor = 0;
    for (const [s, e] of ranges) {
      if (s > cursor) out += escapeHtml(text.slice(cursor, s));
      out += `<mark class="kw-mark">${escapeHtml(text.slice(s, e))}</mark>`;
      cursor = e;
    }
    if (cursor < text.length) out += escapeHtml(text.slice(cursor));
    return out;
  }

  function showToast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function shuffleArray(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function getDeckQuestions(deckKey) {
    if (deckKey === "book") return BOOK_QS;
    if (deckKey === "phat") return PHAT_QS;
    return ALL_QS;
  }

  function getChaptersForDeck(deckKey) {
    const qs = getDeckQuestions(deckKey);
    const map = new Map();
    for (const q of qs) {
      const key = `${q.deck}:${q.chapter}`;
      if (!map.has(key)) {
        map.set(key, { key, deck: q.deck, chapter: q.chapter, title: q.chapterTitle, count: 0 });
      }
      map.get(key).count += 1;
    }
    return Array.from(map.values());
  }

  // -------------------- Audio & 100% Vietnamese Speech Tutor Engine --------------------
  let audioCtx = null;
  let currentAudio = null;
  let audioSeqToken = 0;
  window.__spokenLogs = [];

  function playChime(type) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;
      const notes = type === "correct" ? [523.25, 659.25, 783.99] : [330, 261.63];
      notes.forEach((freq, i) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = type === "correct" ? "triangle" : "sine";
        osc.frequency.setValueAtTime(freq, now + i * 0.08);
        gain.gain.setValueAtTime(0.001, now + i * 0.08);
        gain.gain.exponentialRampToValueAtTime(0.08, now + i * 0.08 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.08 + 0.24);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + i * 0.08);
        osc.stop(now + i * 0.08 + 0.26);
      });
    } catch {
      // ignore AudioContext restriction
    }
  }

  function normalizeForVietnameseSpeech(text) {
    return String(text)
      .replace(/\.{3,}|\(…\)|\(\.{2,}\)|…+/g, " chỗ trống ")
      .replace(/\bCNXHKH\b/g, "Chủ nghĩa xã hội khoa học")
      .replace(/\bCNXH\b/g, "Chủ nghĩa xã hội")
      .replace(/\bCSCN\b/g, "Cộng sản chủ nghĩa")
      .replace(/\bXHCN\b/g, "Xã hội chủ nghĩa")
      .replace(/\bTBCN\b/g, "Tư bản chủ nghĩa")
      .replace(/\bCNTB\b/g, "Chủ nghĩa tư bản")
      .replace(/\bKTXH\b|\bKT\s*-\s*XH\b/g, "kinh tế xã hội")
      .replace(/\bLLSX\b/g, "lực lượng sản xuất")
      .replace(/\bQHSX\b/g, "quan hệ sản xuất")
      .replace(/\bPTSX\b/g, "phương thức sản xuất")
      .replace(/\bKTTT\b/g, "kiến trúc thượng tầng")
      .replace(/\bGCCN\b/g, "giai cấp công nhân")
      .replace(/\bĐCSVN\b|\bĐCS\b/g, "Đảng Cộng sản Việt Nam")
      .replace(/\bMQH\b/g, "mối quan hệ")
      .replace(/\bC\.\s*Mác\b/g, "Các Mác")
      .replace(/\bPh\.\s*Ăngghen\b|\bPh\.\s*Ăng-ghen\b/g, "Ăng-ghen")
      .replace(/\bV\.I\.\s*Lênin\b/g, "Lê-nin")
      .replace(/\bPh\.\s*Hêghen\b/g, "Hê-ghen")
      .replace(/\bL\.\s*Phoiơbắc\b/g, "Phoi-ơ-bắc")
      .replace(/\bgđ\b/gi, "giai đoạn")
      .replace(/\bsx\b/gi, "sản xuất")
      .replace(/\s+/g, " ")
      .trim();
  }

  let availableVoices = [];
  function refreshVoices() {
    if (!("speechSynthesis" in window)) return;
    availableVoices = window.speechSynthesis.getVoices() || [];
    updateTutorUI();
  }
  if ("speechSynthesis" in window) {
    refreshVoices();
    window.speechSynthesis.onvoiceschanged = refreshVoices;
  }

  function pickVietnameseVoice() {
    // Strictly require a real Vietnamese voice — NEVER fall back to English voices!
    const viVoices = availableVoices.filter((v) =>
      (v.lang || "").toLowerCase().startsWith("vi") || /vietnam|tiếng việt/i.test(v.name || "")
    );
    if (!viVoices.length) return null;
    const persona = TUTOR_PERSONAS[state.personaIdx] || TUTOR_PERSONAS[0];
    if (persona.id === "male") {
      return viVoices.find((v) => /nam|male|minh/i.test(v.name)) || viVoices[0];
    }
    return viVoices.find((v) => /hoaimy|linh|an|female|google/i.test(v.name)) || viVoices[0];
  }

  function setSpeakingVisual(active) {
    const avatar = $("#tutorAvatar");
    const btnQ = $("#btnSpeakQuestion");
    const status = $("#voiceStatusTag");
    if (avatar) avatar.classList.toggle("speaking", active);
    if (btnQ) btnQ.classList.toggle("speaking", active);
    if (status) {
      status.textContent = active ? "🔊 Giáo viên đang nói tiếng Việt..." : "Giọng tiếng Việt chuẩn 1-1 sẵn sàng";
    }
  }

  function stopSpeech() {
    audioSeqToken += 1;
    if (currentAudio) {
      try {
        currentAudio.pause();
        currentAudio.currentTime = 0;
      } catch {
        // ignore
      }
      currentAudio = null;
    }
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingVisual(false);
  }

  function speakWithNativeVietnameseOnly(rawText, onEnd) {
    const voice = pickVietnameseVoice();
    if (!("speechSynthesis" in window) || !voice) {
      setSpeakingVisual(false);
      if (onEnd) onEnd();
      return false;
    }
    window.speechSynthesis.cancel();
    const cleaned = normalizeForVietnameseSpeech(rawText);
    if (!cleaned) {
      if (onEnd) onEnd();
      return false;
    }
    const utter = new SpeechSynthesisUtterance(cleaned);
    utter.lang = "vi-VN";
    utter.voice = voice;
    const persona = TUTOR_PERSONAS[state.personaIdx] || TUTOR_PERSONAS[0];
    const baseRate = SPEED_OPTIONS[state.speedIdx] || 1.0;
    utter.rate = Math.min(1.8, Math.max(0.6, baseRate + persona.rateOffset));
    utter.pitch = persona.pitch;
    utter.onstart = () => setSpeakingVisual(true);
    utter.onend = () => {
      setSpeakingVisual(false);
      if (onEnd) onEnd();
    };
    utter.onerror = () => {
      setSpeakingVisual(false);
      if (onEnd) onEnd();
    };
    window.__spokenLogs.push({ mode: "vi-speechSynthesis", voice: voice.name, text: cleaned });
    setSpeakingVisual(true);
    window.speechSynthesis.speak(utter);
    return true;
  }

  function playAudioSequence(items) {
    stopSpeech();
    const token = audioSeqToken;
    const speed = SPEED_OPTIONS[state.speedIdx] || 1.0;

    function next(idx) {
      if (token !== audioSeqToken || idx >= items.length) {
        if (token === audioSeqToken) setSpeakingVisual(false);
        return;
      }
      const item = items[idx];
      if (!item || !item.src) {
        if (item && item.fallbackText) {
          speakWithNativeVietnameseOnly(item.fallbackText, () => next(idx + 1));
        } else {
          next(idx + 1);
        }
        return;
      }
      const audio = new Audio(item.src);
      audio.playbackRate = speed;
      currentAudio = audio;
      setSpeakingVisual(true);
      window.__spokenLogs.push({ mode: "vi-neural-mp3", src: item.src, text: item.fallbackText || "" });

      let finished = false;
      const advance = () => {
        if (finished) return;
        finished = true;
        if (token === audioSeqToken) next(idx + 1);
      };
      audio.onended = advance;
      audio.onerror = () => {
        if (finished) return;
        finished = true;
        if (item.fallbackText) {
          speakWithNativeVietnameseOnly(item.fallbackText, () => {
            if (token === audioSeqToken) next(idx + 1);
          });
        } else if (token === audioSeqToken) {
          next(idx + 1);
        }
      };
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {
          // If autoplay blocked or audio failed, try native vi voice only (never English)
          if (!finished) {
            finished = true;
            if (item.fallbackText) {
              speakWithNativeVietnameseOnly(item.fallbackText, () => {
                if (token === audioSeqToken) next(idx + 1);
              });
            } else {
              setSpeakingVisual(false);
            }
          }
        });
      }
    }

    next(0);
  }

  function speakText(rawText, onEnd) {
    stopSpeech();
    if (!speakWithNativeVietnameseOnly(rawText, onEnd)) {
      // No native vi-VN browser voice installed — never use English fallback!
      if (onEnd) onEnd();
    }
  }

  function speakTutorClip(clipName, fallbackText) {
    const persona = TUTOR_PERSONAS[state.personaIdx] || TUTOR_PERSONAS[0];
    playAudioSequence([
      { src: `audio/tutor/${clipName}_${persona.id}.mp3`, fallbackText },
    ]);
  }

  function speakQuestion(q, displayOpts) {
    if (!q) return;
    if (state.tutorMode) {
      const persona = TUTOR_PERSONAS[state.personaIdx];
      $("#tutorSpeechText").innerHTML = `<strong>${persona.label} đang đọc:</strong> "${escapeHtml(q.q)}"`;
    }
    const seq = [{ src: `audio/q/${q.id}.mp3`, fallbackText: `Câu hỏi: ${q.q}` }];
    if (state.readOptions && displayOpts && pickVietnameseVoice()) {
      seq.push({
        src: null,
        fallbackText: displayOpts.map((o) => `Phương án ${o.key}: ${o.text}`).join(". "),
      });
    }
    playAudioSequence(seq);
  }

  function speakAnswerConfirmation(q, isCorrect, correctLetter) {
    const persona = TUTOR_PERSONAS[state.personaIdx] || TUTOR_PERSONAS[0];
    const correctText = q.options[q.ans] || "";
    if (isCorrect) {
      const idx = Math.floor(Math.random() * PRAISE_PHRASES.length);
      const praise = PRAISE_PHRASES[idx];
      playAudioSequence([
        { src: `audio/tutor/praise_${idx}_${persona.id}.mp3`, fallbackText: praise },
        { src: `audio/tutor/opt_${correctLetter}_${persona.id}.mp3`, fallbackText: `Đáp án đúng là ${correctLetter}.` },
        { src: `audio/a/${q.id}.mp3`, fallbackText: correctText },
      ]);
    } else {
      playAudioSequence([
        { src: `audio/tutor/wrong_${persona.id}.mp3`, fallbackText: "Chưa chính xác rồi! Bạn chú ý đáp án đúng nhé." },
        { src: `audio/tutor/opt_${correctLetter}_${persona.id}.mp3`, fallbackText: `Đáp án đúng là ${correctLetter}.` },
        { src: `audio/a/${q.id}.mp3`, fallbackText: correctText },
      ]);
    }
  }

  // -------------------- SM-2 Spaced Repetition --------------------
  function getSrsRecord(id) {
    return state.srs[id] || { reps: 0, interval: 0, ease: 2.5, due: 0, correct: 0, wrong: 0, streak: 0 };
  }

  function recordAttempt(id, isCorrect) {
    const rec = getSrsRecord(id);
    if (isCorrect) {
      rec.correct += 1;
      rec.streak += 1;
      if (state.mistakes[id] && rec.streak >= 2) {
        delete state.mistakes[id];
      }
      if (rec.reps === 0) {
        rec.reps = 1;
        rec.interval = 1;
      } else if (rec.reps === 1) {
        rec.reps = 2;
        rec.interval = 3;
      } else {
        rec.reps += 1;
        rec.interval = Math.round(rec.interval * rec.ease);
      }
    } else {
      rec.wrong += 1;
      rec.streak = 0;
      rec.reps = 0;
      rec.interval = 0;
      state.mistakes[id] = (state.mistakes[id] || 0) + 1;
    }
    rec.due = Date.now() + rec.interval * 86400000;
    state.srs[id] = rec;
    state.todayCount += 1;
    state.lastStudyDate = todayStr();
    saveState();
    updateGlobalStats();
  }

  function applySrsQuality(id, quality) {
    const rec = getSrsRecord(id);
    const daysMap = { 0: 0, 3: 1, 4: 3, 5: 7 };
    if (quality === 0) {
      rec.reps = 0;
      rec.interval = 0;
      state.mistakes[id] = (state.mistakes[id] || 0) + 1;
    } else {
      rec.reps = Math.max(1, rec.reps + 1);
      rec.interval = daysMap[quality] || 3;
      rec.ease = Math.max(1.3, rec.ease + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)));
    }
    rec.due = Date.now() + rec.interval * 86400000;
    state.srs[id] = rec;
    saveState();
    updateGlobalStats();
    renderStudyQuestion();
    showToast(quality === 0 ? "Đã xếp lịch ôn ngay hôm nay!" : `Đã hẹn ôn lại sau ${rec.interval} ngày!`);
  }

  function getSrsLabel(id) {
    const rec = state.srs[id];
    if (!rec || (rec.correct === 0 && rec.wrong === 0)) return { text: "Mới", cls: "" };
    if (state.mistakes[id]) return { text: `Hay sai (${state.mistakes[id]} lần)`, cls: "danger" };
    if (rec.interval >= 7) return { text: "Thuộc lòng", cls: "success" };
    if (rec.due <= Date.now()) return { text: "Cần ôn hôm nay", cls: "warn" };
    return { text: `Đang nhớ (${rec.interval} ngày)`, cls: "primary" };
  }

  // -------------------- Global Stats & Theme --------------------
  function applyThemeAndFont() {
    document.documentElement.setAttribute("data-theme", state.theme);
    document.documentElement.style.setProperty("--font-scale", String(state.fontScale || 1));
    $("#btnTheme").textContent = state.theme === "dark" ? "☀️ Sáng" : "🌙 Tối";
  }

  function updateTutorUI() {
    const active = !!state.tutorMode;
    const persona = TUTOR_PERSONAS[state.personaIdx] || TUTOR_PERSONAS[0];
    const btnGlobal = $("#btnTutorGlobal");
    btnGlobal.classList.toggle("active", active);
    $("#tutorGlobalLabel").textContent = active ? "ĐANG BẬT" : "ĐANG TẮT";

    const banner = $("#tutorBanner");
    banner.style.opacity = active ? "1" : "0.72";
    $("#tutorAvatar").textContent = persona.icon;
    $("#tutorPersonaName").textContent = `${persona.label} • Giáo viên kèm 1-1`;
    $("#btnPersona").textContent = `Đổi giọng: ${persona.label}`;
    $("#btnSpeed").textContent = `Tốc độ: ${SPEED_OPTIONS[state.speedIdx]}x`;
    $("#btnAutoReadQ").textContent = `Tự đọc khi chuyển câu: ${state.autoReadQ ? "Bật" : "Tắt"}`;
    $("#btnAutoReadQ").classList.toggle("active", state.autoReadQ);
    $("#btnReadOptions").textContent = `Đọc cả 4 đáp án: ${state.readOptions ? "Bật" : "Tắt"}`;
    $("#btnReadOptions").classList.toggle("active", state.readOptions);

    const status = $("#voiceStatusTag");
    if (!active) {
      status.textContent = "Đang tạm tắt (chỉ bật loa khi bấm)";
    } else {
      status.textContent = "Giọng tiếng Việt chuẩn 1-1 sẵn sàng";
    }
  }

  function updateGlobalStats() {
    let totalCorrect = 0;
    let totalWrong = 0;
    let attemptedIds = 0;
    let dueCount = 0;
    let masteredCount = 0;
    const now = Date.now();

    for (const q of ALL_QS) {
      const r = state.srs[q.id];
      if (r && (r.correct > 0 || r.wrong > 0)) {
        attemptedIds += 1;
        totalCorrect += r.correct;
        totalWrong += r.wrong;
        if (r.due <= now) dueCount += 1;
        if (r.interval >= 7) masteredCount += 1;
      }
    }
    const totalAttempts = totalCorrect + totalWrong;
    const acc = totalAttempts ? Math.round((totalCorrect / totalAttempts) * 100) : 0;
    const mistakeCount = Object.keys(state.mistakes).length;
    const bookmarkCount = Object.keys(state.bookmarks).length;

    $("#statTodayCount").textContent = state.todayCount;
    $("#statDailyGoal").textContent = state.dailyGoal;
    const goalPct = Math.min(100, Math.round((state.todayCount / state.dailyGoal) * 100));
    $("#statTodayBar").style.width = `${goalPct}%`;
    $("#statAccuracy").textContent = `${acc}%`;
    $("#statAttempted").textContent = `Đã làm ${attemptedIds} / ${ALL_QS.length} câu`;
    $("#statDueCount").textContent = dueCount;
    $("#statMistakeCount").textContent = mistakeCount;
    $("#statBookmarkCount").textContent = `Đã lưu sao: ${bookmarkCount} câu`;
    $("#statStreak").textContent = `${state.streak || 1} ngày 🔥`;
    $("#statMastered").textContent = `Thuộc chắc: ${masteredCount} câu`;
  }

  // -------------------- Study Mode Logic --------------------
  function populateChapterDropdown(selectEl, deckKey) {
    const chaps = getChaptersForDeck(deckKey);
    const total = getDeckQuestions(deckKey).length;
    selectEl.innerHTML = `<option value="all">Tất cả chương / phần (${total} câu)</option>` +
      chaps.map((c) => `<option value="${escapeHtml(c.key)}">${escapeHtml(c.title)} (${c.count} câu)</option>`).join("");
  }

  function hasCompositeLetterRef(q) {
    const joined = Object.values(q.options).join(" ").toLowerCase();
    return /\b(tất cả|cả\s+[a-d]|cả\s+(ba|hai|3|2)|bao gồm\s+[a-d]|ý trên|phương án trên|câu trả lời đúng|đều đúng|đều sai)\b/i.test(joined);
  }

  function getDisplayOptions(q, forceShuffle = null) {
    const useShuffle = (forceShuffle !== null ? forceShuffle : state.shuffleOpts) && !hasCompositeLetterRef(q);
    const keys = Object.keys(q.options);
    if (!useShuffle) {
      return keys.map((k) => ({ key: k, origKey: k, text: q.options[k] }));
    }
    if (!shuffledOptCache[q.id]) {
      const shuffledOrig = shuffleArray(keys);
      const displayLabels = ["A", "B", "C", "D", "E"];
      shuffledOptCache[q.id] = shuffledOrig.map((origKey, i) => ({
        key: displayLabels[i],
        origKey,
        text: q.options[origKey],
      }));
    }
    return shuffledOptCache[q.id];
  }

  function rebuildStudyList(preserveCurrentId = false) {
    const prevId = preserveCurrentId && studyList[studyIdx] ? studyList[studyIdx].id : null;
    let pool = getDeckQuestions(state.deck);
    if (state.chapter !== "all") {
      pool = pool.filter((q) => `${q.deck}:${q.chapter}` === state.chapter);
    }
    const now = Date.now();
    if (state.filterMode === "unseen") {
      pool = pool.filter((q) => {
        const r = state.srs[q.id];
        return !r || (r.correct === 0 && r.wrong === 0);
      });
    } else if (state.filterMode === "due") {
      pool = pool.filter((q) => state.srs[q.id] && state.srs[q.id].due <= now);
    } else if (state.filterMode === "mistakes") {
      pool = pool.filter((q) => !!state.mistakes[q.id]);
    } else if (state.filterMode === "bookmarked") {
      pool = pool.filter((q) => !!state.bookmarks[q.id]);
    } else if (state.filterMode === "notes") {
      pool = pool.filter((q) => !!(q.note || q.trapHint));
    }

    if (state.shuffleQs) {
      pool = shuffleArray(pool);
    }
    studyList = pool;
    $("#badgeStudyCount").textContent = studyList.length;
    $("#paletteCount").textContent = studyList.length;

    if (prevId) {
      const found = studyList.findIndex((x) => x.id === prevId);
      studyIdx = found >= 0 ? found : 0;
    } else {
      studyIdx = 0;
    }
    renderStudyQuestion();
  }

  function renderStudyPalette() {
    const el = $("#studyPalette");
    el.innerHTML = studyList.map((q, idx) => {
      const ans = sessionAnswers[q.id];
      let cls = "q-dot";
      if (idx === studyIdx) cls += " current";
      if (ans) cls += ans.isCorrect ? " correct" : " wrong";
      return `<button type="button" class="${cls}" data-idx="${idx}" title="Câu ${idx + 1}">${idx + 1}</button>`;
    }).join("");
  }

  function renderStudyQuestion() {
    const emptyEl = $("#studyEmptyState");
    const cardEl = $("#studyCard");
    renderStudyPalette();

    if (!studyList.length) {
      emptyEl.classList.remove("hidden");
      cardEl.classList.add("hidden");
      return;
    }
    emptyEl.classList.add("hidden");
    cardEl.classList.remove("hidden");

    if (studyIdx >= studyList.length) studyIdx = studyList.length - 1;
    if (studyIdx < 0) studyIdx = 0;

    const q = studyList[studyIdx];
    const displayOpts = getDisplayOptions(q);
    const ansRecord = sessionAnswers[q.id];
    const isAnswered = !!ansRecord;
    const revealAnswerKeywords = isAnswered || state.cramMode;

    $("#qIndexTag").textContent = `Câu ${studyIdx + 1} / ${studyList.length}`;
    $("#qChapterTag").textContent = q.deck === "book" ? `ĐHQG • Chương ${q.chapter}` : `Ôn tập • Phần ${q.chapter}`;
    const srsBadge = getSrsLabel(q.id);
    const srsEl = $("#qSrsTag");
    srsEl.textContent = srsBadge.text;
    srsEl.className = `tag ${srsBadge.cls}`;

    const isSaved = !!state.bookmarks[q.id];
    const bmBtn = $("#btnBookmark");
    bmBtn.textContent = isSaved ? "⭐ Đã lưu" : "☆ Lưu";
    bmBtn.classList.toggle("saved", isSaved);

    $("#qSectionSub").textContent = `${q.chapterTitle} • Câu gốc số ${q.num}`;
    $("#qStem").innerHTML = state.kwQuestion ? highlightKeywords(q.q, q.qKeywords) : escapeHtml(q.q);

    // Render options
    const optsWrap = $("#qOptions");
    optsWrap.innerHTML = displayOpts.map((opt) => {
      const isRightOpt = opt.origKey === q.ans;
      let cls = "option-btn";
      if (isAnswered) {
        if (isRightOpt) cls += " correct";
        else if (ansRecord.chosenDisplayKey === opt.key) cls += " wrong";
      }
      const optHtml = (revealAnswerKeywords && isRightOpt)
        ? highlightKeywords(opt.text, q.aKeywords)
        : escapeHtml(opt.text);

      return `<button type="button" class="${cls}" data-key="${opt.key}" data-orig="${opt.origKey}" ${isAnswered ? "disabled" : ""}>
        <span class="option-key">${opt.key}</span>
        <span>${optHtml}</span>
      </button>`;
    }).join("");

    // Render memory box
    const memBox = $("#qMemoryBox");
    if (isAnswered || state.cramMode) {
      memBox.classList.remove("hidden", "correct-state", "wrong-state");
      if (isAnswered) {
        memBox.classList.add(ansRecord.isCorrect ? "correct-state" : "wrong-state");
        const correctDisp = displayOpts.find((o) => o.origKey === q.ans);
        $("#qFeedbackTitle").textContent = ansRecord.isCorrect
          ? `✅ Chính xác! Bạn đã chọn đúng đáp án ${correctDisp ? correctDisp.key : q.ans}.`
          : `❌ Chưa đúng rồi! Đáp án đúng là ${correctDisp ? correctDisp.key : q.ans}.`;
      } else {
        const correctDisp = displayOpts.find((o) => o.origKey === q.ans);
        $("#qFeedbackTitle").textContent = `✨ Chế độ ôn nhanh — Đáp án đúng: ${correctDisp ? correctDisp.key : q.ans}`;
      }

      const qKwsHtml = (q.qKeywords || []).map((k) => `<span class="kw-chip">${escapeHtml(k)}</span>`).join(" ");
      const aKwsHtml = (q.aKeywords || []).map((k) => `<span class="kw-chip">${escapeHtml(k)}</span>`).join(" ");
      $("#qKeywordBridge").innerHTML = `
        <div><strong>🖍️ Keyword câu hỏi:</strong> ${qKwsHtml || "—"}</div>
        <div><strong>⇄ Đáp án:</strong> ${aKwsHtml || "—"}</div>
        <div style="width:100%;margin-top:4px;font-weight:600;color:var(--text)">💡 ${escapeHtml(q.memoryHook)}</div>
      `;

      const trapEl = $("#qTrapWarning");
      if (q.trapHint) {
        trapEl.classList.remove("hidden");
        trapEl.innerHTML = `⚠️ <strong>Cảnh báo bẫy đề thi:</strong> ${escapeHtml(q.trapHint)}`;
      } else {
        trapEl.classList.add("hidden");
      }

      const noteEl = $("#qBookNote");
      if (q.note) {
        noteEl.classList.remove("hidden");
        noteEl.innerHTML = `📌 <strong>Ghi chú tài liệu:</strong> ${escapeHtml(q.note)}`;
      } else {
        noteEl.classList.add("hidden");
      }
    } else {
      memBox.classList.add("hidden");
    }

    $("#btnPrevQ").disabled = studyIdx === 0;
    $("#btnNextQ").disabled = studyIdx >= studyList.length - 1;
  }

  function handleSelectStudyOption(displayKey, origKey) {
    const q = studyList[studyIdx];
    if (!q || sessionAnswers[q.id]) return;
    const displayOpts = getDisplayOptions(q);
    const isCorrect = origKey === q.ans;
    sessionAnswers[q.id] = { chosenDisplayKey: displayKey, chosenOrigKey: origKey, isCorrect, displayOpts };
    recordAttempt(q.id, isCorrect);
    renderStudyQuestion();

    const correctOpt = displayOpts.find((o) => o.origKey === q.ans);
    const correctLetter = correctOpt ? correctOpt.key : q.ans;
    const correctText = q.options[q.ans] || "";
    const persona = TUTOR_PERSONAS[state.personaIdx] || TUTOR_PERSONAS[0];

    playChime(isCorrect ? "correct" : "wrong");

    if (isCorrect) {
      const praise = PRAISE_PHRASES[Math.floor(Math.random() * PRAISE_PHRASES.length)];
      $("#tutorSpeechText").innerHTML = `<strong>${persona.label}:</strong> 🎉 ${escapeHtml(praise)} <strong>Đáp án ${correctLetter}</strong>: ${escapeHtml(correctText)}`;
      if (state.tutorMode) {
        speakAnswerConfirmation(q, true, correctLetter);
      }
    } else {
      $("#tutorSpeechText").innerHTML = `<strong>${persona.label}:</strong> 💡 Chưa chính xác rồi! Đáp án đúng là <strong>${correctLetter}: ${escapeHtml(correctText)}</strong>. Hãy nhìn các từ khóa bôi vàng để ghi nhớ nhé!`;
      if (state.tutorMode) {
        speakAnswerConfirmation(q, false, correctLetter);
      }
    }
  }

  function moveStudyQuestion(delta) {
    const next = studyIdx + delta;
    if (next < 0 || next >= studyList.length) return;
    stopSpeech();
    studyIdx = next;
    renderStudyQuestion();
    if (state.tutorMode && state.autoReadQ && studyList[studyIdx]) {
      speakQuestion(studyList[studyIdx], getDisplayOptions(studyList[studyIdx]));
    }
  }

  // -------------------- Mock Exam Logic --------------------
  function initExamDropdowns() {
    populateChapterDropdown($("#examChapter"), $("#examDeck").value);
  }

  function startMockExam() {
    const deckKey = $("#examDeck").value;
    const chapKey = $("#examChapter").value;
    const count = parseInt($("#examCount").value, 10) || 40;
    const shuffleOpts = $("#examShuffleOpts").checked;

    let pool = getDeckQuestions(deckKey);
    if (chapKey !== "all") {
      pool = pool.filter((q) => `${q.deck}:${q.chapter}` === chapKey);
    }
    const chosen = shuffleArray(pool).slice(0, Math.min(count, pool.length));
    const examQuestions = chosen.map((q) => {
      const keys = Object.keys(q.options);
      const disp = (shuffleOpts && !hasCompositeLetterRef(q))
        ? shuffleArray(keys).map((origKey, idx) => ({ key: ["A", "B", "C", "D", "E"][idx], origKey, text: q.options[origKey] }))
        : keys.map((k) => ({ key: k, origKey: k, text: q.options[k] }));
      return { q, displayOpts: disp };
    });

    const minutesMap = { 20: 15, 40: 30, 50: 40, 70: 55 };
    const totalSec = (minutesMap[count] || Math.max(10, Math.round(chosen.length * 0.75))) * 60;

    examState = {
      items: examQuestions,
      answers: {}, // idx -> { displayKey, origKey }
      currentIdx: 0,
      secondsLeft: totalSec,
    };

    $("#examSetupCard").classList.add("hidden");
    $("#examResultWrap").classList.add("hidden");
    $("#examActiveWrap").classList.remove("hidden");
    $("#examTotalCount").textContent = examQuestions.length;

    clearInterval(examTimerHandle);
    updateExamTimerUI();
    examTimerHandle = setInterval(() => {
      if (!examState) return;
      examState.secondsLeft -= 1;
      updateExamTimerUI();
      if (examState.secondsLeft <= 0) {
        submitMockExam(true);
      }
    }, 1000);

    renderExamQuestion();
  }

  function updateExamTimerUI() {
    if (!examState) return;
    const m = Math.floor(Math.max(0, examState.secondsLeft) / 60);
    const s = Math.max(0, examState.secondsLeft) % 60;
    $("#examTimer").textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function renderExamQuestion() {
    if (!examState) return;
    const { items, answers, currentIdx } = examState;
    const item = items[currentIdx];
    const chosen = answers[currentIdx];

    $("#examAnsweredCount").textContent = Object.keys(answers).length;
    $("#examPalette").innerHTML = items.map((_, i) => {
      let cls = "q-dot";
      if (i === currentIdx) cls += " current";
      else if (answers[i]) cls += " answered";
      return `<button type="button" class="${cls}" data-eidx="${i}">${i + 1}</button>`;
    }).join("");

    $("#examQTag").textContent = `Câu ${currentIdx + 1} / ${items.length}`;
    $("#examQChap").textContent = item.q.chapterTitle;
    $("#examQStem").textContent = item.q.q;
    $("#examQOptions").innerHTML = item.displayOpts.map((opt) => {
      const sel = chosen && chosen.displayKey === opt.key ? " selected" : "";
      return `<button type="button" class="option-btn${sel}" data-ekey="${opt.key}" data-eorig="${opt.origKey}">
        <span class="option-key">${opt.key}</span>
        <span>${escapeHtml(opt.text)}</span>
      </button>`;
    }).join("");

    $("#btnExamPrev").disabled = currentIdx === 0;
    $("#btnExamNext").disabled = currentIdx >= items.length - 1;
  }

  function submitMockExam(autoTimeUp = false) {
    if (!examState) return;
    clearInterval(examTimerHandle);
    stopSpeech();

    const { items, answers } = examState;
    let correctCount = 0;
    const wrongIds = [];
    const reviewHtml = items.map((item, idx) => {
      const chosen = answers[idx];
      const isRight = chosen && chosen.origKey === item.q.ans;
      if (chosen) recordAttempt(item.q.id, isRight);
      if (isRight) {
        correctCount += 1;
      } else {
        wrongIds.push(item.q.id);
        state.mistakes[item.q.id] = (state.mistakes[item.q.id] || 0) + 1;
      }
      const correctDisp = item.displayOpts.find((o) => o.origKey === item.q.ans);
      const statusBadge = isRight
        ? `<span class="tag success">✅ Đúng</span>`
        : chosen
          ? `<span class="tag danger">❌ Sai (Chọn ${chosen.displayKey})</span>`
          : `<span class="tag warn">⚠️ Bỏ trống</span>`;

      return `<div class="search-result-card">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px">
          <span class="tag primary">Câu ${idx + 1} • ${escapeHtml(item.q.chapterTitle)}</span>
          ${statusBadge}
        </div>
        <div style="font-weight:700;margin-bottom:8px">${highlightKeywords(item.q.q, item.q.qKeywords)}</div>
        <div style="font-size:0.92rem;color:var(--success);font-weight:700;margin-bottom:6px">
          Đáp án đúng (${correctDisp ? correctDisp.key : item.q.ans}): ${highlightKeywords(item.q.options[item.q.ans], item.q.aKeywords)}
        </div>
        <div style="font-size:0.84rem;color:var(--text-muted)">💡 ${escapeHtml(item.q.memoryHook)}</div>
      </div>`;
    }).join("");

    saveState();
    updateGlobalStats();

    const score10 = ((correctCount / items.length) * 10).toFixed(2).replace(/\.00$/, "");
    $("#examScoreDisplay").textContent = `${score10} / 10`;
    $("#examResultEmoji").textContent = parseFloat(score10) >= 8 ? "🏆" : parseFloat(score10) >= 5 ? "👏" : "📚";
    $("#examSummaryText").textContent = `${autoTimeUp ? "Hết giờ! " : ""}Bạn trả lời đúng ${correctCount} / ${items.length} câu (${Math.round((correctCount / items.length) * 100)}%).`;
    $("#examReviewList").innerHTML = reviewHtml;
    $("#btnExamRetryWrong").classList.toggle("hidden", wrongIds.length === 0);

    $("#examActiveWrap").classList.add("hidden");
    $("#examResultWrap").classList.remove("hidden");

    if (state.tutorMode) {
      speakTutorClip("exam_done", `Bạn đã hoàn thành bài thi thử với số điểm ${score10} trên 10.`);
    }
  }

  // -------------------- Flashcard & Speed Match --------------------
  function refreshFlashcardList() {
    const deck = $("#fcDeckSelect").value;
    const chap = $("#fcChapterSelect").value;
    let list = getDeckQuestions(deck);
    if (chap !== "all") {
      list = list.filter((q) => `${q.deck}:${q.chapter}` === chap);
    }
    fcList = list;
    fcIdx = 0;
    renderFlashcard();
  }

  function renderFlashcard() {
    if (!fcList.length) return;
    const q = fcList[fcIdx];
    const fcEl = $("#flashcardEl");
    fcEl.classList.remove("flipped");
    $("#fcProgressTag").textContent = `Thẻ ${fcIdx + 1} / ${fcList.length}`;
    $("#fcFrontText").innerHTML = highlightKeywords(q.q, q.qKeywords);
    $("#fcAnsBadge").textContent = `Đáp án ${q.ans}`;
    $("#fcBackAnswer").innerHTML = highlightKeywords(q.options[q.ans], q.aKeywords);
    $("#fcBackHook").innerHTML = `<div>💡 <strong>Mẹo ghi nhớ:</strong> ${escapeHtml(q.memoryHook)}</div>` +
      (q.trapHint ? `<div style="margin-top:6px;color:var(--warn)">⚠️ ${escapeHtml(q.trapHint)}</div>` : "");
    $("#btnFcPrev").disabled = fcIdx === 0;
    $("#btnFcNext").disabled = fcIdx >= fcList.length - 1;
  }

  function startMatchGame() {
    clearInterval(matchTimerHandle);
    const deck = $("#fcDeckSelect").value;
    const chap = $("#fcChapterSelect").value;
    let pool = getDeckQuestions(deck);
    if (chap !== "all") pool = pool.filter((q) => `${q.deck}:${q.chapter}` === chap);
    // Prefer questions whose correct answers are distinct & not "Tất cả A, B, C"
    const cleanPool = pool.filter((q) => !/tất cả|cả a|cả ba/i.test(q.options[q.ans]));
    const source = cleanPool.length >= 6 ? cleanPool : pool;
    const chosen = shuffleArray(source).slice(0, Math.min(6, source.length));

    matchState = {
      left: shuffleArray(chosen.map((q) => ({ id: q.id, text: q.q, kws: q.qKeywords }))),
      right: shuffleArray(chosen.map((q) => ({ id: q.id, text: q.options[q.ans], kws: q.aKeywords }))),
      selectedLeft: null,
      matchedIds: new Set(),
      score: 0,
      seconds: 60,
    };
    renderMatchBoard();
    matchTimerHandle = setInterval(() => {
      if (!matchState) return;
      matchState.seconds -= 1;
      $("#matchTimerTag").textContent = `⏱️ ${Math.max(0, matchState.seconds)}s`;
      if (matchState.seconds <= 0) {
        clearInterval(matchTimerHandle);
        showToast(`Hết giờ! Bạn đạt ${matchState.score} điểm.`);
      }
    }, 1000);
  }

  function renderMatchBoard() {
    if (!matchState) return;
    $("#matchScoreTag").textContent = `Điểm: ${matchState.score}`;
    $("#matchTimerTag").textContent = `⏱️ ${matchState.seconds}s`;
    $("#matchLeftCol").innerHTML = matchState.left.map((item) => {
      let cls = "match-item";
      if (matchState.matchedIds.has(item.id)) cls += " matched";
      else if (matchState.selectedLeft === item.id) cls += " selected";
      return `<button type="button" class="${cls}" data-mleft="${item.id}">${highlightKeywords(item.text, item.kws)}</button>`;
    }).join("");

    $("#matchRightCol").innerHTML = matchState.right.map((item) => {
      let cls = "match-item";
      if (matchState.matchedIds.has(item.id)) cls += " matched";
      return `<button type="button" class="${cls}" data-mright="${item.id}">${highlightKeywords(item.text, item.kws)}</button>`;
    }).join("");
  }

  // -------------------- Cheat Sheet, Analytics, Search --------------------
  function renderCheatSheet(quoteFilter = "") {
    $("#csTrapsContainer").innerHTML = CHEATSHEET.traps.map((t) => `
      <div class="note-callout" style="background:var(--bg-soft);border-color:var(--border-strong)">
        <div style="font-weight:800;margin-bottom:6px;color:var(--primary-text)">⚠️ ${escapeHtml(t.title)}</div>
        <ul style="margin:0;padding-left:18px">${t.compare.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>
      </div>
    `).join("");

    $("#csMilestonesBody").innerHTML = CHEATSHEET.milestones.map((m) => `
      <tr>
        <td><strong>${escapeHtml(m.year)}</strong></td>
        <td><strong>${escapeHtml(m.event)}</strong></td>
        <td>${escapeHtml(m.detail)}</td>
      </tr>
    `).join("");

    const qNorm = stripDiacritics(quoteFilter.trim());
    const quotes = CHEATSHEET.quotes.filter((item) =>
      !qNorm || stripDiacritics(`${item.author} ${item.quote}`).includes(qNorm)
    );
    $("#csQuotesBody").innerHTML = quotes.map((q) => `
      <tr>
        <td><strong>${escapeHtml(q.author)}</strong></td>
        <td>“${escapeHtml(q.quote)}”</td>
      </tr>
    `).join("");
  }

  function renderAnalytics() {
    const chaps = getChaptersForDeck("book").concat(getChaptersForDeck("phat"));
    let weakest = null;
    $("#chapterHeatmap").innerHTML = chaps.map((c) => {
      const qs = getDeckQuestions(c.deck).filter((q) => `${q.deck}:${q.chapter}` === c.key);
      let attempted = 0;
      let correct = 0;
      let totalTry = 0;
      for (const q of qs) {
        const r = state.srs[q.id];
        if (r && (r.correct > 0 || r.wrong > 0)) {
          attempted += 1;
          correct += r.correct;
          totalTry += r.correct + r.wrong;
        }
      }
      const covPct = Math.round((attempted / qs.length) * 100);
      const accPct = totalTry ? Math.round((correct / totalTry) * 100) : 0;
      if (!weakest || accPct < weakest.accPct || (accPct === weakest.accPct && covPct < weakest.covPct)) {
        weakest = { key: c.key, deck: c.deck, title: c.title, accPct, covPct };
      }
      return `<div>
        <div style="display:flex;justify-content:space-between;font-size:0.86rem;font-weight:700;margin-bottom:4px">
          <span>${c.deck === "book" ? "📘" : "📙"} ${escapeHtml(c.title)}</span>
          <span>Phủ ${covPct}% (${attempted}/${qs.length}) • Đúng ${accPct}%</span>
        </div>
        <div class="progress-track"><div class="progress-fill" style="width:${covPct}%"></div></div>
      </div>`;
    }).join("");
    $("#chapterHeatmap").dataset.weakestKey = weakest ? weakest.key : "";
    $("#chapterHeatmap").dataset.weakestDeck = weakest ? weakest.deck : "book";
    $("#dailyGoalInput").value = state.dailyGoal;
  }

  function renderSearch() {
    const rawQ = $("#searchInput").value.trim();
    const deckFilter = $("#searchDeckFilter").value;
    const pool = getDeckQuestions(deckFilter);
    const normQ = stripDiacritics(rawQ);
    const matches = normQ
      ? pool.filter((q) => stripDiacritics(`${q.q} ${Object.values(q.options).join(" ")}`).includes(normQ))
      : pool.slice(0, 30);

    $("#searchCountInfo").textContent = normQ
      ? `Tìm thấy ${matches.length} câu khớp với "${rawQ}" (hiển thị tối đa 60 kết quả đầu).`
      : `Nhập từ khóa để tra nhanh trong ${pool.length} câu. Đang hiển thị 30 câu đầu tiên.`;

    const shown = matches.slice(0, 60);
    $("#searchResults").innerHTML = shown.map((q) => {
      const kws = rawQ ? [rawQ, ...(q.qKeywords || [])] : q.qKeywords;
      return `<div class="search-result-card">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px">
          <span class="tag primary">${escapeHtml(q.chapterTitle)} • Câu ${q.num}</span>
          <button type="button" class="mini-pill" data-speak-id="${q.id}">🔊 Đọc câu này</button>
        </div>
        <div style="font-weight:700;margin-bottom:8px">${highlightKeywords(q.q, kws)}</div>
        <div style="font-size:0.92rem;color:var(--success);font-weight:700;margin-bottom:4px">
          ✅ Đáp án ${q.ans}: ${highlightKeywords(q.options[q.ans], q.aKeywords)}
        </div>
        <div style="font-size:0.84rem;color:var(--text-muted)">💡 ${escapeHtml(q.memoryHook)}</div>
      </div>`;
    }).join("");
  }

  // -------------------- Tabs & Deep Link --------------------
  function switchTab(tabName) {
    $$(".nav-tab").forEach((btn) => btn.classList.toggle("active", btn.dataset.tab === tabName));
    $$(".tab-panel").forEach((sec) => sec.classList.toggle("hidden", sec.id !== `tab-${tabName}`));
    if (tabName === "analytics") renderAnalytics();
    if (tabName === "search") renderSearch();
    if (tabName === "cheatsheet") renderCheatSheet($("#csQuoteFilter").value);
    if (tabName === "flashcard") renderFlashcard();
  }

  function applyUrlParams() {
    const params = new URLSearchParams(window.location.search);
    if (params.has("deck") && ["book", "phat", "all"].includes(params.get("deck"))) {
      state.deck = params.get("deck");
    }
    if (params.has("ch")) {
      state.chapter = params.get("ch");
    }
    if (params.has("tab") && ["study", "exam", "flashcard", "cheatsheet", "analytics", "search"].includes(params.get("tab"))) {
      switchTab(params.get("tab"));
    }
  }

  // -------------------- Event Bindings --------------------
  function bindEvents() {
    // Tabs
    $$(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // Global controls
    $("#btnTutorGlobal").addEventListener("click", () => {
      state.tutorMode = !state.tutorMode;
      saveState();
      updateTutorUI();
      if (state.tutorMode) {
        const persona = TUTOR_PERSONAS[state.personaIdx];
        speakTutorClip("welcome", `Xin chào! ${persona.label} đã sẵn sàng đồng hành kèm một một cùng bạn.`);
      } else {
        stopSpeech();
      }
    });

    $("#btnPersona").addEventListener("click", () => {
      state.personaIdx = (state.personaIdx + 1) % TUTOR_PERSONAS.length;
      saveState();
      updateTutorUI();
      const persona = TUTOR_PERSONAS[state.personaIdx];
      speakTutorClip("welcome", `Xin chào, mình là ${persona.label}.`);
    });

    $("#btnSpeed").addEventListener("click", () => {
      state.speedIdx = (state.speedIdx + 1) % SPEED_OPTIONS.length;
      saveState();
      updateTutorUI();
      showToast(`Tốc độ đọc: ${SPEED_OPTIONS[state.speedIdx]}x`);
    });

    $("#btnAutoReadQ").addEventListener("click", () => {
      state.autoReadQ = !state.autoReadQ;
      saveState();
      updateTutorUI();
    });

    $("#btnReadOptions").addEventListener("click", () => {
      state.readOptions = !state.readOptions;
      saveState();
      updateTutorUI();
    });

    $("#btnStopSpeech").addEventListener("click", stopSpeech);

    $("#btnTheme").addEventListener("click", () => {
      state.theme = state.theme === "light" ? "dark" : "light";
      saveState();
      applyThemeAndFont();
    });

    $("#btnFontInc").addEventListener("click", () => {
      state.fontScale = Math.min(1.25, Math.round((state.fontScale + 0.05) * 100) / 100);
      saveState();
      applyThemeAndFont();
    });

    $("#btnFontDec").addEventListener("click", () => {
      state.fontScale = Math.max(0.85, Math.round((state.fontScale - 0.05) * 100) / 100);
      saveState();
      applyThemeAndFont();
    });

    $("#btnShareLink").addEventListener("click", async () => {
      const url = new URL(window.location.href);
      url.searchParams.set("deck", state.deck);
      url.searchParams.set("ch", state.chapter);
      try {
        await navigator.clipboard.writeText(url.toString());
        showToast("Đã sao chép link chia sẻ bài ôn hiện tại!");
      } catch {
        showToast("Link: " + url.toString());
      }
    });

    // Pomodoro timer
    $("#btnPomodoro").addEventListener("click", (e) => {
      if (e.shiftKey) {
        clearInterval(pomoHandle);
        pomoHandle = null;
        pomoSeconds = 25 * 60;
        $("#btnPomodoro").classList.remove("running");
        $("#pomodoroDisplay").textContent = "25:00";
        showToast("Đã đặt lại Pomodoro 25:00");
        return;
      }
      if (pomoHandle) {
        clearInterval(pomoHandle);
        pomoHandle = null;
        $("#btnPomodoro").classList.remove("running");
      } else {
        $("#btnPomodoro").classList.add("running");
        pomoHandle = setInterval(() => {
          pomoSeconds -= 1;
          if (pomoSeconds <= 0) {
            clearInterval(pomoHandle);
            pomoHandle = null;
            pomoSeconds = 25 * 60;
            $("#btnPomodoro").classList.remove("running");
            playChime("correct");
            showToast("Hết phiên Pomodoro 25 phút! Nghỉ mắt 5 phút nhé.");
          }
          const m = Math.floor(pomoSeconds / 60);
          const s = pomoSeconds % 60;
          $("#pomodoroDisplay").textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
        }, 1000);
      }
    });

    // Study sidebar filters
    $("#deckSelect").addEventListener("change", (e) => {
      state.deck = e.target.value;
      state.chapter = "all";
      populateChapterDropdown($("#chapterSelect"), state.deck);
      saveState();
      rebuildStudyList();
    });

    $("#chapterSelect").addEventListener("change", (e) => {
      state.chapter = e.target.value;
      saveState();
      rebuildStudyList();
    });

    $("#filterModeSelect").addEventListener("change", (e) => {
      state.filterMode = e.target.value;
      saveState();
      rebuildStudyList();
    });

    $("#chkKwQuestion").addEventListener("change", (e) => {
      state.kwQuestion = e.target.checked;
      saveState();
      renderStudyQuestion();
    });

    $("#chkCramMode").addEventListener("change", (e) => {
      state.cramMode = e.target.checked;
      saveState();
      renderStudyQuestion();
    });

    $("#chkShuffleOpts").addEventListener("change", (e) => {
      state.shuffleOpts = e.target.checked;
      shuffledOptCache = {};
      saveState();
      renderStudyQuestion();
    });

    $("#chkShuffleQs").addEventListener("change", (e) => {
      state.shuffleQs = e.target.checked;
      saveState();
      rebuildStudyList();
    });

    $("#btnResetSession").addEventListener("click", () => {
      sessionAnswers = {};
      shuffledOptCache = {};
      studyIdx = 0;
      renderStudyQuestion();
      showToast("Đã làm mới lượt ôn hiện tại!");
    });

    $("#btnClearFilter").addEventListener("click", () => {
      state.filterMode = "all";
      $("#filterModeSelect").value = "all";
      saveState();
      rebuildStudyList();
    });

    // Study palette & options
    $("#studyPalette").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-idx]");
      if (!btn) return;
      stopSpeech();
      studyIdx = parseInt(btn.dataset.idx, 10);
      renderStudyQuestion();
    });

    $("#qOptions").addEventListener("click", (e) => {
      const btn = e.target.closest(".option-btn");
      if (!btn || btn.disabled) return;
      handleSelectStudyOption(btn.dataset.key, btn.dataset.orig);
    });

    $("#btnSpeakQuestion").addEventListener("click", () => {
      const q = studyList[studyIdx];
      if (q) speakQuestion(q, getDisplayOptions(q));
    });

    $("#btnSpeakAnswer").addEventListener("click", () => {
      const q = studyList[studyIdx];
      if (!q) return;
      const disp = getDisplayOptions(q).find((o) => o.origKey === q.ans);
      const letter = disp ? disp.key : q.ans;
      const persona = TUTOR_PERSONAS[state.personaIdx] || TUTOR_PERSONAS[0];
      playAudioSequence([
        { src: `audio/tutor/opt_${letter}_${persona.id}.mp3`, fallbackText: `Đáp án đúng là ${letter}.` },
        { src: `audio/a/${q.id}.mp3`, fallbackText: q.options[q.ans] },
      ]);
    });

    $("#btnBookmark").addEventListener("click", () => {
      const q = studyList[studyIdx];
      if (!q) return;
      if (state.bookmarks[q.id]) delete state.bookmarks[q.id];
      else state.bookmarks[q.id] = true;
      saveState();
      updateGlobalStats();
      renderStudyQuestion();
    });

    $$(".srs-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const q = studyList[studyIdx];
        if (q) applySrsQuality(q.id, parseInt(btn.dataset.srs, 10));
      });
    });

    $("#btnPrevQ").addEventListener("click", () => moveStudyQuestion(-1));
    $("#btnNextQ").addEventListener("click", () => moveStudyQuestion(1));

    // Exam events
    $("#examDeck").addEventListener("change", initExamDropdowns);
    $("#btnStartExam").addEventListener("click", startMockExam);
    $("#btnSubmitExam").addEventListener("click", () => submitMockExam(false));
    $("#btnExamPrev").addEventListener("click", () => {
      if (examState && examState.currentIdx > 0) {
        examState.currentIdx -= 1;
        renderExamQuestion();
      }
    });
    $("#btnExamNext").addEventListener("click", () => {
      if (examState && examState.currentIdx < examState.items.length - 1) {
        examState.currentIdx += 1;
        renderExamQuestion();
      }
    });
    $("#btnExamQuit").addEventListener("click", () => {
      clearInterval(examTimerHandle);
      examState = null;
      $("#examActiveWrap").classList.add("hidden");
      $("#examSetupCard").classList.remove("hidden");
    });
    $("#examPalette").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-eidx]");
      if (!btn || !examState) return;
      examState.currentIdx = parseInt(btn.dataset.eidx, 10);
      renderExamQuestion();
    });
    $("#examQOptions").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-ekey]");
      if (!btn || !examState) return;
      examState.answers[examState.currentIdx] = { displayKey: btn.dataset.ekey, origKey: btn.dataset.eorig };
      renderExamQuestion();
    });
    $("#btnExamSpeak").addEventListener("click", () => {
      if (!examState) return;
      const item = examState.items[examState.currentIdx];
      speakQuestion(item.q, item.displayOpts);
    });
    $("#btnExamNew").addEventListener("click", () => {
      $("#examResultWrap").classList.add("hidden");
      $("#examSetupCard").classList.remove("hidden");
    });
    $("#btnExamRetryWrong").addEventListener("click", () => {
      state.deck = "all";
      state.chapter = "all";
      state.filterMode = "mistakes";
      $("#deckSelect").value = "all";
      populateChapterDropdown($("#chapterSelect"), "all");
      $("#filterModeSelect").value = "mistakes";
      saveState();
      rebuildStudyList();
      switchTab("study");
    });

    // Flashcard & Match events
    $("#fcDeckSelect").addEventListener("change", () => {
      populateChapterDropdown($("#fcChapterSelect"), $("#fcDeckSelect").value);
      refreshFlashcardList();
      if (!$("#matchStage").classList.contains("hidden")) startMatchGame();
    });
    $("#fcChapterSelect").addEventListener("change", () => {
      refreshFlashcardList();
      if (!$("#matchStage").classList.contains("hidden")) startMatchGame();
    });
    $("#btnModeFlash").addEventListener("click", () => {
      clearInterval(matchTimerHandle);
      $("#btnModeFlash").classList.add("btn-primary");
      $("#btnModeMatch").classList.remove("btn-primary");
      $("#flashcardStage").classList.remove("hidden");
      $("#matchStage").classList.add("hidden");
    });
    $("#btnModeMatch").addEventListener("click", () => {
      $("#btnModeMatch").classList.add("btn-primary");
      $("#btnModeFlash").classList.remove("btn-primary");
      $("#flashcardStage").classList.add("hidden");
      $("#matchStage").classList.remove("hidden");
      startMatchGame();
    });
    $("#flashcardEl").addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      $("#flashcardEl").classList.toggle("flipped");
    });
    $("#btnFcSpeak").addEventListener("click", (e) => {
      e.stopPropagation();
      const q = fcList[fcIdx];
      if (q) playAudioSequence([{ src: `audio/q/${q.id}.mp3`, fallbackText: q.q }]);
    });
    $("#btnFcSpeakBack").addEventListener("click", (e) => {
      e.stopPropagation();
      const q = fcList[fcIdx];
      const persona = TUTOR_PERSONAS[state.personaIdx] || TUTOR_PERSONAS[0];
      if (q) {
        playAudioSequence([
          { src: `audio/tutor/opt_${q.ans}_${persona.id}.mp3`, fallbackText: `Đáp án ${q.ans}.` },
          { src: `audio/a/${q.id}.mp3`, fallbackText: q.options[q.ans] },
        ]);
      }
    });
    $("#btnFcPrev").addEventListener("click", () => {
      if (fcIdx > 0) { fcIdx -= 1; renderFlashcard(); }
    });
    $("#btnFcNext").addEventListener("click", () => {
      if (fcIdx < fcList.length - 1) { fcIdx += 1; renderFlashcard(); }
    });
    $("#btnFcForgot").addEventListener("click", () => {
      const q = fcList[fcIdx];
      if (q) applySrsQuality(q.id, 0);
      if (fcIdx < fcList.length - 1) { fcIdx += 1; renderFlashcard(); }
    });
    $("#btnFcRemembered").addEventListener("click", () => {
      const q = fcList[fcIdx];
      if (q) applySrsQuality(q.id, 5);
      if (fcIdx < fcList.length - 1) { fcIdx += 1; renderFlashcard(); }
    });

    $("#btnMatchRestart").addEventListener("click", startMatchGame);
    $("#matchLeftCol").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-mleft]");
      if (!btn || !matchState) return;
      matchState.selectedLeft = btn.dataset.mleft;
      renderMatchBoard();
    });
    $("#matchRightCol").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-mright]");
      if (!btn || !matchState || !matchState.selectedLeft) return;
      const rightId = btn.dataset.mright;
      if (rightId === matchState.selectedLeft) {
        matchState.matchedIds.add(rightId);
        matchState.selectedLeft = null;
        matchState.score += 10;
        playChime("correct");
        renderMatchBoard();
        if (matchState.matchedIds.size === matchState.left.length) {
          clearInterval(matchTimerHandle);
          showToast(`🎉 Tuyệt vời! Bạn ghép xong toàn bộ đạt ${matchState.score} điểm!`);
          if (state.tutorMode) speakTutorClip("match_done", "Chúc mừng bạn đã ghép chính xác toàn bộ các cặp từ khóa!");
        }
      } else {
        matchState.score = Math.max(0, matchState.score - 2);
        playChime("wrong");
        btn.classList.add("error");
        setTimeout(() => btn.classList.remove("error"), 350);
        $("#matchScoreTag").textContent = `Điểm: ${matchState.score}`;
      }
    });

    // Cheat Sheet quote filter
    $("#csQuoteFilter").addEventListener("input", (e) => renderCheatSheet(e.target.value));

    // Analytics & Data
    $("#btnSaveGoal").addEventListener("click", () => {
      const val = Math.min(300, Math.max(5, parseInt($("#dailyGoalInput").value, 10) || 30));
      state.dailyGoal = val;
      saveState();
      updateGlobalStats();
      showToast(`Đã cập nhật mục tiêu ${val} câu/ngày!`);
    });
    $("#btnDrillMistakes").addEventListener("click", () => {
      state.deck = "all";
      state.chapter = "all";
      state.filterMode = "mistakes";
      $("#deckSelect").value = "all";
      populateChapterDropdown($("#chapterSelect"), "all");
      $("#filterModeSelect").value = "mistakes";
      saveState();
      rebuildStudyList();
      switchTab("study");
    });
    $("#btnDrillWeakestChap").addEventListener("click", () => {
      const hm = $("#chapterHeatmap");
      const weakDeck = hm.dataset.weakestDeck || "book";
      const weakKey = hm.dataset.weakestKey || "all";
      state.deck = weakDeck;
      state.chapter = weakKey;
      state.filterMode = "all";
      $("#deckSelect").value = weakDeck;
      populateChapterDropdown($("#chapterSelect"), weakDeck);
      $("#chapterSelect").value = weakKey;
      $("#filterModeSelect").value = "all";
      saveState();
      rebuildStudyList();
      switchTab("study");
    });
    $("#btnExportProgress").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `cnxhkh-tien-do-${todayStr()}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      showToast("Đã tải xuống file sao lưu tiến độ!");
    });
    $("#inpImportProgress").addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const imported = JSON.parse(reader.result);
          state = Object.assign(defaultState(), imported);
          saveState();
          initUI();
          showToast("Đã khôi phục tiến độ thành công!");
        } catch {
          showToast("File JSON không hợp lệ!");
        }
      };
      reader.readAsText(file);
    });
    $("#btnResetAllProgress").addEventListener("click", () => {
      if (!confirm("Bạn có chắc chắn muốn xóa toàn bộ tiến độ, điểm và sổ tay câu sai?")) return;
      localStorage.removeItem(STORAGE_KEY);
      state = defaultState();
      sessionAnswers = {};
      initUI();
      showToast("Đã đặt lại toàn bộ dữ liệu học tập.");
    });

    // Search
    $("#searchInput").addEventListener("input", renderSearch);
    $("#searchDeckFilter").addEventListener("change", renderSearch);
    $("#searchResults").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-speak-id]");
      if (!btn) return;
      const q = ALL_QS.find((x) => x.id === btn.dataset.speakId);
      const persona = TUTOR_PERSONAS[state.personaIdx] || TUTOR_PERSONAS[0];
      if (q) {
        playAudioSequence([
          { src: `audio/q/${q.id}.mp3`, fallbackText: q.q },
          { src: `audio/tutor/opt_${q.ans}_${persona.id}.mp3`, fallbackText: `Đáp án đúng là ${q.ans}.` },
          { src: `audio/a/${q.id}.mp3`, fallbackText: q.options[q.ans] },
        ]);
      }
    });

    // Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
      const studyActive = !$("#tab-study").classList.contains("hidden");
      const fcActive = !$("#tab-flashcard").classList.contains("hidden") && !$("#flashcardStage").classList.contains("hidden");

      if (studyActive) {
        if (e.key === "ArrowRight") moveStudyQuestion(1);
        else if (e.key === "ArrowLeft") moveStudyQuestion(-1);
        else if (e.key.toLowerCase() === "s") {
          const q = studyList[studyIdx];
          if (q) speakQuestion(q, getDisplayOptions(q));
        } else if (["1", "2", "3", "4", "a", "b", "c", "d"].includes(e.key.toLowerCase())) {
          const idxMap = { "1": 0, "a": 0, "2": 1, "b": 1, "3": 2, "c": 2, "4": 3, "d": 3 };
          const btns = $$("#qOptions .option-btn");
          const target = btns[idxMap[e.key.toLowerCase()]];
          if (target && !target.disabled) target.click();
        }
      } else if (fcActive) {
        if (e.code === "Space") {
          e.preventDefault();
          $("#flashcardEl").classList.toggle("flipped");
        } else if (e.key === "ArrowRight" && fcIdx < fcList.length - 1) {
          fcIdx += 1;
          renderFlashcard();
        } else if (e.key === "ArrowLeft" && fcIdx > 0) {
          fcIdx -= 1;
          renderFlashcard();
        }
      }
    });
  }

  function initUI() {
    applyThemeAndFont();
    updateTutorUI();
    updateGlobalStats();

    $("#deckSelect").value = state.deck;
    populateChapterDropdown($("#chapterSelect"), state.deck);
    if (Array.from($("#chapterSelect").options).some((o) => o.value === state.chapter)) {
      $("#chapterSelect").value = state.chapter;
    } else {
      state.chapter = "all";
    }
    $("#filterModeSelect").value = state.filterMode;
    $("#chkKwQuestion").checked = state.kwQuestion;
    $("#chkCramMode").checked = state.cramMode;
    $("#chkShuffleOpts").checked = state.shuffleOpts;
    $("#chkShuffleQs").checked = state.shuffleQs;

    populateChapterDropdown($("#examChapter"), $("#examDeck").value);
    populateChapterDropdown($("#fcChapterSelect"), $("#fcDeckSelect").value);

    rebuildStudyList();
    refreshFlashcardList();
    renderCheatSheet();
  }

  applyUrlParams();
  bindEvents();
  initUI();
})();
