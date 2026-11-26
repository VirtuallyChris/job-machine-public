/** Small text helpers shared by the sources and the scorer. */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  hellip: "…",
  bull: "•",
  middot: "·",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * HTML (possibly entity-escaped, as Greenhouse sends it) to readable text:
 * paragraphs and list items become lines, everything else is dropped.
 */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return "";
  let s = html;
  if (/&lt;\/?[a-z]/i.test(s)) s = decodeEntities(s); // escaped HTML: unescape once first
  s = s
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|ul|ol|h[1-6]|tr|section)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  s = decodeEntities(s);
  return s
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .filter((l, i, a) => l || (i > 0 && a[i - 1]))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const cache = new Map<string, RegExp>();

/** Whole-word, case-insensitive. "ev" matches "EV" and "EVs," but not "every". */
export function termRegex(term: string): RegExp {
  let re = cache.get(term);
  if (!re) {
    re = new RegExp(`(?:^|[^a-z0-9])${escapeRe(term.toLowerCase())}(?:$|[^a-z0-9])`, "i");
    cache.set(term, re);
  }
  return re;
}

export function hasTerm(text: string, term: string): boolean {
  return termRegex(term).test(text);
}

export function firstTerm(text: string, terms: string[]): string | null {
  for (const t of terms) if (hasTerm(text, t)) return t;
  return null;
}

export function normalizeSpace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** For merging the same job seen on two boards. */
export function dedupeKey(company: string, title: string, region: string): string {
  const clean = (s: string) =>
    s
      .toLowerCase()
      .replace(/\b(inc|llc|corp|corporation|co|company|ltd)\b\.?/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  return `${clean(company)}|${clean(title)}|${region}`;
}
