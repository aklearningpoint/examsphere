import { db, collection, getDocs, query, orderBy, limit } from "../core/firebase-config.js";

let allArticles = [];
let currentFilter = "ALL";
let currentLang = "EN";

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

function syncThemeIcon() {
  const btn = document.getElementById("theme-toggle-btn");
  if (btn) btn.innerText = document.documentElement.classList.contains("dark") ? "☀️" : "🌙";
}

function updateSavedBadge() {
  const badge = document.getElementById("saved-count-badge");
  if (badge) badge.innerText = getSavedTitles().length;
}

function renderNewsCard(item, saved, readToday) {
  const globalIdx = allArticles.indexOf(item);
  const isSaved = saved.includes(item.title_en);
  const isRead = readToday.includes(item.title_en);

  return `
    <div class="rounded-xl p-4 border ${isRead ? "border-emerald-300 dark:border-emerald-800/70" : "border-slate-200 dark:border-slate-800"} bg-white dark:bg-slate-950/50 shadow-xs">
      <div class="flex items-center justify-between mb-2">
        <span class="px-2.5 py-1 rounded-md text-xs font-bold uppercase bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300">${item.category || "General"}</span>
        <button onclick="window.toggleBookmarkArticle(${globalIdx})" class="w-8 h-8 rounded-full flex items-center justify-center text-base ${isSaved ? "bg-amber-100 dark:bg-amber-500/20 text-amber-600" : "bg-slate-100 dark:bg-slate-800 text-slate-400"}">
          ${isSaved ? "★" : "☆"}
        </button>
      </div>
      <h3 class="font-bold text-slate-900 dark:text-white text-base leading-snug mb-1.5">${item.title_en}</h3>
      <p class="text-slate-600 dark:text-slate-300 text-sm leading-relaxed mb-3">${item.title_hi || ""}</p>
      <div class="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-3">
        <span>🎯 ${(item.exams || ["All Exams"]).join(" • ")}</span>
        <span>${isRead ? "✅ Read" : "⏱ 1 min read"}</span>
      </div>
      <button onclick="window.openAnalysisModal(${globalIdx})" class="w-full bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 text-white text-sm font-semibold py-2.5 rounded-xl active:scale-95 transition">
        Read 360° Analysis
      </button>
    </div>
  `;
}

async function loadArchiveFeed() {
  updateSavedBadge();
  const container = document.getElementById("archive-container");
  container.innerHTML = `<div class="text-center py-10 text-slate-500 text-base">Loading Date-Wise Archive...</div>`;

  try {
    const q = query(collection(db, "daily_feed"), orderBy("date", "desc"), limit(180));
    const snap = await getDocs(q);

    if (snap.empty) {
      container.innerHTML = `
        <div class="bg-white dark:bg-slate-900 rounded-2xl p-6 text-center border border-slate-200 dark:border-slate-800">
          <p class="text-slate-600 dark:text-slate-300 text-base font-medium">No current affairs published yet.</p>
        </div>`;
      return;
    }

    allArticles = [];
    snap.docs.forEach(docSnap => {
      const data = docSnap.data();
      (data.articles || []).forEach(art => {
        allArticles.push({ ...art, _date: data.date });
      });
    });

    const totalDates = new Set(allArticles.map(a => a._date)).size;
    const statusEl = document.getElementById("archive-status-label");
    if (statusEl) {
      statusEl.innerText = `${totalDates} Days • ${allArticles.length} Total News`;
    }
    renderDateWiseArchive();
  } catch (err) {
    container.innerHTML = `<div class="text-red-500 text-sm p-4">Error loading archive: ${err.message}</div>`;
  }
}

function renderDateWiseArchive() {
  const container = document.getElementById("archive-container");
  const saved = getSavedTitles();
  const readToday = getReadToday();

  let filtered = allArticles;
  if (currentFilter === "SAVED") {
    filtered = allArticles.filter(a => saved.includes(a.title_en));
  } else if (currentFilter !== "ALL") {
    filtered = allArticles.filter(a => (a.exams || []).includes(currentFilter));
  }

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-sm">
        ${currentFilter === "SAVED" ? "No bookmarked articles yet." : "No articles available for this exam category."}
      </div>`;
    return;
  }

  // Separate Today's articles from the rest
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

  let finalHtml = "";

  // 1. Sabse upar: Current Date (Today) News Folder
  if (todayItems.length > 0) {
    finalHtml += `
      <details class="date-folder mb-4 bg-white dark:bg-slate-900 rounded-2xl border-2 border-amber-400 dark:border-amber-500 overflow-hidden shadow-sm" open>
        <summary class="flex items-center justify-between px-4 py-3.5 cursor-pointer bg-amber-50 dark:bg-amber-500/15 border-amber-200 dark:border-amber-500/30">
          <div class="flex items-center gap-2.5">
            <span class="text-lg">📰</span>
            <div>
              <p class="text-base font-extrabold text-slate-900 dark:text-white leading-tight">Today • ${formatReadableDate(todayKey)}</p>
              <p class="text-xs text-amber-800 dark:text-amber-300 font-medium">Latest Daily News</p>
            </div>
          </div>
          <div class="flex items-center gap-2">
            <span class="px-2.5 py-1 rounded-full text-xs font-extrabold bg-amber-400 text-slate-950">${todayItems.length}</span>
            <span class="folder-arrow text-slate-600 dark:text-slate-300 text-sm">▼</span>
          </div>
        </summary>
        <div class="p-3 space-y-3">
          ${todayItems.map(item => renderNewsCard(item, saved, readToday)).join("")}
        </div>
      </details>
    `;
  }

  // 2. Uske neeche: Current Month aur Former Months (newest first)
  const currentMonthKey = todayKey.slice(0, 7);
  const sortedMonths = Object.keys(monthGroups).sort((a, b) => b.localeCompare(a));

  finalHtml += sortedMonths.map(monthKey => {
    const datesObj = monthGroups[monthKey];
    const sortedDates = Object.keys(datesObj).sort((a, b) => b.localeCompare(a));
    const totalInMonth = sortedDates.reduce((sum, d) => sum + datesObj[d].length, 0);
    const isCurrentMonth = monthKey === currentMonthKey;

    const datesHtml = sortedDates.map(dateStr => {
      const items = datesObj[dateStr];
      return `
        <details class="date-folder mb-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
          <summary class="flex items-center justify-between px-4 py-3 cursor-pointer bg-slate-50 dark:bg-slate-800/50 border-slate-100 dark:border-slate-800">
            <div class="flex items-center gap-2.5">
              <span class="text-base">📄</span>
              <span class="text-sm font-bold text-slate-900 dark:text-white">${formatReadableDate(dateStr)}</span>
            </div>
            <div class="flex items-center gap-2">
              <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200">${items.length}</span>
              <span class="folder-arrow text-slate-500 text-xs">▼</span>
            </div>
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
      <details class="date-folder mb-3.5 bg-white/70 dark:bg-slate-900/70 rounded-2xl border border-slate-300 dark:border-slate-700 overflow-hidden shadow-sm">
        <summary class="flex items-center justify-between px-4 py-3.5 cursor-pointer bg-slate-900 dark:bg-slate-800 text-white">
          <div class="flex items-center gap-2.5">
            <span class="text-base">📅</span>
            <span class="text-sm sm:text-base font-extrabold tracking-wide">${monthTitle}</span>
          </div>
          <div class="flex items-center gap-2">
            <span class="px-2.5 py-1 rounded-full text-xs font-bold bg-white/15 text-amber-300">${totalInMonth} News</span>
            <span class="folder-arrow text-slate-300 text-sm">▼</span>
          </div>
        </summary>
        <div class="p-3">${datesHtml}</div>
      </details>
    `;
  }).join("");

  container.innerHTML = finalHtml;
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
  updateSavedBadge();
  renderDateWiseArchive();
};

window.openAnalysisModal = function(idx) {
  const item = allArticles[idx];
  if (!item) return;

  const reads = getReadToday();
  if (!reads.includes(item.title_en)) {
    reads.push(item.title_en);
    localStorage.setItem("ep_daily_reads", JSON.stringify({ date: todayKey, titles: reads }));
    const currentXp = parseInt(localStorage.getItem("ep_xp") || "0", 10);
    localStorage.setItem("ep_xp", String(currentXp + 10));
    renderDateWiseArchive();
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

// Event Listeners
document.getElementById("theme-toggle-btn").addEventListener("click", () => {
  document.documentElement.classList.toggle("dark");
  localStorage.setItem("ep_theme", document.documentElement.classList.contains("dark") ? "dark" : "light");
  syncThemeIcon();
});

document.querySelectorAll(".exam-pill").forEach(btn => {
  btn.addEventListener("click", () => {
    currentFilter = btn.dataset.exam;
    document.querySelectorAll(".exam-pill").forEach(b => {
      b.className = b.dataset.exam === currentFilter
        ? "exam-pill px-3.5 py-1.5 rounded-full text-xs font-semibold bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 whitespace-nowrap"
        : "exam-pill px-3.5 py-1.5 rounded-full text-xs font-medium bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 whitespace-nowrap";
    });
    renderDateWiseArchive();
  });
});

syncThemeIcon();
loadArchiveFeed();
