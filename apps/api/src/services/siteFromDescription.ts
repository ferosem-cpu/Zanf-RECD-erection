/**
 * Display-time site fallback for finance rows that have no linked site.
 * Pure (no Prisma, no I/O). NEVER persisted: nothing here writes back or invents an orderId.
 * Rules (see the finance-site-from-description task):
 *  - Invoices / receipts are customer-scoped: A) whole-word match of a companyName that belongs to exactly
 *    one of that customer's sites (>= 4 chars); if A finds nothing, B) whole-word match of a letters-only token
 *    (>= 5 letters) from that customer's site addresses / company names / location names that belongs to
 *    exactly one of that customer's sites.
 *  - Bills / expenses have no customer scope: only a globally unique companyName of >= 6 chars.
 *  - Otherwise: a short snippet of the description, never a guess.
 */

export interface SiteCandidate {
  id: string;
  companyName: string | null;
  address: string | null;
  locationName: string | null;
  /** Customer of the site's order; null when unknown (such a site is only used by global matching). */
  customerId: string | null;
}

export interface InferredSite { id: string; name: string | null }

export type SiteSource = "linked" | "description" | "none";

export interface InferenceResult {
  sites: InferredSite[];
  siteSource: "description" | "none";
  siteHint: string | null;
}

export const MIN_CUSTOMER_NAME_LEN = 4;
export const MIN_GLOBAL_NAME_LEN = 6;
export const MIN_TOKEN_LEN = 5;
export const SNIPPET_MAX = 80;

/** Region / street words (from the task) plus corporate and building filler that is not a place. */
export const TOKEN_STOPWORDS = new Set([
  "india", "street", "road", "nagar", "layout", "area", "industrial", "bangalore", "bengaluru", "karnataka", "tamilnadu",
  "chennai", "mumbai", "delhi", "hyderabad", "state", "district", "post", "office", "near", "opposite", "plot", "phase",
  "limited", "private", "company", "industries", "enterprises", "building", "floor", "tower", "complex", "ground", "behind",
  "village", "colony", "sector", "block", "cross", "estate", "campus", "centre", "center", "services", "solutions",
]);

export const normalize = (s: string | null | undefined): string => (s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whole-word, case-insensitive: the neighbours of the match may not be letters or digits. */
export function containsWholeWord(haystackNormalized: string, needleNormalized: string): boolean {
  if (!needleNormalized) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(needleNormalized)}(?![\\p{L}\\p{N}])`, "u").test(haystackNormalized);
}

const tokensOf = (s: string | null | undefined): string[] =>
  normalize(s).split(/[^\p{L}]+/u).filter((t) => t.length >= MIN_TOKEN_LEN && /^[a-z]+$/.test(t) && !TOKEN_STOPWORDS.has(t));

/** First non-empty line of the first useful source, collapsed and cut to ~80 chars. null when there is no text. */
export function makeSnippet(sources: readonly (string | null | undefined)[]): string | null {
  for (const src of sources) {
    for (const line of (src ?? "").split(/\r?\n/)) {
      const t = line.replace(/\s+/g, " ").trim();
      if (!t) continue;
      return t.length > SNIPPET_MAX ? `${t.slice(0, SNIPPET_MAX - 1).trimEnd()}…` : t;
    }
  }
  return null;
}

const byName = (a: InferredSite, b: InferredSite) => (a.name ?? "").localeCompare(b.name ?? "") || a.id.localeCompare(b.id);

/** Of the matched sites, drop one whose matched name sits inside a longer matched name ("prefer longer"). */
function preferLonger(matches: { site: InferredSite; key: string }[]): InferredSite[] {
  const kept = matches.filter((m) => !matches.some((o) => o.site.id !== m.site.id && o.key.length > m.key.length && o.key.includes(m.key)));
  return kept.map((m) => m.site);
}

/** Index of one candidate set; build once per request, then call inferSites for each row. */
export class SiteMatcher {
  private readonly all: SiteCandidate[];
  private readonly globalNames: Map<string, Set<string>>;
  private readonly scopes = new Map<string, { names: Map<string, Set<string>>; tokens: Map<string, Set<string>> }>();

  constructor(candidates: readonly SiteCandidate[]) {
    this.all = [...candidates];
    this.globalNames = new Map();
    for (const s of this.all) addTo(this.globalNames, normalize(s.companyName), s.id);
  }

  private scope(customerId: string) {
    let sc = this.scopes.get(customerId);
    if (!sc) {
      const names = new Map<string, Set<string>>();
      const tokens = new Map<string, Set<string>>();
      for (const s of this.all) {
        if (s.customerId !== customerId) continue;
        addTo(names, normalize(s.companyName), s.id);
        for (const t of new Set([...tokensOf(s.address), ...tokensOf(s.companyName), ...tokensOf(s.locationName)])) addTo(tokens, t, s.id);
      }
      sc = { names, tokens };
      this.scopes.set(customerId, sc);
    }
    return sc;
  }

  private ref(id: string): InferredSite {
    const s = this.all.find((x) => x.id === id)!;
    return { id, name: s.companyName ?? null };
  }

  /** One text block, customer-scoped: rule A, then rule B only if A found nothing. */
  private matchCustomerBlock(block: string, customerId: string, customerName: string): InferredSite[] {
    const { names, tokens } = this.scope(customerId);
    const a: { site: InferredSite; key: string }[] = [];
    for (const [name, ids] of names) {
      if (name.length >= MIN_CUSTOMER_NAME_LEN && ids.size === 1 && containsWholeWord(block, name)) a.push({ site: this.ref([...ids][0]), key: name });
    }
    if (a.length) return preferLonger(a);
    const ownName = new Set(tokensOf(customerName));
    const b: { site: InferredSite; key: string }[] = [];
    for (const [tok, ids] of tokens) {
      if (ids.size === 1 && !ownName.has(tok) && containsWholeWord(block, tok)) b.push({ site: this.ref([...ids][0]), key: tok });
    }
    return b.map((m) => m.site);
  }

  private matchGlobalBlock(block: string): InferredSite[] {
    const m: { site: InferredSite; key: string }[] = [];
    for (const [name, ids] of this.globalNames) {
      if (name.length >= MIN_GLOBAL_NAME_LEN && ids.size === 1 && containsWholeWord(block, name)) m.push({ site: this.ref([...ids][0]), key: name });
    }
    return preferLonger(m);
  }

  /**
   * @param blocks one text per source document (an invoice's lines + notes, a bill's lines + notes, an expense description).
   *               Each block is matched on its own and the results are united.
   * @param scope  customer id/name for invoices and receipts; omit for bills and expenses.
   * @param snippetSources ordered text sources for the fallback snippet.
   */
  infer(blocks: readonly string[], scope: { customerId: string; customerName?: string | null } | null, snippetSources: readonly (string | null | undefined)[]): InferenceResult {
    const found = new Map<string, InferredSite>();
    for (const raw of blocks) {
      const block = normalize(raw);
      if (!block) continue;
      const hit = scope ? this.matchCustomerBlock(block, scope.customerId, scope.customerName ?? "") : this.matchGlobalBlock(block);
      for (const s of hit) found.set(s.id, s);
    }
    if (found.size) return { sites: [...found.values()].sort(byName), siteSource: "description", siteHint: null };
    return { sites: [], siteSource: "none", siteHint: makeSnippet(snippetSources) };
  }
}

function addTo(m: Map<string, Set<string>>, key: string, id: string) {
  if (!key) return;
  const set = m.get(key);
  if (set) set.add(id); else m.set(key, new Set([id]));
}
