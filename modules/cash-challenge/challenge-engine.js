import { auth, db, doc, getDoc, setDoc, collection, getDocs, query, orderBy, limit, provider, signInWithPopup } from "../../core/firebase-config.js";

// Apna WhatsApp number yahan daalein (bina +, 91 ke saath)
const ADMIN_WHATSAPP = "918826011682";

const POS_MARK = 1;
const NEG_MARK = 0.25;

let activeChallenge = null;
let quizTimerInterval = null;
let timeLeftSeconds = 0;
let quizStartTimeMs = 0;

let quizState = {
  index: 0,
  answers: {},
  mode: "DAILY"
};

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

function shuffleArray(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

async function fetchChallengeData() {
  const todayKey = getTodayIST();

  // Admin config for streak cycle (1, 7, or 10 days) & prize
  let cycleLength = 1;
  let prizeAmount = 10;
  try {
    const cfgSnap = await getDoc(doc(db, "app_config", "cash_challenge_cfg"));
    if (cfgSnap.exists()) {
      cycleLength = Number(cfgSnap.data().cycleLength || 1);
      prizeAmount = Number(cfgSnap.data().prizeAmount || 10);
    }
  } catch (e) {}

  const q = query(collection(db, "daily_feed"), orderBy("date", "desc"), limit(30));
  const snap = await getDocs(q);
  if (snap.empty) return null;

  const docs = snap.docs.map(d => d.data());
  const publishedDates = docs.map(d => d.date).filter(Boolean).sort();
  const todayDoc = docs.find(d => d.date === todayKey) || null;

  // Sirf published news days count honge (missing din skip)
  const totalPublished = publishedDates.length;
  const cycleDay = totalPublished > 0 ? ((totalPublished - 1) % cycleLength) + 1 : 0;
  const isFinaleDay = totalPublished > 0 && cycleDay === cycleLength;

  let questions = [];
  if (isFinaleDay && cycleLength >= 10) {
    // 10-day finale: 80 questions from last 10 published days
    const pool = [];
    docs.slice(0, 10).forEach(d => {
      (d.questions || []).forEach(qu => pool.push(qu));
    });
    questions = shuffleArray(pool).slice(0, 80).map(normalizeQuestion);
  } else if (todayDoc) {
    questions = (todayDoc.questions || []).slice(0, 10).map(normalizeQuestion);
  }

  let paidTest = null;
  try {
    const ptSnap = await getDoc(doc(db, "app_config", "paid_test"));
    if (ptSnap.exists() && ptSnap.data().active) {
      paidTest = ptSnap.data();
    }
  } catch (e) {}

  return {
    todayKey,
    todayDoc,
    totalPublished,
    cycleLength,
    cycleDay,
    isFinaleDay,
    prizeAmount,
    questions,
    paidTest
  };
}

function getWindowStatus() {
  const hour = getISTHour();
  if (hour < 12) return "BEFORE_OPEN";
  if (hour >= 23) return "CLOSED";
  return "LIVE";
}

function ensureModalExists() {
  if (document.getElementById("cash-challenge-modal")) return;
  const modal = document.createElement("div");
  modal.id = "cash-challenge-modal";
  modal.className = "hidden fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-xs flex items-end sm:items-center justify-center";
  modal.innerHTML = `
    <div class="bg-white dark:bg-slate-900 w-full max-w-xl rounded-t-3xl sm:rounded-3xl p-5 max-h-[92vh] overflow-y-auto border-t sm:border border-slate-200 dark:border-slate-800">
      <div class="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3 mb-3">
        <div>
          <span id="cc-badge" class="px-2 py-0.5 rounded bg-amber-400 text-slate-950 text-[10px] font-extrabold uppercase">ExamSphere Challenge</span>
          <h3 id="cc-modal-title" class="font-extrabold text-sm text-slate-900 dark:text-white mt-1">Challenge</h3>
        </div>
        <div class="flex items-center gap-2">
          <span id="cc-timer" class="hidden px-2.5 py-1 rounded-full bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-xs font-extrabold">30:00</span>
          <button onclick="window.closeCashModal()" class="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 font-bold text-slate-600 dark:text-slate-300">✕</button>
        </div>
      </div>
      <div id="cc-modal-body"></div>
    </div>
  `;
  document.body.appendChild(modal);
}

window.closeCashModal = function() {
  if (quizTimerInterval) clearInterval(quizTimerInterval);
  document.getElementById("cash-challenge-modal")?.classList.add("hidden");
};

function startTimer(minutes) {
  if (quizTimerInterval) clearInterval(quizTimerInterval);
  const timerEl = document.getElementById("cc-timer");
  if (!timerEl) return;
  timeLeftSeconds = minutes * 60;
  timerEl.classList.remove("hidden");

  quizTimerInterval = setInterval(() => {
    timeLeftSeconds--;
    const m = String(Math.floor(timeLeftSeconds / 60)).padStart(2, "0");
    const s = String(timeLeftSeconds % 60).padStart(2, "0");
    timerEl.innerText = `⏱ ${m}:${s}`;
    if (timeLeftSeconds <= 0) {
      clearInterval(quizTimerInterval);
      alert("⏰ Time's up! Auto-submitting your test.");
      window.submitCashChallenge();
    }
  }, 1000);
}

window.openCashChallengeQuiz = async function() {
  ensureModalExists();
  if (!activeChallenge || !activeChallenge.questions.length) {
    return alert("Today's news questions are not published yet.");
  }

  const winStatus = getWindowStatus();
  if (winStatus === "BEFORE_OPEN") {
    return alert("Opens at 12:00 PM IST. Set a reminder and come back!");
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
      return alert("Please sign in with Google to participate.");
    }
  }

  const attemptRef = doc(db, "cash_challenge_entries", `${activeChallenge.todayKey}_${user.uid}`);
  const attemptSnap = await getDoc(attemptRef);
  if (attemptSnap.exists()) {
    return window.openCashChallengeLeaderboard();
  }

  const isMegaFinale = activeChallenge.isFinaleDay && activeChallenge.cycleLength >= 10;
  quizState = { index: 0, answers: {}, mode: isMegaFinale ? "FINALE" : "DAILY" };
  quizStartTimeMs = Date.now();

  document.getElementById("cc-badge").innerText = isMegaFinale
    ? "🏆 Mega Finale (80 Q • 30 Min)"
    : `Day ${activeChallenge.cycleDay}/${activeChallenge.cycleLength} • +1 / -0.25`;
  document.getElementById("cc-modal-title").innerText = `${activeChallenge.todayKey} Challenge`;
  document.getElementById("cash-challenge-modal").classList.remove("hidden");

  if (isMegaFinale) {
    startTimer(30);
  } else {
    document.getElementById("cc-timer")?.classList.add("hidden");
  }

  renderQuizBody();
};

function renderQuizBody() {
  const body = document.getElementById("cc-modal-body");
  const qs = activeChallenge.questions;
  const q = qs[quizState.index];
  const selected = quizState.answers[quizState.index];

  body.innerHTML = `
    <div class="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-3">
      <span>Q <strong>${quizState.index + 1}</strong> / ${qs.length}</span>
      <span class="font-semibold text-rose-500">+${POS_MARK} correct | -${NEG_MARK} wrong</span>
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
      <button onclick="window.clearCashAnswer()" class="px-3 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Clear</button>
      ${quizState.index === qs.length - 1
        ? `<button onclick="window.submitCashChallenge()" class="flex-1 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-extrabold">Submit Test</button>`
        : `<button onclick="window.nextCashQuestion()" class="flex-1 py-2.5 rounded-xl bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-extrabold">Next →</button>`
      }
    </div>
  `;
}

window.selectCashAnswer = function(oi) {
  quizState.answers[quizState.index] = oi;
  renderQuizBody();
};
window.clearCashAnswer = function() {
  delete quizState.answers[quizState.index];
  renderQuizBody();
};
window.prevCashQuestion = function() {
  if (quizState.index > 0) { quizState.index--; renderQuizBody(); }
};
window.nextCashQuestion = function() {
  if (quizState.index < activeChallenge.questions.length - 1) { quizState.index++; renderQuizBody(); }
};

// Compress uploaded topper photo to small Base64 thumbnail
function compressImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const maxDim = 260;
        let w = img.width;
        let h = img.height;
        if (w > h && w > maxDim) { h = Math.round((h * maxDim) / w); w = maxDim; }
        else if (h > maxDim) { w = Math.round((w * maxDim) / h); h = maxDim; }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", 0.72));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// Downloadable PPT Certificate of Participation
window.downloadParticipationCertificate = function(name, score, total, dateStr) {
  if (!window.PptxGenJS) {
    return alert("PPT library loading. Please add PptxGenJS script tag in index.html!");
  }
  const pptx = new window.PptxGenJS();
  pptx.layout = "LAYOUT_16x9";
  const slide = pptx.addSlide();
  slide.background = { color: "0F172A" };
  slide.addShape(pptx.ShapeType.rect, { x: 0.4, y: 0.4, w: 9.2, h: 4.8, line: { color: "F59E0B", width: 4 }, fill: { color: "1E293B" } });
  slide.addText("CERTIFICATE OF PARTICIPATION", { x: 0.5, y: 1.0, w: 9, align: "center", fontSize: 22, bold: true, color: "FBBF24" });
  slide.addText("EXAMSPHERE DAILY CASH CHALLENGE", { x: 0.5, y: 1.5, w: 9, align: "center", fontSize: 13, color: "CBD5E1" });
  slide.addText("This is proudly presented to", { x: 0.5, y: 2.1, w: 9, align: "center", fontSize: 12, color: "94A3B8" });
  slide.addText(name, { x: 0.5, y: 2.55, w: 9, align: "center", fontSize: 32, bold: true, color: "FFFFFF" });
  slide.addText(`For securing ${score} / ${total} marks (+1/-0.25) on ${dateStr}`, { x: 0.5, y: 3.3, w: 9, align: "center", fontSize: 14, color: "34D399" });
  slide.addText("ExamSphere • AK Learning Point", { x: 0.5, y: 4.2, w: 9, align: "center", fontSize: 12, color: "F59E0B" });
  pptx.writeFile({ fileName: `ExamSphere_Certificate_${dateStr}.pptx` });
};

// Stylish Bilingual Winner PPT Banners (EN & HI separately with Queen/Winner Crown)
window.downloadWinnerBannerPPT = function(claim, lang = "EN") {
  if (!window.PptxGenJS) {
    return alert("PPT library not loaded. Add PptxGenJS script in index.html.");
  }
  const isGirl = (claim.gender || "").toLowerCase() === "female";
  const locationText = [claim.village, claim.district, claim.state].filter(Boolean).join(", ");
  const pptx = new window.PptxGenJS();
  pptx.layout = "LAYOUT_16x9";
  const slide = pptx.addSlide();

  slide.background = { color: "0B1120" };
  slide.addShape(pptx.ShapeType.rect, {
    x: 0.3, y: 0.3, w: 9.4, h: 5.0,
    line: { color: isGirl ? "F472B6" : "F59E0B", width: 4 },
    fill: { color: "111827" }
  });

  // Crown & Photo Placeholder
  slide.addText("👑", { x: 3.9, y: 0.55, w: 2.2, h: 0.6, align: "center", fontSize: 38 });
  if (claim.photoBase64) {
    slide.addImage({ data: claim.photoBase64, x: 4.15, y: 1.15, w: 1.7, h: 1.7, rounding: true });
  } else {
    slide.addShape(pptx.ShapeType.oval, { x: 4.15, y: 1.15, w: 1.7, h: 1.7, fill: { color: "1E293B" }, line: { color: "FBBF24", width: 2 } });
    slide.addText(isGirl ? "QUEEN" : "CHAMP", { x: 4.15, y: 1.8, w: 1.7, align: "center", fontSize: 14, bold: true, color: "FBBF24" });
  }

  if (lang === "HI") {
    const tag = isGirl ? "👑 सीज़न की क्वीन • विजेता" : "👑 विजेता ऑफ द सीज़न";
    slide.addText(tag, { x: 0.5, y: 3.0, w: 9, align: "center", fontSize: 20, bold: true, color: isGirl ? "F9A8D4" : "FBBF24" });
    slide.addText(claim.name || "Winner", { x: 0.5, y: 3.45, w: 9, align: "center", fontSize: 28, bold: true, color: "FFFFFF" });
    slide.addText(`📍 ${locationText}`, { x: 0.5, y: 4.05, w: 9, align: "center", fontSize: 14, color: "34D399" });
    slide.addText("अगले कैश चैलेंज में मुफ्त भाग लें और असली इनाम जीतें! • ExamSphere", { x: 0.5, y: 4.6, w: 9, align: "center", fontSize: 13, bold: true, color: "FDE68A" });
  } else {
    const tag = isGirl ? "👑 QUEEN • WINNER OF THE SEASON" : "👑 WINNER OF THE SEASON";
    slide.addText(tag, { x: 0.5, y: 3.0, w: 9, align: "center", fontSize: 20, bold: true, color: isGirl ? "F9A8D4" : "FBBF24" });
    slide.addText(claim.name || "Winner", { x: 0.5, y: 3.45, w: 9, align: "center", fontSize: 28, bold: true, color: "FFFFFF" });
    slide.addText(`📍 ${locationText}`, { x: 0.5, y: 4.05, w: 9, align: "center", fontSize: 14, color: "34D399" });
    slide.addText("Join the Next Cash Challenge Free & Win Real Cash! • ExamSphere", { x: 0.5, y: 4.6, w: 9, align: "center", fontSize: 13, bold: true, color: "FDE68A" });
  }

  pptx.writeFile({ fileName: `ExamSphere_Winner_${lang}_${claim.date || getTodayIST()}.pptx` });
};

window.submitCashChallenge = async function() {
  if (quizTimerInterval) clearInterval(quizTimerInterval);
  const user = auth.currentUser;
  if (!user || !activeChallenge) return;

  const timeTakenSec = Math.max(1, Math.round((Date.now() - quizStartTimeMs) / 1000));
  let correct = 0;
  let wrong = 0;
  activeChallenge.questions.forEach((q, idx) => {
    const chosen = quizState.answers[idx];
    if (chosen === undefined) return;
    if (chosen === q.ans) correct += 1;
    else wrong += 1;
  });

  const score = Number((correct * POS_MARK - wrong * NEG_MARK).toFixed(2));
  const total = activeChallenge.questions.length;
  const userName = user.displayName || "Aspirant";

  await setDoc(doc(db, "cash_challenge_entries", `${activeChallenge.todayKey}_${user.uid}`), {
    date: activeChallenge.todayKey,
    uid: user.uid,
    name: userName,
    score,
    correct,
    wrong,
    total,
    timeTakenSec,
    isFinale: activeChallenge.isFinaleDay,
    submittedAt: new Date().toISOString()
  });

  const body = document.getElementById("cc-modal-body");
  body.innerHTML = `
    <div class="text-center py-4 space-y-3">
      <p class="text-2xl">🎉</p>
      <h4 class="font-extrabold text-base text-slate-900 dark:text-white">Test Submitted!</h4>
      <p class="text-sm font-bold text-emerald-600 dark:text-emerald-400">Net Score: ${score} / ${total} (${correct} ✅ | ${wrong} ❌)</p>
      <p class="text-xs text-slate-500">Time Taken: ${timeTakenSec} sec (Tie-breaker)</p>
      <button onclick="window.downloadParticipationCertificate('${userName.replace(/'/g, "")}', ${score}, ${total}, '${activeChallenge.todayKey}')" class="w-full py-3 rounded-xl bg-amber-400 text-slate-950 text-xs font-extrabold">
        🎓 Download PPT Certificate
      </button>
      <button onclick="window.openCashChallengeLeaderboard()" class="w-full py-2.5 rounded-xl bg-slate-900 dark:bg-slate-800 text-white text-xs font-bold">
        View Ranks & Claim Prize →
      </button>
    </div>
  `;
};

window.submitRewardClaim = async function(event) {
  event.preventDefault();
  const user = auth.currentUser;
  if (!user) return;

  const fullName = document.getElementById("claim-name").value.trim();
  const gender = document.getElementById("claim-gender").value;
  const state = document.getElementById("claim-state").value.trim();
  const district = document.getElementById("claim-district").value.trim();
  const village = document.getElementById("claim-village").value.trim();
  const phone = document.getElementById("claim-phone").value.trim();
  const upi = document.getElementById("claim-upi").value.trim();
  const consent = document.getElementById("claim-consent").checked;
  const photoInput = document.getElementById("claim-photo");

  if (!consent) return alert("Please accept the promotional consent checkbox to submit your claim.");

  let photoBase64 = "";
  if (photoInput && photoInput.files && photoInput.files[0]) {
    try {
      photoBase64 = await compressImageFile(photoInput.files[0]);
    } catch (e) {}
  }

  const claimData = {
    date: activeChallenge.todayKey,
    uid: user.uid,
    name: fullName,
    gender,
    state,
    district,
    village,
    phone,
    upi,
    consent: true,
    photoBase64,
    prize: `₹${activeChallenge.prizeAmount} Cash Prize`,
    status: "PENDING",
    claimedAt: new Date().toISOString()
  };

  await setDoc(doc(db, "reward_claims", `${activeChallenge.todayKey}_${user.uid}`), claimData);

  // 1-Tap WhatsApp pre-filled message to Admin
  const msg = encodeURIComponent(
    `🏆 ExamSphere Winner Claim (${activeChallenge.todayKey})\n` +
    `Name: ${fullName} (${gender})\n` +
    `Location: ${village}, ${district}, ${state}\n` +
    `Phone: ${phone}\n` +
    `UPI: ${upi}\n` +
    `Prize: ₹${activeChallenge.prizeAmount}\n` +
    `(Consent given for FB/Social Media promotion. Sending photo next!)`
  );
  const waUrl = `https://wa.me/${ADMIN_WHATSAPP}?text=${msg}`;

  const body = document.getElementById("cc-modal-body");
  body.innerHTML = `
    <div class="text-center py-4 space-y-3">
      <p class="text-2xl">✅</p>
      <h4 class="font-extrabold text-sm text-emerald-700 dark:text-emerald-300">Details Saved Successfully!</h4>
      <p class="text-xs text-slate-500">Tap below to send your details & photo directly to ExamSphere WhatsApp for instant prize transfer.</p>
      <a href="${waUrl}" target="_blank" class="block w-full py-3 rounded-xl bg-emerald-600 text-white text-xs font-extrabold">
        📲 Send Details & Photo on WhatsApp
      </a>
    </div>
  `;
};

window.openCashChallengeLeaderboard = async function() {
  ensureModalExists();
  const body = document.getElementById("cc-modal-body");
  document.getElementById("cc-timer")?.classList.add("hidden");
  document.getElementById("cc-modal-title").innerText = `Leaderboard • ${activeChallenge.todayKey}`;
  body.innerHTML = `<p class="text-xs text-slate-400 text-center py-6">Loading rankings...</p>`;
  document.getElementById("cash-challenge-modal").classList.remove("hidden");

  try {
    const snap = await getDocs(query(collection(db, "cash_challenge_entries"), orderBy("score", "desc"), limit(50)));
    const entries = snap.docs
      .map(d => d.data())
      .filter(e => e.date === activeChallenge.todayKey)
      .sort((a, b) => (b.score - a.score) || ((a.timeTakenSec || 9999) - (b.timeTakenSec || 9999)));

    const winStatus = getWindowStatus();
    const user = auth.currentUser;

    if (winStatus !== "CLOSED" && !activeChallenge.isFinaleDay) {
      body.innerHTML = `
        <div class="text-center py-5">
          <p class="text-sm font-extrabold text-amber-500">🔒 Ranks Unlock at 11:00 PM IST</p>
          <p class="text-xs text-slate-500 dark:text-slate-400 mt-1">${entries.length} aspirants participated today.</p>
        </div>`;
      return;
    }

    const isTopper = user && entries.length > 0 && entries[0].uid === user.uid;
    let topperFormHtml = "";
    if (isTopper && activeChallenge.isFinaleDay) {
      const claimSnap = await getDoc(doc(db, "reward_claims", `${activeChallenge.todayKey}_${user.uid}`));
      if (!claimSnap.exists()) {
        topperFormHtml = `
          <form onsubmit="window.submitRewardClaim(event)" class="mb-4 p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-300 dark:border-emerald-500/40 space-y-2">
            <p class="text-xs font-extrabold text-emerald-800 dark:text-emerald-200">🏆 Congrats Topper! Claim ₹${activeChallenge.prizeAmount} Cash Prize</p>
            <input id="claim-name" type="text" placeholder="Full Name" value="${user.displayName || ""}" class="w-full p-2 text-xs rounded-lg border bg-white dark:bg-slate-900" required />
            <div class="grid grid-cols-2 gap-2">
              <select id="claim-gender" class="w-full p-2 text-xs rounded-lg border bg-white dark:bg-slate-900" required>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
              </select>
              <input id="claim-photo" type="file" accept="image/*" class="w-full p-1.5 text-[10px] rounded-lg border bg-white dark:bg-slate-900" />
            </div>
            <div class="grid grid-cols-3 gap-1.5">
              <input id="claim-state" type="text" placeholder="State" class="w-full p-2 text-xs rounded-lg border bg-white dark:bg-slate-900" required />
              <input id="claim-district" type="text" placeholder="District" class="w-full p-2 text-xs rounded-lg border bg-white dark:bg-slate-900" required />
              <input id="claim-village" type="text" placeholder="Village/Town" class="w-full p-2 text-xs rounded-lg border bg-white dark:bg-slate-900" required />
            </div>
            <div class="grid grid-cols-2 gap-2">
              <input id="claim-phone" type="tel" placeholder="Mobile Number" class="w-full p-2 text-xs rounded-lg border bg-white dark:bg-slate-900" required />
              <input id="claim-upi" type="text" placeholder="UPI ID (name@ybl)" class="w-full p-2 text-xs rounded-lg border bg-white dark:bg-slate-900" required />
            </div>
            <label class="flex items-start gap-2 text-[10px] text-slate-600 dark:text-slate-300 cursor-pointer">
              <input id="claim-consent" type="checkbox" class="mt-0.5 accent-emerald-600" required />
              <span>I agree that ExamSphere may use my name, photo, and location (State/District/Village/Town) for winner announcements on Facebook & social media. My mobile number & UPI ID stay private.</span>
            </label>
            <button type="submit" class="w-full py-2.5 rounded-lg bg-emerald-600 text-white text-xs font-extrabold">Submit & Open WhatsApp →</button>
          </form>
        `;
      } else {
        topperFormHtml = `<div class="mb-3 p-3 rounded-xl bg-emerald-500/15 text-xs font-bold text-emerald-700 dark:text-emerald-300">✅ Your payout claim is already submitted!</div>`;
      }
    }

    body.innerHTML = topperFormHtml + (entries.length ? `
      <div class="space-y-2">
        ${entries.map((e, i) => `
          <div class="flex items-center justify-between px-3.5 py-2.5 rounded-xl ${i === 0 ? "bg-amber-400/20 border border-amber-400" : "bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"} text-xs">
            <div class="flex items-center gap-2.5">
              <span class="font-black ${i === 0 ? "text-amber-500" : "text-slate-400"}">#${i + 1}</span>
              <div>
                <span class="font-bold text-slate-900 dark:text-white">${e.name} ${i === 0 ? "👑" : ""}</span>
                <span class="block text-[10px] text-slate-400">${e.timeTakenSec || "-"}s</span>
              </div>
            </div>
            <span class="font-extrabold text-emerald-600 dark:text-emerald-400">${e.score}/${e.total}</span>
          </div>
        `).join("")}
      </div>
    ` : `<p class="text-xs text-slate-400 text-center py-6">No entries yet.</p>`);
  } catch (err) {
    body.innerHTML = `<p class="text-xs text-red-500 text-center py-4">${err.message}</p>`;
  }
};

// Admin controls
window.saveChallengeCycleConfig = async function(cycleLength, prizeAmount) {
  await setDoc(doc(db, "app_config", "cash_challenge_cfg"), {
    cycleLength: Number(cycleLength || 1),
    prizeAmount: Number(prizeAmount || 10),
    updatedAt: new Date().toISOString()
  });
  alert(`✅ Cycle updated to ${cycleLength} Day(s) with ₹${prizeAmount} prize!`);
  initCashChallenge();
};

window.savePaidTestConfig = async function(title, fee, prizePool, upiLink) {
  await setDoc(doc(db, "app_config", "paid_test"), {
    active: true,
    title: title || "Mega Paid Test",
    fee: Number(fee || 10),
    prizePool: prizePool || "₹100+",
    upiLink: upiLink || "",
    updatedAt: new Date().toISOString()
  });
  alert("💰 Paid Test is now LIVE!");
  initCashChallenge();
};

window.loadAdminRewardClaims = async function() {
  const listEl = document.getElementById("admin-reward-claims-list");
  if (!listEl) return;
  listEl.innerHTML = `<p class="text-xs text-slate-400">Loading winner claims...</p>`;
  try {
    const snap = await getDocs(query(collection(db, "reward_claims"), orderBy("claimedAt", "desc"), limit(20)));
    if (snap.empty) {
      listEl.innerHTML = `<p class="text-xs text-slate-400">No winner claims yet.</p>`;
      return;
    }
    window._ccClaimsCache = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    listEl.innerHTML = window._ccClaimsCache.map((c, idx) => `
      <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 mb-2 space-y-1.5 text-xs">
        <div class="flex items-center justify-between">
          <span class="font-extrabold text-slate-900 dark:text-white">${c.name} (${c.gender})</span>
          <span class="text-[10px] text-amber-600 font-bold">${c.date}</span>
        </div>
        <p class="text-[11px] text-slate-500">📍 ${c.village}, ${c.district}, ${c.state} | 📞 ${c.phone} | UPI: ${c.upi}</p>
        <div class="grid grid-cols-2 gap-2 pt-1">
          <button onclick="window.downloadWinnerBannerPPT(window._ccClaimsCache[${idx}], 'EN')" class="py-1.5 rounded-lg bg-amber-400 text-slate-950 font-bold text-[11px]">📥 EN Winner PPT</button>
          <button onclick="window.downloadWinnerBannerPPT(window._ccClaimsCache[${idx}], 'HI')" class="py-1.5 rounded-lg bg-emerald-500 text-white font-bold text-[11px]">📥 HI Winner PPT</button>
        </div>
      </div>
    `).join("");
  } catch (e) {
    listEl.innerHTML = `<p class="text-xs text-red-500">${e.message}</p>`;
  }
};

export async function initCashChallenge() {
  const banner = document.getElementById("cash-challenge-banner");
  if (!banner) return;

  try {
    activeChallenge = await fetchChallengeData();
    if (!activeChallenge) { banner.innerHTML = ""; return; }

    const winStatus = getWindowStatus();
    const hasTodayNews = Boolean(activeChallenge.todayDoc && activeChallenge.questions.length > 0);
    const isMega = activeChallenge.isFinaleDay && activeChallenge.cycleLength >= 10;

    let statusHtml = "";
    let btnHtml = "";
    if (!hasTodayNews) {
      statusHtml = `<span class="px-2.5 py-1 rounded-full bg-white/15 text-amber-200 text-[10px] font-bold">⏸ Skipped (No news yet)</span>`;
      btnHtml = `<span class="text-[11px] text-slate-200">Not counted in cycle</span>`;
    } else if (winStatus === "BEFORE_OPEN") {
      statusHtml = `<span class="px-2.5 py-1 rounded-full bg-white/15 text-amber-200 text-[10px] font-bold">⏰ Opens 12:00 PM IST</span>`;
      btnHtml = `<button onclick="window.openCashChallengeQuiz()" class="px-4 py-2 rounded-xl bg-white/20 text-white text-xs font-extrabold">Starts 12 PM</button>`;
    } else if (winStatus === "LIVE") {
      statusHtml = `<span class="px-2.5 py-1 rounded-full bg-emerald-400 text-slate-950 text-[10px] font-extrabold animate-pulse">● LIVE • Till 11 PM</span>`;
      btnHtml = `<button onclick="window.openCashChallengeQuiz()" class="px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold shadow-md active:scale-95 transition">🔥 PLAY NOW</button>`;
    } else {
      statusHtml = `<span class="px-2.5 py-1 rounded-full bg-white/15 text-emerald-300 text-[10px] font-bold">✅ Closed • Ranks Out</span>`;
      btnHtml = `<button onclick="window.openCashChallengeLeaderboard()" class="px-4 py-2 rounded-xl bg-emerald-400 text-slate-950 text-xs font-extrabold">View Ranks →</button>`;
    }

    const paidBannerHtml = activeChallenge.paidTest ? `
      <div class="mt-2.5 p-3 rounded-xl bg-amber-400/15 border border-amber-400/50 flex items-center justify-between">
        <div>
          <p class="text-xs font-extrabold text-amber-300">💎 ${activeChallenge.paidTest.title} (₹${activeChallenge.paidTest.fee})</p>
          <p class="text-[10px] text-slate-200">Prize Pool: ${activeChallenge.paidTest.prizePool}</p>
        </div>
        ${activeChallenge.paidTest.upiLink ? `<a href="${activeChallenge.paidTest.upiLink}" target="_blank" class="px-3 py-1.5 rounded-lg bg-amber-400 text-slate-950 text-[11px] font-extrabold">Pay & Join</a>` : ""}
      </div>
    ` : "";

    banner.innerHTML = `
      <div class="relative overflow-hidden rounded-2xl p-4 shadow-lg border-2 border-amber-400/80 bg-gradient-to-br from-indigo-950 via-slate-900 to-amber-950 text-white">
        <div class="flex items-center justify-between gap-2 flex-wrap mb-2">
          <span class="px-2.5 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black uppercase">Day ${activeChallenge.cycleDay} / ${activeChallenge.cycleLength} Cycle</span>
          ${statusHtml}
        </div>
        <h3 class="font-extrabold text-base leading-snug text-amber-300">${activeChallenge.isFinaleDay ? `🏆 WIN ₹${activeChallenge.prizeAmount} REAL CASH TODAY!` : `💰 Free Challenge • Win ₹${activeChallenge.prizeAmount} Cash!`}</h3>
        <p class="text-xs text-slate-200 mt-1 mb-3">${isMega ? "80 Q / 30 Min Finale • +1/-0.25 Marking • PPT Certificate!" : "10 Questions • +1/-0.25 Marking • PPT Certificate & Cash Prize!"}</p>
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="text-[11px] font-semibold text-emerald-300">Published Days: ${activeChallenge.totalPublished}</span>
          ${btnHtml}
        </div>
        ${paidBannerHtml}
      </div>
    `;
  } catch (err) {
    console.warn("Cash challenge error:", err.message);
  }
}
