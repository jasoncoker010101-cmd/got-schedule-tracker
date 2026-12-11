import * as cheerio from "npm:cheerio@1.0.0";

const CREATOR_URL = "https://firstwatchers.com/creators/UCEpGO4cx6j0PBc5LzkmtYdw";
const corsHeaders = {
  "Access-Control-Allow-Origin": "https://www.got-games-schedule.aclclouds.online",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-anime-sync-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const headers = {
  "User-Agent": "Mozilla/5.0 (compatible; GOTGamesAnimeIndexer/1.0)",
  "Accept": "text/html,application/xhtml+xml",
};

type Candidate = {
  youtube_video_id: string;
  youtube_url: string;
  video_title: string;
  anime_title: string;
  anilist_id: null;
  season_number: number | null;
  episode_start: number | null;
  episode_end: number | null;
  uploaded_at: string | null;
  source_url: string;
  detected_at: string;
  status: "pending" | "needs_checking";
  confidence: number;
  review_note: string | null;
  source_channel?: string;
  historical_channel_scan?: boolean;
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function getVideoId(href: string): string | null {
  try {
    const url = new URL(href);
    if (url.hostname.includes("youtu.be")) return url.pathname.split("/").filter(Boolean)[0] ?? null;
    if (url.hostname.includes("youtube.com")) {
      if (url.pathname === "/watch") return url.searchParams.get("v");
      const parts = url.pathname.split("/").filter(Boolean);
      if (["shorts", "embed", "live"].includes(parts[0] ?? "")) return parts[1] ?? null;
    }
  } catch { /* invalid URL */ }
  return null;
}

function parseUploadDate(text: string): string | null {
  const match = text.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},\s+\d{4}\b/i);
  if (!match) return null;
  const parsed = new Date(match[0]);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function excludedContent(title: string): boolean {
  return /\b(movie|film|soundtrack|ost|opening|ending|theme song|trailer|teaser|recap|compilation|amv|music video|review|analysis|special|ova|documentary|best moments|funny moments)\b/i.test(title);
}

function isOnePieceAnime(value: string): boolean {
  return /\bone\s*piece\b/i.test(value);
}

function romanToNumber(value: string): number | null {
  const roman = value.toUpperCase();
  if (!/^(?=.)M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(roman)) return null;
  const values: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < roman.length; i++) {
    const current = values[roman[i]], next = values[roman[i + 1]] ?? 0;
    total += current < next ? -current : current;
  }
  return total >= 1 && total <= 20 ? total : null;
}

function parseEpisode(title: string, animeTitle: string, description = "") {
  if (excludedContent(title)) return null;
  const titleText = title.toUpperCase(), descriptionText = description.toUpperCase();
  const partPairPattern = /\b(\d{1,2})\s*[X×]\s*(\d{1,3})\s*&\s*\1\s*[X×]\s*(\d{1,3})\b/;
  const partRangePattern = /\b(\d{1,2})\s*[X×]\s*(\d{1,3})\s*(?:-|–|—|TO|THROUGH)\s*(\d{1,3})\b/;
  const partSinglePattern = /\b(\d{1,2})\s*[X×]\s*(\d{1,3})\b/;
  const partPair = titleText.match(partPairPattern) ?? descriptionText.match(partPairPattern);
  if (partPair) {
    const season = Number(partPair[1]), start = Number(partPair[2]), end = Number(partPair[3]);
    if (end === start + 1) return { season, start, end, confident: true };
    return { season, start: null, end: null, confident: false };
  }
  const partRange = titleText.match(partRangePattern) ?? descriptionText.match(partRangePattern);
  if (partRange) {
    const season = Number(partRange[1]), start = Number(partRange[2]), end = Number(partRange[3]);
    if (start >= 1 && end >= start && end - start <= 20) return { season, start, end, confident: true };
    return { season, start: null, end: null, confident: false };
  }
  const partSingle = titleText.match(partSinglePattern) ?? descriptionText.match(partSinglePattern);
  if (partSingle) return { season: Number(partSingle[1]), start: Number(partSingle[2]), end: Number(partSingle[2]), confident: true };

  const episodePattern = /\b(?:EPISODES?|EPS?\.?|E)\s*#?\s*(\d{1,3})(?:\s*(?:-|–|—|TO|THROUGH|&|AND)\s*(?:(?:EPISODES?|EPS?\.?)\s*)?#?\s*(\d{1,3}))?\b/i;
  const reverseEpisodePattern = /\b(\d{1,3})\s*(?:-|–|—|TO|THROUGH)\s*(\d{1,3})\s*(?:EPISODES?|EPS?\.?)\b/i;
  const episode = titleText.match(episodePattern) ?? descriptionText.match(episodePattern);
  const reverseEpisode = episode ? null : (titleText.match(reverseEpisodePattern) ?? descriptionText.match(reverseEpisodePattern));
  if (!episode && !reverseEpisode) return null;
  const start = Number(episode?.[1] ?? reverseEpisode?.[1]);
  const end = Number(episode?.[2] ?? reverseEpisode?.[2] ?? start);
  if (start < 1 || end < start || end - start > 20) return null;
  if (episode?.[2] && /&|\bAND\b/i.test(episode[0]) && end !== start + 1) {
    return { season: null, start: null, end: null, confident: false };
  }
  // "Part N" is a story-part/season label, never an episode number.
  // Explicit "Season N" wins when both labels appear; Roman parts are supported.
  const seasonPattern = /\bSEASON\s*(\d{1,2})\b|\bS(\d{1,2})\s*(?=\b|[-|])|\bPART\s*(\d{1,2}|[IVXLCDM]{1,8})\b/;
  const seasonMatch = titleText.match(seasonPattern) ?? descriptionText.match(seasonPattern);
  const raw = seasonMatch?.[1] ?? seasonMatch?.[2] ?? seasonMatch?.[3];
  const season = raw ? (/^\d+$/.test(raw) ? Number(raw) : romanToNumber(raw)) : 1;
  if (!season || season < 1 || season > 20) return { season: null, start, end, confident: false };
  return { season, start, end, confident: true };
}
const YOUTUBE_CHANNELS = [
  { id: "UCEpGO4cx6j0PBc5LzkmtYdw", name: "G.O.T. Games" },
  { id: "UCMKEfHfJqztU1G09KMKnmKg", name: "G.O.T Extra" },
];
const CHANNEL_PAGES_PER_RUN = 5;

type ChannelVideo = { id: string; title: string; publishedAt: string; channelId: string; channelName: string };
type ChannelBatch = { videos: ChannelVideo[]; nextPageToken: string | null; pagesScanned: number; complete: boolean };

async function getUploadsPlaylist(channelId: string, apiKey: string): Promise<string> {
  const params = new URLSearchParams({ part: "contentDetails", id: channelId, key: apiKey });
  const response = await fetch("https://www.googleapis.com/youtube/v3/channels?" + params.toString());
  if (!response.ok) throw new Error("YouTube channels.list returned HTTP " + response.status + " for " + channelId);
  const payload = await response.json();
  const playlist = payload.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!playlist) throw new Error("Could not find the uploads playlist for channel " + channelId);
  return playlist;
}

async function fetchChannelBatch(channel: { id: string; name: string }, apiKey: string, pageToken: string | null, maxPages: number): Promise<ChannelBatch> {
  const uploadsPlaylist = await getUploadsPlaylist(channel.id, apiKey);
  const videos: ChannelVideo[] = [];
  let token = pageToken;
  let pagesScanned = 0;
  let complete = false;
  while (pagesScanned < maxPages) {
    const params = new URLSearchParams({ part: "snippet,contentDetails", playlistId: uploadsPlaylist, maxResults: "50", key: apiKey });
    if (token) params.set("pageToken", token);
    const response = await fetch("https://www.googleapis.com/youtube/v3/playlistItems?" + params.toString());
    if (!response.ok) throw new Error("YouTube playlistItems.list returned HTTP " + response.status + " for " + channel.name);
    const payload = await response.json();
    for (const item of payload.items ?? []) {
      const id = String(item?.contentDetails?.videoId ?? item?.snippet?.resourceId?.videoId ?? "");
      const title = typeof item?.snippet?.title === "string" ? item.snippet.title : "";
      const publishedAt = typeof item?.contentDetails?.videoPublishedAt === "string"
        ? item.contentDetails.videoPublishedAt
        : typeof item?.snippet?.publishedAt === "string" ? item.snippet.publishedAt : "";
      if (id && title && publishedAt) videos.push({ id, title, publishedAt, channelId: channel.id, channelName: channel.name });
    }
    pagesScanned++;
    token = typeof payload.nextPageToken === "string" ? payload.nextPageToken : null;
    if (!token) { complete = true; break; }
  }
  return { videos, nextPageToken: token, pagesScanned, complete };
}

function inferAnimeTitleFromEpisodeVideo(title: string): string | null {
  const segments = title.split("|").map((part) => part.trim()).filter(Boolean);
  const episodeMarker = /\b(?:EPISODES?|EPS?\.?|E)\s*#?\s*\d{1,3}\b/i;
  const segmentIndex = segments.findIndex((part) => episodeMarker.test(part));
  if (segmentIndex < 0) return null;

  // The series name may be before or after the episode label.
  const episodeSegment = segments[segmentIndex];
  const markerMatch = episodeSegment.match(episodeMarker);
  let inferred = markerMatch
    ? episodeSegment.slice(0, markerMatch.index).replace(/[\s:|–—-]+$/g, "").trim()
    : "";

  if (!inferred && segmentIndex > 0) inferred = segments[segmentIndex - 1];
  if (!inferred && segmentIndex + 1 < segments.length) inferred = segments[segmentIndex + 1];

  inferred = inferred
    .replace(/^(?:REACTION|FIRST TIME REACTION|ANIME REACTION)\s*[:|!-]*\s*/i, "")
    .replace(/[\s:|–—-]+$/g, "")
    .trim();

  if (!inferred || inferred.length < 3 || inferred.length > 100) return null;
  if (/^(?:episode|ep|part|season)\s*\d*$/i.test(inferred)) return null;
  return inferred;
}

function matchKnownAnime(title: string, known: Array<{ anime_title: string; anilist_id: number }>) {
  const normalize = (value: string) => value.toLowerCase().normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
  const aliases: Record<string, string[]> = {
    "attack on titan": ["attack on titan", "shingeki no kyojin"],
    "chainsaw man": ["chainsaw man"],
    "demon slayer kimetsu no yaiba": ["demon slayer", "kimetsu no yaiba"],
    "jujutsu kaisen": ["jujutsu kaisen", "jjk"],
    "my hero academia": ["my hero academia", "boku no hero academia"],
    "solo leveling": ["solo leveling", "only i level up"],
  };
  const normalizedTitle = normalize(title);
  const matches = known.flatMap((anime) => {
    const canonical = normalize(anime.anime_title);
    const keys = aliases[canonical] ?? [canonical];
    const matchingKeys = keys.map(normalize).filter((key) => (" " + normalizedTitle + " ").includes(" " + key + " "));
    return matchingKeys.length ? [{ ...anime, matchLength: Math.max(...matchingKeys.map((key) => key.length)) }] : [];
  });
  matches.sort((a, b) => b.matchLength - a.matchLength);
  return matches[0] ?? null;
}

async function fetchVideoDescriptions(videoIds: string[], apiKey: string): Promise<Map<string, string>> {
  const descriptions = new Map<string, string>();
  for (let offset = 0; offset < videoIds.length; offset += 50) {
    const batch = videoIds.slice(offset, offset + 50);
    const params = new URLSearchParams({
      part: "snippet",
      id: batch.join(","),
      key: apiKey,
    });
    const response = await fetch("https://www.googleapis.com/youtube/v3/videos?" + params.toString());
    if (!response.ok) {
      throw new Error("YouTube videos.list returned HTTP " + response.status + ": " + (await response.text()).slice(0, 300));
    }
    const payload = await response.json();
    for (const item of payload.items ?? []) {
      const id = String(item?.id ?? "");
      const description = typeof item?.snippet?.description === "string" ? item.snippet.description : "";
      if (id) descriptions.set(id, description);
    }
  }
  return descriptions;
}

async function fetchHtml(url: string): Promise<string> {
  const response = await fetch(url, { headers, redirect: "follow" });
  if (!response.ok) throw new Error(`First Watchers returned HTTP ${response.status} for ${url}`);
  const html = await response.text();
  if (!html || html.length < 500) throw new Error(`First Watchers returned an unexpectedly short page for ${url}`);
  return html;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const output: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      output[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return output;
}

async function scanTitlePage(pageUrl: string): Promise<{ candidates: Candidate[]; videosSeen: number; animeTitle: string; warning?: string }> {
  const html = await fetchHtml(pageUrl);
  const $ = cheerio.load(html);
  const animeTitle = $("h2").first().text().trim().replace(/\s*\(\d{4}\)\s*$/, "");
  if (!animeTitle) return { candidates: [], videosSeen: 0, animeTitle: "", warning: "Could not identify anime title from detail page." };

  const candidates = new Map<string, Candidate>();
  let videosSeen = 0;

  $('a[href*="youtube.com"], a[href*="youtu.be"]').each((_i, element) => {
    const anchor = $(element);
    const href = anchor.attr("href");
    const videoTitle = anchor.text().replace(/\s+/g, " ").trim();
    if (!href || !videoTitle) return;
    const videoId = getVideoId(href);
    if (!videoId || candidates.has(videoId)) return;
    videosSeen++;

    const parentText = anchor.parent().parent().text().replace(/\s+/g, " ").trim() || anchor.parent().text();
    // Keep videos even when the title has no episode marker. The YouTube
    // description may contain the season and episode information.
    candidates.set(videoId, {
      youtube_video_id: videoId,
      youtube_url: `https://www.youtube.com/watch?v=${videoId}`,
      video_title: videoTitle,
      anime_title: animeTitle,
      anilist_id: null,
      season_number: null,
      episode_start: null,
      episode_end: null,
      uploaded_at: parseUploadDate(parentText),
      source_url: pageUrl,
      detected_at: new Date().toISOString(),
      status: "needs_checking",
      confidence: 10,
      review_note: "Waiting for YouTube description analysis.",
      description: "",
      parent_text: parentText,
    } as Candidate);
  });

  return { candidates: [...candidates.values()], videosSeen, animeTitle };
}

Deno.serve(async (req: Request) => {
  // Browser calls send an OPTIONS preflight before the authenticated POST.
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const suppliedSecret = req.headers.get("x-anime-sync-secret");

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serviceKey) throw new Error("Missing Supabase environment variables.");

    if (suppliedSecret) {
      // Scheduled cron calls retain their existing Vault-secret authentication.
      const authResponse = await fetch(`${url}/rest/v1/rpc/verify_got_youtube_checker_secret`, {
        method: "POST",
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ p_secret: suppliedSecret }),
      });
      if (!authResponse.ok) throw new Error(`Secret validation failed: HTTP ${authResponse.status}`);
      const authorized = await authResponse.json();
      if (authorized !== true) return json({ error: "Unauthorized" }, 401);
    } else {
      // Manual admin scans authenticate the signed-in user and require the owner role.
      const authorization = req.headers.get("Authorization") ?? "";
      const token = authorization.replace(/^Bearer\s+/i, "");
      if (!token || token === authorization) return json({ error: "Owner sign-in required." }, 401);
      const userResponse = await fetch(`${url}/auth/v1/user`, {
        headers: { apikey: serviceKey, Authorization: `Bearer ${token}` },
      });
      if (!userResponse.ok) return json({ error: "Your owner session is invalid or expired." }, 401);
      const user = await userResponse.json();
      if (!user?.id) return json({ error: "Owner sign-in required." }, 401);
      const roleResponse = await fetch(
        `${url}/rest/v1/user_roles?user_id=eq.${encodeURIComponent(user.id)}&role=eq.owner&select=user_id&limit=1`,
        { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } },
      );
      if (!roleResponse.ok) throw new Error(`Could not verify owner role (HTTP ${roleResponse.status}).`);
      const roles = await roleResponse.json();
      if (!Array.isArray(roles) || roles.length !== 1) return json({ error: "Owner access required." }, 403);
    }

    const body = await req.json().catch(() => ({}));
    const dryRun = body?.dry_run === true;

    const creatorHtml = await fetchHtml(CREATOR_URL);
    const creator$ = cheerio.load(creatorHtml);
    const titleUrls = new Set<string>();

    creator$('a[href*="title="]').each((_i, element) => {
      const href = creator$(element).attr("href");
      if (!href) return;
      try {
        const parsed = new URL(href, CREATOR_URL);
        if (parsed.searchParams.has("title")) {
          parsed.hash = "";
          titleUrls.add(parsed.toString());
        }
      } catch { /* skip malformed links */ }
    });

    // The creator catalog is ordered by most recently updated title.
    // Its first page is the hourly discovery window; each title page is newest-first.
    const pages = [...titleUrls].slice(0, 40);
    if (!pages.length) throw new Error("No title links were found on the creator catalog page.");

    const pageResults = await mapLimit(pages, 4, async (pageUrl) => {
      try {
        return await scanTitlePage(pageUrl);
      } catch (error) {
        return {
          candidates: [],
          videosSeen: 0,
          animeTitle: pageUrl,
          warning: error instanceof Error ? error.message : "Unknown title-page error",
        };
      }
    });

    const warnings = pageResults.filter((result) => result.warning).map((result) => result.warning);
    const rawCandidates = pageResults.flatMap((result) => result.candidates);
    let latestChannelVideosChecked = 0;
    let channelPagesScanned = 0;
    let channelBackfillComplete: Record<string, boolean> = {};
    const youtubeApiKey = Deno.env.get("YOUTUBE_API_KEY");
    const latestChannelCandidates: Candidate[] = [];
    const channelStateUpdates: Array<Record<string, unknown>> = [];
    let knownAnime: Array<{ anime_title: string; anilist_id: number }> = [];
    if (youtubeApiKey) {
      try {
        const knownResponse = await fetch(
          `${url}/rest/v1/got_anime_episode_links?select=anime_title,anilist_id&anilist_id=not.is.null&limit=5000`,
          { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } },
        );
        if (!knownResponse.ok) throw new Error("Could not load known anime titles: " + await knownResponse.text());
        const knownRows = await knownResponse.json();
        knownAnime = [...new Map((knownRows ?? []).map((row: any) => [
          String(row.anilist_id) + ":" + String(row.anime_title),
          { anime_title: String(row.anime_title), anilist_id: Number(row.anilist_id) },
        ])).values()];
        const channelStateResponse = await fetch(
          `${url}/rest/v1/got_youtube_channel_scan_state?select=channel_id,channel_name,next_page_token,scan_complete,pages_scanned,videos_scanned`,
          { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } },
        );
        if (!channelStateResponse.ok) throw new Error("Could not load YouTube channel scan cursors: " + await channelStateResponse.text());
        const channelStates = await channelStateResponse.json();
        const stateByChannel = new Map((channelStates ?? []).map((row: any) => [String(row.channel_id), row]));

        for (const channel of YOUTUBE_CHANNELS) {
          const latest = await fetchChannelBatch(channel, youtubeApiKey, null, 1);
          latestChannelVideosChecked += latest.videos.length;
          const state = stateByChannel.get(channel.id) as any;
          const alreadyComplete = state?.scan_complete === true;
          const batch = alreadyComplete
            ? { videos: [] as ChannelVideo[], nextPageToken: state?.next_page_token ?? null, pagesScanned: 0, complete: true }
            : await fetchChannelBatch(channel, youtubeApiKey, state?.next_page_token ?? null, CHANNEL_PAGES_PER_RUN);
          channelPagesScanned += batch.pagesScanned;
          channelBackfillComplete[channel.name] = batch.complete || alreadyComplete;
          const latestIds = new Set(latest.videos.map((item) => item.id));
          const videos = [...new Map([...latest.videos, ...batch.videos].map((video) => [video.id, video])).values()];
          for (const video of videos) {
            const anime = matchKnownAnime(video.title, knownAnime);
            const inferredTitle = anime ? null : inferAnimeTitleFromEpisodeVideo(video.title);
            if (!anime && !inferredTitle) continue;
            if (isOnePieceAnime(anime?.anime_title ?? inferredTitle ?? video.title) || isOnePieceAnime(video.title)) continue;
            latestChannelCandidates.push({
              youtube_video_id: video.id,
              youtube_url: `https://www.youtube.com/watch?v=${video.id}`,
              video_title: video.title,
              anime_title: anime?.anime_title ?? inferredTitle!,
              anilist_id: anime?.anilist_id ?? null,
              season_number: null,
              episode_start: null,
              episode_end: null,
              uploaded_at: video.publishedAt,
              source_url: `https://www.youtube.com/channel/${channel.id}/videos`,
              detected_at: new Date().toISOString(),
              status: "needs_checking",
              confidence: 10,
              review_note: "Found in " + channel.name + " uploads; checking episode details.",
              source_channel: channel.name,
              historical_channel_scan: !latestIds.has(video.id),
            });
          }
          channelStateUpdates.push({
            channel_id: channel.id,
            channel_name: channel.name,
            next_page_token: batch.nextPageToken,
            scan_complete: batch.complete,
            pages_scanned: Number(state?.pages_scanned ?? 0) + batch.pagesScanned,
            videos_scanned: Number(state?.videos_scanned ?? 0) + batch.videos.length,
            updated_at: new Date().toISOString(),
          });
        }
      } catch (error) {
        warnings.push(error instanceof Error ? error.message : "Could not scan G.O.T. Games and G.O.T Extra uploads.");
      }
    } else {
      warnings.push("YOUTUBE_API_KEY is not configured; only FirstWatchers video titles can be checked.");
    }
    const combinedRawCandidates = [...new Map(
      [...rawCandidates, ...latestChannelCandidates].map((item) => [item.youtube_video_id, item]),
    ).values()];

    let descriptions = new Map<string, string>();
    if (youtubeApiKey && combinedRawCandidates.length) {
      try {
        descriptions = await fetchVideoDescriptions(
          [...new Set(combinedRawCandidates.map((item) => item.youtube_video_id))],
          youtubeApiKey,
        );
      } catch (error) {
        warnings.push(error instanceof Error ? error.message : "Could not read YouTube descriptions.");
      }
    } else if (!youtubeApiKey) {
      warnings.push("YOUTUBE_API_KEY is not configured; only video titles can be checked.");
    }

    const allCandidates = combinedRawCandidates.flatMap((item) => {
      if (isOnePieceAnime(item.anime_title) || isOnePieceAnime(item.video_title)) return [];
      const description = descriptions.get(item.youtube_video_id) ?? "";
      const parsed = parseEpisode(item.video_title, item.anime_title, description);
      if (!parsed) return [];
      const status: Candidate["status"] = parsed.confident && parsed.start !== null ? "pending" : "needs_checking";
      return [{
        ...item,
        description,
        season_number: parsed.season,
        episode_start: parsed.start,
        episode_end: parsed.end,
        status,
        confidence: status === "pending" ? 95 : 55,
        review_note: status === "needs_checking"
          ? "Episode information was found, but the season or episode range needs owner verification."
          : null,
      }];
    });

    // Only queue uploads newer than the activation baseline. Unknown dates are
    // deliberately excluded so historical videos cannot accidentally be queued.
    const baselineResponse = await fetch(
      `${url}/rest/v1/got_anime_link_scanner_state?scanner_key=eq.firstwatchers-new-upload-baseline&select=baseline_at&limit=1`,
      {
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
        },
      },
    );
    if (!baselineResponse.ok) throw new Error(`Could not load scanner baseline: ${await baselineResponse.text()}`);
    const baselineRows = await baselineResponse.json();
    if (!Array.isArray(baselineRows) || !baselineRows[0]?.baseline_at) {
      throw new Error("New-upload baseline is missing; refusing to queue unfiltered videos.");
    }
    const baselineAt = new Date(baselineRows[0].baseline_at).getTime();
    const candidates = allCandidates.filter((item) =>
      item.historical_channel_scan === true ||
      (item.uploaded_at && new Date(item.uploaded_at).getTime() > baselineAt)
    );
    const skippedHistoricalOrUndated = allCandidates.length - candidates.length;

    let inserted = 0;
    let duplicates = 0;
    let autoAdded = 0;
    let autoSkipped = 0;
    const autoHandledVideoIds = new Set<string>();
    const autoReviewNotes = new Map<string, string>();

    // Auto-publish only genuinely new uploads with an explicit season/episode
    // and a title that maps to an anime already known to the catalogue.
    // Historical backfill, unknown anime, and uncertain season assignments
    // remain in the owner review queue.
    const autoEligible = candidates.filter((item) =>
      item.historical_channel_scan !== true &&
      item.uploaded_at !== null &&
      new Date(item.uploaded_at).getTime() > baselineAt &&
      item.status === "pending" &&
      item.season_number !== null &&
      item.episode_start !== null &&
      item.episode_end !== null
    );

    if (!dryRun && autoEligible.length) {
      const existingResponse = await fetch(
        `${url}/rest/v1/got_anime_episode_links?select=id,anime_title,anilist_id,season_number,episode_start,episode_end,youtube_url&limit=10000`,
        { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } },
      );
      if (!existingResponse.ok) throw new Error("Could not load existing episode links for automatic matching: " + await existingResponse.text());
      const existingLinks = await existingResponse.json();

      for (const item of autoEligible) {
        const known = matchKnownAnime(item.anime_title, knownAnime);
        if (!known || isOnePieceAnime(known.anime_title)) {
          autoSkipped++;
          autoReviewNotes.set(item.youtube_video_id, "Anime identity is not confirmed against the catalogue; owner review required.");
          continue;
        }

        const existingVideo = (existingLinks ?? []).find((row: any) => getVideoId(String(row.youtube_url ?? "")) === item.youtube_video_id);
        if (existingVideo) {
          autoHandledVideoIds.add(item.youtube_video_id);
          continue;
        }

        const overlap = (existingLinks ?? []).some((row: any) =>
          Number(row.anilist_id) === known.anilist_id &&
          Number(row.season_number) === Number(item.season_number) &&
          Number(row.episode_start) <= Number(item.episode_end) &&
          Number(row.episode_end ?? row.episode_start) >= Number(item.episode_start)
        );
        if (overlap) {
          autoSkipped++;
          autoReviewNotes.set(item.youtube_video_id, "This episode range already has a reaction link; owner review required before adding another video.");
          continue;
        }

        const insertResponse = await fetch(
          `${url}/rest/v1/got_anime_episode_links`,
          {
            method: "POST",
            headers: {
              apikey: serviceKey,
              Authorization: `Bearer ${serviceKey}`,
              "Content-Type": "application/json",
              Prefer: "return=representation",
            },
            body: JSON.stringify({
              anime_title: known.anime_title,
              anilist_id: known.anilist_id,
              season_number: item.season_number,
              episode_start: item.episode_start,
              episode_end: item.episode_end,
              youtube_url: item.youtube_url,
              video_title: item.video_title,
              uploaded_at: item.uploaded_at,
              link_type: "youtube",
              patreon_url: null,
            }),
          },
        );
        if (!insertResponse.ok) {
          autoSkipped++;
          autoReviewNotes.set(item.youtube_video_id, "Automatic insert failed: " + (await insertResponse.text()).slice(0, 220));
          continue;
        }
        const savedRows = await insertResponse.json();
        if (Array.isArray(savedRows) && savedRows.length) {
          autoAdded++;
          autoHandledVideoIds.add(item.youtube_video_id);
          existingLinks.push({
            id: savedRows[0].id,
            anime_title: known.anime_title,
            anilist_id: known.anilist_id,
            season_number: item.season_number,
            episode_start: item.episode_start,
            episode_end: item.episode_end,
            youtube_url: item.youtube_url,
          });
        }
      }
    }

    // Mark previously queued copies as resolved when their exact video was
    // automatically linked, so the same upload does not remain in review.
    if (!dryRun && autoHandledVideoIds.size) {
      const handledIds = [...autoHandledVideoIds];
      const handledResponse = await fetch(
        `${url}/rest/v1/got_anime_pending_episode_links?youtube_video_id=in.(${handledIds.map(encodeURIComponent).join(",")})`,
        {
          method: "PATCH",
          headers: {
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
            "Content-Type": "application/json",
            Prefer: "return=minimal",
          },
          body: JSON.stringify({ status: "approved", review_note: "Automatically matched to a confirmed anime season and episode and added to reaction links." }),
        },
      );
      if (!handledResponse.ok) throw new Error("Could not resolve previously queued auto-linked videos: " + await handledResponse.text());
    }

    const pendingCandidates = candidates.filter((item) => !autoHandledVideoIds.has(item.youtube_video_id));
    if (!dryRun && pendingCandidates.length) {
      const response = await fetch(
        `${url}/rest/v1/got_anime_pending_episode_links?on_conflict=youtube_video_id`,
        {
          method: "POST",
          headers: {
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
            "Content-Type": "application/json",
            Prefer: "resolution=ignore-duplicates,return=representation",
          },
          body: JSON.stringify(pendingCandidates.map((item) => ({
            ...(({ description, parent_text, source_channel, historical_channel_scan, ...row }) => row)(item),
            ...(autoReviewNotes.has(item.youtube_video_id) ? {
              status: "needs_checking",
              confidence: 55,
              review_note: autoReviewNotes.get(item.youtube_video_id),
            } : {}),
          }))),
        },
      );
      if (!response.ok) throw new Error(`Pending-links insert failed: ${await response.text()}`);
      const rows = await response.json();
      inserted = Array.isArray(rows) ? rows.length : 0;
      duplicates = pendingCandidates.length - inserted;
    }

    if (!dryRun && channelStateUpdates.length) {
      const saveState = await fetch(
        `${url}/rest/v1/got_youtube_channel_scan_state?on_conflict=channel_id`,
        {
          method: "POST",
          headers: {
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
            "Content-Type": "application/json",
            Prefer: "resolution=merge-duplicates,return=minimal",
          },
          body: JSON.stringify(channelStateUpdates),
        },
      );
      if (!saveState.ok) throw new Error("Could not save YouTube channel scan cursors: " + await saveState.text());
    }

    return json({
      success: true,
      dry_run: dryRun,
      baseline_at: baselineRows[0].baseline_at,
      all_episode_candidates_found: allCandidates.length,
      skipped_historical_or_undated: skippedHistoricalOrUndated,
      catalog_title_links_found: titleUrls.size,
      title_pages_checked: pages.length,
      videos_seen: pageResults.reduce((sum, result) => sum + result.videosSeen, 0),
      latest_channel_videos_checked: latestChannelVideosChecked,
      channel_pages_scanned: channelPagesScanned,
      channel_backfill_complete: channelBackfillComplete,
      channels_scanned: YOUTUBE_CHANNELS.map((channel) => channel.name),
      episode_candidates_found: candidates.length,
      auto_added: autoAdded,
      auto_skipped_to_review: autoSkipped,
      inserted,
      duplicates,
      warnings: warnings.slice(0, 10),
      samples: candidates.slice(0, 12).map((item) => ({
        anime_title: item.anime_title,
        video_title: item.video_title,
        episode_start: item.episode_start,
        episode_end: item.episode_end,
        season_number: item.season_number,
        status: item.status,
      })),
    });
  } catch (error) {
    console.error("check-got-youtube-links failed:", error);
    return json({
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    }, 500);
  }
});
