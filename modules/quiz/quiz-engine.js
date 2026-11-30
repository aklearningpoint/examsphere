import { auth, db, collection, getDocs, query, orderBy, limit, doc, getDoc } from "../../core/firebase-config.js";
import { getMistakeVault, processAndRenderScorecard } from "./quiz-results.js?v=1";

let activeQuiz = null;
let activeQuizId = null;
let currentQIndex = 0;
let userAnswers = {};
let visitedSet = new Set();
let markedReviewSet = new Set();
let questionTimes = {};
let lastTickTime = Date.now();
let timerInterval = null;
let secondsLeft = 0;
let totalDurationSecs = 0;
let testLang = "BOTH";
let isPaletteCollapsed = false;
let isPaperViewOpen = false;

// Filter States
let selectedTestExam = "ALL";
let selectedSubExam = "ALL";
let selectedDifficulty = "ALL";
let cachedQuizDocs = [];

const SUB_EXAMS_CATALOG = {
  Banking: ["SBI PO", "SBI Clerk", "IBPS PO", "IBPS Clerk", "IBPS RRB PO", "IBPS RRB Clerk", "RBI Grade B", "RBI Assistant"],
  SSC: ["SSC CGL", "SSC CHSL", "SSC MTS", "SSC GD Constable", "SSC CPO", "SSC Selection Post"],
  Railway: ["RRB NTPC", "RRB Group D", "RRB ALP", "RRB Technician", "RPF SI / Constable"],
  "UPSC/PCS": ["UPSC CSE Prelims", "BPSC 71st / 72nd", "UPPSC PCS", "MPPSC"]
};

function chunkIntoTens(arr) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += 10) {
    chunks.push(arr.slice(i, i + 10));
  }
  return chunks;
}

function toggleExamFocusMode(isExamActive) {
  const header = document.querySelector("header");
  const nav = document.querySelector("nav");
  const main = document.querySelector("main");
  if (header) header.style.display = isExamActive ? "none" : "flex";
  if (nav) nav.style.display = isExamActive ? "none" : "flex";
  if (main) {
    if (isExamActive) {
      main.classList.remove("p-3.5", "max-w-xl");
      main.classList.add("p-0", "max-w-full");
    } else {
      main.classList.remove("p-0", "max-w-full");
      main.classList.add("p-3.5", "max-w-xl");
    }
  }
}

function normalizeDifficulty(q) {
  const raw = String(q.difficulty || q.level || "").toLowerCase();
  if (raw.includes("high") || raw.includes("hard") || raw.includes("mains") || raw.includes("tier-2")) return "High";
  if (raw.includes("easy") || raw.includes("prelims") || raw.includes("mts") || raw.includes("gd") || raw.includes("clerk")) return "Easy";
  return "Moderate";
}

function matchesExamAndLevel(questionObj, targetExam, targetLevel) {
  let examOk = true;
  if (targetExam !== "ALL") {
    const tagStr = String(questionObj.exam_tag || (questionObj.exams || []).join(" ") || "ALL").toUpperCase();
    if (tagStr !== "ALL" && tagStr !== "ALL EXAMS") {
      if (targetExam === "UPSC/PCS") {
        examOk = tagStr.includes("UPSC") || tagStr.includes("PCS");
      } else {
        examOk = tagStr.includes(targetExam.toUpperCase());
      }
    }
  }
  if (!examOk) return false;
  if (targetLevel === "ALL") return true;
  return normalizeDifficulty(questionObj) === targetLevel;
}

function getExamScheme(examName, levelName, fallbackNeg = 0.25) {
  if (examName === "SSC") {
    if (levelName === "High") return { pos: 3, neg: 1.0, label: "+3 / -1.0" };
    return { pos: 2, neg: 0.5, label: "+2 / -0.50" };
  }
  if (examName === "Banking") return { pos: 1, neg: 0.25, label: "+1 / -0.25" };
  if (examName === "Railway" || examName === "UPSC/PCS") return { pos: 1, neg: 0.33, label: "+1 / -0.33" };
  return { pos: 1, neg: fallbackNeg, label: `+1 / -${fallbackNeg}` };
}

export async function loadQuizList() {
  toggleExamFocusMode(false);
  if (timerInterval) clearInterval(timerInterval);

  const container = document.getElementById("quiz-container");
  container.innerHTML = `<div class="text-center py-10 text-slate-400 text-sm">Loading ExamSphere 10-Question Sets...</div>`;

  try {
    const q = query(collection(db, "quizzes"), orderBy("date", "desc"), limit(30));
    const snap = await getDocs(q);
    cachedQuizDocs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderQuizHub();
  } catch (err) {
    container.innerHTML = `<div class="text-red-500 text-xs p-4">Error loading quizzes: ${err.message}</div>`;
  }
}

window.setTestExamFilter = function(exam) {
  selectedTestExam = exam;
  selectedSubExam = "ALL";
  renderQuizHub();
};

window.setSubExamFilter = function(sub) {
  selectedSubExam = sub;
  renderQuizHub();
};

window.setDifficultyFilter = function(level) {
  selectedDifficulty = level;
  renderQuizHub();
};

function renderQuizHub() {
  const container = document.getElementById("quiz-container");
  const mistakes = getMistakeVault();
  const exams = ["ALL", "Banking", "SSC", "Railway", "UPSC/PCS"];
  const levels = [
    { key: "ALL", label: "All Levels" },
    { key: "Easy", label: "🟢 Prelims / Easy" },
    { key: "Moderate", label: "🟡 Moderate" },
    { key: "High", label: "🔴 Mains / High" }
  ];

  const subExamsList = selectedTestExam !== "ALL" ? (SUB_EXAMS_CATALOG[selectedTestExam] || []) : [];

  const filterBarHtml = `
    <div class="bg-white dark:bg-slate-900 rounded-2xl p-3 mb-3 border border-slate-200 dark:border-slate-800 shadow-xs">
      <p class="text-[10px] font-extrabold uppercase text-slate-400 mb-1.5">1. Target Exam Group</p>
      <div class="flex gap-1.5 overflow-x-auto pb-2 mb-2 border-b border-slate-100 dark:border-slate-800">
        ${exams.map(ex => {
          const active = selectedTestExam === ex;
          return `
            <button onclick="window.setTestExamFilter('${ex}')" class="px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition ${
              active ? "bg-[#285577] text-white" : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
            }">
              ${ex === "ALL" ? "All Exams" : ex}
            </button>`;
        }).join("")}
      </div>

      ${subExamsList.length ? `
        <p class="text-[10px] font-extrabold uppercase text-slate-400 mb-1.5">2. Specific Exam (Year-Wise Sets)</p>
        <div class="flex gap-1.5 overflow-x-auto pb-2 mb-2 border-b border-slate-100 dark:border-slate-800">
          <button onclick="window.setSubExamFilter('ALL')" class="px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap ${
            selectedSubExam === "ALL" ? "bg-slate-900 dark:bg-white text-white dark:text-slate-900" : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
          }">All ${selectedTestExam}</button>
          ${subExamsList.map(sub => `
            <button onclick="window.setSubExamFilter('${sub}')" class="px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap ${
              selectedSubExam === sub ? "bg-slate-900 dark:bg-white text-white dark:text-slate-900" : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
            }">${sub}</button>
          `).join("")}
        </div>
      ` : ""}

      <p class="text-[10px] font-extrabold uppercase text-slate-400 mb-1.5">${subExamsList.length ? "3." : "2."} Difficulty Stage</p>
      <div class="flex gap-1.5 overflow-x-auto">
        ${levels.map(lv => {
          const active = selectedDifficulty === lv.key;
          return `
            <button onclick="window.setDifficultyFilter('${lv.key}')" class="px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition ${
              active ? "bg-amber-400 text-slate-950" : "bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700"
            }">
              ${lv.label}
            </button>`;
        }).join("")}
      </div>
    </div>
  `;

  const mistakeBanner = mistakes.length > 0 ? `
    <div class="bg-gradient-to-r from-rose-950 to-slate-900 text-white rounded-2xl p-3.5 mb-3.5 border border-rose-800/60 shadow-sm flex items-center justify-between">
      <div>
        <span class="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px] font-extrabold uppercase">🧠 Auto-Mistake Vault</span>
        <h3 class="font-bold text-sm mt-1">Revise Weak Questions (${Math.min(mistakes.length, 10)}-Q Set)</h3>
      </div>
      <button onclick="window.startMistakeVaultTest()" class="px-3 py-2 rounded-xl bg-rose-500 hover:bg-rose-400 text-white text-xs font-extrabold whitespace-nowrap">
        Practice Now →
      </button>
    </div>` : "";

  const dedicatedMocks = cachedQuizDocs.filter(d => {
    if (!d.is_specific_mock) return false;
    if (selectedTestExam !== "ALL" && d.exam_group !== selectedTestExam) return false;
    if (selectedSubExam !== "ALL" && d.sub_exam !== selectedSubExam) return false;
    if (selectedDifficulty !== "ALL" && d.difficulty !== selectedDifficulty) return false;
    return true;
  });

  const dedicatedSectionHtml = dedicatedMocks.length ? `
    <div class="mb-4">
      <div class="mb-2 flex items-center justify-between">
        <h2 class="font-extrabold text-xs text-amber-600 dark:text-amber-400 uppercase tracking-wider">🎯 Exam-Specific 10-Question Sets</h2>
        <span class="text-[11px] font-semibold text-slate-400">${dedicatedMocks.length} Sets</span>
      </div>
      ${dedicatedMocks.map(mock => {
        const qCount = (mock.questions || []).length;
        const safeTitle = (mock.title || "Mock Set").replace(/'/g, "\\'");
        return `
          <div class="bg-gradient-to-br from-slate-900 to-[#1e3a52] text-white rounded-2xl p-4 mb-2.5 border border-slate-700 shadow-sm">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="px-2 py-0.5 rounded bg-amber-400 text-slate-950 text-[10px] font-extrabold uppercase">${mock.sub_exam} ${mock.exam_year || "2026"}</span>
              <span class="px-2 py-0.5 rounded bg-white/15 text-amber-200 text-[10px] font-bold">${mock.difficulty || "Moderate"}</span>
              <span class="text-[10px] text-slate-300 ml-auto">${mock.date || ""}</span>
            </div>
            <h3 class="font-extrabold text-sm mt-1.5 leading-snug">${mock.title}</h3>
            <p class="text-[11px] text-slate-300 mt-1">📋 ${qCount} Qs Set • ⏱ ${mock.duration_mins || 8} Mins • ⚖️ +${mock.positive_marking || 1} / -${mock.negative_marking ?? 0.25}</p>
            <div class="grid grid-cols-2 gap-2 mt-3 pt-2.5 border-t border-white/15">
              <button onclick="window.openStandaloneLeaderboard('${mock.id}', '${safeTitle}')" class="py-2 rounded-xl bg-white/10 hover:bg-white/15 text-amber-300 text-xs font-bold">
                🏆 Top Ranks
              </button>
              <button onclick="window.startDirectSpecificMock('${mock.id}')" class="py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold">
                Start Set →
              </button>
            </div>
          </div>`;
      }).join("")}
    </div>
  ` : "";

  const dailyDocs = cachedQuizDocs.filter(d => !d.is_specific_mock);
  const dailyTenQCards = [];

  dailyDocs.forEach(quiz => {
    const filteredQs = (quiz.questions || []).filter(q => matchesExamAndLevel(q, selectedTestExam, selectedDifficulty));
    if (!filteredQs.length) return;
    const chunks = chunkIntoTens(filteredQs);
    chunks.forEach((chunkQs, idx) => {
      dailyTenQCards.push({
        quizId: quiz.id,
        date: quiz.date,
        baseTitle: quiz.title,
        setIndex: idx,
        totalSets: chunks.length,
        questions: chunkQs
      });
    });
  });

  container.innerHTML = `
    ${filterBarHtml}
    ${mistakeBanner}
    ${dedicatedSectionHtml}

    <div class="mt-2 mb-2.5 flex items-center justify-between">
      <h2 class="font-extrabold text-xs text-slate-700 dark:text-slate-300 uppercase tracking-wider">
        📅 ${selectedTestExam === "ALL" ? "Daily 10-Question Practice Sets" : `${selectedTestExam} 10-Question Practice Sets`}
      </h2>
      <span class="text-[11px] font-semibold text-slate-400">${dailyTenQCards.length} Sets</span>
    </div>

    ${dailyTenQCards.length === 0 ? `
      <div class="bg-white dark:bg-slate-900 rounded-2xl p-6 text-center border border-slate-200 dark:border-slate-800 text-xs text-slate-500">
        No 10-question sets available for the selected filter yet.
      </div>
    ` : dailyTenQCards.map(card => {
      const qCount = card.questions.length;
      const scheme = getExamScheme(selectedTestExam, selectedDifficulty, 0.25);
      const tagLabel = [selectedTestExam === "ALL" ? "Daily CA" : selectedTestExam, selectedDifficulty !== "ALL" ? selectedDifficulty : ""].filter(Boolean).join(" • ");
      const setSuffix = ` — Set ${card.setIndex + 1}`;
      const displayTitle = `${tagLabel}: ${card.baseTitle}${setSuffix}`;
      const safeTitle = displayTitle.replace(/'/g, "\\'");
      const scopedQuizId = `${card.quizId}_${selectedTestExam.replace("/", "_")}_${selectedDifficulty}_set${card.setIndex + 1}`;

      return `
        <div class="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200 dark:border-slate-800 shadow-sm mb-3">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="px-2 py-0.5 rounded bg-[#285577] text-white text-[10px] font-bold uppercase">${tagLabel}</span>
            <span class="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">Set ${card.setIndex + 1} (${qCount} Qs)</span>
            <span class="text-[10px] font-semibold text-slate-400 ml-auto">${card.date || ""}</span>
          </div>
          <h3 class="font-bold text-slate-900 dark:text-white text-sm mt-1.5 leading-snug">${displayTitle}</h3>
          <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-1">📋 ${qCount} Qs • ⏱ ${Math.max(5, Math.ceil(qCount * 0.8))} Mins • ⚖️ ${scheme.label}</p>

          <div class="grid grid-cols-2 gap-2 mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800">
            <button onclick="window.openStandaloneLeaderboard('${scopedQuizId}', '${safeTitle}')" class="py-2 rounded-xl bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30 text-xs font-bold active:scale-95 transition">
              🏆 Top Ranks
            </button>
            <button onclick="window.startDailyTenQSet('${card.quizId}', '${selectedTestExam}', '${selectedDifficulty}', ${card.setIndex})" class="py-2 rounded-xl bg-[#285577] hover:bg-[#1e425e] text-white text-xs font-extrabold active:scale-95 transition">
              Start Set ${card.setIndex + 1} →
            </button>
          </div>
        </div>`;
    }).join("")}
  `;
}

window.startDirectSpecificMock = async function(mockId) {
  let mockData = cachedQuizDocs.find(d => d.id === mockId);
  if (!mockData) {
    const snap = await getDoc(doc(db, "quizzes", mockId));
    if (!snap.exists()) return alert("Mock test not found.");
    mockData = { id: snap.id, ...snap.data() };
  }
  launchExamEnvironment(mockData, mockId);
};

window.startDailyTenQSet = function(quizId, examFilter, levelFilter, setIndex) {
  const quizData = cachedQuizDocs.find(q => q.id === quizId);
  if (!quizData) return alert("Quiz not found.");

  const filteredQs = (quizData.questions || []).filter(q => matchesExamAndLevel(q, examFilter, levelFilter));
  const chunks = chunkIntoTens(filteredQs);
  const setQs = chunks[setIndex] || filteredQs.slice(0, 10);

  const scheme = getExamScheme(examFilter, levelFilter, quizData.negative_marking ?? 0.25);
  const tagLabel = [examFilter === "ALL" ? "Daily CA" : examFilter, levelFilter !== "ALL" ? levelFilter : ""].filter(Boolean).join(" • ");
  const title = `${tagLabel}: ${quizData.title} — Set ${setIndex + 1}`;
  const scopedId = `${quizId}_${examFilter.replace("/", "_")}_${levelFilter}_set${setIndex + 1}`;

  launchExamEnvironment({
    ...quizData,
    title,
    category: tagLabel,
    duration_mins: Math.max(5, Math.ceil(setQs.length * 0.8)),
    positive_marking: scheme.pos,
    negative_marking: scheme.neg,
    questions: setQs
  }, scopedId);
};

window.startMistakeVaultTest = function() {
  const mistakes = getMistakeVault().slice(0, 10);
  if (!mistakes.length) return;
  launchExamEnvironment({
    title: "Mistake Vault 10-Q Revision Set",
    category: "Weak Area Drill",
    duration_mins: Math.max(5, Math.ceil(mistakes.length * 0.8)),
    positive_marking: 1,
    negative_marking: 0.25,
    questions: mistakes,
    isMistakeDrill: true
  }, "mistake_vault");
};

window.startQuiz = function(quizId) {
  window.startDailyTenQSet(quizId, "ALL", "ALL", 0);
};

function launchExamEnvironment(quizData, quizId) {
  activeQuiz = quizData;
  activeQuizId = quizId;
  currentQIndex = 0;
  userAnswers = {};
  visitedSet = new Set([0]);
  markedReviewSet = new Set();
  questionTimes = {};
  lastTickTime = Date.now();
  testLang = "BOTH";
  isPaletteCollapsed = false;
  isPaperViewOpen = false;

  totalDurationSecs = (activeQuiz.duration_mins || 8) * 60;
  secondsLeft = totalDurationSecs;

  toggleExamFocusMode(true);

  if (timerInterval) clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    secondsLeft--;
    const timerEl = document.getElementById("ep-exam-timer");
    if (timerEl) {
      const m = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
      const s = String(secondsLeft % 60).padStart(2, "0");
      timerEl.innerText = `${m}:${s}`;
      if (secondsLeft <= 60) timerEl.classList.add("text-red-400", "animate-pulse");
    }
    if (secondsLeft <= 0) {
      clearInterval(timerInterval);
      window.submitQuiz(true);
    }
  }, 1000);

  renderExamScreen();
}

function recordTimeSpent() {
  const now = Date.now();
  const delta = Math.round((now - lastTickTime) / 1000);
  questionTimes[currentQIndex] = (questionTimes[currentQIndex] || 0) + delta;
  lastTickTime = now;
}

function getPaletteBtnStyle(idx) {
  const isAnswered = userAnswers[idx] !== undefined;
  const isMarked = markedReviewSet.has(idx);
  const isVisited = visitedSet.has(idx);

  if (isMarked && isAnswered) {
    return "bg-[#5b2c83] text-white rounded-full relative after:content-[''] after:w-2 after:h-2 after:bg-[#28a745] after:rounded-full after:absolute after:bottom-0 after:right-0 after:border after:border-white";
  }
  if (isMarked) return "bg-[#5b2c83] text-white rounded-full";
  if (isAnswered) return "bg-[#28a745] text-white rounded-t-md rounded-b-none";
  if (isVisited) return "bg-[#dc3545] text-white rounded-b-md rounded-t-none";
  return "bg-white text-slate-800 border border-slate-300 rounded";
}

function renderExamScreen() {
  visitedSet.add(currentQIndex);
  const container = document.getElementById("quiz-container");
  const questions = activeQuiz.questions || [];
  const q = questions[currentQIndex];
  const selected = userAnswers[currentQIndex];
  const pos = activeQuiz.positive_marking ?? 1;
  const neg = activeQuiz.negative_marking ?? 0.25;
  const qLevel = normalizeDifficulty(q);

  const user = auth.currentUser;
  const candidateName = user && user.displayName ? user.displayName.split(" ")[0] : "Aspirant";
  const candidatePhoto = user && user.photoURL ? user.photoURL : "./assets/icons/logo.png";

  const m = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
  const s = String(secondsLeft % 60).padStart(2, "0");

  let ansCount = 0, notAnsCount = 0, notVisCount = 0, revOnlyCount = 0, ansRevCount = 0;
  questions.forEach((_, idx) => {
    const ans = userAnswers[idx] !== undefined;
    const rev = markedReviewSet.has(idx);
    const vis = visitedSet.has(idx);
    if (rev && ans) ansRevCount++;
    else if (rev) revOnlyCount++;
    else if (ans) ansCount++;
    else if (vis) notAnsCount++;
    else notVisCount++;
  });

  container.innerHTML = `
    <div class="h-screen flex flex-col bg-white text-slate-900 font-sans overflow-hidden">
      <div class="bg-[#285577] text-white px-2.5 py-1.5 flex items-center justify-between shrink-0">
        <div class="flex items-center gap-2 min-w-0">
          <button onclick="window.confirmExitTest()" class="px-2 py-0.5 rounded bg-white/15 hover:bg-white/25 text-white text-[10px] font-bold">Exit</button>
          <span class="text-xs font-bold truncate">${activeQuiz.title}</span>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button onclick="window.toggleQuestionPaper()" class="px-2 py-0.5 rounded bg-[#1b3b54] border border-white/20 text-[10px] font-semibold">📄 Paper</button>
          <span class="text-[11px] bg-black/30 px-2 py-0.5 rounded font-mono">⏱ <strong id="ep-exam-timer" class="text-amber-300">${m}:${s}</strong></span>
        </div>
      </div>

      <div class="flex-1 flex min-h-0 relative">
        <div class="flex-1 flex flex-col min-w-0 bg-white">
          <div class="bg-[#e8f0f7] border-b border-slate-300 px-2.5 py-1.5 flex items-center justify-between text-[10px] shrink-0">
            <div class="font-bold text-slate-800 flex items-center gap-1.5">
              <span>Q.<span class="text-[#285577] text-xs font-extrabold">${currentQIndex + 1}</span>/${questions.length}</span>
              <span class="text-slate-600">(+<span class="text-emerald-700 font-bold">${pos}</span>/-<span class="text-red-600 font-bold">${neg}</span>)</span>
              <span class="px-1.5 py-0.2 rounded text-[9px] font-extrabold ${
                qLevel === "High" ? "bg-rose-100 text-rose-700" : qLevel === "Easy" ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-800"
              }">${qLevel}</span>
            </div>
            <select onchange="window.setExamLang(this.value)" class="bg-white border border-slate-300 rounded px-1.5 py-0.5 text-[10px] font-bold text-slate-800">
              <option value="BOTH" ${testLang === "BOTH" ? "selected" : ""}>EN + HI</option>
              <option value="EN" ${testLang === "EN" ? "selected" : ""}>English</option>
              <option value="HI" ${testLang === "HI" ? "selected" : ""}>Hindi</option>
            </select>
          </div>

          <div class="flex-1 p-2.5 overflow-y-auto bg-white">
            <div class="border border-slate-300 rounded p-2.5 mb-2.5 bg-white">
              ${testLang !== "HI" ? `<p class="font-semibold text-slate-900 text-[13px] sm:text-[15px] leading-snug mb-1.5">${q.question_en}</p>` : ""}
              ${(testLang !== "EN" && q.question_hi) ? `<p class="text-slate-800 ${testLang === "HI" ? "font-semibold text-[13px] sm:text-[15px]" : "text-[11px] sm:text-xs border-t border-slate-200 pt-1.5"} leading-snug">${q.question_hi}</p>` : ""}
            </div>

            <div class="space-y-1.5">
              ${(q.options || []).map((opt, i) => {
                const isSelected = selected === i;
                return `
                  <label onclick="window.selectOption(${i})" class="w-full p-2.5 rounded border cursor-pointer flex items-center gap-2 transition ${
                    isSelected ? "bg-[#e7f3ff] border-[#337ab7] text-slate-950 font-bold" : "bg-white border-slate-300 text-slate-800 hover:bg-slate-50"
                  }">
                    <span class="w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${isSelected ? "border-[#337ab7]" : "border-slate-400"}">
                      ${isSelected ? `<span class="w-2 h-2 rounded-full bg-[#337ab7]"></span>` : ""}
                    </span>
                    <span class="text-[11px] font-bold text-slate-500">(${i + 1})</span>
                    <span class="text-xs leading-snug">${opt}</span>
                  </label>`;
              }).join("")}
            </div>
          </div>

          <div class="bg-[#f1f5f9] border-t border-slate-300 p-1.5 flex items-center justify-between gap-1 shrink-0">
            <button onclick="window.markReviewAndNext()" class="px-2 py-2 rounded bg-white border border-slate-400 text-slate-800 text-[10px] font-bold active:bg-slate-200">Review & Next</button>
            <button onclick="window.clearResponse()" class="px-2 py-2 rounded bg-white border border-slate-400 text-slate-800 text-[10px] font-bold active:bg-slate-200">Clear</button>
            <button onclick="window.saveAndNext()" class="flex-1 py-2 rounded bg-[#337ab7] hover:bg-[#285577] text-white text-[11px] font-extrabold">Save & Next</button>
          </div>
        </div>

        <button onclick="window.toggleSidePalette()" title="Toggle Question Palette" class="w-4 bg-slate-800 text-white flex items-center justify-center text-[10px] font-bold shrink-0 border-l border-slate-400">
          ${isPaletteCollapsed ? "◀" : "▶"}
        </button>

        ${!isPaletteCollapsed ? `
          <div class="w-[126px] sm:w-56 bg-[#e8f0f7] border-l border-slate-300 flex flex-col shrink-0">
            <div class="bg-[#f8fafc] p-1.5 border-b border-slate-300 flex items-center gap-1.5 shrink-0">
              <img src="${candidatePhoto}" alt="User" class="w-6 h-6 rounded border border-slate-400 object-cover bg-white shrink-0" />
              <div class="min-w-0 leading-tight">
                <p class="text-[10px] font-extrabold text-slate-900 truncate">${candidateName}</p>
                <p class="text-[8px] text-slate-500 truncate">${activeQuiz.category || "ExamSphere"}</p>
              </div>
            </div>

            <div class="bg-white p-1.5 border-b border-slate-300 grid grid-cols-2 gap-1 text-[9px] font-bold text-slate-700 shrink-0">
              <div class="flex items-center gap-1"><span class="w-4 h-4 bg-[#28a745] text-white rounded-t flex items-center justify-center text-[9px]">${ansCount}</span> Ans</div>
              <div class="flex items-center gap-1"><span class="w-4 h-4 bg-[#dc3545] text-white rounded-b flex items-center justify-center text-[9px]">${notAnsCount}</span> Skip</div>
              <div class="flex items-center gap-1"><span class="w-4 h-4 bg-white text-slate-800 border border-slate-300 rounded flex items-center justify-center text-[9px]">${notVisCount}</span> Left</div>
              <div class="flex items-center gap-1"><span class="w-4 h-4 bg-[#5b2c83] text-white rounded-full flex items-center justify-center text-[9px]">${revOnlyCount + ansRevCount}</span> Rev</div>
            </div>

            <div class="bg-[#337ab7] text-white px-2 py-1 text-[9px] font-bold uppercase tracking-wide shrink-0">Question Palette</div>

            <div class="flex-1 p-1.5 overflow-y-auto grid grid-cols-3 sm:grid-cols-4 gap-1.5 content-start">
              ${questions.map((_, idx) => `
                <button onclick="window.jumpToQuestion(${idx})" class="h-7 text-[11px] font-extrabold flex items-center justify-center transition ${getPaletteBtnStyle(idx)} ${idx === currentQIndex ? "ring-2 ring-slate-950" : ""}">
                  ${idx + 1}
                </button>
              `).join("")}
            </div>

            <div class="p-1.5 bg-white border-t border-slate-300 shrink-0">
              <button onclick="window.submitQuiz(false)" class="w-full py-2 rounded bg-[#28a745] hover:bg-emerald-700 text-white text-[11px] font-extrabold uppercase tracking-wide shadow-xs">Submit</button>
            </div>
          </div>
        ` : ""}
      </div>

      ${isPaperViewOpen ? `
        <div class="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3">
          <div class="bg-white w-full max-w-xl max-h-[85vh] rounded-lg overflow-hidden flex flex-col border border-slate-400">
            <div class="bg-[#285577] text-white px-4 py-2.5 flex items-center justify-between">
              <span class="text-xs font-bold">ExamSphere — Full Question Paper</span>
              <button onclick="window.toggleQuestionPaper()" class="px-2 py-0.5 rounded bg-white/20 text-xs font-bold">Close ✕</button>
            </div>
            <div class="p-4 overflow-y-auto space-y-3 text-xs">
              ${questions.map((item, idx) => `
                <div class="border-b border-slate-200 pb-2.5">
                  <p class="font-bold text-slate-900">Q.${idx + 1}) ${item.question_en}</p>
                  ${item.question_hi ? `<p class="text-slate-600 mt-0.5">${item.question_hi}</p>` : ""}
                </div>
              `).join("")}
            </div>
          </div>
        </div>
      ` : ""}
    </div>
  `;
}

window.toggleSidePalette = function() {
  isPaletteCollapsed = !isPaletteCollapsed;
  renderExamScreen();
};

window.toggleQuestionPaper = function() {
  isPaperViewOpen = !isPaperViewOpen;
  renderExamScreen();
};

window.setExamLang = function(val) {
  testLang = val;
  renderExamScreen();
};

window.jumpToQuestion = function(idx) {
  recordTimeSpent();
  currentQIndex = idx;
  renderExamScreen();
};

window.selectOption = function(optIndex) {
  userAnswers[currentQIndex] = optIndex;
  renderExamScreen();
};

window.clearResponse = function() {
  delete userAnswers[currentQIndex];
  markedReviewSet.delete(currentQIndex);
  renderExamScreen();
};

window.saveAndNext = function() {
  recordTimeSpent();
  if (currentQIndex < (activeQuiz.questions || []).length - 1) currentQIndex++;
  renderExamScreen();
};

window.markReviewAndNext = function() {
  recordTimeSpent();
  markedReviewSet.add(currentQIndex);
  if (currentQIndex < (activeQuiz.questions || []).length - 1) currentQIndex++;
  renderExamScreen();
};

window.confirmExitTest = function() {
  if (confirm("Are you sure you want to exit the exam? Your responses will be lost.")) {
    renderQuizHub();
    toggleExamFocusMode(false);
    if (timerInterval) clearInterval(timerInterval);
  }
};

window.submitQuiz = async function(isAutoSubmit = false) {
  const questions = activeQuiz.questions || [];
  const answeredCount = Object.keys(userAnswers).length;
  if (!isAutoSubmit) {
    if (!confirm(`Exam Summary:\nTotal Questions: ${questions.length}\nAnswered: ${answeredCount}\nNot Answered: ${questions.length - answeredCount}\n\nClick OK to finally submit your exam.`)) {
      return;
    }
  }

  recordTimeSpent();
  if (timerInterval) clearInterval(timerInterval);
  isPaperViewOpen = false;
  toggleExamFocusMode(false);

  await processAndRenderScorecard({
    activeQuiz,
    activeQuizId,
    userAnswers,
    questionTimes,
    totalDurationSecs,
    secondsLeft
  });
};

window.reloadQuizList = loadQuizList;
