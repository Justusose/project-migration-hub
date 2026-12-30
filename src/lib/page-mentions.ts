export type PageMentionSource = "search" | "url" | "connected" | "recent";

export interface PageMentionSuggestion {
  id: string;
  name: string;
  category?: string | undefined;
  username?: string | undefined;
  pictureUrl?: string | undefined;
  source?: PageMentionSource | undefined;
}

export interface ActiveMentionTrigger {
  start: number;
  end: number;
  query: string;
}

const RECENT_MENTIONS_STORAGE_KEY = "selliboo_recent_page_mentions_v1";
const MAX_RECENT_MENTIONS = 12;

const RESERVED_FB_PATHS = new Set([
  "pages",
  "groups",
  "events",
  "share",
  "sharer",
  "watch",
  "marketplace",
  "reels",
  "reel",
  "stories",
  "photo",
  "photos",
  "video",
  "videos",
  "posts",
  "login",
  "help",
  "settings",
  "notifications",
  "messages",
  "profile.php",
  "permalink.php",
  "story.php",
]);

/**
 * Extracts a numeric Facebook Page ID or username from pasted URLs, handles, or raw IDs.
 * Returns null if the input does not look like a resolvable Page identifier.
 */
export function extractFacebookPageIdentifier(rawInput: string): string | null {
  const input = rawInput.trim();
  if (!input) return null;

  // Raw numeric ID
  if (/^\d{5,25}$/.test(input)) {
    return input;
  }

  // @username handle
  if (/^@[a-zA-Z0-9._-]{2,64}$/.test(input)) {
    return input.slice(1);
  }

  // Facebook URL (with or without protocol)
  const looksLikeUrl = /^(?:https?:\/\/)?(?:www\.|m\.|mbasic\.|web\.)?(?:facebook\.com|fb\.com)\//i.test(
    input,
  );
  if (looksLikeUrl) {
    const withProtocol = /^https?:\/\//i.test(input) ? input : `https://${input}`;
    try {
      const parsed = new URL(withProtocol);
      const idParam = parsed.searchParams.get("id")?.trim() ?? "";
      if (/^\d{5,25}$/.test(idParam)) {
        return idParam;
      }
      const segments = parsed.pathname
        .split("/")
        .map((s) => s.trim())
        .filter(Boolean);
      if (segments.length === 0) return null;

      // Support /pages/Some-Name/123456789
      if (segments[0]!.toLowerCase() === "pages") {
        const last = segments[segments.length - 1] ?? "";
        return /^\d{5,25}$/.test(last) ? last : null;
      }

      const first = segments[0]!;
      if (RESERVED_FB_PATHS.has(first.toLowerCase())) return null;
      if (/^[a-zA-Z0-9._-]{2,64}$/.test(first)) {
        return first;
      }
      return null;
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Detects an active inline `@query` immediately preceding the textarea caret.
 * Ignores email addresses (e.g. `hello@domain.com`) and already-formatted `@[PAGE_ID]` tokens.
 */
export function detectActiveMentionTrigger(
  text: string,
  caretPos: number,
): ActiveMentionTrigger | null {
  const safeCaret = Math.max(0, Math.min(caretPos, text.length));
  const beforeCaret = text.slice(0, safeCaret);

  const atIdx = beforeCaret.lastIndexOf("@");
  if (atIdx === -1) return null;

  // Must start at beginning of line or after whitespace / opening punctuation
  if (atIdx > 0) {
    const prevChar = beforeCaret[atIdx - 1]!;
    if (!/[\s([{"'.,;!?-]/.test(prevChar)) {
      return null;
    }
  }

  const query = beforeCaret.slice(atIdx + 1);
  // Ignore raw @[ID] tokens and newlines
  if (query.startsWith("[") || /[\n\r\]]/.test(query)) return null;
  // Cap length to avoid staying open across an entire paragraph
  if (query.length > 80) return null;
  // Only allow URLs when pasted right after @; otherwise cap spaces to allow multi-word Page names
  const spaceCount = (query.match(/\s/g) ?? []).length;
  if (spaceCount > 4) return null;

  return {
    start: atIdx,
    end: safeCaret,
    query,
  };
}

/**
 * Converts Meta's raw `@[PAGE_ID]` tokens into readable `@Page Name` strings when names are known.
 */
export function displayCaptionWithMentionNames(
  rawCaption: string,
  nameMap: Record<string, string>,
): string {
  return rawCaption.replace(/@\[(\d{5,25})\]/g, (match, id: string) => {
    const name = nameMap[id]?.trim();
    return name ? `@${name}` : match;
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Converts human-readable `@Page Name` tags back to Meta's required `@[PAGE_ID]` token format.
 * Longest names are replaced first to prevent prefix collisions.
 */
export function serializeCaptionForPublish(
  displayCaption: string,
  nameMap: Record<string, string>,
): string {
  const entries = Object.entries(nameMap)
    .map(([id, name]) => [id.trim(), name.trim()] as const)
    .filter(([id, name]) => /^\d{5,25}$/.test(id) && name.length > 0)
    .sort((a, b) => b[1].length - a[1].length);

  if (entries.length === 0) return displayCaption;

  let out = displayCaption;
  for (const [id, name] of entries) {
    const pattern = new RegExp(`@${escapeRegExp(name)}(?=$|[\\s.,!?;:)'"\\]\\-])`, "g");
    out = out.replace(pattern, `@[${id}]`);
  }
  return out;
}

/**
 * Extracts all numeric Page IDs currently present as `@[PAGE_ID]` tokens in a raw caption.
 */
export function extractRawMentionIds(rawCaption: string): string[] {
  const found = new Set<string>();
  const re = /@\[(\d{5,25})\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(rawCaption)) !== null) {
    if (match[1]) found.add(match[1]);
  }
  return Array.from(found);
}

/**
 * Loads recently mentioned Facebook Pages from browser localStorage.
 */
export function loadRecentMentionPages(): PageMentionSuggestion[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RECENT_MENTIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: PageMentionSuggestion[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Partial<PageMentionSuggestion>;
      if (typeof rec.id === "string" && /^\d{5,25}$/.test(rec.id) && typeof rec.name === "string") {
        out.push({
          id: rec.id,
          name: rec.name,
          ...(typeof rec.category === "string" ? { category: rec.category } : {}),
          ...(typeof rec.username === "string" ? { username: rec.username } : {}),
          ...(typeof rec.pictureUrl === "string" ? { pictureUrl: rec.pictureUrl } : {}),
          source: "recent",
        });
      }
    }
    return out.slice(0, MAX_RECENT_MENTIONS);
  } catch {
    return [];
  }
}

/**
 * Persists a selected Page mention to the top of the recent list in localStorage.
 */
export function rememberMentionPage(page: PageMentionSuggestion): PageMentionSuggestion[] {
  const normalized: PageMentionSuggestion = {
    id: page.id,
    name: page.name,
    ...(page.category ? { category: page.category } : {}),
    ...(page.username ? { username: page.username } : {}),
    ...(page.pictureUrl ? { pictureUrl: page.pictureUrl } : {}),
    source: "recent",
  };
  const existing = loadRecentMentionPages().filter((p) => p.id !== normalized.id);
  const next = [normalized, ...existing].slice(0, MAX_RECENT_MENTIONS);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(RECENT_MENTIONS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }
  return next;
}

/**
 * Builds a lookup map of Page ID -> Page Name from known suggestions and recents.
 */
export function buildMentionNameMap(
  pages: PageMentionSuggestion[],
  existing: Record<string, string> = {},
): Record<string, string> {
  const map: Record<string, string> = { ...existing };
  for (const p of pages) {
    if (p.id && p.name) {
      map[p.id] = p.name;
    }
  }
  return map;
}

/**
 * Merges API results with saved recent Pages, deduplicating by ID and prioritizing exact/recent matches.
 */
export function mergeMentionSuggestions(
  recent: PageMentionSuggestion[],
  apiResults: PageMentionSuggestion[],
  query: string,
): PageMentionSuggestion[] {
  const q = query.trim().toLowerCase().replace(/^@/, "");
  const byId = new Map<string, PageMentionSuggestion>();

  // Direct URL matches always show; connected Pages only show when matching the typed query
  for (const p of apiResults) {
    const matches =
      !q ||
      p.name.toLowerCase().includes(q) ||
      p.id.includes(q) ||
      (p.username?.toLowerCase().includes(q) ?? false);
    if (p.source === "url" || (p.source === "connected" && matches)) {
      byId.set(p.id, p);
    }
  }

  // Matching recents next
  for (const p of recent) {
    const matches =
      !q ||
      p.name.toLowerCase().includes(q) ||
      p.id.includes(q) ||
      (p.username?.toLowerCase().includes(q) ?? false);
    if (matches && !byId.has(p.id)) {
      byId.set(p.id, { ...p, source: "recent" });
    }
  }

  // Remaining search results (still skip non-matching connected Pages)
  for (const p of apiResults) {
    if (p.source === "connected") continue;
    if (!byId.has(p.id)) {
      byId.set(p.id, p);
    }
  }

  return Array.from(byId.values()).slice(0, 10);
}
