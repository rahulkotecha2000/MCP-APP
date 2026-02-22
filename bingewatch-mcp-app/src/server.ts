import "dotenv/config";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { z } from "zod";

const APP_NAME = "binge-watch";
const APP_VERSION = "0.1.0";
const PORT = Number(process.env.PORT ?? 8000);
const WIDGET_DOMAIN = (process.env.WIDGET_DOMAIN ?? "").replace(/\/+$/, "");
const OMDB_API_KEY = (process.env.OMDB_API_KEY ?? "").trim();
const WIDGET_URI = "ui://widget/binge-watch.html?v=2026-02-22-4";
const WIDGET_MIME_TYPE = "text/html;profile=mcp-app";
const CACHE_TTL_MS = 5 * 60 * 1000;
const OMDB_BASE_URL = "https://www.omdbapi.com/";

type JsonRecord = Record<string, unknown>;

type RecommendationMode = "similar" | "genre" | "actor" | "director";

type SearchParams = {
  query: string;
  type?: "movie" | "series" | "episode";
  year?: number;
  page?: number;
};

type DetailParams = {
  imdbId?: string;
  title?: string;
  type?: "movie" | "series" | "episode";
  year?: number;
  plot?: "short" | "full";
};

type NormalizedSearchResult = {
  imdbId: string;
  title: string;
  year: string | null;
  type: string | null;
  posterUrl: string | null;
};

type NormalizedTitle = {
  imdbId: string;
  title: string;
  year: string | null;
  type: string | null;
  plot: string | null;
  released: string | null;
  rated: string | null;
  runtime: string | null;
  genres: string[];
  directors: string[];
  writers: string[];
  actors: string[];
  languages: string[];
  countries: string[];
  awards: string | null;
  posterUrl: string | null;
  ratings: Array<{ source: string; value: string }>;
  imdbRating: number | null;
  imdbVotes: number | null;
  metascore: number | null;
  boxOffice: string | null;
  production: string | null;
  website: string | null;
  totalSeasons: number | null;
};

type RecommendationItem = {
  score: number;
  why: string[];
  title: NormalizedTitle;
};

const cache = new Map<string, { expiresAt: number; value: unknown }>();

function cleanString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "N/A") return null;
  return trimmed;
}

function cleanArray(value: unknown): string[] {
  const str = cleanString(value);
  if (!str) return [];
  return str
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseInteger(value: unknown): number | null {
  const str = cleanString(value);
  if (!str) return null;
  const parsed = Number(str.replace(/[^\d-]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function parseFloatValue(value: unknown): number | null {
  const str = cleanString(value);
  if (!str) return null;
  const parsed = Number.parseFloat(str.replace(/[^\d.]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function ensureOmdbConfigured(): void {
  if (!OMDB_API_KEY) {
    throw new Error("OMDB_API_KEY is missing. Add it to your .env file.");
  }
}

async function withCache<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.value as T;
  }
  const value = await loader();
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  return value;
}

function buildOmdbUrl(params: Record<string, string>): URL {
  const url = new URL(OMDB_BASE_URL);
  url.searchParams.set("apikey", OMDB_API_KEY);
  url.searchParams.set("r", "json");
  for (const [key, value] of Object.entries(params)) {
    if (value) url.searchParams.set(key, value);
  }
  return url;
}

async function omdbRequest(params: Record<string, string>): Promise<JsonRecord> {
  ensureOmdbConfigured();
  const url = buildOmdbUrl(params);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`OMDb request failed with ${response.status}`);
  }
  const json = (await response.json()) as JsonRecord;
  if (json.Response === "False") {
    throw new Error(typeof json.Error === "string" ? json.Error : "OMDb error");
  }
  return json;
}

function normalizeSearchItem(raw: JsonRecord): NormalizedSearchResult {
  return {
    imdbId: String(raw.imdbID ?? ""),
    title: cleanString(raw.Title) ?? "Untitled",
    year: cleanString(raw.Year),
    type: cleanString(raw.Type),
    posterUrl: cleanString(raw.Poster)
  };
}

function normalizeTitle(raw: JsonRecord): NormalizedTitle {
  const rawRatings = Array.isArray(raw.Ratings) ? raw.Ratings : [];
  return {
    imdbId: String(raw.imdbID ?? ""),
    title: cleanString(raw.Title) ?? "Untitled",
    year: cleanString(raw.Year),
    type: cleanString(raw.Type),
    plot: cleanString(raw.Plot),
    released: cleanString(raw.Released),
    rated: cleanString(raw.Rated),
    runtime: cleanString(raw.Runtime),
    genres: cleanArray(raw.Genre),
    directors: cleanArray(raw.Director),
    writers: cleanArray(raw.Writer),
    actors: cleanArray(raw.Actors),
    languages: cleanArray(raw.Language),
    countries: cleanArray(raw.Country),
    awards: cleanString(raw.Awards),
    posterUrl: cleanString(raw.Poster),
    ratings: rawRatings
      .map((r) => ({
        source: cleanString((r as JsonRecord).Source) ?? "",
        value: cleanString((r as JsonRecord).Value) ?? ""
      }))
      .filter((r) => r.source && r.value),
    imdbRating: parseFloatValue(raw.imdbRating),
    imdbVotes: parseInteger(raw.imdbVotes),
    metascore: parseInteger(raw.Metascore),
    boxOffice: cleanString(raw.BoxOffice),
    production: cleanString(raw.Production),
    website: cleanString(raw.Website),
    totalSeasons: parseInteger(raw.totalSeasons)
  };
}

async function searchTitles(params: SearchParams): Promise<{
  query: string;
  totalResults: number | null;
  page: number;
  results: NormalizedSearchResult[];
}> {
  const query = params.query.trim();
  if (!query) {
    throw new Error("Search query is required.");
  }
  const page = Math.min(Math.max(params.page ?? 1, 1), 100);
  const cacheKey = `search:${query}|${params.type ?? ""}|${params.year ?? ""}|${page}`;

  return withCache(cacheKey, async () => {
    const json = await omdbRequest({
      s: query,
      type: params.type ?? "",
      y: params.year ? String(params.year) : "",
      page: String(page)
    });

    const items = Array.isArray(json.Search) ? (json.Search as JsonRecord[]) : [];
    return {
      query,
      totalResults: parseInteger(json.totalResults),
      page,
      results: items.map(normalizeSearchItem)
    };
  });
}

async function getTitleDetails(params: DetailParams): Promise<NormalizedTitle> {
  const hasId = Boolean(params.imdbId?.trim());
  const hasTitle = Boolean(params.title?.trim());
  if (!hasId && !hasTitle) {
    throw new Error("Provide either imdbId or title.");
  }

  const cacheKey = `detail:${params.imdbId ?? ""}|${params.title ?? ""}|${params.type ?? ""}|${params.year ?? ""}|${params.plot ?? "short"}`;

  return withCache(cacheKey, async () => {
    const json = await omdbRequest({
      i: params.imdbId?.trim() ?? "",
      t: params.title?.trim() ?? "",
      type: params.type ?? "",
      y: params.year ? String(params.year) : "",
      plot: params.plot ?? "short"
    });
    return normalizeTitle(json);
  });
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function significantTitleWords(title: string): string[] {
  return unique(
    title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4)
  );
}

function personQueryVariants(name: string): string[] {
  const trimmed = name.trim();
  if (!trimmed) return [];
  const parts = trimmed.split(/\s+/).filter(Boolean);
  const last = parts[parts.length - 1];
  return unique([trimmed, last].filter((v) => v.length >= 3));
}

function overlap<T>(a: T[], b: T[]): T[] {
  const setB = new Set(b.map((x) => String(x).toLowerCase()));
  return a.filter((x) => setB.has(String(x).toLowerCase()));
}

function scoreRecommendation(seed: NormalizedTitle, candidate: NormalizedTitle, mode: RecommendationMode): { score: number; why: string[] } {
  let score = 0;
  const why: string[] = [];

  if (seed.imdbId === candidate.imdbId) return { score: -Infinity, why };

  if (seed.type && candidate.type && seed.type === candidate.type) {
    score += 3;
    why.push(`Same type (${seed.type})`);
  }

  const sharedGenres = overlap(seed.genres, candidate.genres);
  if (sharedGenres.length > 0) {
    const weight = mode === "genre" ? 5 : 3;
    score += sharedGenres.length * weight;
    why.push(`Genre overlap: ${sharedGenres.slice(0, 2).join(", ")}`);
  }

  const sharedActors = overlap(seed.actors, candidate.actors);
  if (sharedActors.length > 0) {
    const weight = mode === "actor" ? 6 : 3;
    score += sharedActors.length * weight;
    why.push(`Shared cast: ${sharedActors.slice(0, 2).join(", ")}`);
  }

  const sharedDirectors = overlap(seed.directors, candidate.directors);
  if (sharedDirectors.length > 0) {
    const weight = mode === "director" ? 7 : 3;
    score += sharedDirectors.length * weight;
    why.push(`Shared director: ${sharedDirectors.slice(0, 1).join(", ")}`);
  }

  const seedYear = parseInteger(seed.year);
  const candidateYear = parseInteger(candidate.year);
  if (seedYear && candidateYear) {
    const gap = Math.abs(seedYear - candidateYear);
    if (gap <= 1) {
      score += 3;
      why.push("Released around the same year");
    } else if (gap <= 5) {
      score += 1;
      why.push("Similar release era");
    }
  }

  if ((candidate.imdbRating ?? 0) >= 7) {
    score += 1;
    why.push("Strong IMDb rating");
  }

  return { score, why: unique(why).slice(0, 3) };
}

async function recommendTitles(input: {
  imdbId?: string;
  title?: string;
  mode?: RecommendationMode;
}): Promise<{ seed: NormalizedTitle; mode: RecommendationMode; recommendations: RecommendationItem[] }> {
  const mode = input.mode ?? "similar";
  const seed = await getTitleDetails({ imdbId: input.imdbId, title: input.title, plot: "short" });

  const titleWords = significantTitleWords(seed.title).slice(0, 3);
  const genreTerms = seed.genres.slice(0, 2);
  const actorTerms = seed.actors.slice(0, 2).flatMap(personQueryVariants);
  const directorTerms = seed.directors.slice(0, 1).flatMap(personQueryVariants);

  let queryTerms: string[] = [];
  if (mode === "genre") queryTerms = [...genreTerms, ...titleWords];
  if (mode === "actor") queryTerms = [...actorTerms, ...titleWords];
  if (mode === "director") queryTerms = [...directorTerms, ...titleWords];
  if (mode === "similar") queryTerms = [...titleWords, ...genreTerms, ...actorTerms.slice(0, 2)];

  queryTerms = unique(queryTerms.map((q) => q.trim()).filter((q) => q.length >= 3)).slice(0, 5);
  if (queryTerms.length === 0) {
    queryTerms = [seed.title];
  }

  const candidateIds: string[] = [];
  for (const query of queryTerms) {
    try {
      const search = await searchTitles({ query, type: seed.type as SearchParams["type"], page: 1 });
      for (const item of search.results.slice(0, 6)) {
        if (item.imdbId && item.imdbId !== seed.imdbId) candidateIds.push(item.imdbId);
      }
    } catch {
      continue;
    }
  }

  const uniqueIds = unique(candidateIds).slice(0, 14);
  const detailed: NormalizedTitle[] = [];
  for (const imdbId of uniqueIds) {
    try {
      detailed.push(await getTitleDetails({ imdbId, plot: "short" }));
    } catch {
      continue;
    }
  }

  const scored = detailed
    .map((title) => {
      const { score, why } = scoreRecommendation(seed, title, mode);
      return { score, why, title };
    })
    .filter((item) => Number.isFinite(item.score) && item.score > 0)
    .sort((a, b) => b.score - a.score || (b.title.imdbRating ?? 0) - (a.title.imdbRating ?? 0))
    .slice(0, 8);

  return { seed, mode, recommendations: scored };
}

async function loadWidgetHtml(): Promise<string> {
  const widgetPath = new URL("./widget.html", import.meta.url);
  const html = await readFile(widgetPath, "utf8");
  return html
    .replaceAll("__APP_NAME__", APP_NAME)
    .replaceAll("__API_BASE__", WIDGET_DOMAIN || "")
    .replaceAll("__APP_VERSION__", APP_VERSION);
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, ngrok-skip-browser-warning"
  });
  res.end(JSON.stringify(data, null, 2));
}

function sendText(res: http.ServerResponse, status: number, text: string): void {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, ngrok-skip-browser-warning"
  });
  res.end(text);
}

function parseType(value: string | null): SearchParams["type"] | undefined {
  if (value === "movie" || value === "series" || value === "episode") return value;
  return undefined;
}

function parsePlot(value: string | null): DetailParams["plot"] | undefined {
  if (value === "short" || value === "full") return value;
  return undefined;
}

function parseMode(value: string | null): RecommendationMode | undefined {
  if (value === "similar" || value === "genre" || value === "actor" || value === "director") return value;
  return undefined;
}

function parseYearParam(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1800 || parsed > 2100) return undefined;
  return parsed;
}

const SearchToolInput = z.object({
  query: z.string().min(1),
  type: z.enum(["movie", "series", "episode"]).optional(),
  year: z.number().int().min(1800).max(2100).optional(),
  page: z.number().int().min(1).max(100).optional()
});

const DetailToolInput = z
  .object({
    imdbId: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    type: z.enum(["movie", "series", "episode"]).optional(),
    year: z.number().int().min(1800).max(2100).optional(),
    plot: z.enum(["short", "full"]).optional()
  })
  .refine((data) => Boolean(data.imdbId || data.title), {
    message: "Provide imdbId or title"
  });

const RecommendToolInput = z
  .object({
    imdbId: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    mode: z.enum(["similar", "genre", "actor", "director"]).optional()
  })
  .refine((data) => Boolean(data.imdbId || data.title), {
    message: "Provide imdbId or title"
  });

const mcpServer = new McpServer({
  name: "binge-watch-mcp-server",
  version: APP_VERSION
});

mcpServer.resource("binge-watch-widget", WIDGET_URI, async () => {
  const html = await loadWidgetHtml();
  return {
    contents: [
      {
        uri: WIDGET_URI,
        mimeType: WIDGET_MIME_TYPE,
        text: html,
        _meta: {
          "openai/widgetDescription":
            "Search OMDb titles, view posters/details, and generate metadata-based recommendations.",
          "openai/widgetPrefersBorder": true,
          "openai/widgetDomain": WIDGET_DOMAIN || undefined,
          "openai/widgetCSP": {
            connect_domains: WIDGET_DOMAIN ? [WIDGET_DOMAIN] : [],
            resource_domains: WIDGET_DOMAIN ? [WIDGET_DOMAIN] : []
          },
          ui: {
            domain: WIDGET_DOMAIN || undefined,
            csp: {
              connectDomains: WIDGET_DOMAIN ? [WIDGET_DOMAIN] : [],
              resourceDomains: WIDGET_DOMAIN ? [WIDGET_DOMAIN] : []
            }
          }
        }
      }
    ]
  };
});

mcpServer.registerTool(
  "show_bingewatch_dashboard",
  {
    description: "Open the binge-watch OMDb dashboard widget (search, details, recommendations).",
    inputSchema: {},
    _meta: {
      ui: { resourceUri: WIDGET_URI },
      "openai/outputTemplate": WIDGET_URI
    }
  },
  async () => ({
    content: [
      {
        type: "text",
        text: "Opening binge-watch dashboard. Search movies/series, inspect details, and generate recommendations."
      },
      {
        type: "resource_link",
        name: "binge-watch-dashboard",
        title: "binge-watch Dashboard",
        uri: WIDGET_URI,
        mimeType: WIDGET_MIME_TYPE,
        description: "OMDb-powered dashboard widget for search, title details, and recommendations."
      }
    ],
    structuredContent: {
      app: APP_NAME,
      version: APP_VERSION,
      features: ["search_titles", "get_title_details", "recommend_titles"]
    },
    _meta: {
      "openai/outputTemplate": WIDGET_URI
    }
  })
);

mcpServer.registerTool(
  "search_titles",
  {
    description: "Search OMDb titles (movie, series, episode) by keyword.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Movie/series title keywords to search" },
        type: { type: "string", enum: ["movie", "series", "episode"] },
        year: { type: "integer", minimum: 1800, maximum: 2100 },
        page: { type: "integer", minimum: 1, maximum: 100 }
      },
      required: ["query"]
    }
  },
  async (input) => {
    const parsed = SearchToolInput.parse(input);
    const result = await searchTitles(parsed);
    return {
      content: [
        {
          type: "text",
          text: `Found ${result.results.length} results for "${result.query}" on page ${result.page}.`
        }
      ],
      structuredContent: result
    };
  }
);

mcpServer.registerTool(
  "get_title_details",
  {
    description: "Get OMDb title details by IMDb ID or exact title.",
    inputSchema: {
      type: "object",
      properties: {
        imdbId: { type: "string", description: "IMDb ID, e.g. tt1285016" },
        title: { type: "string", description: "Exact title" },
        type: { type: "string", enum: ["movie", "series", "episode"] },
        year: { type: "integer", minimum: 1800, maximum: 2100 },
        plot: { type: "string", enum: ["short", "full"] }
      }
    }
  },
  async (input) => {
    const parsed = DetailToolInput.parse(input);
    const detail = await getTitleDetails(parsed);
    return {
      content: [
        {
          type: "text",
          text: `Loaded details for ${detail.title}${detail.year ? ` (${detail.year})` : ""}.`
        }
      ],
      structuredContent: detail
    };
  }
);

mcpServer.registerTool(
  "recommend_titles",
  {
    description: "Generate metadata-based title recommendations using OMDb data (heuristic only).",
    inputSchema: {
      type: "object",
      properties: {
        imdbId: { type: "string" },
        title: { type: "string" },
        mode: { type: "string", enum: ["similar", "genre", "actor", "director"] }
      }
    }
  },
  async (input) => {
    const parsed = RecommendToolInput.parse(input);
    const result = await recommendTitles(parsed);
    return {
      content: [
        {
          type: "text",
          text: `Generated ${result.recommendations.length} ${result.mode} recommendations based on ${result.seed.title}.`
        }
      ],
      structuredContent: result
    };
  }
);

let transport: SSEServerTransport | undefined;

const httpServer = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Accept, ngrok-skip-browser-warning"
      });
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

    if (req.method === "GET" && url.pathname === "/mcp") {
      if (transport) {
        sendText(res, 409, "An MCP session is already active.");
        return;
      }

      transport = new SSEServerTransport("/mcp/messages", res);
      res.on("close", () => {
        transport = undefined;
      });
      await mcpServer.connect(transport);
      return;
    }

    if (req.method === "POST" && url.pathname === "/mcp/messages") {
      if (!transport) {
        sendText(res, 400, "No active MCP session. Connect with GET /mcp first.");
        return;
      }
      await transport.handlePostMessage(req, res);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/search") {
      const query = url.searchParams.get("query") ?? url.searchParams.get("q") ?? "";
      const yearRaw = url.searchParams.get("year") ?? url.searchParams.get("y");
      const pageRaw = url.searchParams.get("page");
      const result = await searchTitles({
        query,
        type: parseType(url.searchParams.get("type")),
        year: parseYearParam(yearRaw),
        page: pageRaw && Number.isInteger(Number(pageRaw)) ? Number(pageRaw) : undefined
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/title") {
      const yearRaw = url.searchParams.get("year") ?? url.searchParams.get("y");
      const result = await getTitleDetails({
        imdbId: url.searchParams.get("imdbId") ?? url.searchParams.get("i") ?? undefined,
        title: url.searchParams.get("title") ?? url.searchParams.get("t") ?? undefined,
        type: parseType(url.searchParams.get("type")),
        year: parseYearParam(yearRaw),
        plot: parsePlot(url.searchParams.get("plot"))
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/recommend") {
      const result = await recommendTitles({
        imdbId: url.searchParams.get("imdbId") ?? url.searchParams.get("i") ?? undefined,
        title: url.searchParams.get("title") ?? url.searchParams.get("t") ?? undefined,
        mode: parseMode(url.searchParams.get("mode"))
      });
      sendJson(res, 200, result);
      return;
    }

    const POSTER_ALLOWED_ORIGINS = ["https://m.media-amazon.com", "https://ia.media-imdb.com", "http://ia.media-imdb.com"];
    if (req.method === "GET" && url.pathname === "/api/poster") {
      const rawUrl = url.searchParams.get("url");
      if (!rawUrl || typeof rawUrl !== "string") {
        sendText(res, 400, "Missing url");
        return;
      }
      let posterUrl: URL;
      try {
        posterUrl = new URL(rawUrl);
      } catch {
        sendText(res, 400, "Invalid url");
        return;
      }
      const allowed = POSTER_ALLOWED_ORIGINS.some((origin) => posterUrl.origin === origin);
      if (!allowed || (posterUrl.protocol !== "http:" && posterUrl.protocol !== "https:")) {
        sendText(res, 403, "Poster origin not allowed");
        return;
      }
      try {
        const imageRes = await fetch(posterUrl.toString(), { redirect: "follow" });
        if (!imageRes.ok) {
          sendText(res, 502, "Upstream image failed");
          return;
        }
        const contentType = imageRes.headers.get("content-type") || "image/jpeg";
        const buffer = Buffer.from(await imageRes.arrayBuffer());
        res.writeHead(200, {
          "Content-Type": contentType,
          "Cache-Control": "public, max-age=86400",
          "Access-Control-Allow-Origin": "*"
        });
        res.end(buffer);
      } catch (err) {
        console.error("Poster proxy error:", err);
        sendText(res, 502, "Poster fetch failed");
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/") {
      sendJson(res, 200, {
        ok: true,
        name: APP_NAME,
        version: APP_VERSION,
        message: "OMDb-powered MCP app with widget dashboard.",
        endpoints: {
          search: "/api/search?query=batman",
          title: "/api/title?imdbId=tt0372784",
          recommend: "/api/recommend?imdbId=tt0372784&mode=similar",
          poster: "/api/poster?url=<image-url>",
          mcp: "/mcp"
        }
      });
      return;
    }

    sendText(res, 404, "Not found");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal server error";
    console.error("Request failed:", error);
    if (res.headersSent) {
      res.end();
      return;
    }
    sendJson(res, 500, { ok: false, error: message });
  }
});

httpServer.listen(PORT, () => {
  console.log(`${APP_NAME} MCP server listening on http://localhost:${PORT}`);
  console.log(`MCP endpoint: http://localhost:${PORT}/mcp`);
});
