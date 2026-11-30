import { auth, db, provider, signInWithPopup, collection, getDocs, query, where, limit, addDoc, serverTimestamp } from "../../core/firebase-config.js";
import { recordSeasonDailyAttendance, initSeasonSystem } from "../season/season-engine.js?v=1";

let lastResultPayload = null;

export function getMistakeVault() {
  try {
    return JSON.parse(localStorage.getItem("ep_mistake_vault") || "[]");
  } catch {
    return [];
  }
}

export function saveToMistakeVault(wrongQuestions) {
  if (!wrongQuestions.length) return;
  const existing = getMistakeVault();
  const map = new Map(existing.map(q => [q.question_en, q]));
  wrongQuestions.forEach(q => map.set(q.question_en, q));
  localStorage.setItem("ep_mistake_vault", JSON.stringify(Array.from(map.values()).slice(-50)));
}

export function awardQuizXP(points) {
  if (points <= 0) return;
  const currentXp = parseInt(localStorage.getItem("ep_xp") || "0", 10);
  const updated = currentXp + points;
  localStorage.setItem("ep_xp", String(updated));
  const xpEl = document.getElementById("header-xp");
  if (xpEl) xpEl.innerText = updated;
}

async function syncScoreToLeaderboard(payload) {
  const user = auth.currentUser;
  if (!user || !payload || payload.quizId === "mistake_vault") return false;

  try {
    await addDoc(collection(db, "test_results"), {
      uid: user.uid,
      name: user.displayName || "Aspirant",
      photo: user.photoURL || "",
      quizId: payload.quizId,
      quizTitle: payload.quizTitle,
      score: Number(payload.score),
      total: Number(payload.total),
      accuracy: Number(payload.accuracy),
      timeUsedSecs: Number(payload.timeUsedSecs),
      createdAt: serverTimestamp()
    });
    return true;
  } catch (err) {
    console.warn("Leaderboard sync error:", err.message);
    return false;
  }
}

export async function renderLeaderboardSection(quizId, targetElementId) {
  const box = document.getElementById(targetElementId);
  if (!box) return;
  box.innerHTML = `<p class="text-center text-xs text-slate-400 py-4">Loading All-India Rankings...</p>`;

  try {
    const q = query(collection(db, "test_results"), where("quizId", "==", quizId), limit(40));
    const snap = await getDocs(q);

    if (snap.empty) {
      box.innerHTML = `<p class="text-center text-xs text-slate-500 dark:text-slate-400 py-4">No scores submitted yet. Be the first Rank #1!</p>`;
      return;
    }

    const bestByUser = new Map();
    snap.docs.forEach(d => {
      const r = d.data();
      const prev = bestByUser.get(r.uid);
      if (!prev || r.score > prev.score || (r.score === prev.score && r.timeUsedSecs < prev.timeUsedSecs)) {
        bestByUser.set(r.uid, r);
      }
    });

    const ranked = Array.from(bestByUser.values())
      .sort((a, b) => b.score - a.score || b.accuracy - a.accuracy || a.timeUsedSecs - b.timeUsedSecs)
      .slice(0, 10);

    const currentUid = auth.currentUser ? auth.currentUser.uid : null;

    box.innerHTML = ranked.map((r, idx) => {
      const medal = idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : `#${idx + 1}`;
      const isMe = currentUid && r.uid === currentUid;
      return `
        <div class="flex items-center justify-between py-2 px-2.5 rounded-xl mb-1.5 ${
          isMe ? "bg-amber-50 dark:bg-amber-500/15 border border-amber-300 dark:border-amber-500/40" : "bg-slate-50 dark:bg-slate-800/60"
        }">
          <div class="flex items-center gap-2 min-w-0">
            <span class="w-6 text-center font-extrabold text-xs ${idx < 3 ? "text-base" : "text-slate-500"}">${medal}</span>
            <img src="${r.photo || "./assets/icons/logo.png"}" alt="" class="w-6 h-6 rounded-full object-cover border border-slate-300 shrink-0" />
            <div class="min-w-0">
              <p class="text-xs font-bold text-slate-900 dark:text-white truncate">${r.name} ${isMe ? "(You)" : ""}</p>
              <p class="text-[10px] text-slate-500 dark:text-slate-400">${r.accuracy}% Accuracy • ${r.timeUsedSecs}s</p>
            </div>
          </div>
          <div class="text-right shrink-0">
            <span class="px-2 py-0.5 rounded-lg bg-[#285577] text-white text-xs font-extrabold">${Number(r.score).toFixed(2)}</span>
            <span class="text-[10px] text-slate-400">/${r.total}</span>
          </div>
        </div>`;
    }).join("");
  } catch (err) {
    box.innerHTML = `<p class="text-center text-xs text-red-500 py-3">Could not load leaderboard: ${err.message}</p>`;
  }
}

window.openStandaloneLeaderboard = function(quizId, quizTitle) {
  const container = document.getElementById("quiz-container");
  container.innerHTML = `
    <div class="bg-white dark:bg-slate-900 rounded-3xl p-4 border border-slate-200 dark:border-slate-800 shadow-sm">
      <div class="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3 mb-3">
        <div>
          <span class="text-[10px] font-extrabold uppercase text-amber-600">🏆 All-India Leaderboard</span>
          <h3 class="font-bold text-sm text-slate-900 dark:text-white mt-0.5">${quizTitle}</h3>
        </div>
        <button onclick="window.reloadQuizList()" class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200">← Back</button>
      </div>
      <div id="standalone-lb-list"></div>
    </div>
  `;
  renderLeaderboardSection(quizId, "standalone-lb-list");
};

window.signInAndSyncScore = async function() {
  try {
    await signInWithPopup(auth, provider);
    if (lastResultPayload) {
      const saved = await syncScoreToLeaderboard(lastResultPayload);
      await recordSeasonDailyAttendance(lastResultPayload.score);
      initSeasonSystem();
      if (saved) {
        const banner = document.getElementById("guest-sync-banner");
        if (banner) banner.innerHTML = `<p class="text-xs font-bold text-emerald-400 text-center">✅ Score synced to All-India Leaderboard!</p>`;
        renderLeaderboardSection(lastResultPayload.quizId, "post-test-lb-list");
      }
    }
  } catch (err) {
    alert("Sign-in cancelled or failed: " + err.message);
  }
};

export async function processAndRenderScorecard({ activeQuiz, activeQuizId, userAnswers, questionTimes, totalDurationSecs, secondsLeft }) {
  const questions = activeQuiz.questions || [];
  const posMark = activeQuiz.positive_marking ?? 1;
  const negMark = activeQuiz.negative_marking ?? 0.25;
  let correct = 0;
  let wrong = 0;
  let skipped = 0;
  const wrongQuestionsList = [];

  questions.forEach((q, idx) => {
    if (userAnswers[idx] === undefined) {
      skipped++;
    } else if (userAnswers[idx] === q.correct_index) {
      correct++;
    } else {
      wrong++;
      wrongQuestionsList.push(q);
    }
  });

  saveToMistakeVault(wrongQuestionsList);
  const earnedXP = correct * 5;
  awardQuizXP(earnedXP);

  const maxMarks = questions.length * posMark;
  const rawScore = (correct * posMark) - (wrong * negMark);
  const finalScore = Math.max(0, rawScore).toFixed(2);
  const attempted = correct + wrong;
  const accuracy = attempted > 0 ? Math.round((correct / attempted) * 100) : 0;
  const timeUsedSecs = Math.max(1, totalDurationSecs - secondsLeft);
  const avgSecPerQ = attempted > 0 ? Math.round(timeUsedSecs / attempted) : 0;

  lastResultPayload = {
    quizId: activeQuizId,
    quizTitle: activeQuiz.title,
    score: finalScore,
    total: maxMarks,
    accuracy,
    timeUsedSecs
  };

  let isSynced = false;
  if (auth.currentUser && activeQuizId !== "mistake_vault") {
    isSynced = await syncScoreToLeaderboard(lastResultPayload);
    await recordSeasonDailyAttendance(finalScore);
    initSeasonSystem();
  }

  const container = document.getElementById("quiz-container");
  container.innerHTML = `
    <div class="bg-gradient-to-br from-[#285577] via-slate-900 to-slate-950 text-white rounded-3xl p-5 mb-4 shadow-lg border border-slate-800">
      <div class="flex items-center justify-between mb-2">
        <span class="text-[10px] uppercase tracking-wider text-amber-400 font-extrabold">📊 ExamSphere Scorecard</span>
        <span class="px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[11px] font-bold">+${earnedXP} XP Earned</span>
      </div>

      <div class="text-center my-3">
        <h2 class="text-4xl font-black text-white">${finalScore} <span class="text-base font-normal text-slate-300">/ ${maxMarks}</span></h2>
        <p class="text-xs text-slate-300 mt-1">${activeQuiz.title}</p>
      </div>

      <div class="grid grid-cols-3 gap-2 mt-4 text-center">
        <div class="bg-emerald-500/15 border border-emerald-500/30 rounded-2xl p-2.5">
          <p class="font-black text-emerald-400 text-lg">${correct}</p>
          <p class="text-[10px] text-slate-200 font-semibold">Correct (+${posMark})</p>
        </div>
        <div class="bg-rose-500/15 border border-rose-500/30 rounded-2xl p-2.5">
          <p class="font-black text-rose-400 text-lg">${wrong}</p>
          <p class="text-[10px] text-slate-200 font-semibold">Wrong (-${negMark})</p>
        </div>
        <div class="bg-slate-800/80 border border-slate-700 rounded-2xl p-2.5">
          <p class="font-black text-slate-200 text-lg">${skipped}</p>
          <p class="text-[10px] text-slate-300 font-semibold">Skipped (0)</p>
        </div>
      </div>

      <div class="grid grid-cols-2 gap-2 mt-2.5 text-center">
        <div class="bg-white/10 rounded-xl p-2.5">
          <p class="text-xs font-extrabold text-amber-300">${accuracy}%</p>
          <p class="text-[10px] text-slate-300">Accuracy Rate</p>
        </div>
        <div class="bg-white/10 rounded-xl p-2.5">
          <p class="text-xs font-extrabold text-sky-300">${avgSecPerQ}s / Q</p>
          <p class="text-[10px] text-slate-300">Average Speed</p>
        </div>
      </div>

      ${activeQuizId !== "mistake_vault" ? `
        <div id="guest-sync-banner" class="mt-3 p-2.5 rounded-xl bg-white/10 text-center">
          ${isSynced
            ? `<p class="text-xs font-bold text-emerald-300">✅ Rank & Daily Streak Synced</p>`
            : `<button onclick="window.signInAndSyncScore()" class="w-full py-2 rounded-lg bg-amber-400 text-slate-950 text-xs font-extrabold">🔑 Sign In to Sync Rank & Daily Streak</button>`
          }
        </div>
      ` : ""}

      <div class="grid ${wrong > 0 ? "grid-cols-2" : "grid-cols-1"} gap-2 mt-3">
        <button onclick="window.reloadQuizList()" class="py-3 rounded-xl bg-white text-slate-900 text-xs font-extrabold">
          ← All Sets
        </button>
        ${wrong > 0 ? `
          <button onclick="window.startMistakeVaultTest()" class="py-3 rounded-xl bg-rose-500 text-white text-xs font-extrabold">
            Retry ${wrong} Incorrect Qs
          </button>` : ""}
      </div>
    </div>

    ${activeQuizId !== "mistake_vault" ? `
      <div class="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200 dark:border-slate-800 shadow-sm mb-4">
        <div class="flex items-center justify-between mb-2.5">
          <h3 class="font-extrabold text-xs uppercase text-amber-600 tracking-wider">🏆 Live All-India Top 10</h3>
          <span class="text-[10px] text-slate-400">Real-Time Standings</span>
        </div>
        <div id="post-test-lb-list"></div>
      </div>
    ` : ""}

    <h3 class="font-extrabold text-xs uppercase text-slate-500 dark:text-slate-400 mb-3 tracking-wider">Detailed Answer Key & Explanations</h3>
    ${questions.map((q, idx) => {
      const userAns = userAnswers[idx];
      const isRight = userAns === q.correct_index;
      const qTime = questionTimes[idx] || 0;
      return `
        <div class="bg-white dark:bg-slate-900 rounded-2xl p-4 border ${isRight ? "border-emerald-200 dark:border-emerald-800" : userAns === undefined ? "border-slate-200 dark:border-slate-800" : "border-rose-200 dark:border-rose-800"} mb-3 shadow-xs">
          <div class="flex items-center justify-between mb-1.5">
            <span class="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded ${
              isRight ? "bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : userAns === undefined ? "bg-slate-100 dark:bg-slate-800 text-slate-500" : "bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300"
            }">
              Q${idx + 1} • ${isRight ? "Correct" : userAns === undefined ? "Skipped" : "Incorrect"}
            </span>
            <span class="text-[10px] text-slate-400">⏱ ${qTime}s</span>
          </div>
          <p class="text-xs font-bold text-slate-900 dark:text-white leading-relaxed mb-2">${q.question_en}</p>
          <p class="text-[11px] mb-1">
            <span class="font-semibold text-slate-500">Your Answer:</span>
            <span class="${userAns === undefined ? "text-slate-400" : isRight ? "text-emerald-600 dark:text-emerald-400 font-bold" : "text-rose-600 dark:text-rose-400 font-bold"}">
              ${userAns === undefined ? "Not Attempted" : q.options[userAns]}
            </span>
          </p>
          <p class="text-[11px] mb-2">
            <span class="font-semibold text-slate-500">Correct Answer:</span>
            <span class="text-emerald-700 dark:text-emerald-400 font-bold">${q.options[q.correct_index]}</span>
          </p>
          <div class="bg-slate-50 dark:bg-slate-800/70 rounded-xl p-3 border border-slate-200/70 dark:border-slate-700 text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
            <strong class="text-slate-900 dark:text-white">Explanation:</strong> ${q.explanation_en || "No explanation provided."}
          </div>
        </div>`;
    }).join("")}
  `;

  if (activeQuizId !== "mistake_vault") {
    renderLeaderboardSection(activeQuizId, "post-test-lb-list");
  }
}
