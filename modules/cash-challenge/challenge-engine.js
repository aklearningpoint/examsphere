import { auth, db, doc, getDoc, setDoc, collection, getDocs, query, orderBy, limit, provider, signInWithPopup } from "../../core/firebase-config.js";

let activeChallenge = null;
let quizState = {
  index: 0,
  answers: {},
  submitted: false
};

// IST Date & Hour helper
function getISTNow() {
  const now = new Date();
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utc + 5.5 * 3600000);
}

function getTodayIST() {
  const ist = getISTNow();
  const y = ist.getFullYear();
  const m = String(ist.getMonth() + 1).padStart(2, "0");
  const d = String(ist.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getISTHour() {
  return getISTNow().getHours();
}

// Flexible question normalizer (handles common JSON field names)
function normalizeQuestion(q, idx) {
  const text = q.q_en || q.question_en || q.question || q.q || `Question ${idx + 1}`;
  const textHi = q.q_hi || q.question_hi || "";
  const options = Array.isArray(q.options) ? q.options : (Array.isArray(q.opts) ? q.opts : ["A", "B", "C", "D"]);
  let ans = q.ans ?? q.answer ?? q.correctIndex ?? q.correct ?? 0;
  if (typeof ans === "string") {
    const upper = ans.trim().toUpperCase();
    const map = { A: 0, B: 1, C: 2, D: 3 };
    if (upper in map) ans = map[upper];
    else {
      const parsed = parseInt(ans, 10);
      ans = Number.isNaN(parsed) ? 0 : parsed;
    }
  }
  return { text, textHi, options, ans: Number(ans) };
}

// Pick 10 deterministic questions from today's news
function pickTenQuestions(questions) {
  const list = Array.isArray(questions) ? questions.slice() : [];
  if (list.length <= 10) return list.map(normalizeQuestion);
  // Deterministic shuffle based on date string so all users get same 10 Qs
  return list.slice(0, 10).map(normalizeQuestion);
}

// Fetch today's feed & count active published days for 10-day cycle
async function fetchChallengeData() {
  const todayKey = getTodayIST();
  const q = query(collection(db, "daily_feed"), orderBy("date", "desc"), limit(30));
  const snap = await getDocs(q);

  if (snap.empty) return null;

  const docs = snap.docs.map(d => d.data());
  const publishedDates = docs.map(d => d.date).filter(Boolean).sort(); // oldest -> newest
  const todayDoc = docs.find(d => d.date === todayKey) || null;

  // Cycle day counts ONLY published news days (1 to 10)
  const totalPublished = publishedDates.length;
  const cycleDay = totalPublished > 0 ? ((totalPublished - 1) % 10) + 1 : 0;
  const isFinaleDay = totalPublished > 0 && cycleDay === 10;

  return {
    todayKey,
    todayDoc,
    totalPublished,
    cycleDay,
    isFinaleDay,
    questions: todayDoc ? pickTenQuestions(todayDoc.questions || []) : []
  };
}

function getWindowStatus() {
  const hour = getISTHour();
  if (hour < 12) return "BEFORE_OPEN";   // Before 12:00 PM IST
  if (hour >= 23) return "CLOSED";       // After 11:00 PM IST
  return "LIVE";                         // 12:00 PM – 10:59 PM IST
}

function ensureModalExists() {
  if (document.getElementById("cash-challenge-modal")) return;
  const modal = document.createElement("div");
  modal.id = "cash-challenge-modal";
  modal.className = "hidden fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-end sm:items-center justify-center";
  modal.innerHTML = `
    <div class="bg-white dark:bg-slate-900 w-full max-w-xl rounded-t-3xl sm:rounded-3xl p-5 max-h-[90vh] overflow-y-auto border-t sm:border border-slate-200 dark:border-slate-800">
      <div class="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3 mb-3">
        <div>
          <span class="px-2 py-0.5 rounded bg-amber-400 text-slate-950 text-[10px] font-extrabold uppercase">Daily 10-Q Cash Challenge</span>
          <h3 id="cc-modal-title" class="font-extrabold text-sm text-slate-900 dark:text-white mt-1">Challenge</h3>
        </div>
        <button onclick="document.getElementById('cash-challenge-modal').classList.add('hidden')" class="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 font-bold text-slate-600 dark:text-slate-300">✕</button>
      </div>
      <div id="cc-modal-body"></div>
    </div>
  `;
  document.body.appendChild(modal);
}

window.openCashChallengeQuiz = async function() {
  ensureModalExists();
  if (!activeChallenge || !activeChallenge.questions.length) {
    return alert("Today's news questions are not published yet. Check back soon!");
  }

  const winStatus = getWindowStatus();
  if (winStatus === "BEFORE_OPEN") {
    return alert("Today's challenge opens at 12:00 PM IST. Set a reminder and come back!");
  }
  if (winStatus === "CLOSED") {
    return window.openCashChallengeLeaderboard();
  }

  let user = auth.currentUser;
  if (!user) {
    try {
      const res = await signInWithPopup(auth, provider);
      user = res.user;
    } catch {
      return alert("Please sign in with Google to participate in the Cash Challenge.");
    }
  }

  // Check if user already attempted today
  const attemptRef = doc(db, "cash_challenge_entries", `${activeChallenge.todayKey}_${user.uid}`);
  const attemptSnap = await getDoc(attemptRef);
  if (attemptSnap.exists()) {
    return window.openCashChallengeLeaderboard();
  }

  quizState = { index: 0, answers: {}, submitted: false };
  renderQuizBody();
  document.getElementById("cc-modal-title").innerText = `Day ${activeChallenge.cycleDay}/10 • ${activeChallenge.todayKey}`;
  document.getElementById("cash-challenge-modal").classList.remove("hidden");
};

function renderQuizBody() {
  const body = document.getElementById("cc-modal-body");
  const qs = activeChallenge.questions;
  const q = qs[quizState.index];
  const selected = quizState.answers[quizState.index];

  body.innerHTML = `
    <div class="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-3">
      <span>Question <strong>${quizState.index + 1}</strong> of ${qs.length}</span>
      <span>Closes at 11:00 PM IST</span>
    </div>
    <div class="bg-slate-50 dark:bg-slate-800/70 rounded-2xl p-4 border border-slate-200 dark:border-slate-700 mb-3">
      <p class="font-bold text-slate-900 dark:text-white text-sm leading-snug">${q.text}</p>
      ${q.textHi ? `<p class="text-xs text-slate-600 dark:text-slate-300 mt-1.5">${q.textHi}</p>` : ""}
    </div>
    <div class="space-y-2 mb-4">
      ${q.options.map((opt, oi) => `
        <button onclick="window.selectCashAnswer(${oi})" class="w-full text-left px-4 py-3 rounded-xl border text-xs sm:text-sm font-medium transition ${
          selected === oi
            ? "bg-amber-400/25 border-amber-400 text-slate-900 dark:text-white font-bold"
            : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
        }">
          ${String.fromCharCode(65 + oi)}. ${opt}
        </button>
      `).join("")}
    </div>
    <div class="flex gap-2">
      <button onclick="window.prevCashQuestion()" ${quizState.index === 0 ? "disabled" : ""} class="flex-1 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold disabled:opacity-40">← Prev</button>
      ${quizState.index === qs.length - 1
        ? `<button onclick="window.submitCashChallenge()" class="flex-1 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-extrabold">Submit & Save Rank</button>`
        : `<button onclick="window.nextCashQuestion()" class="flex-1 py-2.5 rounded-xl bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-extrabold">Next →</button>`
      }
    </div>
  `;
}

window.selectCashAnswer = function(oi) {
  quizState.answers[quizState.index] = oi;
  renderQuizBody();
};

window.prevCashQuestion = function() {
  if (quizState.index > 0) {
    quizState.index--;
    renderQuizBody();
  }
};

window.nextCashQuestion = function() {
  if (quizState.index < activeChallenge.questions.length - 1) {
    quizState.index++;
    renderQuizBody();
  }
};

window.submitCashChallenge = async function() {
  const user = auth.currentUser;
  if (!user || !activeChallenge) return;

  let score = 0;
  activeChallenge.questions.forEach((q, idx) => {
    if (quizState.answers[idx] === q.ans) score += 1;
  });

  const entryRef = doc(db, "cash_challenge_entries", `${activeChallenge.todayKey}_${user.uid}`);
  await setDoc(entryRef, {
    date: activeChallenge.todayKey,
    uid: user.uid,
    name: user.displayName || "Aspirant",
    score,
    total: activeChallenge.questions.length,
    submittedAt: new Date().toISOString()
  });

  // Update cumulative 10-day consistency score
  const userRef = doc(db, "users", user.uid);
  const uSnap = await getDoc(userRef);
  const uData = uSnap.exists() ? uSnap.data() : {};
  const cc = uData.cash_challenge || { totalScore: 0, daysPlayed: [] };
  const daysPlayed = Array.from(new Set([...(cc.daysPlayed || []), activeChallenge.todayKey]));

  await setDoc(userRef, {
    uid: user.uid,
    name: user.displayName || "Aspirant",
    cash_challenge: {
      totalScore: (cc.totalScore || 0) + score,
      daysPlayed,
      lastPlayed: activeChallenge.todayKey
    }
  }, { merge: true });

  alert(`✅ Submitted! Your Score: ${score}/${activeChallenge.questions.length}. Final ranks unlock after 11:00 PM IST.`);
  window.openCashChallengeLeaderboard();
};

window.openCashChallengeLeaderboard = async function() {
  ensureModalExists();
  const body = document.getElementById("cc-modal-body");
  document.getElementById("cc-modal-title").innerText = `Leaderboard • ${activeChallenge.todayKey}`;
  body.innerHTML = `<p class="text-xs text-slate-400 text-center py-6">Loading rankings...</p>`;
  document.getElementById("cash-challenge-modal").classList.remove("hidden");

  try {
    const snap = await getDocs(query(collection(db, "cash_challenge_entries"), orderBy("score", "desc"), limit(50)));
    const entries = snap.docs
      .map(d => d.data())
      .filter(e => e.date === activeChallenge.todayKey);

    const winStatus = getWindowStatus();
    if (winStatus !== "CLOSED" && !activeChallenge.isFinaleDay) {
      body.innerHTML = `
        <div class="text-center py-5">
          <p class="text-sm font-extrabold text-amber-500">🔒 Ranks Unlock at 11:00 PM IST</p>
          <p class="text-xs text-slate-500 dark:text-slate-400 mt-1">${entries.length} aspirants have participated so far today!</p>
        </div>
      `;
      return;
    }

    body.innerHTML = entries.length ? `
      <div class="space-y-2">
        ${entries.map((e, i) => `
          <div class="flex items-center justify-between px-3.5 py-2.5 rounded-xl ${i === 0 ? "bg-amber-400/20 border border-amber-400" : "bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"} text-xs">
            <div class="flex items-center gap-2.5">
              <span class="font-black ${i === 0 ? "text-amber-500" : "text-slate-400"}">#${i + 1}</span>
              <span class="font-bold text-slate-900 dark:text-white">${e.name}</span>
            </div>
            <span class="font-extrabold text-emerald-600 dark:text-emerald-400">${e.score}/${e.total}</span>
          </div>
        `).join("")}
      </div>
    ` : `<p class="text-xs text-slate-400 text-center py-6">No entries yet for today.</p>`;
  } catch (err) {
    body.innerHTML = `<p class="text-xs text-red-500 text-center py-4">${err.message}</p>`;
  }
};

export async function initCashChallenge() {
  const banner = document.getElementById("cash-challenge-banner");
  if (!banner) return;

  try {
    activeChallenge = await fetchChallengeData();
    if (!activeChallenge) {
      banner.innerHTML = "";
      return;
    }

    const winStatus = getWindowStatus();
    const hasTodayNews = Boolean(activeChallenge.todayDoc && activeChallenge.questions.length > 0);
    const prizeLabel = activeChallenge.isFinaleDay
      ? "🏆 TODAY IS DAY 10 • WIN ₹10 REAL CASH!"
      : "💰 Participate Free & Win Real Cash on Day 10";

    let statusHtml = "";
    let btnHtml = "";

    if (!hasTodayNews) {
      statusHtml = `<span class="px-2.5 py-1 rounded-full bg-white/15 text-amber-200 text-[10px] font-bold">⏸ Today skipped (No news yet)</span>`;
      btnHtml = `<span class="text-[11px] text-slate-200 font-medium">Today won't be counted in the 10-day cycle</span>`;
    } else if (winStatus === "BEFORE_OPEN") {
      statusHtml = `<span class="px-2.5 py-1 rounded-full bg-white/15 text-amber-200 text-[10px] font-bold">⏰ Opens at 12:00 PM IST</span>`;
      btnHtml = `<button onclick="window.openCashChallengeQuiz()" class="px-4 py-2 rounded-xl bg-white/20 text-white text-xs font-extrabold">Starts 12 PM</button>`;
    } else if (winStatus === "LIVE") {
      statusHtml = `<span class="px-2.5 py-1 rounded-full bg-emerald-400 text-slate-950 text-[10px] font-extrabold animate-pulse">● LIVE NOW • Closes 11 PM</span>`;
      btnHtml = `<button onclick="window.openCashChallengeQuiz()" class="px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold shadow-md active:scale-95 transition">🔥 PLAY NOW (FREE)</button>`;
    } else {
      statusHtml = `<span class="px-2.5 py-1 rounded-full bg-white/15 text-emerald-300 text-[10px] font-bold">✅ 11 PM Closed • Ranks Out</span>`;
      btnHtml = `<button onclick="window.openCashChallengeLeaderboard()" class="px-4 py-2 rounded-xl bg-emerald-400 text-slate-950 text-xs font-extrabold">View Ranks →</button>`;
    }

    banner.innerHTML = `
      <div class="relative overflow-hidden rounded-2xl p-4 shadow-lg border-2 border-amber-400/80 bg-gradient-to-br from-indigo-950 via-slate-900 to-amber-950 text-white">
        <div class="flex items-center justify-between gap-2 flex-wrap mb-2">
          <span class="px-2.5 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black uppercase tracking-wide">Day ${activeChallenge.cycleDay} / 10 Cycle</span>
          ${statusHtml}
        </div>
        <h3 class="font-extrabold text-base leading-snug text-amber-300">${prizeLabel}</h3>
        <p class="text-xs text-slate-200 mt-1 mb-3">Daily 10 Questions from Today's News • 12 PM – 11 PM IST • Consistent Topper wins Cash Prize on Day 10!</p>
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="text-[11px] font-semibold text-emerald-300">Active Published Days: ${activeChallenge.totalPublished}</span>
          ${btnHtml}
        </div>
      </div>
    `;
  } catch (err) {
    console.warn("Cash challenge skipped:", err.message);
  }
}
