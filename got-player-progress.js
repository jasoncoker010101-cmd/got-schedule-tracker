/* G.O.T. player progress, cloud favorites, profile XP and achievements. */
(() => {
  const db = window.GOT_SUPABASE;
  const PROGRESS = "got_user_anime_progress";
  const FAVORITES = "got_user_anime_favorites";
  const LOCAL_FAVORITES = "gotAnimeFavoritesV1";
  let leaderboardRange = "all";
  const esc = value => String(value ?? "");
  const episodeKey = meta => [meta.anilistId || 0, meta.seasonNumber || 0, meta.episodeNumber || 0].join(":");
  async function user() {
    if (!db?.auth) return null;
    const { data, error } = await db.auth.getUser();
    if (error) throw error;
    return data.user || null;
  }
  function localFavorites() {
    try { return JSON.parse(localStorage.getItem(LOCAL_FAVORITES) || "{}") || {}; }
    catch { return {}; }
  }
  async function syncFavorites() {
    const current = await user();
    if (!current) return;
    const local = localFavorites();
    const { data, error } = await db.from(FAVORITES).select("anilist_id,anime_title,cover_url,title_data").eq("user_id", current.id);
    if (error) throw error;
    for (const row of data || []) local[row.anilist_id] = row.title_data && Object.keys(row.title_data).length
      ? row.title_data
      : { id: row.anilist_id, title: { english: row.anime_title }, coverImage: { large: row.cover_url } };
    localStorage.setItem(LOCAL_FAVORITES, JSON.stringify(local));
    window.dispatchEvent(new Event("got-favorites-synced"));
    for (const anime of Object.values(local)) {
      if (!anime?.id) continue;
      const { error: upsertError } = await db.from(FAVORITES).upsert({
        user_id: current.id, anilist_id: Number(anime.id),
        anime_title: anime.title?.english || anime.title?.romaji || anime.title?.native || "Anime",
        cover_url: anime.coverImage?.large || null, title_data: anime
      }, { onConflict: "user_id,anilist_id", ignoreDuplicates: true });
      if (upsertError) console.warn("Favorite sync skipped:", upsertError.message);
    }
  }
  async function saveFavorite(anime, isFavorite) {
    try {
      const current = await user();
      if (!current || !anime?.id) return;
      if (isFavorite) {
        const { error } = await db.from(FAVORITES).upsert({
          user_id: current.id, anilist_id: Number(anime.id),
          anime_title: anime.title?.english || anime.title?.romaji || anime.title?.native || "Anime",
          cover_url: anime.coverImage?.large || null, title_data: anime
        }, { onConflict: "user_id,anilist_id" });
        if (error) throw error;
      } else {
        const { error } = await db.from(FAVORITES).delete().eq("user_id", current.id).eq("anilist_id", Number(anime.id));
        if (error) throw error;
      }
    } catch (error) { console.warn("Cloud favorite sync unavailable:", error.message); }
  }
  const XP_MILESTONES = [
    { key: "watch_5_minutes", seconds: 300, xp: 5 },
    { key: "watch_20_minutes", seconds: 1200, xp: 15 }
  ];
  async function awardXP(userId, meta, key, milestone, xp) {
    const { error } = await db.from("got_user_anime_xp_events").upsert({
      user_id: userId, episode_key: key, milestone, xp,
      anime_title: esc(meta.animeTitle).slice(0,250)
    }, { onConflict: "user_id,episode_key,milestone", ignoreDuplicates: true });
    if (error) throw error;
    document.dispatchEvent(new CustomEvent("got-xp-awarded", { detail: { milestone, xp, animeTitle: meta.animeTitle } }));
  }
  function track(player, meta) {
    if (!player || !meta?.anilistId || !meta?.episodeNumber) return;
    let userId = null, previous = null, saving = false, awarding = false, pendingEnded = false;
    let verifiedSeconds = 0, lastMediaTime = null, lastWallTime = null, lastPersistedAt = 0;
    const key = episodeKey(meta);
    const persist = async (ended = false) => {
      if (!userId) return;
      if (saving) { if (ended) pendingEnded = true; return; }
      saving = true;
      try {
        const current = Math.max(0, Math.floor(Number(player.currentTime) || 0));
        const duration = Math.max(0, Math.floor(Number(player.duration) || 0));
        const validCompletion = ended && duration > 0 && verifiedSeconds >= Math.ceil(duration * 0.9);
        const wasCompleted = !!previous?.completed;
        const row = {
          user_id: userId, episode_key: key, anilist_id: Number(meta.anilistId),
          anime_title: esc(meta.animeTitle).slice(0,250), anime_cover_url: meta.coverUrl || null,
          season_number: meta.seasonNumber || null, episode_number: Number(meta.episodeNumber),
          episode_title: esc(meta.episodeTitle || meta.title).slice(0,250), video_id: meta.videoId || null,
          current_time_seconds: current, duration_seconds: duration,
          verified_watch_seconds: Math.max(verifiedSeconds, Number(previous?.verified_watch_seconds) || 0),
          completed: wasCompleted || validCompletion,
          completed_at: wasCompleted ? previous?.completed_at || new Date().toISOString() : validCompletion ? new Date().toISOString() : null,
          updated_at: new Date().toISOString()
        };
        const { error } = await db.from(PROGRESS).upsert(row, { onConflict: "user_id,episode_key" });
        if (error) throw error;
        previous = { ...previous, ...row };
        lastPersistedAt = Date.now();
        if (validCompletion && !wasCompleted) {
          await awardXP(userId, meta, key, "episode_completed", 30);
          document.dispatchEvent(new CustomEvent("got-episode-completed", { detail: row }));
        }
      } catch (error) { console.warn("Could not save verified watch progress:", error.message); }
      finally {
        saving = false;
        if (pendingEnded) { pendingEnded = false; persist(true); }
      }
    };
    const awardReachedMilestones = async () => {
      if (!userId || awarding) return;
      awarding = true;
      try {
        for (const milestone of XP_MILESTONES) {
          if (verifiedSeconds >= milestone.seconds) {
            await awardXP(userId, meta, key, milestone.key, milestone.xp);
          }
        }
      } catch (error) { console.warn("Could not award watch milestone:", error.message); }
      finally { awarding = false; }
    };
    user().then(async current => {
      if (!current) return;
      userId = current.id;
      const { data, error } = await db.from(PROGRESS)
        .select("current_time_seconds,duration_seconds,completed,completed_at,verified_watch_seconds")
        .eq("user_id", userId).eq("episode_key", key).maybeSingle();
      if (error) throw error;
      previous = data || {};
      verifiedSeconds = Math.max(0, Number(previous.verified_watch_seconds) || 0);
      if (previous.current_time_seconds > 15 && !previous.completed) {
        player.once("ready", () => {
          setTimeout(() => {
            try {
              player.currentTime = Math.min(previous.current_time_seconds, Math.max(0, (player.duration || previous.duration_seconds) - 5));
              lastMediaTime = null;
              lastWallTime = null;
            } catch (_) {}
          }, 700);
        });
      }
      await awardReachedMilestones();
      player.on("play", () => { lastMediaTime = null; lastWallTime = null; });
      player.on("pause", () => { lastMediaTime = null; lastWallTime = null; persist(false); });
      player.on("seeked", () => { lastMediaTime = null; lastWallTime = null; });
      player.on("ratechange", () => { lastMediaTime = null; lastWallTime = null; });
      player.on("ended", () => { persist(true); });
      window.setInterval(async () => {
        const now = Date.now();
        const mediaTime = Number(player.currentTime);
        const playing = !!player.playing;
        if (!playing || document.visibilityState !== "visible" || !Number.isFinite(mediaTime) || Number(player.speed) > 1.25) {
          lastMediaTime = null;
          lastWallTime = null;
          return;
        }
        if (lastMediaTime === null || lastWallTime === null) {
          lastMediaTime = mediaTime;
          lastWallTime = now;
          return;
        }
        const wallDelta = (now - lastWallTime) / 1000;
        const mediaDelta = mediaTime - lastMediaTime;
        lastMediaTime = mediaTime;
        lastWallTime = now;
        if (wallDelta < 0.65 || wallDelta > 2.5 || mediaDelta < 0.35 || mediaDelta > wallDelta * 1.3 + 0.2) return;
        verifiedSeconds += wallDelta;
        await awardReachedMilestones();
        if (now - lastPersistedAt >= 5000) await persist(false);
      }, 1000);
    }).catch(error => console.warn("Progress tracking unavailable:", error.message));
  }
  function makeCard(row, actionLabel) {
    const card = document.createElement(actionLabel === "Resume on Anime page" ? "button" : "article");
    if (card.tagName === "BUTTON") {
      card.type = "button";
      card.addEventListener("click", () => {
        const key = [row.anilist_id || 0, row.season_number || 0, row.episode_number || 0].join(":");
        window.location.href = "anime.html?resume=" + encodeURIComponent(key);
      });
    }
    card.className = "got-progress-card" + (card.tagName === "BUTTON" ? " got-progress-resume" : "");
    if (row.anime_cover_url || row.cover_url) {
      const img = document.createElement("img"); img.src = row.anime_cover_url || row.cover_url; img.alt = ""; img.loading = "lazy"; card.append(img);
    }
    const body = document.createElement("div");
    const title = document.createElement("strong"); title.textContent = row.anime_title || "Anime";
    const detail = document.createElement("span");
    detail.textContent = actionLabel === "Favorite" ? "Saved anime" : row.completed ? "Episode completed" : (row.season_number ? "Season " + row.season_number + " · " : "") + "Episode " + row.episode_number;
    body.append(title, detail);
    if (actionLabel) {
      const action = document.createElement("span"); action.className = "got-progress-action"; action.textContent = actionLabel; body.append(action);
    }
    card.append(body);
    return card;
  }
  async function renderProfile(userId) {
    renderLeaderboard(userId).catch(error => console.warn("G.O.T leaderboard:", error.message));
    const activity = document.getElementById("gotProfileActivity");
    const favoritesHost = document.getElementById("gotProfileFavorites");
    const achievementsHost = document.getElementById("gotProfileAchievements");
    if (!activity || !favoritesHost || !achievementsHost) return;
    activity.textContent = "Loading player activity…";
    favoritesHost.textContent = "Loading favorites…";
    achievementsHost.textContent = "Loading achievements…";
    try {
      const [progressResult, favoriteResult, xpResult] = await Promise.all([
        db.from(PROGRESS).select("anime_title,anime_cover_url,season_number,episode_number,episode_title,current_time_seconds,duration_seconds,verified_watch_seconds,completed,updated_at,video_id,anilist_id").eq("user_id", userId).order("updated_at", { ascending: false }).limit(1000),
        db.from(FAVORITES).select("anilist_id,anime_title,cover_url,title_data,added_at").eq("user_id", userId).order("added_at", { ascending: false }).limit(200),
        db.from("got_public_xp_leaderboard").select("total_xp,weekly_xp,week_start,watch_5_count,watch_20_count").eq("user_id", userId).maybeSingle()
      ]);
      if (progressResult.error) throw progressResult.error;
      if (favoriteResult.error) throw favoriteResult.error;
      if (xpResult.error) throw xpResult.error;
      const rows = progressResult.data || [];
      const completed = rows.filter(row => row.completed);
      const animeCount = new Set(completed.map(row => row.anilist_id).filter(Boolean)).size;
      const xp = Number(xpResult.data?.total_xp || 0);
      const level = Math.floor(xp / 100) + 1;
      const xpIntoLevel = xp % 100;
      const set = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = String(value); };
      set("gotProfileEpisodes", completed.length);
      set("gotProfileAnime", animeCount);
      set("gotProfileXP", xp.toLocaleString());
      set("gotProfileLevel", "LEVEL " + level);
      const xpFill = document.getElementById("gotProfileXpFill");
      if (xpFill) xpFill.style.width = xpIntoLevel + "%";
      set("gotProfileXpLabel", xpIntoLevel + " / 100 XP to next level");
      activity.replaceChildren();
      const recent = rows.slice(0, 8);
      const unfinished = rows.filter(row => !row.completed).slice(0, 4);
      if (unfinished.length) {
        const heading = document.createElement("h3"); heading.textContent = "Continue watching"; activity.append(heading);
        unfinished.forEach(row => activity.append(makeCard(row, "Resume on Anime page")));
      }
      const historyHeading = document.createElement("h3"); historyHeading.textContent = "Recent activity"; activity.append(historyHeading);
      if (!recent.length) { const empty = document.createElement("p"); empty.textContent = "No episodes watched yet. Sign in and play an episode to start your history."; activity.append(empty); }
      recent.forEach(row => activity.append(makeCard(row, row.completed ? "Completed" : "In progress")));
      favoritesHost.replaceChildren();
      const favs = favoriteResult.data || [];
      if (!favs.length) { favoritesHost.textContent = "No anime favorites saved yet. Add favorites from the Anime page while signed in."; }
      else favs.forEach(row => {
        const item = makeCard({ anime_title: row.anime_title, anime_cover_url: row.cover_url, episode_number: "" }, "Favorite");
        favoritesHost.append(item);
      });
      achievementsHost.replaceChildren();
      const fiveMinuteEpisodes = Number(xpResult.data?.watch_5_count || 0);
      const twentyMinuteEpisodes = Number(xpResult.data?.watch_20_count || 0);
      const achievements = [
        ["First Five","Watch 5 genuine minutes in an episode",1,fiveMinuteEpisodes,"clock-countdown","first-five"],
        ["Settled In","Watch 20 genuine minutes in an episode",1,twentyMinuteEpisodes,"hourglass-wait","settled-in"],
        ["First Finish","Complete an episode after watching at least 90%",1,completed.length,"winner-trophy","first-finish"],
        ["Binge Starter","Complete 10 episodes",10,completed.length,"film-movie","binge-starter"],
        ["Anime Regular","Complete 25 episodes",25,completed.length,"crown-emperor","anime-regular"],
        ["Dedicated Viewer","Complete 50 episodes",50,completed.length,"fire","dedicated-viewer"],
        ["Century Club","Complete 100 episodes",100,completed.length,"gem","century-club"],
        ["Explorer","Complete episodes from 1 anime",1,animeCount,"markers-rose-1","explorer"],
        ["Variety Seeker","Complete episodes from 5 anime",5,animeCount,"markers-location","variety-seeker"],
        ["Anime Adventurer","Complete episodes from 10 anime",10,animeCount,"creature-dragon","anime-adventurer"]
      ];
      achievements.forEach(([name,desc,goal,value,iconName,badgeKey]) => {
        const item = document.createElement("article"); item.className = "got-achievement" + (value >= goal ? " unlocked" : "");
        const art = {
"clock-countdown":["...######...","..##....##..",".##......##.","##...##...##","##...##...##","##........##","##........##","##........##","##........##",".##......##.","..##....##..","...######..."],
"hourglass-wait":["############","..########..","...######...","....####....",".....##.....","......#.....",".....##.....","....####....","...######...","..########..","############","............"],
"winner-trophy":["##........##",".##......##.",".##......##.","..##....##..","...######...","....####....",".....##.....","...######...","..##....##..",".##########.","....####....","....####...."],
"film-movie":["############","##.##.##.##.","##.##.##.##.","############","##........##","##........##","##........##","##........##","############","##.##.##.##.","##.##.##.##.","############"],
"crown-emperor":["............","#..#....#..#","##.##..##.##","############","############",".##########.",".##########.","..########..","..########..","............","............","............"],
"fire":[".....##.....","....####....","...##.###...","..##..####..",".##...#####.",".##..######.","##..###.###.","##.####..##.","##.###...##.",".##..##.##..","..########..","...######..."],
"gem":[".....##.....","....####....","...######...","..########..",".##########.","############",".##########.","..########..","...######...","....####....",".....##.....","............"],
"markers-rose-1":["...####.....","..######....",".##....##...","##......##..","##...##..##..","##..####.##..","##...##..##..","##......##..",".##....##...","..######....","...####.....","............"],
"markers-location":["...####.....","..######....",".########...",".########...","..######....","...####.....","....##......","....##......","....##......",".....##.....","......##....","............"],
"creature-dragon":["....###.....","...#####....","..##..###...",".##....##...","##.##..##...","##..#######.",".##.##...##..","..###....##..","...##...##...","..##...##....",".##...##.....","##...##......"]
};
const icon = document.createElement("span");
icon.className = "got-achievement-icon";
icon.dataset.badge = badgeKey;
icon.setAttribute("role", "img");
icon.setAttribute("aria-label", name + " badge");
icon.title = name;
const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
svg.setAttribute("viewBox", "0 0 12 12");
svg.setAttribute("aria-hidden", "true");
svg.setAttribute("shape-rendering", "crispEdges");
(art[iconName] || art.gem).forEach((rawRow, y) => {
  const row = rawRow.padEnd(12, ".").slice(0, 12);
  [...row].forEach((cell, x) => {
    if (cell !== "#") return;
    const pixel = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    pixel.setAttribute("x", String(x));
    pixel.setAttribute("y", String(y));
    pixel.setAttribute("width", "1");
    pixel.setAttribute("height", "1");
    pixel.setAttribute("fill", "currentColor");
    svg.append(pixel);
  });
});
icon.append(svg);
        const copy = document.createElement("div"); const strong = document.createElement("strong"); strong.textContent = name;
        const small = document.createElement("span"); small.textContent = desc;
        const progress = document.createElement("small"); progress.textContent = Math.min(value,goal) + " / " + goal;
        copy.append(strong,small,progress); item.append(icon,copy); achievementsHost.append(item);
      });
    } catch (error) {
      [activity,favoritesHost,achievementsHost].forEach(host => host.textContent = "Player data is temporarily unavailable.");
      console.error("G.O.T profile data:", error);
    }
  }
  async function renderLeaderboard(profileUserId) {
    const host = document.getElementById("gotProfileLeaderboard");
    if (!host) return;
    host.textContent = "Loading the G.O.T. leaderboard…";
    const range = leaderboardRange;
    const now = new Date();
    const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    const weekStart = monday.toISOString().slice(0, 10);
    const scoreColumn = range === "week" ? "weekly_xp" : "total_xp";
    let query = db.from("got_public_xp_leaderboard").select("user_id,total_xp,weekly_xp,week_start");
    if (range === "week") query = query.eq("week_start", weekStart);
    const { data, error } = await query.order(scoreColumn, { ascending: false }).order("user_id", { ascending: true }).limit(50);
    if (error) throw error;
    const rows = data || [];
    const ids = rows.map(row => row.user_id);
    let profiles = [];
    if (ids.length) {
      const result = await db.from("profiles").select("id,username,avatar_url").in("id", ids);
      if (result.error) throw result.error;
      profiles = result.data || [];
    }
    const profileMap = new Map(profiles.map(profile => [profile.id, profile]));
    const controls = document.createElement("div"); controls.className = "got-leaderboard-controls";
    [["all","All time"],["week","This week"]].forEach(([key,label]) => {
      const button = document.createElement("button"); button.type = "button";
      button.className = "got-leaderboard-filter" + (range === key ? " active" : "");
      button.setAttribute("aria-pressed", String(range === key)); button.textContent = label;
      button.addEventListener("click", () => {
        if (leaderboardRange === key) return;
        leaderboardRange = key;
        renderLeaderboard(profileUserId).catch(err => { host.textContent = "Leaderboard is temporarily unavailable."; console.warn(err); });
      });
      controls.append(button);
    });
    const hint = document.createElement("p"); hint.className = "got-leaderboard-hint";
    hint.textContent = range === "week" ? "Weekly XP · resets every Monday at 00:00 UTC" : "All-time XP · top 50 players";
    const list = document.createElement("div"); list.className = "got-leaderboard-list";
    if (!rows.length) {
      const empty = document.createElement("p"); empty.className = "got-leaderboard-empty";
      empty.textContent = range === "week" ? "No XP earned this week yet. Be the first on the board." : "No players have earned XP yet. Start watching to claim the first spot.";
      list.append(empty);
    }
    rows.forEach((row, index) => {
      const score = Number(row[scoreColumn] || 0);
      const profile = profileMap.get(row.user_id);
      const item = document.createElement("article");
      item.className = "got-leaderboard-row" + (index < 3 ? " top-three top-" + (index + 1) : "") + (row.user_id === profileUserId ? " is-viewed-player" : "");
      const rank = document.createElement("span"); rank.className = "got-leaderboard-rank"; rank.textContent = "#" + (index + 1);
      const avatar = document.createElement("span"); avatar.className = "got-leaderboard-avatar";
      if (profile?.avatar_url) { const img = document.createElement("img"); img.src = profile.avatar_url; img.alt = ""; img.loading = "lazy"; avatar.append(img); }
      else avatar.textContent = (profile?.username || "G").slice(0,1).toUpperCase();
      const identity = document.createElement("div"); identity.className = "got-leaderboard-identity";
      const name = document.createElement("strong"); name.textContent = profile?.username || "G.O.T Player";
      const level = document.createElement("small"); level.textContent = "LEVEL " + (Math.floor(score / 100) + 1);
      identity.append(name, level);
      const points = document.createElement("strong"); points.className = "got-leaderboard-score"; points.textContent = score.toLocaleString() + " XP";
      item.append(rank, avatar, identity, points); list.append(item);
    });
    host.replaceChildren(controls, hint, list);
  }
  async function resumeFromQuery() {
    const key = new URLSearchParams(window.location.search).get("resume");
    if (!key || typeof window.GOT_OPEN_REACTION_PLAYER !== "function") return;
    try {
      const current = await user();
      if (!current) return;
      const { data, error } = await db.from(PROGRESS)
        .select("anime_title,anime_cover_url,season_number,episode_number,episode_title,video_id,anilist_id")
        .eq("user_id", current.id).eq("episode_key", key).maybeSingle();
      if (error) throw error;
      if (!data?.video_id) return;
      const meta = { anilistId: data.anilist_id, animeTitle: data.anime_title, coverUrl: data.anime_cover_url,
        seasonNumber: data.season_number, episodeNumber: data.episode_number, episodeTitle: data.episode_title, videoId: data.video_id };
      window.GOT_OPEN_REACTION_PLAYER(data.video_id, data.episode_title || data.anime_title,
        "https://www.youtube.com/watch?v=" + data.video_id, meta);
    } catch (error) { console.warn("Could not resume saved episode:", error.message); }
  }
  async function renderAnimeContinue() {
    const host = document.getElementById("gotPersonalContinue");
    if (!host) return;
    try {
      const current = await user();
      if (!current) { host.textContent = "Sign in to save personal progress across devices."; return; }
      const { data, error } = await db.from(PROGRESS).select("anime_title,anime_cover_url,season_number,episode_number,episode_title,current_time_seconds,duration_seconds,completed,updated_at,video_id,anilist_id")
        .eq("user_id", current.id).eq("completed", false).order("updated_at", { ascending: false }).limit(4);
      if (error) throw error;
      host.replaceChildren();
      if (!data?.length) { host.textContent = "Your personal continue-watching list will appear here as you watch."; return; }
      data.forEach(row => {
        const button = document.createElement("button"); button.type = "button"; button.className = "got-progress-card got-progress-resume";
        if (row.anime_cover_url) { const img = document.createElement("img"); img.src = row.anime_cover_url; img.alt = ""; button.append(img); }
        const copy = document.createElement("span"); const strong = document.createElement("strong"); strong.textContent = row.anime_title;
        const detail = document.createElement("small"); detail.textContent = (row.season_number ? "Season " + row.season_number + " · " : "") + "Episode " + row.episode_number + " · Resume";
        copy.append(strong,detail); button.append(copy);
        button.addEventListener("click", () => {
          const meta = { anilistId: row.anilist_id, animeTitle: row.anime_title, coverUrl: row.anime_cover_url, seasonNumber: row.season_number, episodeNumber: row.episode_number, episodeTitle: row.episode_title, videoId: row.video_id };
          if (row.video_id && typeof window.GOT_OPEN_REACTION_PLAYER === "function") window.GOT_OPEN_REACTION_PLAYER(row.video_id, row.episode_title || row.anime_title, "https://www.youtube.com/watch?v=" + row.video_id, meta);
          else window.location.href = "anime.html";
        });
        host.append(button);
      });
    } catch (error) { host.textContent = "Could not load your personal watch list."; console.warn(error); }
  }
  window.GOTProgress = { track, saveFavorite, syncFavorites, renderProfile, renderAnimeContinue, renderLeaderboard };
  db?.auth?.onAuthStateChange(() => {
    setTimeout(() => {
      syncFavorites().then(renderAnimeContinue).catch(error => console.warn("G.O.T account sync:", error.message));
    }, 0);
  });
  syncFavorites().then(renderAnimeContinue).catch(error => { console.warn("G.O.T account sync:", error.message); renderAnimeContinue(); });
  resumeFromQuery();
  document.dispatchEvent(new Event("got-progress-ready"));
})();
