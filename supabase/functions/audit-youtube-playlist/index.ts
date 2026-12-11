import { withSupabase } from "jsr:@supabase/server@^1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function getVideoId(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.hostname === "youtu.be") return url.pathname.split("/").filter(Boolean)[0] ?? null;
    if (url.hostname.endsWith("youtube.com")) {
      if (url.pathname === "/watch") return url.searchParams.get("v");
      const parts = url.pathname.split("/").filter(Boolean);
      if (["shorts", "embed", "live"].includes(parts[0] ?? "")) return parts[1] ?? null;
    }
  } catch { /* invalid URL */ }
  return null;
}

function isNonEpisodeContent(title: string): boolean {
  // Movie promotions and standalone music/ending videos are not TV episodes.
  // Classify from the title only: descriptions often contain unrelated episode
  // references that must not be used to assign an episode number to these videos.
  return /\b(?:movie|film|special video|trailer|teaser|music video|opening|ending|soundtrack|official audio)\b/i.test(title) ||
    /\b(?:sister leveling|mommy leveling)\b/i.test(title) ||
    /\bopening\s*(?:&|and|\/)\s*ending\b/i.test(title);
}

function romanToNumber(value: string): number | null {
  const roman = value.toUpperCase();
  if (!/^(?=.)M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(roman)) return null;
  const values: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < roman.length; i++) {
    const current = values[roman[i]];
    const next = values[roman[i + 1]] ?? 0;
    total += current < next ? -current : current;
  }
  return total >= 1 && total <= 20 ? total : null;
}

function extractSeasonNumber(text: string): number | null {
  // Anime parts map directly to the matching season slot in the tracker:
  // Part 1 / Part I -> Season 1, Part 7 / Part VII -> Season 7.
  // An explicit SEASON/S label takes precedence if both are present.
  const explicit = text.match(/\bSEASON\s*(\d{1,2})\b|\bS(\d{1,2})(?=\s*E(?:P)?\.?\s*\d{1,3}|\s*(?:\b|[-|:]))/i);
  const part = text.match(/\bPART\s*(\d{1,2}|[IVXLCDM]{1,8})\b/i);
  const raw = explicit?.[1] ?? explicit?.[2] ?? part?.[1];
  if (!raw) return null;
  const number = /^\d+$/.test(raw) ? Number(raw) : romanToNumber(raw);
  return number != null && Number.isInteger(number) && number >= 1 && number <= 20 ? number : null;
}

function extractEpisodeRange(text: string): { start: number; end: number } | null {
  const compact = text.match(/\bS\d{1,2}\s*E(?:P)?\.?\s*(\d{1,3})(?:\s*(?:-|–|—|TO|THROUGH)\s*(?:E(?:P)?\.?\s*)?(\d{1,3}))?\b/i);
  if (compact) {
    const start = Number(compact[1]), end = Number(compact[2] ?? compact[1]);
    if (Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end >= start && end - start <= 20) return { start, end };
    return null;
  }
  const forward = /\b(?:EPISODES?|EPS?\.?|E)\s*#?\s*(\d{1,3})(?:\s*(?:-|–|—|TO|THROUGH|&|AND)\s*(?:(?:EPISODES?|EPS?\.?)\s*)?#?\s*(\d{1,3}))?\b/i;
  const reverse = /\b(\d{1,3})\s*(?:-|–|—|TO|THROUGH)\s*(\d{1,3})\s*(?:EPISODES?|EPS?\.?)\b/i;
  const match = text.match(forward) ?? text.match(reverse);
  if (!match) return null;
  const start = Number(match[1]), end = Number(match[2] ?? match[1]);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end - start > 20) return null;
  if (match[2] && /&|\bAND\b/i.test(match[0]) && end !== start + 1) return null;
  return { start, end };
}


type SelectedAnimeVerification = {
  status: "confirmed" | "ambiguous" | "unverified";
  conflict: boolean;
  confidence: number;
  sources: string[];
  format: string | null;
  episodes: number | null;
  seriesPartNumber: number | null;
  hasPrequel: boolean;
  note: string;
};

function normalizeAnimeName(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

function animeNameSimilarity(query: string, names: string[]): number {
  const q = normalizeAnimeName(query);
  if (!q) return 0;
  const qTokens = new Set(q.split(" ").filter((x) => x.length > 1));
  let best = 0;
  for (const value of names) {
    const name = normalizeAnimeName(value);
    if (!name) continue;
    if (name === q) return 1;
    if (name.startsWith(q + " ") || name.startsWith(q + ":")) best = Math.max(best, 0.94);
    else if (q.startsWith(name + " ") || q.startsWith(name + ":")) best = Math.max(best, 0.92);
    else {
      const tokens = new Set(name.split(" ").filter((x) => x.length > 1));
      const overlap = [...qTokens].filter((x) => tokens.has(x)).length;
      const recall = overlap / Math.max(1, qTokens.size);
      const precision = overlap / Math.max(1, tokens.size);
      if (recall >= 0.8 && precision >= 0.65) best = Math.max(best, 0.82 + 0.14 * (2 * overlap / Math.max(1, qTokens.size + tokens.size)));
    }
  }
  return best;
}

async function fetchIdentityJson(url: string, init: RequestInit = {}): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7500);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return await response.json();
  } finally { clearTimeout(timer); }
}


async function getAniListSeriesPartNumber(media: any): Promise<number | null> {
  if (media?.format !== "TV" || !Number.isInteger(Number(media?.id))) return null;
  const query = \`query ($id: Int!) {
    Media(id: $id, type: ANIME) {
      id format
      relations { edges { relationType node { id format } } }
    }
  }\`;
  let current = media, partNumber = 1;
  const seen = new Set<number>([Number(media.id)]);
  for (let depth = 0; depth < 7; depth++) {
    const prequels = (current?.relations?.edges ?? []).filter((edge: any) =>
      edge?.relationType === "PREQUEL" &&
      Number.isInteger(Number(edge?.node?.id)) &&
      edge?.node?.format === "TV"
    );
    if (!prequels.length) return partNumber;
    if (prequels.length !== 1) return null;
    const previousId = Number(prequels[0].node.id);
    if (seen.has(previousId)) return null;
    seen.add(previousId);
    const payload = await fetchIdentityJson("https://graphql.anilist.co", {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables: { id: previousId } }),
    });
    const previous = payload?.data?.Media;
    if (!previous || previous.format !== "TV") return null;
    current = previous;
    partNumber++;
  }
  return null;
}

function cleanSelectedAnimeTitle(value: string): string {
  return value
    .replace(/\bS\d{1,2}\s*E(?:P)?\.?\s*\d{1,3}(?:\s*(?:-|–|—|TO|THROUGH)\s*\d{1,3})?/gi, " ")
    .replace(/\b(?:SEASON|PART)\s*(?:\d{1,2}|[IVXLCDM]{1,8})\b/gi, " ")
    .replace(/\b(?:EPISODES?|EPS?\.?|EP|E)\s*#?\s*\d{1,3}(?:\s*(?:-|–|—|TO|THROUGH|&|AND)\s*\d{1,3})?/gi, " ")
    .replace(/[\s:|–—-]+$/g, "").replace(/\s+/g, " ").trim();
}

async function verifySelectedAnime(animeTitle: string, anilistId: number): Promise<SelectedAnimeVerification> {
  const identityQuery = cleanSelectedAnimeTitle(animeTitle) || animeTitle;
  const anilistQuery = \`query ($id: Int!) {
    Media(id: $id, type: ANIME) {
      id title { english romaji native } synonyms format episodes
      relations { edges { relationType node { id format } } }
    }
  }\`;
  const kitsuUrl = "https://kitsu.io/api/edge/anime?" +
    new URLSearchParams({ "filter[text]": identityQuery, "page[limit]": "12" }).toString();
  const malClientId = Deno.env.get("MAL_CLIENT_ID");
  const malUrl = "https://api.myanimelist.net/v2/anime?" +
    new URLSearchParams({ q: identityQuery, limit: "10", fields: "id,title,alternative_titles" }).toString();

  const tasks: Promise<any>[] = [
    fetchIdentityJson("https://graphql.anilist.co", {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query: anilistQuery, variables: { id: anilistId } }),
    }),
    fetchIdentityJson(kitsuUrl, { headers: { Accept: "application/vnd.api+json", "User-Agent": "GOTGamesAnimeResolver/1.0" } }),
  ];
  if (malClientId) tasks.push(fetchIdentityJson(malUrl, { headers: { "X-MAL-CLIENT-ID": malClientId } }));

  const settled = await Promise.allSettled(tasks);
  const sources: string[] = [];
  const failures: string[] = [];
  const ani = settled[0].status === "fulfilled" ? settled[0].value?.data?.Media : null;
  const kitsuRows = settled[1].status === "fulfilled" ? settled[1].value?.data ?? [] : [];
  const malRows = settled[2]?.status === "fulfilled" ? settled[2].value?.data ?? [] : [];

  if (settled[0].status === "rejected") failures.push("AniList unavailable");
  if (settled[1].status === "rejected") failures.push("Kitsu unavailable");
  if (malClientId && settled[2]?.status === "rejected") failures.push("MyAnimeList unavailable");

  if (!ani || Number(ani.id) !== anilistId) {
    return {
      status: "unverified", conflict: false, confidence: 0, sources,
      format: null, episodes: null, seriesPartNumber: null, hasPrequel: false,
      note: failures.join(" · ") || "AniList did not return the selected anime ID; the owner-selected ID was retained.",
    };
  }

  const aniNames = [
    ani.title?.english, ani.title?.romaji, ani.title?.native,
    ...(Array.isArray(ani.synonyms) ? ani.synonyms : []),
  ].filter((x): x is string => typeof x === "string" && x.length > 0);
  const titleScore = animeNameSimilarity(identityQuery, aniNames);
  sources.push("AniList");
  const kitsuScore = Math.max(0, ...kitsuRows.map((item: any) => {
    const attrs = item?.attributes ?? {};
    const names = [attrs.canonicalTitle, ...Object.values(attrs.titles ?? {}), ...(attrs.abbreviatedTitles ?? [])]
      .filter((x): x is string => typeof x === "string");
    return animeNameSimilarity(aniNames[0] ?? animeTitle, names);
  }));
  if (kitsuScore >= 0.90) sources.push("Kitsu");
  const malScore = Math.max(0, ...malRows.map((row: any) => {
    const node = row.node ?? row, alt = node.alternative_titles ?? {};
    return animeNameSimilarity(aniNames[0] ?? animeTitle, [node.title, alt.en, alt.ja, ...(alt.synonyms ?? [])].filter(Boolean));
  }));
  if (malScore >= 0.90) sources.push("MyAnimeList");

  const conflict = titleScore < 0.72;
  const ambiguous = titleScore >= 0.72 && titleScore < 0.88;
  const status: SelectedAnimeVerification["status"] = conflict ? "ambiguous" : ambiguous ? "ambiguous" : "confirmed";
  const seriesPartNumber = status === "confirmed" && ani.format === "TV"
    ? await getAniListSeriesPartNumber(ani).catch(() => null)
    : null;
  const note = conflict
    ? "The selected AniList ID belongs to " + (ani.title?.english || ani.title?.romaji || "a different anime") +
      ", which does not match the selected anime title. Automatic adding is blocked."
    : ambiguous
      ? "AniList returned the selected ID, but its title is not a strong match for the selected name. Check the anime identity."
      : "Selected anime confirmed by " + sources.join(" + ") + " (" + Math.round(titleScore * 100) + "% title match)." +
        (failures.length ? " " + failures.join(" · ") : "");

  return {
    status, conflict, confidence: conflict ? 40 : ambiguous ? 75 : (sources.length > 1 ? 99 : 94),
    sources, format: ani.format ?? null,
    episodes: Number.isInteger(Number(ani.episodes)) ? Number(ani.episodes) : null,
    seriesPartNumber,
    hasPrequel: (ani.relations?.edges ?? []).some((edge: any) => edge?.relationType === "PREQUEL" && edge?.node?.id),
    note,
  };
}

function parseEpisode(title: string, description = "") {
  if (isNonEpisodeContent(title)) return null;
  const titleSeason = extractSeasonNumber(title);
  const descriptionSeason = extractSeasonNumber(description);
  const episode = extractEpisodeRange(title) ?? extractEpisodeRange(description);
  if (!episode) return null;
  return { season: titleSeason ?? descriptionSeason, start: episode.start, end: episode.end };
}
function inferSeasonFromAnimeIdentity(animeTitle: string, episode: number): number | null {
  // Chainsaw Man's selected AniList series entry represents its original
  // 12-episode TV season. Episode-only reaction titles therefore map to S1.
  const normalized = animeTitle.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (/^chainsaw man(?: tv)?$/.test(normalized) && episode >= 1 && episode <= 12) return 1;
  return null;
}

function inferSeasonFromPlaylist(
  item: { position: number },
  parsed: { start: number },
  anchors: Array<{ position: number; season: number; episode: number }>,
): { season: number; confident: boolean } | null {
  const ordered = [...anchors].sort((a, b) => a.position - b.position);
  const before = [...ordered].reverse().find((anchor) => anchor.position < item.position) ?? null;
  const after = ordered.find((anchor) => anchor.position > item.position) ?? null;
  const consistent = (anchor: { position: number; episode: number }) => {
    const positionGap = Math.abs(item.position - anchor.position);
    const episodeGap = Math.abs(parsed.start - anchor.episode);
    return positionGap > 0 && positionGap <= 12 && episodeGap > 0 &&
      Math.abs(positionGap - episodeGap) <= 1;
  };
  const beforeMatches = !!before && consistent(before);
  const afterMatches = !!after && consistent(after);

  if (before && after && before.season === after.season) {
    const low = Math.min(before.episode, after.episode);
    const high = Math.max(before.episode, after.episode);
    if (parsed.start >= low && parsed.start <= high && beforeMatches && afterMatches) {
      return { season: before.season, confident: true };
    }
    return null;
  }

  // If both neighboring anchors fit the episode number but belong to
  // different seasons, this is a season boundary and must stay for review.
  if (before && after && before.season !== after.season && beforeMatches && afterMatches) {
    return null;
  }

  if (beforeMatches && before && (!after || after.season !== before.season)) {
    return { season: before.season, confident: true };
  }
  if (afterMatches && after && (!before || before.season !== after.season)) {
    return { season: after.season, confident: true };
  }
  return null;
}

async function getPlaylistItems(playlistId: string, apiKey: string) {
  const all: Array<{ position: number; videoId: string | null; title: string; description: string }> = [];
  let pageToken = "";
  for (let page = 0; page < 20; page++) {
    const params = new URLSearchParams({
      part: "snippet",
      playlistId,
      maxResults: "50",
      key: apiKey,
    });
    if (pageToken) params.set("pageToken", pageToken);
    const response = await fetch("https://www.googleapis.com/youtube/v3/playlistItems?" + params.toString());
    const payload = await response.json();
    if (!response.ok) {
      const reason = payload?.error?.errors?.[0]?.reason || payload?.error?.message || "YouTube API request failed";
      throw new Error("YouTube API: " + reason);
    }
    for (const item of payload.items ?? []) {
      all.push({
        position: Number(item.snippet?.position ?? all.length),
        videoId: item.snippet?.resourceId?.videoId ?? null,
        title: String(item.snippet?.title ?? "Untitled video"),
        description: "",
      });
    }
    pageToken = payload.nextPageToken ?? "";
    if (!pageToken) break;
  }

  // playlistItems does not reliably provide the full video description.
  // Fetch videos.list snippet data in batches so description-based season/episode
  // detection works even when the title contains no season label.
  const ids = [...new Set(all.map((item) => item.videoId).filter((id): id is string => !!id))];
  const descriptions = new Map<string, string>();
  for (let offset = 0; offset < ids.length; offset += 50) {
    const params = new URLSearchParams({
      part: "snippet",
      id: ids.slice(offset, offset + 50).join(","),
      key: apiKey,
    });
    const response = await fetch("https://www.googleapis.com/youtube/v3/videos?" + params.toString());
    const payload = await response.json();
    if (!response.ok) {
      const reason = payload?.error?.errors?.[0]?.reason || payload?.error?.message || "YouTube video details request failed";
      throw new Error("YouTube API descriptions: " + reason);
    }
    for (const video of payload.items ?? []) {
      descriptions.set(String(video.id), String(video.snippet?.description ?? ""));
    }
  }
  for (const item of all) {
    if (item.videoId) item.description = descriptions.get(item.videoId) ?? "";
  }
  return all;
}

const handler = withSupabase({ auth: "user" }, async (req, ctx) => {
  if (req.method !== "POST") return json({ success: false, error: "POST only." }, 405);
  try {
    const userId = ctx.userClaims?.id;
    if (!userId) return json({ success: false, error: "Sign in with the owner account." }, 401);

    // The @supabase/server context already provides a privileged client.
    // Use it for the owner-role lookup instead of relying on the legacy
    // SUPABASE_SERVICE_ROLE_KEY environment variable, which may not exist
    // on projects using the newer named secret-key environment variables.
    const { data: ownerRows, error: ownerError } = await ctx.supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", userId)
      .eq("role", "owner")
      .limit(1);
    if (ownerError) {
      console.error("Owner verification query failed:", ownerError.message);
      return json({ success: false, error: "Could not verify owner permissions. Please try again." }, 503);
    }
    if (!Array.isArray(ownerRows) || ownerRows.length === 0) {
      return json({ success: false, error: "Owner permissions required." }, 403);
    }

    const body = await req.json();
    const playlistUrl = String(body?.playlist_url ?? "").trim();
    const animeTitle = String(body?.anime_title ?? "").trim();
    const anilistId = Number(body?.anilist_id);
    const action = String(body?.action ?? "scan");
    const seasonOneConfirmed = body?.season_one_confirmed === true;
    const playlistNewestFirst = body?.playlist_newest_first === true;
    if (action !== "scan" && action !== "apply" && action !== "review" && action !== "manual_add") return json({ success: false, error: "Unsupported auditor action." }, 400);
    if (action === "manual_add") {
      const title = String(body?.anime_title ?? "").trim().slice(0, 160);
      const id = Number(body?.anilist_id), season = Number(body?.season_number);
      const episodeStart = Number(body?.episode_start), episodeEnd = Number(body?.episode_end ?? body?.episode_start);
      const linkType = String(body?.link_type ?? ""), destination = String(body?.url ?? "").trim();
      const videoTitle = String(body?.video_title ?? "").trim().slice(0, 240) || null;
      if (!title || !Number.isInteger(id) || id < 1 || !Number.isInteger(season) || season < 1 ||
          !Number.isInteger(episodeStart) || episodeStart < 1 || !Number.isInteger(episodeEnd) || episodeEnd < episodeStart || episodeEnd - episodeStart > 20)
        return json({ success: false, error: "Enter a valid anime, AniList ID, season, and episode range (up to 20 episodes)." }, 400);
      if (!["youtube", "patreon", "external"].includes(linkType))
        return json({ success: false, error: "Choose YouTube, Patreon, or an external link type." }, 400);
      let parsedUrl: URL;
      try { parsedUrl = new URL(destination); } catch { return json({ success: false, error: "Enter a valid HTTPS destination URL." }, 400); }
      if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password)
        return json({ success: false, error: "Only HTTPS links without embedded credentials are accepted." }, 400);
      const host = parsedUrl.hostname.toLowerCase();
      const isYoutubeHost = host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be";
      const isYoutubePath = host === "youtu.be" ? parsedUrl.pathname.length > 1 : parsedUrl.pathname === "/watch" || /^\/(shorts|embed|live)\//.test(parsedUrl.pathname);
      const isPatreonHost = host === "patreon.com" || host.endsWith(".patreon.com");
      if (linkType === "youtube" && !(isYoutubeHost && isYoutubePath))
        return json({ success: false, error: "Enter a valid YouTube video, Shorts, or embed URL." }, 400);
      if (linkType === "patreon" && !isPatreonHost)
        return json({ success: false, error: "Enter a Patreon post URL." }, 400);
      const { data: existingLinks, error: existingError } = await ctx.supabaseAdmin.from("got_anime_episode_links")
        .select("id,episode_start,episode_end").eq("anilist_id", id).eq("season_number", season).limit(2000);
      if (existingError) throw new Error("Could not check for duplicate episode links: " + existingError.message);
      const overlap = (existingLinks ?? []).some((row: any) => Number(row.episode_start) <= episodeEnd && Number(row.episode_end ?? row.episode_start) >= episodeStart);
      if (overlap) return json({ success: false, error: "That episode range already has a saved reaction link. Check the anime page before adding another." }, 409);
      const record: Record<string, unknown> = {
        anime_title: title, anilist_id: id, season_number: season, episode_start: episodeStart, episode_end: episodeEnd,
        video_title: videoTitle, uploaded_at: new Date().toISOString(), link_type: linkType,
        youtube_url: linkType === "patreon" ? null : destination, patreon_url: linkType === "patreon" ? destination : null,
      };
      const { data: inserted, error: insertError } = await ctx.supabaseAdmin.from("got_anime_episode_links")
        .insert(record).select("id").single();
      if (insertError) throw new Error("Could not save the episode link: " + insertError.message);
      return json({ success: true, action: "manual_add", link_id: Number(inserted.id), anime_title: title,
        season_number: season, episode_start: episodeStart, episode_end: episodeEnd, link_type: linkType });
    }

    // Manual review actions only need the saved pending row and selected
    // season/episode. source_url may be a channel page rather than a playlist,
    // so do not require a playlist URL for review add/delete operations.
    if (action === "review") {
      const pendingId = Number(body?.pending_id);
      const reviewAction = String(body?.review_action ?? "");
      if (!Number.isInteger(pendingId) || pendingId < 1 || !["add", "delete"].includes(reviewAction)) {
        return json({ success: false, error: "Choose a valid review item and action." }, 400);
      }
      const { data: pending, error: pendingError } = await ctx.supabaseAdmin
        .from("got_anime_pending_episode_links").select("*").eq("id", pendingId).maybeSingle();
      if (pendingError) throw new Error("Could not load the review item: " + pendingError.message);
      if (!pending || !["pending", "needs_checking"].includes(pending.status)) {
        return json({ success: false, error: "This review item is no longer pending." }, 409);
      }
      if (reviewAction === "add" && (!pending.anime_title || !Number.isInteger(Number(pending.anilist_id)) || Number(pending.anilist_id) < 1)) {
        return json({ success: false, error: "This item has no confirmed anime identity. Delete it from review or scan it again with the correct anime selected." }, 400);
      }
      if (reviewAction === "delete") {
        const { error } = await ctx.supabaseAdmin.from("got_anime_pending_episode_links")
          .update({ status: "ignored", review_note: "Removed from manual review by the owner." }).eq("id", pendingId);
        if (error) throw new Error("Could not remove the review item: " + error.message);
        return json({ success: true, action: "review", result: "deleted", pending_id: pendingId });
      }
      const season = Number(body?.season_number);
      const episodeStart = Number(body?.episode_start);
      const episodeEnd = Number(body?.episode_end ?? body?.episode_start);
      if (!Number.isInteger(season) || season < 1 || !Number.isInteger(episodeStart) || episodeStart < 1 ||
          !Number.isInteger(episodeEnd) || episodeEnd < episodeStart || episodeEnd - episodeStart > 20) {
        return json({ success: false, error: "Enter a valid season and episode range before adding this link." }, 400);
      }
      const { data: saved, error: duplicateError } = await ctx.supabaseAdmin
        .from("got_anime_episode_links").select("id,episode_start,episode_end")
        .eq("anilist_id", pending.anilist_id).eq("season_number", season).limit(2000);
      if (duplicateError) throw new Error("Could not check for duplicate links: " + duplicateError.message);
      const overlap = (saved ?? []).some((row: any) =>
        Number(row.episode_start) <= episodeEnd && Number(row.episode_end ?? row.episode_start) >= episodeStart
      );
      if (overlap) return json({ success: false, error: "That season and episode range already has a saved reaction link. No duplicate was added." }, 409);
      const { data: inserted, error: insertError } = await ctx.supabaseAdmin
        .from("got_anime_episode_links").insert({
          anime_title: pending.anime_title, anilist_id: pending.anilist_id,
          season_number: season, episode_start: episodeStart, episode_end: episodeEnd,
          youtube_url: pending.youtube_url, video_title: pending.video_title,
          uploaded_at: pending.uploaded_at ?? new Date().toISOString(),
          link_type: "youtube", patreon_url: null,
        }).select("id").single();
      if (insertError) throw new Error("Could not add the reaction link: " + insertError.message);
      const { error: updateError } = await ctx.supabaseAdmin.from("got_anime_pending_episode_links")
        .update({ status: "approved", season_number: season, episode_start: episodeStart, episode_end: episodeEnd,
          review_note: "Approved and added to reaction links by the owner." }).eq("id", pendingId);
      if (updateError) throw new Error("The reaction link was added, but the review record could not be updated: " + updateError.message);
      return json({ success: true, action: "review", result: "added", pending_id: pendingId, link_id: Number(inserted.id) });
    }

    const playlistId = (() => {
      try {
        const url = new URL(playlistUrl);
        if (!["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname)) return null;
        return url.pathname === "/playlist" ? url.searchParams.get("list") : null;
      } catch { return null; }
    })();
    if (!playlistId) return json({ success: false, error: "Enter a valid YouTube playlist URL." }, 400);

    const apiKey = Deno.env.get("YOUTUBE_API_KEY");
    if (!apiKey) return json({ success: false, error: "YOUTUBE_API_KEY is not configured in Edge Function secrets." }, 503);

    if (!animeTitle || !Number.isInteger(anilistId) || anilistId < 1) {
      return json({ success: false, error: "Enter the anime title and AniList ID." }, 400);
    }
    const identityCheck = await verifySelectedAnime(animeTitle, anilistId);

    const { data: existing, error: dbError } = await ctx.supabaseAdmin
      .from("got_anime_episode_links")
      .select("id,season_number,episode_start,episode_end,youtube_url,video_title,patreon_url")
      .eq("anilist_id", anilistId)
      .limit(2000);
    if (dbError) throw new Error("Could not read existing reaction links: " + dbError.message);

    const fetchedPlaylist = await getPlaylistItems(playlistId, apiKey);
    // Normalize newest-first playlists into oldest-to-newest order for episode inference.
    const playlist = playlistNewestFirst
      ? [...fetchedPlaylist].reverse().map((item, index) => ({ ...item, position: index }))
      : fetchedPlaylist;
    const byVideoId = new Map<string, any>();
    const byEpisode = new Map<string, any>();
    for (const row of existing ?? []) {
      const id = getVideoId(row.youtube_url);
      if (id) byVideoId.set(id, row);
      if (row.season_number != null && row.episode_start != null) {
        byEpisode.set(row.season_number + ":" + row.episode_start + ":" + (row.episode_end ?? row.episode_start), row);
      }
    }

    const anchors = playlist.flatMap((item) => {
      const row = item.videoId ? byVideoId.get(item.videoId) : null;
      if (!row || row.season_number == null || row.episode_start == null) return [];
      return [{ position: item.position, season: Number(row.season_number), episode: Number(row.episode_start) }];
    });

    const results = playlist.map((item) => {
      const existingVideo = item.videoId ? byVideoId.get(item.videoId) : null;
      const nonEpisodeContent = isNonEpisodeContent(item.title);
      const parsed = nonEpisodeContent ? null : parseEpisode(item.title, item.description);
      const catalogSeason = parsed && parsed.season == null && !seasonOneConfirmed &&
        identityCheck.status === "confirmed"
        ? (identityCheck.seriesPartNumber ??
          (identityCheck.format === "TV" && identityCheck.hasPrequel === false &&
           identityCheck.episodes !== null && parsed.end <= identityCheck.episodes ? 1 : null))
        : null;
      const identitySeason = parsed && parsed.season == null
        ? (seasonOneConfirmed ? 1 : inferSeasonFromAnimeIdentity(animeTitle, parsed.start) ?? catalogSeason)
        : null;
      let season = nonEpisodeContent ? null : (parsed?.season ?? identitySeason ?? (existingVideo?.season_number != null ? Number(existingVideo.season_number) : null));
      let seasonInferred = identitySeason != null;
      let seasonInferenceConfident = identitySeason != null;
      const seasonFromAnimeIdentity = identitySeason != null;
      if (season == null && parsed) {
        const confidentInference = inferSeasonFromPlaylist(item, parsed, anchors);
        if (confidentInference) {
          season = confidentInference.season;
          seasonInferred = true;
          seasonInferenceConfident = true;
        } else {
          let best: { score: number; season: number } | null = null;
          for (const anchor of anchors) {
            const positionDelta = item.position - anchor.position;
            const episodeDelta = parsed.start - anchor.episode;
            const score = Math.abs(positionDelta) + 2 * Math.abs(episodeDelta - positionDelta);
            if (!best || score < best.score) best = { score, season: anchor.season };
          }
          if (best) { season = best.season; seasonInferred = true; }
        }
      }

      let status = nonEpisodeContent ? "non_episode_content" : "needs_review";
      let note = nonEpisodeContent
        ? "Standalone movie, special, opening, ending, or music content. Not treated as a TV episode."
        : parsed
          ? "Episode number found, but the season could not be confirmed."
          : "Could not reliably detect an episode number from this title.";
      let cataloguedLinkId: number | null = null;
      if (identityCheck.status !== "confirmed") {
        status = "needs_review";
        note = identityCheck.note;
      } else if (existingVideo) {
        status = "already_matched";
        note = "This exact YouTube video is already saved in the reaction-link database.";
        if (parsed && existingVideo.episode_start != null &&
            (parsed.start !== Number(existingVideo.episode_start) ||
             parsed.end !== Number(existingVideo.episode_end ?? existingVideo.episode_start))) {
          status = "title_database_mismatch";
          note = "The title's episode number differs from the episode assigned to this saved video.";
        }
      } else if (parsed && season != null && (!seasonInferred || seasonInferenceConfident)) {
        const sameEpisode = (existing ?? []).find((row: any) => {
          const rowStart = Number(row.episode_start);
          const rowEnd = Number(row.episode_end ?? row.episode_start);
          return Number(row.season_number) === season &&
            rowStart <= parsed.end && rowEnd >= parsed.start;
        });
        if (sameEpisode) {
          status = "episode_already_catalogued";
          cataloguedLinkId = Number(sameEpisode.id);
          note = "This episode already has a saved reaction link (possibly Patreon or another video). Review before adding a second link.";
        } else {
          status = "missing_episode_link";
          note = seasonFromAnimeIdentity
            ? (seasonOneConfirmed
                ? "Likely missing reaction link. Season 1 was confirmed by your required playlist answer."
                : identityCheck.seriesPartNumber !== null
                  ? "Likely missing reaction link. AniList's TV prequel chain identifies this as Part/Season " + identityCheck.seriesPartNumber + "."
                  : catalogSeason === 1
                    ? "Likely missing reaction link. AniList metadata identifies a TV entry with no listed prequel and an episode count covering this range."
                    : "Likely missing reaction link. Season 1 was confirmed from the selected Chainsaw Man series entry.")
            : seasonInferred
              ? "Likely missing reaction link. Season confirmed by matching episode progression against nearby saved playlist anchors."
              : "Likely missing reaction link. Season was detected explicitly in the video title.";
        }
      } else if (parsed && season != null && seasonInferred) {
        note = "Episode number found, but the inferred season is uncertain. Review this video manually; it will not be added automatically.";
      }
      return {
        position: item.position + 1,
        video_id: item.videoId,
        title: item.title,
        description: item.description,
        season_number: season,
        episode_start: parsed?.start ?? (existingVideo?.episode_start ?? null),
        episode_end: parsed?.end ?? (existingVideo?.episode_end ?? null),
        season_inferred: seasonInferred,
        season_inference_confident: seasonInferenceConfident,
        status,
        note,
        existing_link_id: existingVideo?.id ?? cataloguedLinkId,
        youtube_url: item.videoId ? "https://www.youtube.com/watch?v=" + item.videoId : null,
      };
    });

    const lastEpisodeBySeason = new Map<number, number>();
    for (const item of results) {
      if (item.season_number == null || item.episode_start == null) continue;
      const previous = lastEpisodeBySeason.get(item.season_number);
      if (previous != null && item.episode_start < previous) {
        item.status = item.status === "already_matched" ? "playlist_order_warning" : item.status;
        item.note += " Playlist order goes backwards compared with the previous episode in this season.";
      }
      lastEpisodeBySeason.set(item.season_number, Math.max(previous ?? 0, item.episode_end ?? item.episode_start));
    }

    if (action === "scan") {
      const uncertain = results.filter((item) => item.video_id && item.status === "needs_review");
      if (uncertain.length) {
        const ids = uncertain.map((item) => item.video_id as string);
        const { data: priorRows, error: priorError } = await ctx.supabaseAdmin
          .from("got_anime_pending_episode_links").select("id,youtube_video_id,status").in("youtube_video_id", ids);
        if (priorError) throw new Error("Could not check existing review items: " + priorError.message);
        const priorByVideo = new Map((priorRows ?? []).map((row: any) => [row.youtube_video_id, row]));
        for (const item of uncertain) {
          const prior = priorByVideo.get(item.video_id);
          if (prior && !["pending", "needs_checking"].includes(prior.status)) continue;
          const record = {
            youtube_video_id: item.video_id, youtube_url: item.youtube_url, video_title: item.title,
            anime_title: animeTitle, anilist_id: anilistId, season_number: item.season_number,
            episode_start: item.episode_start, episode_end: item.episode_end, source_url: playlistUrl,
            confidence: item.episode_start == null ? 10 : (item.season_inference_confident ? 90 : (item.season_inferred ? 35 : 55)),
            status: "needs_checking", review_note: item.note,
          };
          if (prior) {
            const { error } = await ctx.supabaseAdmin.from("got_anime_pending_episode_links").update(record).eq("id", prior.id);
            if (error) throw new Error("Could not refresh a manual-review item: " + error.message);
          } else {
            const { error } = await ctx.supabaseAdmin.from("got_anime_pending_episode_links").insert(record);
            if (error && error.code !== "23505") throw new Error("Could not save a manual-review item: " + error.message);
          }
        }
      }
    }

    const counts = {
      videos: results.length,
      already_matched: results.filter((x) => x.status === "already_matched").length,
      missing_episode_link: results.filter((x) => x.status === "missing_episode_link").length,
      episode_already_catalogued: results.filter((x) => x.status === "episode_already_catalogued").length,
      title_database_mismatch: results.filter((x) => x.status === "title_database_mismatch").length,
      playlist_order_warning: results.filter((x) => x.status === "playlist_order_warning").length,
      non_episode_content: results.filter((x) => x.status === "non_episode_content").length,
      needs_review: results.filter((x) => x.status === "needs_review").length,
    };

    // Automatic apply accepts only explicit or high-confidence season assignments. Uncertain items are saved separately for owner review.
    if (action === "apply") {
      const candidates = results.filter((item) =>
        item.status === "missing_episode_link" &&
        item.season_number != null &&
        item.episode_start != null &&
        (item.season_inferred === false || item.season_inference_confident === true)
      );
      const added: Array<{ id: number; position: number; season_number: number; episode_start: number; video_title: string }> = [];
      const skipped: Array<{ position: number; reason: string }> = [];
      for (const item of candidates) {
        const { data: seasonLinks, error: duplicateError } = await ctx.supabaseAdmin
          .from("got_anime_episode_links")
          .select("id,episode_start,episode_end")
          .eq("anilist_id", anilistId)
          .eq("season_number", item.season_number)
          .limit(2000);
        if (duplicateError) throw new Error("Could not recheck episode duplicates: " + duplicateError.message);
        const overlapsSavedEpisode = (seasonLinks ?? []).some((row: any) =>
          Number(row.episode_start) <= Number(item.episode_end ?? item.episode_start) &&
          Number(row.episode_end ?? row.episode_start) >= Number(item.episode_start)
        );
        if (overlapsSavedEpisode) {
          skipped.push({ position: item.position, reason: "Episode already has a saved link." });
          continue;
        }
        const { data: inserted, error: insertError } = await ctx.supabaseAdmin
          .from("got_anime_episode_links")
          .insert({
            anime_title: animeTitle,
            anilist_id: anilistId,
            season_number: item.season_number,
            episode_start: item.episode_start,
            episode_end: item.episode_end ?? item.episode_start,
            youtube_url: item.youtube_url,
            video_title: item.title,
            uploaded_at: new Date().toISOString(),
            link_type: "youtube",
            patreon_url: null,
          })
          .select("id")
          .single();
        if (insertError) {
          console.error("Playlist link insert failed at position " + item.position + ":", insertError.message);
          skipped.push({ position: item.position, reason: "Database rejected this link: " + insertError.message });
          continue;
        }
        added.push({
          id: Number(inserted.id),
          position: item.position,
          season_number: Number(item.season_number),
          episode_start: Number(item.episode_start),
          video_title: item.title,
        });
      }
      return json({
        success: true,
        action: "apply",
        anime_title: animeTitle,
        anilist_id: anilistId,
        playlist_id: playlistId,
        counts,
        identity_check: identityCheck,
        added,
        skipped,
        added_count: added.length,
        skipped_count: skipped.length,
        inferred_seasons_excluded: results.filter((x) => x.season_inferred === true && x.season_inference_confident !== true && x.episode_start != null).length,
      });
    }
    return json({ success: true, action: "scan", anime_title: animeTitle, anilist_id: anilistId, playlist_id: playlistId, identity_check: identityCheck, counts, items: results });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown playlist audit error.";
    console.error("audit-youtube-playlist failed:", message);
    return json({ success: false, error: message }, 500);
  }
});

export default {
  fetch: async (req: Request) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    const response = await handler(req);
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(corsHeaders)) headers.set(key, value);
    return new Response(response.body, { status: response.status, headers });
  },
};
