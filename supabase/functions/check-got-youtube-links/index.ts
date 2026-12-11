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
  anilist_id: number | null;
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
  identity_sources?: string[];
  identity_confidence?: number;
  identity_note?: string;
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

function romanToNumber(value: string): number | null {
  const roman = value.toUpperCase();
  if (!/^(?=.)M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(roman)) return null;
  const values: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < roman.length; i++) total += values[roman[i]] < (values[roman[i + 1]] ?? 0) ? -values[roman[i]] : values[roman[i]];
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

  const compactSeasonEpisodePattern = /\bS(\d{1,2})\s*E(?:P)?\.?\s*(\d{1,3})(?:\s*(?:-|–|—|TO|THROUGH)\s*(?:E(?:P)?\.?\s*)?(\d{1,3}))?\b/i;
  const compactSeasonEpisode = titleText.match(compactSeasonEpisodePattern) ?? descriptionText.match(compactSeasonEpisodePattern);
  if (compactSeasonEpisode) {
    const season = Number(compactSeasonEpisode[1]);
    const start = Number(compactSeasonEpisode[2]);
    const end = Number(compactSeasonEpisode[3] ?? compactSeasonEpisode[2]);
    if (season >= 1 && season <= 20 && start >= 1 && end >= start && end - start <= 20) {
      return { season, start, end, confident: true };
    }
    return { season: null, start: null, end: null, confident: false };
  }

  const episodePattern = /\b(?:EPISODES?|EPS?\.?|E)\s*#?\s*(\d{1,3})(?:\s*(?:-|–|—|TO|THROUGH|&|AND)\s*(?:(?:EPISODES?|EPS?\.?)\s*)?#?\s*(\d{1,3}))?\b/i;
  const reverseEpisodePattern = /\b(\d{1,3})\s*(?:-|–|—|TO|THROUGH)\s*(\d{1,3})\s*(?:EPISODES?|EPS?\.?)\b/i;
  const episode = titleText.match(episodePattern) ?? descriptionText.match(episodePattern);
  const reverseEpisode = episode ? null : (titleText.match(reverseEpisodePattern) ?? descriptionText.match(reverseEpisodePattern));
  if (!episode && !reverseEpisode) return null;
  const start = Number(episode?.[1] ?? reverseEpisode?.[1]), end = Number(episode?.[2] ?? reverseEpisode?.[2] ?? start);
  if (start < 1 || end < start || end - start > 20) return null;
  if (episode?.[2] && /&|\bAND\b/i.test(episode[0]) && end !== start + 1) return { season: null, start: null, end: null, confident: false };
  // Explicit season labels always win over story-part labels, regardless of title order.
  const explicitSeasonPattern = /\bSEASON\s*(\d{1,2})\b|\bS(\d{1,2})(?=\s*E(?:P)?\.?\s*\d{1,3}|\s*(?:\b|[-|:]))/;
  const partPattern = /\bPART\s*(\d{1,2}|[IVXLCDM]{1,8})\b/;
  const explicitSeasonMatch = titleText.match(explicitSeasonPattern) ?? descriptionText.match(explicitSeasonPattern);
  const partMatch = titleText.match(partPattern) ?? descriptionText.match(partPattern);
  const raw = explicitSeasonMatch?.[1] ?? explicitSeasonMatch?.[2] ?? partMatch?.[1];
  const season = raw ? (/^\d+$/.test(raw) ? Number(raw) : romanToNumber(raw)) : null;
  return { season, start, end, confident: season !== null && season >= 1 && season <= 20 };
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
  const episodeMarker = /\b(?:EPISODES?|EPS?\.?|E)\s*#?\s*\d{1,3}\b|\bS\d{1,2}\s*E(?:P)?\.?\s*\d{1,3}\b|\b(?:PART|SEASON)\s*(?:\d{1,2}|[IVXLCDM]{1,8})\b|\b\d{1,2}\s*[X×]\s*\d{1,3}\b|\b(?:BLIND|FIRST TIME|ANIME)?\s*REACTION\b/i;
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
    .replace(/^(?:FIRST TIME REACTING TO|REACTING TO|FIRST TIME WATCHING|FIRST WATCH OF|WATCHING|FIRST WATCH|REACTION|FIRST TIME REACTION|ANIME REACTION)\s*[:|!-]*\s*/i, "")
    .replace(/[\s:|–—-]+$/g, "")
    .trim();

  if (!inferred || inferred.length < 3 || inferred.length > 100) return null;
  if (/^(?:episode|ep|part|season)\s*\d*$/i.test(inferred)) return null;
  return inferred;
}

type KnownAnimeMapping = {
  anime_title: string;
  anilist_id: number;
  season_numbers: number[];
};

function matchKnownAnimeCandidates(title: string, known: KnownAnimeMapping[]) {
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
  if (!matches.length) return [];
  const bestLength = Math.max(...matches.map((item) => item.matchLength));
  return matches.filter((item) => item.matchLength === bestLength);
}

function matchKnownAnime(title: string, known: KnownAnimeMapping[]) {
  return matchKnownAnimeCandidates(title, known)[0] ?? null;
}

function extractSeasonHint(title: string, description = ""): number | null {
  for (const text of [title, description]) {
    const explicit = text.match(/\bSEASON\s*(\d{1,2})\b|\bS(\d{1,2})(?=\s*E(?:P)?\.?\s*\d{1,3}|\s*(?:\b|[-|:]))/i);
    const part = text.match(/\bPART\s*(\d{1,2}|[IVXLCDM]{1,8})\b/i);
    const raw = explicit?.[1] ?? explicit?.[2] ?? part?.[1];
    if (!raw) continue;
    const number = /^\d+$/.test(raw) ? Number(raw) : romanToNumber(raw);
    if (Number.isInteger(number) && number >= 1 && number <= 20) return number;
  }
  return null;
}


type AnimeIdentity = {
  status: "matched" | "ambiguous" | "unresolved";
  anilist_id: number | null;
  title: string;
  confidence: number;
  sources: string[];
  format: string | null;
  episodes: number | null;
  seriesPartNumber: number | null;
  hasPrequel: boolean;
  note: string;
};
const animeIdentityCache = new Map<string, { expiresAt: number; value: AnimeIdentity }>();

function normalizeAnimeName(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}
function cleanAnimeIdentityTitle(value: string): string {
  return value.split("|")[0]
    .replace(/\[[^\]]*(?:reaction|blind|first watch)[^\]]*\]/gi, " ")
    .replace(/\([^)]*(?:reaction|blind|first watch)[^)]*\)/gi, " ")
    .replace(/\b(?:FIRST TIME REACTING TO|REACTING TO|FIRST TIME WATCHING|WATCHING|FIRST WATCH OF)\b/gi, " ")
    .replace(/\b(?:FIRST TIME|BLIND|ANIME)?\s*REACTION\b/gi, " ")
    .replace(/\bS\d{1,2}\s*E(?:P)?\.?\s*\d{1,3}(?:\s*(?:-|–|—|TO|THROUGH)\s*\d{1,3})?/gi, " ")
    .replace(/\b(?:EPISODES?|EPS?\.?|EP|E)\s*#?\s*\d{1,3}(?:\s*(?:-|–|—|TO|THROUGH|&|AND)\s*\d{1,3})?/gi, " ")
    .replace(/\b\d{1,2}\s*[X×]\s*\d{1,3}(?:\s*(?:-|–|—|TO|THROUGH)\s*\d{1,3})?/gi, " ")
    .replace(/\b(?:SEASON|PART)\s*(?:\d{1,2}|[IVXLCDM]{1,8})\b/gi, " ")
    .replace(/\b(?:FULL|COMPLETE)\s+(?:SERIES|REACTION)\b/gi, " ")
    .replace(/\s*\((?:19|20)\d{2}\)\s*$/g, " ")
    .replace(/[\s:|–—-]+$/g, "").replace(/\s+/g, " ").trim();
}
function getAniListNames(media: any): string[] {
  const title = media?.title ?? {};
  return [...new Set([title.english, title.romaji, title.native,
    ...(Array.isArray(media?.synonyms) ? media.synonyms : [])]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0))];
}
function getKitsuNames(item: any): string[] {
  const attrs = item?.attributes ?? {};
  const titleMap = attrs.titles && typeof attrs.titles === "object" ? Object.values(attrs.titles) : [];
  const abbreviated = Array.isArray(attrs.abbreviatedTitles) ? attrs.abbreviatedTitles : [];
  return [...new Set([attrs.canonicalTitle, ...titleMap, ...abbreviated]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0))];
}
function getMalNames(item: any): string[] {
  const alt = item?.alternative_titles ?? {};
  return [...new Set([item?.title, alt?.en, alt?.ja, ...(Array.isArray(alt?.synonyms) ? alt.synonyms : [])]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0))];
}
function animeTitleScore(query: string, names: string[]): number {
  const q = normalizeAnimeName(query);
  if (!q || q.length < 3) return 0;
  const qTokens = new Set(q.split(" ").filter((token) => token.length > 1));
  let best = 0;
  for (const raw of names) {
    const name = normalizeAnimeName(raw);
    if (!name) continue;
    if (name === q) { best = Math.max(best, 1); continue; }
    if (name.startsWith(q + " ") || name.startsWith(q + ":") || name.startsWith(q + " the ")) { best = Math.max(best, 0.94); continue; }
    if (q.startsWith(name + " ") || q.startsWith(name + ":")) { best = Math.max(best, 0.92); continue; }
    const tokens = new Set(name.split(" ").filter((token) => token.length > 1));
    const overlap = [...qTokens].filter((token) => tokens.has(token)).length;
    const recall = overlap / Math.max(1, qTokens.size);
    const precision = overlap / Math.max(1, tokens.size);
    const dice = (2 * overlap) / Math.max(1, qTokens.size + tokens.size);
    if (recall >= 0.8 && precision >= 0.65) best = Math.max(best, 0.82 + 0.14 * dice);
  }
  return best;
}
async function fetchAnimeJson(url: string, init: RequestInit = {}, timeoutMs = 8000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return await response.json();
  } finally { clearTimeout(timer); }
}
const ANILIST_IDENTITY_QUERY = `query ($search: String!) {
  Page(perPage: 12) {
    media(search: $search, type: ANIME) {
      id idMal title { english romaji native } synonyms format episodes seasonYear
      relations { edges { relationType node { id format episodes title { english romaji } } } }
    }
  }
}`;
const ANILIST_ID_QUERY = `query ($id: Int!) {
  Media(id: $id, type: ANIME) {
    id idMal title { english romaji native } synonyms format episodes seasonYear
    relations { edges { relationType node { id format episodes title { english romaji } } } }
  }
}`;
async function searchAniListAnime(query: string, preferredId: number | null): Promise<any[]> {
  const body = preferredId
    ? { query: ANILIST_ID_QUERY, variables: { id: preferredId } }
    : { query: ANILIST_IDENTITY_QUERY, variables: { search: query } };
  const payload = await fetchAnimeJson("https://graphql.anilist.co", {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (payload?.errors?.length) throw new Error(String(payload.errors[0]?.message ?? "AniList query failed"));
  const media = preferredId ? payload?.data?.Media : payload?.data?.Page?.media;
  return Array.isArray(media) ? media : media ? [media] : [];
}

async function getAniListSeriesPartNumber(media: any): Promise<number | null> {
  if (media?.format !== "TV" || !Number.isInteger(Number(media?.id))) return null;
  let current = media;
  let partNumber = 1;
  const seen = new Set<number>([Number(media.id)]);
  for (let depth = 0; depth < 7; depth++) {
    const prequels = (current?.relations?.edges ?? []).filter((edge: any) =>
      edge?.relationType === "PREQUEL" &&
      Number.isInteger(Number(edge?.node?.id)) &&
      edge?.node?.format === "TV"
    );
    if (!prequels.length) return partNumber;
    // Multiple TV prequels do not give a reliable linear season/part number.
    if (prequels.length !== 1) return null;
    const previousId = Number(prequels[0].node.id);
    if (seen.has(previousId)) return null;
    seen.add(previousId);
    const previousRows = await searchAniListAnime("", previousId);
    const previous = previousRows[0];
    if (!previous || previous.format !== "TV") return null;
    current = previous;
    partNumber++;
  }
  // Stop rather than invent a number when a relation chain is unusually long.
  return null;
}

async function searchKitsuAnime(query: string): Promise<any[]> {
  const params = new URLSearchParams({ "filter[text]": query, "page[limit]": "12" });
  const payload = await fetchAnimeJson("https://kitsu.io/api/edge/anime?" + params.toString(), {
    headers: { Accept: "application/vnd.api+json", "User-Agent": "GOTGamesAnimeResolver/1.0" },
  });
  return Array.isArray(payload?.data) ? payload.data : [];
}
async function searchOfficialMalAnime(query: string): Promise<any[]> {
  const clientId = Deno.env.get("MAL_CLIENT_ID");
  if (!clientId) return [];
  const params = new URLSearchParams({ q: query, limit: "10",
    fields: "id,title,alternative_titles,num_episodes,media_type,start_season" });
  const payload = await fetchAnimeJson("https://api.myanimelist.net/v2/anime?" + params.toString(), {
    headers: { "X-MAL-CLIENT-ID": clientId },
  });
  return Array.isArray(payload?.data) ? payload.data.map((row: any) => row.node ?? row) : [];
}
function buildAnimeQueries(animeTitle: string, videoTitle: string): string[] {
  const raw = [cleanAnimeIdentityTitle(animeTitle), cleanAnimeIdentityTitle(videoTitle), animeTitle.trim()]
    .filter((value) => value.length >= 3);
  return [...new Map(raw.map((value) => [normalizeAnimeName(value), value])).values()].slice(0, 2);
}
async function resolveAnimeIdentity(animeTitle: string, videoTitle = "", preferredAniListId: number | null = null, knownMappingAmbiguous = false): Promise<AnimeIdentity> {
  const queries = buildAnimeQueries(animeTitle, videoTitle);
  const cacheKey = normalizeAnimeName(animeTitle) + "|" + String(preferredAniListId ?? "");
  const cached = animeIdentityCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const empty: AnimeIdentity = {
    status: "unresolved", anilist_id: null, title: animeTitle, confidence: 0, sources: [],
    format: null, episodes: null, seriesPartNumber: null, hasPrequel: false, note: "No title could be confirmed from the anime catalogs.",
  };
  if (!queries.length) return empty;

  const failures: string[] = [];
  let aniCandidates: any[] = [], kitsuCandidates: any[] = [], malCandidates: any[] = [];
  const results = await Promise.allSettled([
    searchAniListAnime(queries[0], preferredAniListId),
    searchKitsuAnime(queries[0]),
    searchOfficialMalAnime(queries[0]),
  ]);
  if (results[0].status === "fulfilled") aniCandidates = results[0].value; else failures.push("AniList unavailable");
  if (results[1].status === "fulfilled") kitsuCandidates = results[1].value; else failures.push("Kitsu unavailable");
  if (results[2].status === "fulfilled") malCandidates = results[2].value; else failures.push("MyAnimeList unavailable");

  const alternateKitsuTitle = kitsuCandidates[0] ? getKitsuNames(kitsuCandidates[0])[0] : "";
  if (!preferredAniListId && queries[1] &&
      (!aniCandidates.length || Math.max(0, ...aniCandidates.map((item) => animeTitleScore(queries[0], getAniListNames(item)))) < 0.88)) {
    try { aniCandidates = [...aniCandidates, ...await searchAniListAnime(queries[1], null)]; }
    catch { if (!failures.includes("AniList unavailable")) failures.push("AniList unavailable"); }
  }
  if (!preferredAniListId && alternateKitsuTitle &&
      (!aniCandidates.length || Math.max(0, ...aniCandidates.map((item) => animeTitleScore(alternateKitsuTitle, getAniListNames(item)))) < 0.88)) {
    try { aniCandidates = [...aniCandidates, ...await searchAniListAnime(alternateKitsuTitle, null)]; }
    catch { if (!failures.includes("AniList unavailable")) failures.push("AniList unavailable"); }
  }

  const variants = [...queries, ...(alternateKitsuTitle ? [alternateKitsuTitle] : [])];
  const uniqueAni = [...new Map(aniCandidates.filter((item) => Number.isInteger(Number(item?.id)))
    .map((item) => [Number(item.id), item])).values()];
  const aniScored = uniqueAni.map((media) => ({
    media, names: getAniListNames(media),
    score: Math.max(0, ...variants.map((query) => animeTitleScore(query, getAniListNames(media)))),
  })).sort((a, b) => b.score - a.score);
  if (preferredAniListId) {
    const exactId = aniScored.find((item) => Number(item.media?.id) === preferredAniListId);
    if (exactId) aniScored.splice(0, aniScored.length, exactId, ...aniScored.filter((item) => item !== exactId));
  }
  const best = aniScored[0], second = aniScored[1];
  const score = best?.score ?? 0, uniqueBest = !second || score - second.score >= 0.07;
  const identityNames = best?.names ?? [];
  const kitsuBest = kitsuCandidates.map((item) => ({
    score: identityNames.length
      ? Math.max(...identityNames.map((name) => animeTitleScore(name, getKitsuNames(item))))
      : Math.max(0, ...variants.map((query) => animeTitleScore(query, getKitsuNames(item)))),
  })).sort((a, b) => b.score - a.score)[0];
  const malBest = malCandidates.map((item) => ({
    score: identityNames.length
      ? Math.max(...identityNames.map((name) => animeTitleScore(name, getMalNames(item))))
      : Math.max(0, ...variants.map((query) => animeTitleScore(query, getMalNames(item)))),
  })).sort((a, b) => b.score - a.score)[0];

  const sources: string[] = [];
  if (best && score >= 0.88 && uniqueBest) sources.push("AniList");
  if (kitsuBest && kitsuBest.score >= 0.90) sources.push("Kitsu");
  if (malBest && malBest.score >= 0.90) sources.push("MyAnimeList");

  const resolvedId = best && Number.isInteger(Number(best.media?.id)) ? Number(best.media.id) : null;
  const preferredVerified = !!preferredAniListId && resolvedId === preferredAniListId;
  const independent = sources.includes("Kitsu") || sources.includes("MyAnimeList");
  let confidence = 0, status: AnimeIdentity["status"] = "unresolved";
  let note = failures.length ? failures.join(" and ") + "; remaining sources did not confirm the title."
    : "The available catalogs did not return a confident title match.";

  if (preferredVerified && score < 0.72) {
    status = "ambiguous"; confidence = 40;
    note = "The saved AniList ID belongs to " + (best?.names[0] ?? "a different anime") +
      ", which does not closely match the title clues. It was held for review.";
  } else if (preferredVerified && score < 0.88) {
    status = "ambiguous"; confidence = 65;
    note = "The saved AniList ID is reachable, but the title match is too weak to auto-confirm. It was held for review.";
  } else if (best && score >= 0.88 && uniqueBest && resolvedId) {
    confidence = score >= 0.99 ? (independent ? 99 : 94) : (independent ? 95 : 87);
    status = confidence >= 90 ? "matched" : "unresolved";
    note = "Matched " + (best.names[0] ?? animeTitle) + " using " + sources.join(" + ") +
      " (title similarity " + Math.round(score * 100) + "%).";
  } else if (preferredVerified) {
    confidence = independent ? 99 : 94;
    status = "matched";
    note = "The selected AniList ID was confirmed" + (sources.length ? " by " + sources.join(" + ") : "") + ".";
  } else if (best && score >= 0.82 && !uniqueBest) {
    status = "ambiguous"; confidence = 60;
    note = "Several similarly named anime entries matched; a stronger clue is needed.";
  }
  if (preferredAniListId && resolvedId && resolvedId !== preferredAniListId) {
    status = "ambiguous"; confidence = 50;
    note = "The saved G.O.T. AniList ID conflicts with the title returned by AniList. Held for review.";
  }

  if (knownMappingAmbiguous) {
    status = "ambiguous";
    confidence = Math.min(confidence || 60, 60);
    note = "Several G.O.T. AniList IDs share this display title and the available season mapping did not identify one unique entry. " + note;
  }

  const chosen = best?.media, edges = chosen?.relations?.edges ?? [];
  let seriesPartNumber: number | null = null;
  if (status === "matched" && chosen?.format === "TV") {
    try { seriesPartNumber = await getAniListSeriesPartNumber(chosen); }
    catch { seriesPartNumber = null; }
  }
  const value: AnimeIdentity = {
    status, anilist_id: status === "matched" ? (resolvedId ?? preferredAniListId) : null,
    title: chosen?.title?.english || chosen?.title?.romaji || animeTitle,
    confidence, sources: sources.length ? sources : (preferredVerified ? ["AniList"] : []),
    format: typeof chosen?.format === "string" ? chosen.format : null,
    episodes: Number.isInteger(Number(chosen?.episodes)) ? Number(chosen.episodes) : null,
    seriesPartNumber,
    hasPrequel: edges.some((edge: any) => edge?.relationType === "PREQUEL" && edge?.node?.id),
    note,
  };
  animeIdentityCache.set(cacheKey, { expiresAt: Date.now() + 12 * 60 * 60 * 1000, value });
  if (animeIdentityCache.size > 400) {
    for (const [key, entry] of animeIdentityCache) if (entry.expiresAt <= Date.now()) animeIdentityCache.delete(key);
  }
  return value;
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
    let knownAnime: KnownAnimeMapping[] = [];
    if (youtubeApiKey) {
      try {
        const knownResponse = await fetch(
          `${url}/rest/v1/got_anime_episode_links?select=anime_title,anilist_id,season_number&anilist_id=not.is.null&limit=5000`,
          { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } },
        );
        if (!knownResponse.ok) throw new Error("Could not load known anime titles: " + await knownResponse.text());
        const knownRows = await knownResponse.json();
        const knownMap = new Map<string, { anime_title: string; anilist_id: number; season_numbers: Set<number> }>();
        for (const row of knownRows ?? []) {
          const id = Number(row.anilist_id);
          const title = String(row.anime_title ?? "");
          if (!title || !Number.isInteger(id) || id < 1) continue;
          const key = id + ":" + normalizeAnimeName(title);
          if (!knownMap.has(key)) knownMap.set(key, { anime_title: title, anilist_id: id, season_numbers: new Set<number>() });
          const season = Number(row.season_number);
          if (Number.isInteger(season) && season > 0) knownMap.get(key)!.season_numbers.add(season);
        }
        knownAnime = [...knownMap.values()].map((entry) => ({
          anime_title: entry.anime_title,
          anilist_id: entry.anilist_id,
          season_numbers: [...entry.season_numbers],
        }));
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

    const identityByTitle = new Map<string, AnimeIdentity>();
    const titleGroups = new Map<string, { title: string; videoTitle: string; preferredId: number | null; mappingAmbiguous: boolean }>();
    const identityGroupKey = (item: { anime_title: string; video_title: string; youtube_video_id: string }) => {
      const seasonHint = extractSeasonHint(item.video_title, descriptions.get(item.youtube_video_id) ?? "");
      return normalizeAnimeName(item.anime_title) + "|season:" + String(seasonHint ?? "unknown");
    };
    for (const item of combinedRawCandidates) {
      const key = identityGroupKey(item);
      if (!key || titleGroups.has(key)) continue;
      const knownMatches = matchKnownAnimeCandidates(item.anime_title, knownAnime);
      const uniqueKnownIds = [...new Set(knownMatches.map((entry) => entry.anilist_id))];
      const seasonHint = extractSeasonHint(item.video_title, descriptions.get(item.youtube_video_id) ?? "");
      const hintedIds = seasonHint === null ? [] : [...new Set(
        knownMatches.filter((entry) => entry.season_numbers.includes(seasonHint)).map((entry) => entry.anilist_id)
      )];
      const preferredId = uniqueKnownIds.length === 1
        ? uniqueKnownIds[0]
        : hintedIds.length === 1 ? hintedIds[0] : null;
      const mappingAmbiguous = uniqueKnownIds.length > 1 && preferredId === null;
      titleGroups.set(key, {
        title: item.anime_title,
        videoTitle: item.video_title,
        preferredId,
        mappingAmbiguous,
      });
    }
    const identityRows = await mapLimit([...titleGroups.entries()], 3, async ([key, entry]) => {
      const result = await resolveAnimeIdentity(entry.title, entry.videoTitle, entry.preferredId, entry.mappingAmbiguous);
      return [key, result] as const;
    });
    for (const [key, result] of identityRows) identityByTitle.set(key, result);

    const allCandidates = combinedRawCandidates.flatMap((item) => {
      const description = descriptions.get(item.youtube_video_id) ?? "";
      const identity = identityByTitle.get(identityGroupKey(item));
      const identityConfirmed = identity?.status === "matched" && identity.confidence >= 90 && identity.anilist_id !== null;
      const animeTitle = identityConfirmed ? identity.title : item.anime_title;
      const parsed = parseEpisode(item.video_title, animeTitle, description);

      const start = parsed?.start ?? null, end = parsed?.end ?? null;
      let season = parsed?.season ?? null;
      if (season === null && identityConfirmed && identity?.seriesPartNumber !== null &&
          identity?.seriesPartNumber !== undefined) {
        season = identity.seriesPartNumber;
      } else if (season === null && start !== null && end !== null && identityConfirmed &&
          identity?.format === "TV" && identity.hasPrequel === false &&
          identity.episodes !== null && end <= identity.episodes) {
        season = 1;
      }

      const episodeKnown = start !== null && end !== null && end >= start;
      const seasonKnown = Number.isInteger(season) && Number(season) > 0;
      const status: Candidate["status"] = identityConfirmed && episodeKnown && seasonKnown ? "pending" : "needs_checking";
      const confidence = status === "pending"
        ? Math.min(99, Math.max(92, Number(identity?.confidence ?? 92)))
        : Math.min(80, Math.max(10, Number(identity?.confidence ?? 0)));

      let reviewNote: string | null = null;
      if (!identityConfirmed) {
        reviewNote = identity?.status === "ambiguous"
          ? "Anime title is ambiguous across the available catalogs. " + identity.note
          : "Anime identity could not be confirmed. " + (identity?.note ?? "No catalog result was available.");
      } else if (excludedContent(item.video_title)) {
        reviewNote = "Anime identified as " + animeTitle + ", but this appears to be a movie, OVA, opening, ending, recap, or other non-episode upload. It was kept for review rather than silently discarded or assigned to a TV episode.";
      } else if (!episodeKnown) {
        reviewNote = "Anime identified as " + animeTitle + " using " + (identity?.sources.join(" + ") || "the G.O.T. catalogue") +
          ", but no reliable episode number or range was found. Set the episode before publishing.";
      } else if (!seasonKnown) {
        reviewNote = "Anime identified as " + animeTitle + " using " + (identity?.sources.join(" + ") || "the G.O.T. catalogue") +
          " and episode range " + start + (end !== start ? "–" + end : "") +
          ", but the season could not be established. Add a season/part clue or review playlist context before publishing.";
      }
      return [{
        ...item, anime_title: animeTitle,
        anilist_id: identityConfirmed ? identity!.anilist_id : item.anilist_id,
        description, season_number: season, episode_start: start, episode_end: end,
        status, confidence, review_note: reviewNote,
        identity_sources: identity?.sources ?? [],
        identity_confidence: identity?.confidence ?? 0,
        identity_note: identity?.note ?? "No provider match returned.",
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
      item.episode_end !== null &&
      Number.isInteger(Number(item.anilist_id)) && Number(item.anilist_id) > 0
    );

    if (!dryRun && autoEligible.length) {
      const existingResponse = await fetch(
        `${url}/rest/v1/got_anime_episode_links?select=id,anime_title,anilist_id,season_number,episode_start,episode_end,youtube_url&limit=10000`,
        { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } },
      );
      if (!existingResponse.ok) throw new Error("Could not load existing episode links for automatic matching: " + await existingResponse.text());
      const existingLinks = await existingResponse.json();

      for (const item of autoEligible) {
        const anilistId = Number(item.anilist_id);
        if (!Number.isInteger(anilistId) || anilistId < 1) {
          autoSkipped++;
          autoReviewNotes.set(item.youtube_video_id, "Anime identity is not confirmed against AniList; owner review required.");
          continue;
        }
        const existingVideo = (existingLinks ?? []).find((row: any) => getVideoId(String(row.youtube_url ?? "")) === item.youtube_video_id);
        if (existingVideo) { autoHandledVideoIds.add(item.youtube_video_id); continue; }
        const overlap = (existingLinks ?? []).some((row: any) =>
          Number(row.anilist_id) === anilistId && Number(row.season_number) === Number(item.season_number) &&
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
              apikey: serviceKey, Authorization: `Bearer ${serviceKey}`,
              "Content-Type": "application/json", Prefer: "return=representation",
            },
            body: JSON.stringify({
              anime_title: item.anime_title, anilist_id: anilistId,
              season_number: item.season_number, episode_start: item.episode_start,
              episode_end: item.episode_end, youtube_url: item.youtube_url,
              video_title: item.video_title, uploaded_at: item.uploaded_at,
              link_type: "youtube", patreon_url: null,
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
          autoAdded++; autoHandledVideoIds.add(item.youtube_video_id);
          existingLinks.push({
            id: savedRows[0].id, anime_title: item.anime_title, anilist_id: anilistId,
            season_number: item.season_number, episode_start: item.episode_start,
            episode_end: item.episode_end, youtube_url: item.youtube_url,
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
    let refreshedPending = 0;
    if (!dryRun && pendingCandidates.length) {
      const videoIds = pendingCandidates.map((item) => item.youtube_video_id);
      const priorResponse = await fetch(
        `${url}/rest/v1/got_anime_pending_episode_links?select=id,youtube_video_id,status&youtube_video_id=in.(${videoIds.map(encodeURIComponent).join(",")})`,
        { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } },
      );
      if (!priorResponse.ok) throw new Error("Could not check existing review items: " + await priorResponse.text());
      const priorRows = await priorResponse.json();
      const priorByVideo = new Map((priorRows ?? []).map((row: any) => [String(row.youtube_video_id), row]));
      const newRows: Array<Record<string, unknown>> = [];

      for (const item of pendingCandidates) {
        const { description, parent_text, source_channel, historical_channel_scan, identity_sources, identity_confidence, identity_note, ...baseRow } = item;
        const record: Record<string, unknown> = {
          ...baseRow,
          ...(autoReviewNotes.has(item.youtube_video_id) ? {
            status: "needs_checking",
            confidence: 55,
            review_note: autoReviewNotes.get(item.youtube_video_id),
          } : {}),
        };
        const prior = priorByVideo.get(item.youtube_video_id) as any;
        if (!prior) {
          newRows.push(record);
          continue;
        }
        // Re-run improved reasoning against active review rows, but never
        // resurrect items already approved or explicitly ignored by the owner.
        if (!["pending", "needs_checking"].includes(String(prior.status))) {
          duplicates++;
          continue;
        }
        const updateResponse = await fetch(
          `${url}/rest/v1/got_anime_pending_episode_links?id=eq.${encodeURIComponent(String(prior.id))}`,
          {
            method: "PATCH",
            headers: {
              apikey: serviceKey,
              Authorization: `Bearer ${serviceKey}`,
              "Content-Type": "application/json",
              Prefer: "return=minimal",
            },
            body: JSON.stringify(record),
          },
        );
        if (!updateResponse.ok) {
          throw new Error("Could not refresh review item " + prior.id + ": " + await updateResponse.text());
        }
        refreshedPending++;
      }

      if (newRows.length) {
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
            body: JSON.stringify(newRows),
          },
        );
        if (!response.ok) throw new Error("Pending-links insert failed: " + await response.text());
        const rows = await response.json();
        inserted = Array.isArray(rows) ? rows.length : 0;
        duplicates += newRows.length - inserted;
      }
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
      refreshed_pending: refreshedPending,
      duplicates,
      warnings: warnings.slice(0, 10),
      samples: candidates.slice(0, 12).map((item) => ({
        anime_title: item.anime_title,
        anilist_id: item.anilist_id,
        video_title: item.video_title,
        episode_start: item.episode_start,
        episode_end: item.episode_end,
        season_number: item.season_number,
        status: item.status,
        confidence: item.confidence,
        review_note: item.review_note,
        identity_sources: item.identity_sources,
        identity_confidence: item.identity_confidence,
        identity_note: item.identity_note,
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
