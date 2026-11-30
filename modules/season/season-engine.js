import { auth, db, doc, getDoc, setDoc, collection, getDocs, query, where, orderBy, limit, provider, signInWithPopup } from "../../core/firebase-config.js";

const SEASON_DOC_PATH = ["app_config", "active_season"];

function getTodayStr() {
  return new Date().toISOString().slice(0, 10);
}

function getYesterdayStr() {
  return new Date(Date.now() - 86400000).toISOString().slice(0, 10);
}

function enumerateDatesInclusive(startStr, endStr) {
  const dates = [];
  if (!startStr || !endStr || startStr > endStr) return dates;
  let cur = new Date(`${startStr}T00:00:00Z`);
  const end = new Date(`${endStr}T00:00:00Z`);
  while (cur <= end) {
    dates.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return dates;
}

// Evaluate Daily Attendance & Auto-Elimination
export function evaluateUserSeasonStatus(season, userSeasonData) {
  if (!season || !season.title) return { state: "NO_SEASON" };
  if (!userSeasonData || !userSeasonData.registered) {
    const today = getTodayStr();
    const regOpen = !season.regEndDate || today <= season.regEndDate;
    return { state: regOpen ? "OPEN_TO_REGISTER" : "REGISTRATION_CLOSED" };
  }

  const today = getTodayStr();
  const yesterday = getYesterdayStr();
  const startDate = season.startDate;
  const finaleDate = season.finaleDate;

  if (!startDate || today < startDate) {
    return { state: "REGISTERED_WAITING_START", streakDays: 0 };
  }

  const checkUpTo = finaleDate && yesterday > finaleDate ? finaleDate : yesterday;
  const requiredDates = enumerateDatesInclusive(startDate, checkUpTo);
  const attendedSet = new Set(userSeasonData.attendedDates || []);

  const missedDate = requiredDates.find(d => !attendedSet.has(d));
  if (missedDate) {
    return {
      state: "ELIMINATED",
      missedDate,
      streakDays: attendedSet.size
    };
  }

  const todayCompleted = attendedSet.has(today);
  return {
    state: "QUALIFIED",
    streakDays: attendedSet.size,
    todayCompleted
  };
}

// Record Today's Attendance When Any Test Is Submitted
export async function recordSeasonDailyAttendance(scoreEarned = 0) {
  const user = auth.currentUser;
  if (!user) return;

  try {
    const seasonSnap = await getDoc(doc(db, ...SEASON_DOC_PATH));
    if (!seasonSnap.exists()) return;
    const season = seasonSnap.data();

    const userRef = doc(db, "users", user.uid);
    const userSnap = await getDoc(userRef);
    const uData = userSnap.exists() ? userSnap.data() : {};
    const sProg = uData.season_progress || {};

    if (!sProg.registered || sProg.seasonId !== season.seasonId) return;

    const evalRes = evaluateUserSeasonStatus(season, sProg);
    if (evalRes.state === "ELIMINATED") return;

    const today = getTodayStr();
    const attendedDates = Array.from(new Set([...(sProg.attendedDates || []), today]));
    const updatedProgress = {
      ...sProg,
      attendedDates,
      totalScore: Number(((sProg.totalScore || 0) + Number(scoreEarned || 0)).toFixed(2)),
      lastActiveDate: today
    };

    await setDoc(userRef, {
      uid: user.uid,
      name: user.displayName || "Aspirant",
      email: user.email || "",
      season_progress: updatedProgress
    }, { merge: true });
  } catch (err) {
    console.warn("Season attendance sync skipped:", err.message);
  }
}

// Claim ₹99 -> ₹0 Monthly Pass
window.claimFreeMonthlySeasonPass = async function() {
  let user = auth.currentUser;
  if (!user) {
    try {
      const res = await signInWithPopup(auth, provider);
      user = res.user;
    } catch {
      return alert("Please sign in with Google to activate your Monthly Pass.");
    }
  }

  const seasonSnap = await getDoc(doc(db, ...SEASON_DOC_PATH));
  if (!seasonSnap.exists()) return alert("No active batch is open right now.");
  const season = seasonSnap.data();

  const today = getTodayStr();
  if (season.regEndDate && today > season.regEndDate) {
    return alert("Registration for the current batch is closed. Join the next batch waitlist below.");
  }

  const userRef = doc(db, "users", user.uid);
  await setDoc(userRef, {
    uid: user.uid,
    name: user.displayName || "Aspirant",
    email: user.email || "",
    season_progress: {
      seasonId: season.seasonId,
      registered: true,
      registeredAt: new Date().toISOString(),
      attendedDates: [],
      totalScore: 0,
      finaleBooked: false
    }
  }, { merge: true });

  alert("Monthly All-Test Pass Activated (₹0)! Complete at least 1 test daily from the start date to stay qualified.");
  initSeasonSystem();
};

// Join Waitlist for Next Month's Batch (For Late Visitors)
window.joinNextBatchWaitlist = async function() {
  let user = auth.currentUser;
  if (!user) {
    try {
      const res = await signInWithPopup(auth, provider);
      user = res.user;
    } catch {
      return alert("Please sign in with Google to join the next batch waitlist.");
    }
  }

  await setDoc(doc(db, "users", user.uid), {
    uid: user.uid,
    name: user.displayName || "Aspirant",
    email: user.email || "",
    next_batch_waitlist: true,
    waitlistJoinedAt: new Date().toISOString()
  }, { merge: true });

  alert("You are on the priority waitlist for the next batch! Keep practicing daily mock sets to stay ahead.");
  initSeasonSystem();
};

// Book ₹11 Grand Finale Entry Interest (Demand Validation)
window.bookGrandFinaleEntry = async function() {
  const user = auth.currentUser;
  if (!user) return alert("Please sign in first.");

  const userRef = doc(db, "users", user.uid);
  const snap = await getDoc(userRef);
  if (!snap.exists() || !snap.data().season_progress?.registered) return;

  await setDoc(userRef, {
    season_progress: {
      ...snap.data().season_progress,
      finaleBooked: true,
      finaleBookedAt: new Date().toISOString()
    }
  }, { merge: true });

  alert("Your ₹11 Grand Finale seat has been reserved! You will get instant access on Finale Day.");
  initSeasonSystem();
};

// Build Mystery Blur Leaderboard (Current User Always Shown Clear in 2nd Slot, Ranks & Others Blurred Until Finale Reveal)
function renderMysteryLeaderboard(season, currentUserName, revealRanks, qualifiedList) {
  if (revealRanks && qualifiedList.length > 0) {
    return `
      <div class="mt-3 pt-3 border-t border-white/15">
        <p class="text-[10px] font-extrabold uppercase tracking-wider text-emerald-300 mb-2">🏆 Official Final Standings (Unveiled)</p>
        <div class="space-y-1.5">
          ${qualifiedList.slice(0, 5).map((u, idx) => `
            <div class="flex items-center justify-between px-3 py-2 rounded-xl ${idx === 0 ? "bg-amber-400/20 border border-amber-400/50" : "bg-white/5"} text-xs">
              <div class="flex items-center gap-2">
                <span class="font-black text-amber-300">#${idx + 1}</span>
                <span class="font-bold text-white">${u.name}</span>
              </div>
              <span class="font-extrabold text-emerald-300">${u.score} pts</span>
            </div>
          `).join("")}
        </div>
      </div>
    `;
  }

  const displayName = currentUserName || "You (Sign In)";
  return `
    <div class="mt-3 pt-3 border-t border-white/15">
      <div class="flex items-center justify-between mb-2">
        <span class="text-[10px] font-extrabold uppercase tracking-wider text-amber-300">🔒 Live Contender Standings</span>
        <span class="text-[9px] text-slate-300">Ranks unlock after 50-Q Finale</span>
      </div>

      <div class="space-y-1.5 select-none">
        <!-- Row 1: Blurred Top Contender -->
        <div class="flex items-center justify-between px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs">
          <div class="flex items-center gap-2">
            <span class="blur-[4px] font-black text-amber-300">#01</span>
            <span class="blur-[5px] font-semibold text-slate-200">Aarav Sharma</span>
          </div>
          <span class="blur-[5px] font-bold text-slate-300">148.5 pts</span>
        </div>

        <!-- Row 2: Current Student Clear in 2nd Slot, Rank & Score Hidden -->
        <div class="flex items-center justify-between px-3 py-2.5 rounded-xl bg-gradient-to-r from-amber-400/25 to-emerald-400/20 border border-amber-300/60 text-xs shadow-xs">
          <div class="flex items-center gap-2">
            <span class="blur-[4px] font-black text-amber-200">#02</span>
            <span class="font-extrabold text-white">${displayName}</span>
            <span class="px-1.5 py-0.5 rounded bg-emerald-500/30 text-emerald-200 text-[9px] font-bold">YOU</span>
          </div>
          <span class="text-[10px] font-bold text-amber-200">🔥 Top Zone</span>
        </div>

        <!-- Row 3: Blurred Contender -->
        <div class="flex items-center justify-between px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs">
          <div class="flex items-center gap-2">
            <span class="blur-[4px] font-black text-slate-400">#03</span>
            <span class="blur-[5px] font-semibold text-slate-200">Priya Verma</span>
          </div>
          <span class="blur-[5px] font-bold text-slate-300">141.0 pts</span>
        </div>

        <!-- Row 4: Blurred Contender -->
        <div class="flex items-center justify-between px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs">
          <div class="flex items-center gap-2">
            <span class="blur-[4px] font-black text-slate-400">#04</span>
            <span class="blur-[5px] font-semibold text-slate-200">Rohan Kumar</span>
          </div>
          <span class="blur-[5px] font-bold text-slate-300">136.5 pts</span>
        </div>
      </div>
    </div>
  `;
}

export async function initSeasonSystem() {
  const homeBanner = document.getElementById("season-promo-banner");
  const testsBanner = document.getElementById("tests-challenge-status");
  if (!homeBanner && !testsBanner) return;

  try {
    const seasonSnap = await getDoc(doc(db, ...SEASON_DOC_PATH));
    if (!seasonSnap.exists()) {
      if (homeBanner) homeBanner.innerHTML = "";
      if (testsBanner) testsBanner.innerHTML = "";
      return;
    }

    const season = seasonSnap.data();
    const user = auth.currentUser;
    let userDoc = {};
    if (user) {
      const uSnap = await getDoc(doc(db, "users", user.uid));
      if (uSnap.exists()) userDoc = uSnap.data();
    }

    const sProg = userDoc.season_progress && userDoc.season_progress.seasonId === season.seasonId
      ? userDoc.season_progress
      : null;

    const evalRes = evaluateUserSeasonStatus(season, sProg);

    let qualifiedList = [];
    if (season.revealRanks) {
      const usersSnap = await getDocs(query(collection(db, "users"), limit(50)));
      usersSnap.docs.forEach(d => {
        const sp = d.data().season_progress;
        if (sp && sp.registered && sp.seasonId === season.seasonId) {
          const check = evaluateUserSeasonStatus(season, sp);
          if (check.state === "QUALIFIED") {
            qualifiedList.push({
              name: d.data().name || "Aspirant",
              score: sp.totalScore || 0
            });
          }
        }
      });
      qualifiedList.sort((a, b) => b.score - a.score);
    }

    const winnerNoticeHtml = season.winnerText ? `
      <div class="mb-2.5 px-3 py-2 rounded-xl bg-emerald-500/20 border border-emerald-400/50 text-xs font-extrabold text-emerald-200">
        🎉 Grand Winner: ${season.winnerText}
      </div>
    ` : "";

    let actionAreaHtml = "";
    if (evalRes.state === "OPEN_TO_REGISTER") {
      actionAreaHtml = `
        <div class="flex items-center justify-between bg-white/10 rounded-xl p-3 mt-2.5 border border-white/15">
          <div>
            <span class="text-[10px] uppercase font-bold text-amber-300 block">Limited Registration Open till ${season.regEndDate}</span>
            <div class="flex items-baseline gap-2 mt-0.5">
              <span class="text-xs line-through text-slate-400 font-bold">₹99</span>
              <span class="text-lg font-black text-emerald-300">₹0 FREE</span>
              <span class="text-[10px] text-slate-200">Monthly Pass</span>
            </div>
          </div>
          <button onclick="window.claimFreeMonthlySeasonPass()" class="px-3.5 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold active:scale-95 transition">
            Claim Free Pass →
          </button>
        </div>
      `;
    } else if (evalRes.state === "REGISTRATION_CLOSED") {
      actionAreaHtml = `
        <div class="bg-rose-500/15 border border-rose-400/40 rounded-xl p-3 mt-2.5">
          <p class="text-xs font-bold text-rose-200">Registration for this batch is closed.</p>
          <p class="text-[11px] text-slate-300 mt-0.5">You can still attempt all free practice mock sets daily and reserve your spot for the next batch.</p>
          <button onclick="window.joinNextBatchWaitlist()" class="mt-2 w-full py-2 rounded-xl bg-white text-slate-950 text-xs font-extrabold">
            ${userDoc.next_batch_waitlist ? "✅ Waitlist Joined for Next Batch" : "🔔 Notify Me for Next Batch"}
          </button>
        </div>
      `;
    } else if (evalRes.state === "REGISTERED_WAITING_START") {
      actionAreaHtml = `
        <div class="bg-emerald-500/15 border border-emerald-400/40 rounded-xl p-3 mt-2.5 text-xs">
          <p class="font-extrabold text-emerald-300">✅ Monthly Pass Active (₹0)</p>
          <p class="text-slate-200 mt-0.5">Batch starts on <strong>${season.startDate}</strong>. Do not miss a single day's test after start!</p>
        </div>
      `;
    } else if (evalRes.state === "ELIMINATED") {
      actionAreaHtml = `
        <div class="bg-rose-500/20 border border-rose-400/50 rounded-xl p-3 mt-2.5 text-xs">
          <p class="font-extrabold text-rose-200">❌ Eliminated from Prize Race (Missed ${evalRes.missedDate})</p>
          <p class="text-slate-200 mt-0.5">Daily continuity was broken. Keep practicing free tests every day to prepare for the next batch!</p>
          <button onclick="window.joinNextBatchWaitlist()" class="mt-2 px-3 py-1.5 rounded-lg bg-white/15 text-white text-[11px] font-bold">
            ${userDoc.next_batch_waitlist ? "✅ Enrolled for Next Batch Alert" : "Join Next Batch Priority List →"}
          </button>
        </div>
      `;
    } else if (evalRes.state === "QUALIFIED") {
      const todayBadge = evalRes.todayCompleted
        ? `<span class="px-2 py-0.5 rounded bg-emerald-500/30 text-emerald-200 text-[10px] font-bold">✅ Today's Test Done</span>`
        : `<span class="px-2 py-0.5 rounded bg-amber-400 text-slate-950 text-[10px] font-extrabold animate-pulse">⚠️ Attempt 1 Test Today!</span>`;

      const finaleBtn = sProg?.finaleBooked
        ? `<span class="text-[11px] font-bold text-emerald-300">🎟️ ₹11 50-Q Finale Seat Reserved (${season.finaleDate})</span>`
        : `<button onclick="window.bookGrandFinaleEntry()" class="px-3 py-1.5 rounded-lg bg-amber-400 text-slate-950 text-[11px] font-extrabold">Reserve ₹11 50-Q Finale Seat →</button>`;

      actionAreaHtml = `
        <div class="bg-emerald-500/15 border border-emerald-400/40 rounded-xl p-3 mt-2.5 space-y-2">
          <div class="flex items-center justify-between">
            <span class="text-xs font-extrabold text-emerald-300">🛡️ Status: QUALIFIED (${evalRes.streakDays} Days Streak)</span>
            ${todayBadge}
          </div>
          <div class="pt-2 border-t border-white/10 flex items-center justify-between flex-wrap gap-2">
            <span class="text-[10px] text-slate-300">Finale Date: <strong>${season.finaleDate || "Month End"}</strong></span>
            ${finaleBtn}
          </div>
        </div>
      `;
    }

    const leaderboardHtml = renderMysteryLeaderboard(
      season,
      user?.displayName ? user.displayName.split(" ")[0] : "You",
      Boolean(season.revealRanks),
      qualifiedList
    );

    const fullCardHtml = `
      <div class="bg-gradient-to-br from-[#172554] via-slate-900 to-[#1e3a52] text-white rounded-2xl p-4 shadow-md border border-indigo-500/30">
        ${winnerNoticeHtml}
        <div class="flex items-center justify-between">
          <span class="px-2 py-0.5 rounded bg-amber-400/20 text-amber-300 text-[10px] font-extrabold uppercase">🏆 30-Day Consistency Championship</span>
          <span class="text-[10px] text-slate-300">Win 1-Mo Recharge / Test Pass</span>
        </div>
        <h3 class="font-extrabold text-sm mt-1.5">${season.title}</h3>
        <p class="text-[11px] text-slate-300 mt-0.5">Attempt at least 1 test daily without missing a single day to unlock the 50-MCQ Grand Finale.</p>
        ${actionAreaHtml}
        ${leaderboardHtml}
      </div>
    `;

    if (homeBanner) homeBanner.innerHTML = fullCardHtml;
    if (testsBanner) testsBanner.innerHTML = fullCardHtml;
  } catch (err) {
    console.warn("Season widget skipped:", err.message);
  }
}
