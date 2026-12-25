// Line 1 par auth aur ADMIN_EMAIL import karein:
import { auth, ADMIN_EMAIL, db, collection, getDocs, query, orderBy, limit } from "../../core/firebase-config.js";

let allArticles = [];
let currentFilter = "ALL";
let currentLang = "EN";
let isSpeaking = false;

// Local date key (IST safe)
function getTodayKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const todayKey = getTodayKey();

function getSavedTitles() {
  try {
    return JSON.parse(localStorage.getItem("ep_saved_articles") || "[]");
  } catch {
    return [];
  }
}

function getReadToday() {
  try {
    const data = JSON.parse(localStorage.getItem("ep_daily_reads") || "{}");
    return data.date === todayKey ? (data.titles || []) : [];
  } catch {
    return [];
  }
}

function formatReadableDate(dateStr) {
  if (!dateStr) return "Unknown Date";
  const parts = dateStr.split("-");
  if (parts.length !== 3) return dateStr;
  const dt = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  return dt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function formatMonthLabel(monthKey) {
  if (!monthKey || monthKey === "Other") return "Other";
  const [y, m] = monthKey.split("-");
  const dt = new Date(Number(y), Number(m) - 1, 1);
  return dt.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}

function updateGamificationUI() {
  const lastVisit = localStorage.getItem("ep_last_visit");
  let streak = parseInt(localStorage.getItem("ep_streak") || "1", 10);
  if (lastVisit && lastVisit !== todayKey) {
    const diffDays = Math.round((new Date(todayKey) - new Date(lastVisit)) / 86400000);
    streak = diffDays === 1 ? streak + 1 : 1;
  }
  localStorage.setItem("ep_last_visit", todayKey);
  localStorage.setItem("ep_streak", String(streak));

  const xp = parseInt(localStorage.getItem("ep_xp") || "0", 10);
  const reads = getReadToday().length;
  const capped = Math.min(reads, 5);
  const pct = Math.round((capped / 5) * 100);

  const streakEl = document.getElementById("header-streak");
  const xpEl = document.getElementById("header-xp");
  const savedBadge = document.getElementById("saved-count-badge");
  const missionBadge = document.getElementById("mission-percent-badge");
  const missionBar = document.getElementById("mission-progress-bar");
  const missionText = document.getElementById("mission-status-text");

  if (streakEl) streakEl.innerText = streak;
  if (xpEl) xpEl.innerText = xp;
  if (savedBadge) savedBadge.innerText = getSavedTitles().length;
  if (missionBadge) missionBadge.innerText = `${capped}/5`;
  if (missionBar) missionBar.style.width = `${pct}%`;
  if (missionText) {
    missionText.innerText = capped >= 5
      ? "🎉 Daily Reading Mission Completed! (+50 XP)"
      : `Read ${5 - capped} more Current Affairs today (+50 XP)`;
  }
}

export async function loadDailyFeed() {
  updateGamificationUI();
  const container = document.getElementById("feed-container");
  container.innerHTML = `<div class="text-center py-10 text-slate-500 text-base">Loading ExamSphere Feed...</div>`;

  try {
    const q = query(collection(db, "daily_feed"), orderBy("date", "desc"), limit(180));
    const snap = await getDocs(q);

    if (snap.empty) {
      container.innerHTML = `
        <div class="bg-white dark:bg-slate-900 rounded-2xl p-6 text-center border border-slate-200 dark:border-slate-800 shadow-sm">
          <p class="text-slate-600 dark:text-slate-300 font-medium text-base">No current affairs published yet.</p>
        </div>`;
      return;
    }

    allArticles = [];
    let latestDate = "";
    snap.docs.forEach((d, idx) => {
      const data = d.data();
      if (idx === 0) latestDate = data.date || "";
      (data.articles || []).forEach(art => {
        allArticles.push({ ...art, _date: data.date });
      });
    });

    const labelEl = document.getElementById("feed-date-label");
    if (labelEl) {
      labelEl.innerText = `Latest: ${latestDate} (${allArticles.length} Posts)`;
    }

    // Admin ke liye aaj ki news update reminder check
    checkAdminDailyReminder(latestDate);

    renderArticles();
  } catch (err) {
    container.innerHTML = `<div class="text-red-500 text-sm p-4">Error loading feed: ${err.message}</div>`;
  }
}

// 3. Admin Self-Reminder Banner (Sirf jab aaj ki date ka news publish na hua ho)
function checkAdminDailyReminder(latestDate) {
  const existingBanner = document.getElementById("admin-daily-reminder");
  if (existingBanner) existingBanner.remove();

  // Sirf Admin ko dikhega
const user = auth.currentUser;
if (!user || user.email !== ADMIN_EMAIL) return;

  // Sirf tab dikhega jab latest published date aaj se purani ho
  if (!latestDate || latestDate === todayKey) return;

  const container = document.getElementById("feed-container");
  if (!container || !container.parentNode) return;

  const banner = document.createElement("div");
  banner.id = "admin-daily-reminder";
  banner.className = "mb-3.5 p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-500/15 border border-rose-300 dark:border-rose-500/40 flex items-center justify-between gap-2";
  banner.innerHTML = `
    <div>
      <p class="text-xs font-extrabold text-rose-800 dark:text-rose-200">⏰ Today's News Pending (${todayKey})</p>
      <p class="text-[11px] text-rose-700 dark:text-rose-300">Last update was on ${latestDate}. Publish today's news!</p>
    </div>
    <button onclick="document.getElementById('admin-key-btn').click()" class="px-3 py-1.5 rounded-xl bg-rose-600 text-white text-xs font-bold whitespace-nowrap">
      Update Now
    </button>
  `;
  container.parentNode.insertBefore(banner, container);
}

export function setExamFilter(exam) {
  currentFilter = exam;
  document.querySelectorAll(".exam-pill").forEach(btn => {
    if (btn.dataset.exam === exam) {
      btn.className = "exam-pill px-3.5 py-1.5 rounded-full text-xs font-semibold bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 whitespace-nowrap";
    } else {
      btn.className = "exam-pill px-3.5 py-1.5 rounded-full text-xs font-medium bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 whitespace-nowrap";
    }
  });
  renderArticles();
}

window.toggleBookmarkArticle = function(globalIdx) {
  const item = allArticles[globalIdx];
  if (!item) return;
  let saved = getSavedTitles();
  if (saved.includes(item.title_en)) {
    saved = saved.filter(t => t !== item.title_en);
  } else {
    saved.push(item.title_en);
  }
  localStorage.setItem("ep_saved_articles", JSON.stringify(saved));
  updateGamificationUI();
  renderArticles();
};

function renderNewsCard(item, saved, readToday) {
  const globalIdx = allArticles.indexOf(item);
  const isSaved = saved.includes(item.title_en);
  const isRead = readToday.includes(item.title_en);

  return `
    <div class="bg-white dark:bg-slate-900 rounded-2xl p-4 border ${isRead ? "border-emerald-300 dark:border-emerald-800/70" : "border-slate-200 dark:border-slate-800"} shadow-xs transition">
      <div class="flex items-center justify-between mb-2">
        <div class="flex items-center gap-1.5 flex-wrap">
          <span class="px-2.5 py-1 rounded-md text-xs font-bold uppercase bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300">${item.category || "General"}</span>
          <span class="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300">🔥 High Yield</span>
        </div>
        <button onclick="window.toggleBookmarkArticle(${globalIdx})" title="Save for Revision" class="w-8 h-8 rounded-full flex items-center justify-center text-base ${isSaved ? "bg-amber-100 dark:bg-amber-500/20 text-amber-600" : "bg-slate-100 dark:bg-slate-800 text-slate-400"}">
          ${isSaved ? "★" : "☆"}
        </button>
      </div>

      <h3 class="font-bold text-slate-900 dark:text-white text-base leading-snug mb-1.5">${item.title_en}</h3>
      <p class="text-slate-600 dark:text-slate-300 text-sm leading-relaxed mb-3">${item.title_hi || ""}</p>

      <div class="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-3">
        <span>🎯 ${(item.exams || ["All Exams"]).join(" • ")}</span>
        <span>${isRead ? "✅ Read (+10 XP)" : "⏱ 1 min read"}</span>
      </div>

      <div class="flex gap-2">
        <button onclick="window.openAnalysisModal(${globalIdx})" class="flex-1 bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 text-white text-xs sm:text-sm font-semibold py-2.5 rounded-xl active:scale-95 transition">
          Read 360° Analysis
        </button>
        <button onclick="window.switchTab('tests')" class="flex-1 bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30 text-xs sm:text-sm font-semibold py-2.5 rounded-xl active:scale-95 transition">
          Practice Quiz →
        </button>
      </div>
    </div>`;
}

function renderArticles() {
  const container = document.getElementById("feed-container");
  const saved = getSavedTitles();
  const readToday = getReadToday();

  let filtered = allArticles;
  if (currentFilter === "SAVED") {
    filtered = allArticles.filter(a => saved.includes(a.title_en));
  } else if (currentFilter !== "ALL") {
    filtered = allArticles.filter(a => (a.exams || []).includes(currentFilter));
  }

  if (filtered.length === 0) {
    container.innerHTML = `<div class="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-sm">
      ${currentFilter === "SAVED" ? "No bookmarked articles yet. Tap ☆ on any news card to save it for revision." : "No articles available for this exam category."}
    </div>`;
    return;
  }

  // Group: Today (open) -> Current Month (Earlier) -> Former Months
  const todayItems = [];
  const monthGroups = {};

  filtered.forEach(item => {
    const d = item._date || "Unknown";
    if (d === todayKey) {
      todayItems.push(item);
      return;
    }
    const m = d.length >= 7 ? d.slice(0, 7) : "Other";
    if (!monthGroups[m]) monthGroups[m] = {};
    if (!monthGroups[m][d]) monthGroups[m][d] = [];
    monthGroups[m][d].push(item);
  });

  let html = "";

  // 1. Today's News (Directly Open on Home Screen)
  if (todayItems.length > 0) {
    html += `
      <details class="mb-4 bg-white dark:bg-slate-900 rounded-2xl border-2 border-amber-400 dark:border-amber-500 overflow-hidden shadow-sm" open>
        <summary class="list-none flex items-center justify-between px-4 py-3.5 cursor-pointer bg-amber-50 dark:bg-amber-500/15 border-b border-amber-200/80 dark:border-amber-500/30">
          <div class="flex items-center gap-2.5">
            <span class="text-lg">📰</span>
            <div>
              <p class="text-base font-extrabold text-slate-900 dark:text-white leading-tight">Today • ${formatReadableDate(todayKey)}</p>
              <p class="text-xs text-amber-800 dark:text-amber-300 font-medium">Latest Daily News</p>
            </div>
          </div>
          <span class="px-2.5 py-1 rounded-full text-xs font-extrabold bg-amber-400 text-slate-950">${todayItems.length}</span>
        </summary>
        <div class="p-3 space-y-3 bg-slate-50/50 dark:bg-slate-950/30">
          ${todayItems.map(item => renderNewsCard(item, saved, readToday)).join("")}
        </div>
      </details>
    `;
  }

  // 2. Current Month (Earlier) & Former Months
  const currentMonthKey = todayKey.slice(0, 7);
  const sortedMonths = Object.keys(monthGroups).sort((a, b) => b.localeCompare(a));

  html += sortedMonths.map(monthKey => {
    const datesObj = monthGroups[monthKey];
    const sortedDates = Object.keys(datesObj).sort((a, b) => b.localeCompare(a));
    const totalInMonth = sortedDates.reduce((sum, d) => sum + datesObj[d].length, 0);
    const isCurrentMonth = monthKey === currentMonthKey;

    const datesHtml = sortedDates.map(dateStr => {
      const items = datesObj[dateStr];
      return `
        <details class="mb-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
          <summary class="list-none flex items-center justify-between px-4 py-3 cursor-pointer bg-slate-50 dark:bg-slate-800/50">
            <div class="flex items-center gap-2.5">
              <span class="text-base">📄</span>
              <span class="text-sm font-bold text-slate-900 dark:text-white">${formatReadableDate(dateStr)}</span>
            </div>
            <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200">${items.length}</span>
          </summary>
          <div class="p-3 space-y-3">
            ${items.map(item => renderNewsCard(item, saved, readToday)).join("")}
          </div>
        </details>
      `;
    }).join("");

    const monthTitle = isCurrentMonth
      ? `${formatMonthLabel(monthKey)} (Earlier)`
      : formatMonthLabel(monthKey);

    return `
      <details class="mb-3.5 bg-white/70 dark:bg-slate-900/70 rounded-2xl border border-slate-300 dark:border-slate-700 overflow-hidden shadow-sm">
        <summary class="list-none flex items-center justify-between px-4 py-3.5 cursor-pointer bg-slate-900 dark:bg-slate-800 text-white">
          <div class="flex items-center gap-2.5">
            <span class="text-base">📅</span>
            <span class="text-sm sm:text-base font-extrabold tracking-wide">${monthTitle}</span>
          </div>
          <span class="px-2.5 py-1 rounded-full text-xs font-bold bg-white/15 text-amber-300">${totalInMonth} News</span>
        </summary>
        <div class="p-3">${datesHtml}</div>
      </details>
    `;
  }).join("");

  container.innerHTML = html;
}

window.openAnalysisModal = function(idx) {
  const item = allArticles[idx];
  if (!item) return;

  const reads = getReadToday();
  if (!reads.includes(item.title_en)) {
    reads.push(item.title_en);
    localStorage.setItem("ep_daily_reads", JSON.stringify({ date: todayKey, titles: reads }));
    const currentXp = parseInt(localStorage.getItem("ep_xp") || "0", 10);
    localStorage.setItem("ep_xp", String(currentXp + 10));
    updateGamificationUI();
    renderArticles();
  }

  currentLang = "EN";
  renderAnalysisContent(item);
  document.getElementById("analysis-modal").classList.remove("hidden");
};

window.toggleAnalysisLang = function() {
  currentLang = currentLang === "EN" ? "HI" : "EN";
  const idx = parseInt(document.getElementById("analysis-modal").dataset.idx, 10);
  renderAnalysisContent(allArticles[idx]);
};

function renderAnalysisContent(item) {
  const modal = document.getElementById("analysis-modal");
  modal.dataset.idx = allArticles.indexOf(item);
  const isEn = currentLang === "EN";

  document.getElementById("lang-toggle-btn").innerText = isEn ? "Switch to Hindi" : "Switch to English";
  document.getElementById("modal-category").innerText = item.category || "CURRENT AFFAIRS";
  document.getElementById("modal-title").innerText = isEn ? item.title_en : (item.title_hi || item.title_en);

  const facts = isEn ? (item.key_facts_en || []) : (item.key_facts_hi || item.key_facts_en || []);
  document.getElementById("modal-facts").innerHTML = facts.map(f => `<li class="mb-2">• ${f}</li>`).join("");

  const staticLink = isEn ? (item.static_gk_en || "") : (item.static_gk_hi || item.static_gk_en || "");
  document.getElementById("modal-static").innerText = staticLink;
}

// 1-Tap Audio Headlines Briefing
window.toggleAudioBriefing = function() {
  if (!("speechSynthesis" in window)) {
    alert("Audio briefing is not supported on this device browser.");
    return;
  }
  const icon = document.getElementById("audio-brief-icon");
  const label = document.getElementById("audio-brief-label");

  if (isSpeaking) {
    window.speechSynthesis.cancel();
    isSpeaking = false;
    icon.innerText = "🎧";
    label.innerText = "Listen Headlines";
    return;
  }

  const topHeadlines = allArticles.slice(0, 6).map((a, i) => `News ${i + 1}: ${a.title_en}.`).join(" ");
  if (!topHeadlines) return;

  const utter = new SpeechSynthesisUtterance(`Welcome to ExamSphere Daily Audio Briefing. ${topHeadlines}`);
  utter.lang = "en-IN";
  utter.rate = 0.95;
  utter.onend = () => {
    isSpeaking = false;
    icon.innerText = "🎧";
    label.innerText = "Listen Headlines";
  };

  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utter);
  isSpeaking = true;
  icon.innerText = "⏹️";
  label.innerText = "Stop Audio";
};
