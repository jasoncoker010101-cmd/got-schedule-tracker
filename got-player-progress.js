/* G.O.T. player progress, cloud favorites, profile XP and achievements. */
(() => {
  const db = window.GOT_SUPABASE;
  const PROGRESS = "got_user_anime_progress";
  const FAVORITES = "got_user_anime_favorites";
  const LOCAL_FAVORITES = "gotAnimeFavoritesV1";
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
  function track(player, meta) {
    if (!player || !meta?.anilistId || !meta?.episodeNumber) return;
    let userId = null, previous = null, lastSaved = 0, saving = false;
    const key = episodeKey(meta);
    const payload = async (completed) => {
      if (!userId || saving) return;
      const current = Math.max(0, Math.floor(Number(player.currentTime) || 0));
      const duration = Math.max(0, Math.floor(Number(player.duration) || 0));
      if (!completed && current - lastSaved < 8) return;
      saving = true;
      try {
        const row = {
          user_id: userId, episode_key: key, anilist_id: Number(meta.anilistId),
          anime_title: esc(meta.animeTitle).slice(0,250), anime_cover_url: meta.coverUrl || null,
          season_number: meta.seasonNumber || null, episode_number: Number(meta.episodeNumber),
          episode_title: esc(meta.episodeTitle || meta.title).slice(0,250), video_id: meta.videoId || null,
          current_time_seconds: completed ? (duration || current) : current,
          duration_seconds: duration, completed: !!completed || !!previous?.completed, updated_at: new Date().toISOString()
        };
        const { error } = await db.from(PROGRESS).upsert(row, { onConflict: "user_id,episode_key" });
        if (error) throw error;
        lastSaved = current;
        if (completed) document.dispatchEvent(new CustomEvent("got-episode-completed", { detail: row }));
      } catch (error) { console.warn("Could not save watch progress:", error.message); }
      finally { saving = false; }
    };
    user().then(async current => {
      if (!current) return;
      userId = current.id;
      const { data, error } = await db.from(PROGRESS).select("current_time_seconds,duration_seconds,completed")
        .eq("user_id", userId).eq("episode_key", key).maybeSingle();
      if (error) throw error;
      previous = data;
      if (previous && !previous.completed && previous.current_time_seconds > 15) {
        player.once("ready", () => {
          setTimeout(() => {
            try { player.currentTime = Math.min(previous.current_time_seconds, Math.max(0, (player.duration || previous.duration_seconds) - 5)); }
            catch (_) {}
          }, 700);
        });
      }
      player.on("timeupdate", () => { if (player.playing) payload(false); });
      player.on("ended", () => payload(true));
      player.on("timeupdate", () => {
        const duration = Number(player.duration) || 0;
        if (duration > 0 && Number(player.currentTime) / duration >= .9) payload(true);
      });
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
    const activity = document.getElementById("gotProfileActivity");
    const favoritesHost = document.getElementById("gotProfileFavorites");
    const achievementsHost = document.getElementById("gotProfileAchievements");
    if (!activity || !favoritesHost || !achievementsHost) return;
    activity.textContent = "Loading player activity…";
    favoritesHost.textContent = "Loading favorites…";
    achievementsHost.textContent = "Loading achievements…";
    try {
      const [progressResult, favoriteResult] = await Promise.all([
        db.from(PROGRESS).select("anime_title,anime_cover_url,season_number,episode_number,episode_title,current_time_seconds,duration_seconds,completed,updated_at,video_id,anilist_id").eq("user_id", userId).order("updated_at", { ascending: false }).limit(1000),
        db.from(FAVORITES).select("anilist_id,anime_title,cover_url,title_data,added_at").eq("user_id", userId).order("added_at", { ascending: false }).limit(200)
      ]);
      if (progressResult.error) throw progressResult.error;
      if (favoriteResult.error) throw favoriteResult.error;
      const rows = progressResult.data || [];
      const completed = rows.filter(row => row.completed);
      const animeCount = new Set(completed.map(row => row.anilist_id).filter(Boolean)).size;
      const xp = completed.length * 10;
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
      const achievements = [
        ["First Steps","Complete your first episode",1,completed.length],
        ["Binge Starter","Complete 10 episodes",10,completed.length],
        ["Anime Regular","Complete 25 episodes",25,completed.length],
        ["Dedicated Viewer","Complete 50 episodes",50,completed.length],
        ["Century Club","Complete 100 episodes",100,completed.length],
        ["Explorer","Complete episodes from 1 anime",1,animeCount],
        ["Variety Seeker","Complete episodes from 5 anime",5,animeCount],
        ["Anime Adventurer","Complete episodes from 10 anime",10,animeCount]
      ];
      achievements.forEach(([name,desc,goal,value]) => {
        const item = document.createElement("article"); item.className = "got-achievement" + (value >= goal ? " unlocked" : "");
        const icon = document.createElement("span"); icon.className = "got-achievement-icon"; icon.textContent = value >= goal ? "✦" : "◇";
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
  window.GOTProgress = { track, saveFavorite, syncFavorites, renderProfile, renderAnimeContinue };
  db?.auth?.onAuthStateChange(() => {
    setTimeout(() => {
      syncFavorites().then(renderAnimeContinue).catch(error => console.warn("G.O.T account sync:", error.message));
    }, 0);
  });
  syncFavorites().then(renderAnimeContinue).catch(error => { console.warn("G.O.T account sync:", error.message); renderAnimeContinue(); });
  resumeFromQuery();
  document.dispatchEvent(new Event("got-progress-ready"));
})();
