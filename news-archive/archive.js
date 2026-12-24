import { db, collection, getDocs, query, orderBy, limit, startAfter } from "../core/firebase-config.js";

let allArticles = [];
let currentFilter = "ALL";
let currentLang = "EN";
let lastVisibleDoc = null;
let hasMoreDocs = true;
let isLoadingMore = false;
const BATCH_SIZE = 30;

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

function updateStatusLabel() {
  const totalDates = new Set(allArticles.map(a => a._date)).size;
  const statusEl = document.getElementById("archive-status-label");
  if (statusEl) {
    statusEl.innerText = `${totalDates} Days • ${allArticles.length} News Loaded`;
  }
}

async function loadArchiveFeed(isLoadMore = false) {
  if (isLoadingMore) return;
  isLoadingMore = true;
  updateSavedBadge();

  const container = document.getElementById("archive-container");
  if (!isLoadMore) {
    allArticles = [];
    lastVisibleDoc = null;
    hasMoreDocs = true;
    container.innerHTML = `<div class="text-center py-10 text-slate-400 text-sm">Loading Date-Wise Archive...</div>`;
  } else {
    const moreBtn = document.getElementById("load-more-btn");
    if (moreBtn) {
      moreBtn.disabled = true;
      moreBtn.innerText = "Loading older news...";
    }
  }

  try {
    const constraints = [orderBy("date", "desc")];
    if (isLoadMore && lastVisibleDoc) {
      constraints.push(startAfter(lastVisibleDoc));
    }
    constraints.push(limit(BATCH_SIZE));

    const q = query(collection(db, "daily_feed"), ...constraints);
    const snap = await getDocs(q);

    if (snap.empty) {
      hasMoreDocs = false;
      if (!isLoadMore) {
        container.innerHTML = `
          <div class="bg-white dark:bg-slate-900 rounded-2xl p-6 text-center border border-slate-200 dark:border-slate-800">
            <p class="text-slate-600 dark:text-slate-300 text-sm font-medium">No current affairs published yet.</p>
          </div>`;
      } else {
        renderDateWiseArchive();
      }
      isLoadingMore = false;
      return;
    }

    lastVisibleDoc = snap.docs[snap.docs.length - 1];
    hasMoreDocs = snap.docs.length === BATCH_SIZE;

    snap.docs.forEach(docSnap => {
      const data = docSnap.data();
      (data.articles || []).forEach(art => {
        allArticles.push({ ...art, _date: data.date });
      });
    });

    updateStatusLabel();
    renderDateWiseArchive();
  } catch (err) {
    container.innerHTML = `<div class="text-red-500 text-sm p-4">Error loading archive: ${err.message}</div>`;
  } finally {
    isLoadingMore = false;
  }
}

window.loadOlderNews = function() {
  if (hasMoreDocs && !isLoadingMore) {
    loadArchiveFeed(true);
  }
};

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

  let html = "";

  if (filtered.length === 0) {
    html = `
      <div class="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-xs mb-3">
        ${currentFilter === "SAVED" ? "No bookmarked articles yet." : "No articles available for this exam category in loaded dates."}
      </div>`;
  } else {
    // Group by Month -> Date
    const monthGroups = {};
    filtered.forEach(item => {
      const d = item._date || "Unknown";
      const m = d.length >= 7 ? d.slice(0, 7) : "Other";
      if (!monthGroups[m]) monthGroups[m] = {};
      if (!monthGroups[m][d]) monthGroups[m][d] = [];
      monthGroups[m][d].push(item);
    });

    const currentMonthKey = todayKey.slice(0, 7);
    const sortedMonths = Object.keys(monthGroups).sort((a, b) => b.localeCompare(a));

    html = sortedMonths.map(monthKey => {
      const datesObj = monthGroups[monthKey];
      const sortedDates = Object.keys(datesObj).sort((a, b) => b.localeCompare(a));
      const totalInMonth = sortedDates.reduce((sum, d) => sum + datesObj[d].length, 0);
      const isCurrentMonth = monthKey === currentMonthKey;

      const datesHtml = sortedDates.map(dateStr => {
        const items = datesObj[dateStr];
        const isToday = dateStr === todayKey;

        return `
          <details class="date-folder mb-2.5 bg-white dark:bg-slate-900 rounded-xl border ${isToday ? "border-amber-400/80 dark:border-amber-500/60" : "border-slate-200 dark:border-slate-800"} overflow-hidden" ${isToday ? "open" : ""}>
            <summary class="flex items-center justify-between px-3.5 py-2.5 cursor-pointer border-slate-100 dark:border-slate-800 ${isToday ? "bg-amber-50/70 dark:bg-amber-500/10" : "bg-slate-50/70 dark:bg-slate-800/40"}">
              <div class="flex items-center gap-2">
                <span class="text-xs">${isToday ? "📰" : "📄"}</span>
                <span class="text-xs font-bold text-slate-900 dark:text-white">${isToday ? "Today • " : ""}${formatReadableDate(dateStr)}</span>
              </div>
              <div class="flex items-center gap-2">
                <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${isToday ? "bg-amber-400 text-slate-950" : "bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200"}">${items.length}</span>
                <span class="folder-arrow text-slate-400 text-[10px]">▼</span>
              </div>
            </summary>

            <div class="p-2.5 space-y-2">
              ${items.map(item => {
                const globalIdx = allArticles.indexOf(item);
                const isSaved = saved.includes(item.title_en);
                const isRead = readToday.includes(item.title_en);

                return `
                  <div class="rounded-xl p-3 border ${isRead ? "border-emerald-200/80 dark:border-emerald-800/60" : "border-slate-200/80 dark:border-slate-800"} bg-white dark:bg-slate-950/40">
                    <div class="flex items-center justify-between mb-1.5">
                      <span class="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300">${item.category || "General"}</span>
                      <button onclick="window.toggleBookmarkArticle(${globalIdx})" class="w-7 h-7 rounded-full flex items-center justify-center text-sm ${isSaved ? "bg-amber-100 dark:bg-amber-500/20 text-amber-600" : "bg-slate-100 dark:bg-slate-800 text-slate-400"}">
                        ${isSaved ? "★" : "☆"}
                      </button>
                    </div>
                    <h3 class="font-bold text-slate-900 dark:text-white text-[13px] leading-snug mb-1">${item.title_en}</h3>
                    <p class="text-slate-600 dark:text-slate-400 text-xs leading-relaxed mb-2">${item.title_hi || ""}</p>
                    <button onclick="window.openAnalysisModal(${globalIdx})" class="w-full bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 text-white text-xs font-semibold py-2 rounded-xl active:scale-95 transition">
                      Read 360° Analysis
                    </button>
                  </div>
                `;
              }).join("")}
            </div>
          </details>
        `;
      }).join("");

      return `
        <details class="date-folder mb-3.5 bg-white/60 dark:bg-slate-900/60 rounded-2xl border border-slate-300/80 dark:border-slate-700 overflow-hidden shadow-sm" ${isCurrentMonth ? "open" : ""}>
          <summary class="flex items-center justify-between px-4 py-3 cursor-pointer bg-slate-900 dark:bg-slate-800 text-white">
            <div class="flex items-center gap-2">
              <span>📅</span>
              <span class="text-xs font-extrabold tracking-wide">${formatMonthLabel(monthKey)}</span>
            </div>
            <div class="flex items-center gap-2">
              <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/15 text-amber-300">${totalInMonth} News</span>
              <span class="folder-arrow text-slate-300 text-xs">▼</span>
            </div>
          </summary>
          <div class="p-2.5">${datesHtml}</div>
        </details>
      `;
    }).join("");
  }

  // Load Older News Button (Pagination)
  if (hasMoreDocs) {
    html += `
      <button id="load-more-btn" onclick="window.loadOlderNews()" class="w-full mt-2 py-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-extrabold text-slate-800 dark:text-amber-300 shadow-sm active:scale-[0.99] transition">
        📥 Load Older News (Next ${BATCH_SIZE} Days)
      </button>
    `;
  } else if (allArticles.length > 0) {
    html += `<p class="text-center text-[11px] text-slate-400 mt-4 mb-2">✅ All published news loaded</p>`;
  }

  container.innerHTML = html;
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
  document.getElementById("modal-facts").innerHTML = facts.map(f => `<li class="mb-1.5">• ${f}</li>`).join("");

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
loadArchiveFeed(false);
