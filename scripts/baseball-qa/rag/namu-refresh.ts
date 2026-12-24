/** Offline pilot only. Do not send a partial document list to the full loader. */
// Repository targets @types/node 20. Pilot runner uses the built-in SQLite on Node 24.
export interface MirrorDB {
  exec(sql: string): void;
  close(): void;
  prepare(sql: string): {
    run(...values: string[]): { changes: number; lastInsertRowid: number | bigint };
    get(...values: (string | number | bigint)[]): Record<string, unknown> | undefined;
  };
}
import {
  verifyCanonicalIdentity,
  verifyCanonicalSubdocumentIdentity,
} from "../../../src/lib/baseball-qa/rag/canonical";
import { contentHash, prepareTier2Chunks, type PreparedChunk } from "../../../src/lib/baseball-qa/rag/ingest";
import { formatDocumentInput, RAG_EMBEDDING_MODEL } from "../../../src/lib/baseball-qa/rag/embed";
import { RAG_EMBEDDING_DIM } from "../../../src/lib/baseball-qa/rag/contracts";
import {
  extractNamuEntitySubdocumentUrls,
  NAMU_MAX_CRAWL_DEPTH,
  NAMU_MAX_DOCUMENTS_PER_ENTITY,
} from "./fetch-namu-browser";
import { cleanArticleText, fetchNamuDocumentViaCdp, type CdpFetchOptions } from "./fetch-namu-cdp";

export const profile = `${RAG_EMBEDDING_MODEL}:document-v1:${RAG_EMBEDDING_DIM}`;
import { corpusContentLength } from "../../../src/lib/baseball-qa/rag/corpus-loader";

type Row = PreparedChunk & { vector: number[]; metadata?: { documentCanonicalUrl?: string } };
// count must come from the active generation ledger, not the export's array length.
export type Snapshot = {
  root: string;
  profile: string;
  count: number;
  checkedAt?: Record<string, string>;
  rows: Row[];
};
type Capture = Page & { html: string; finalUrl: string };
type Page = { url: string; body: string; crawledAt: string };

function key(url: string) {
  const u = new URL(url);
  if (
    u.origin !== "https://namu.wiki" ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !u.pathname.startsWith("/w/")
  )
    throw Error("invalid URL");
  return decodeURIComponent(u.pathname);
}

// One approved URL at a time. The caller owns pacing; exceptions stop the batch.
export async function collectPage(url: string, options: CdpFetchOptions): Promise<Capture | null> {
  if (!Number.isFinite(options.minIntervalMs) || options.minIntervalMs < 10_000)
    throw Error("unsafe interval");
  const expected = key(url);
  const r = await fetchNamuDocumentViaCdp(url, { ...options, visibleBody: true });
  if (!r.ok) {
    if (r.status !== "blocked" && r.httpStatus === 404) return null;
    throw Error(`stop: ${r.reason}`);
  }
  if (key(r.url) !== expected || !r.visibleText) throw Error("redirect or missing article");
  return { url, html: r.html, finalUrl: r.url, body: r.visibleText, crawledAt: r.crawledAt };
}

function valid(v: number[]) {
  if (v.length !== RAG_EMBEDDING_DIM || !Array.from(v).every(Number.isFinite) || !v.some((x) => x !== 0))
    throw Error("invalid vector");
  return v;
}
function identity(c: PreparedChunk) {
  const m = c.meta;
  return JSON.stringify([m.entityType, m.entityId, m.pageTitle, m.sectionPath, m.canonicalUrl]);
}
// In older exports canonical_url identifies the entity, not the indexed page.
function documentKey(row: Row, root: string) {
  const parent = key(root);
  const canonical = key(row.meta.canonicalUrl);
  const actual = row.metadata?.documentCanonicalUrl;
  const section = `/w/${row.meta.sectionPath}`;
  // Only recover a flattened child when sectionPath is the full child title.
  const url =
    actual !== undefined
      ? key(actual)
      : canonical === parent && section.startsWith(parent + "/")
        ? section
        : canonical;
  if (
    (canonical !== parent && canonical !== url) ||
    (url !== parent && (!url.startsWith(parent + "/") || section !== url)) ||
    (url === parent && section.startsWith(parent + "/"))
  )
    throw Error("invalid document identity");
  return url;
}

function group(s: Snapshot) {
  if (!s.rows.length || s.count !== s.rows.length || s.profile !== profile) throw Error("invalid snapshot");
  const first = s.rows[0].meta;
  const docs = new Map<string, Row[]>();
  for (const c of s.rows) {
    const m = c.meta;
    const url = documentKey(c, s.root);
    const rows = docs.get(url) ?? [];
    if (
      m.sourceGrade !== "tier2" ||
      m.entityType !== first.entityType ||
      m.entityId !== first.entityId ||
      m.pageTitle !== first.pageTitle ||
      !c.content.trim() ||
      c.contentChars !== corpusContentLength(c.content) ||
      contentHash(c.content) !== m.contentHash ||
      (rows.length &&
        (identity(rows[0]) !== identity(c) || rows[0].documentContentHash !== c.documentContentHash))
    )
      throw Error("invalid snapshot row");
    valid(c.vector);
    rows.push(c);
    docs.set(url, rows);
  }
  if (!docs.has(key(s.root))) throw Error("missing root");
  return docs;
}
export type ShrinkReview = {
  entityId: string;
  url: string;
  beforeHash: string;
  afterHash: string;
  chunksHash: string;
};
export class ShrinkHold extends Error {
  constructor(readonly issues: (ShrinkReview & { before: number; after: number; moved: number })[]) {
    super("document shrink >30%: manual review required");
  }
}
function comparable(rows: PreparedChunk[]) {
  return cleanArticleText(rows.map((c) => c.content).join("\n"));
}
const compact = (s: string) => s.replace(/\s+/gu, "");
function checkChanges(
  beforeDocs: Map<string, Row[]>,
  changes: Map<string, PreparedChunk[]>,
  reviews: readonly ShrinkReview[],
) {
  const issues: ShrinkHold["issues"] = [];
  const added = [...changes]
    .filter(([url]) => !beforeDocs.has(url))
    .map(([url, rows]) => ({ url, text: compact(comparable(rows)) }));
  const credited = new Set<string>();
  for (const [url, next] of [...changes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const old = beforeDocs.get(url);
    if (!old) continue;
    if (!next.length || identity(old[0]) !== identity(next[0])) throw Error("missing or mismatched document");
    const prior = comparable(old),
      fresh = comparable(next);
    const before = corpusContentLength(prior.replace(/\n/g, "")),
      after = corpusContentLength(fresh.replace(/\n/g, ""));
    if (!before || !after) throw Error("empty document");
    if (after * 10 >= before * 7) continue;
    // Count an absent, complete sentence only once and only in a new descendant.
    const same = compact(fresh);
    let moved = 0;
    for (const line of prior.split(/\n|(?<=[.!?])\s+/u)) {
      const text = compact(line);
      if (
        corpusContentLength(text) < 16 ||
        !/[.!?]$/u.test(text) ||
        same.includes(text) ||
        credited.has(text)
      )
        continue;
      if (added.some((child) => child.url.startsWith(url + "/") && child.text.includes(text))) {
        credited.add(text);
        moved += corpusContentLength(text);
      }
    }
    if ((after + moved) * 10 >= before * 7) continue;
    const entityId = old[0].meta.entityId,
      beforeHash = old[0].documentContentHash,
      afterHash = next[0].documentContentHash;
    const chunksHash = contentHash(JSON.stringify(next.map((c) => c.meta.contentHash)));
    if (
      !reviews.some(
        (r) =>
          r.entityId === entityId &&
          r.url === url &&
          r.beforeHash === beforeHash &&
          r.afterHash === afterHash &&
          r.chunksHash === chunksHash,
      )
    )
      issues.push({ entityId, url, beforeHash, afterHash, chunksHash, before, after, moved });
  }
  if (issues.length) throw new ShrinkHold(issues);
}
type Embed = (content: string, title: string) => Promise<number[]>;
// Keep the unverified entry point restricted to existing pages for offline replays.
export async function stage(
  old: Snapshot,
  pages: Page[],
  embed: Embed,
  reviews: readonly ShrinkReview[] = [],
): Promise<Snapshot> {
  return stagePages(old, pages, embed, new Map(), reviews);
}

type Player = { entityId: string; name: string; birthYear: string };
function checkRoot(old: Snapshot, player: Player, main: Capture | undefined) {
  const root = key(old.root);
  const meta = group(old).get(root)![0].meta;
  if (!main || meta.entityType !== "player" || meta.entityId !== player.entityId)
    throw Error("missing root or player mismatch");
  const result = verifyCanonicalIdentity({
    requestedUrl: main.url,
    finalUrl: main.finalUrl,
    html: main.html,
    playerIdentity: player,
  });
  if (!result.ok) throw Error(result.reason);
  if (key(main.finalUrl) !== root || key(result.canonicalUrl) !== root) throw Error("root mismatch");
}
function checkChild(root: string, p: Capture) {
  const url = key(p.url);
  const sub = verifyCanonicalSubdocumentIdentity({
    requestedUrl: p.url,
    finalUrl: p.finalUrl,
    html: p.html,
    entityRootTitle: root.slice(3),
  });
  if (!sub.ok) throw Error(sub.reason);
  if (key(p.finalUrl) !== url || key(sub.canonicalUrl) !== url || "/w/" + sub.sectionPath !== url)
    throw Error("child mismatch");
  return sub.sectionPath;
}
// Use collectPage with the caller's paced CDP session. Never fall back to the full loader.
export async function collectPlayerPages(
  old: Snapshot,
  player: Player,
  read: (url: string) => Promise<Capture | null>,
) {
  const root = key(old.root),
    queue = new Map([[root, 1]]);
  for (const url of group(old).keys()) if (url !== root) queue.set(url, 2);
  if (queue.size > NAMU_MAX_DOCUMENTS_PER_ENTITY) throw Error("document limit");
  const pages: Capture[] = [];
  for (const [url, depth] of queue) {
    const address = "https://namu.wiki" + url.split("/").map(encodeURIComponent).join("/");
    const p = await read(address);
    if (!p && url !== root) continue;
    if (!p || key(p.url) !== url) throw Error("missing or mismatched capture");
    if (url === root) checkRoot(old, player, p);
    else checkChild(root, p);
    pages.push(p);
    for (const link of extractNamuEntitySubdocumentUrls(p.html, p.finalUrl, root.slice(3))) {
      const child = key(link);
      if (queue.has(child)) continue;
      if (depth >= NAMU_MAX_CRAWL_DEPTH || queue.size >= NAMU_MAX_DOCUMENTS_PER_ENTITY)
        throw Error("discovery limit");
      queue.set(child, depth + 1);
    }
  }
  return pages;
}

// Identity comes from the roster, not the scraped page. HTML is never persisted.
export async function stagePlayer(
  old: Snapshot,
  player: Player,
  pages: Capture[],
  embed: Embed,
  reviews: readonly ShrinkReview[] = [],
): Promise<Snapshot> {
  const root = key(old.root);
  const main = pages.find((p) => key(p.url) === root);
  checkRoot(old, player, main);
  const children = new Map<string, string>();
  const checkedAt = { ...old.checkedAt };
  for (const p of pages) {
    const url = key(p.url);
    if (url !== root) {
      children.set(url, checkChild(root, p));
    }
    if (checkedAt[url] !== undefined && !(Date.parse(p.crawledAt) >= Date.parse(checkedAt[url])))
      throw Error("stale capture");
    checkedAt[url] = p.crawledAt;
  }
  const next = await stagePages(old, pages, embed, children, reviews);
  group(next);
  return { ...next, checkedAt };
}

function prepareChanges(
  old: Snapshot,
  pages: Page[],
  children: Map<string, string>,
  reviews: readonly ShrinkReview[] = [],
) {
  const docs = group(old);
  const seen = new Set<string>();
  const changed = new Map<string, PreparedChunk[]>();
  for (const page of pages) {
    const url = key(page.url),
      prior = docs.get(url) ?? [];
    if ((!prior.length && !children.has(url)) || seen.has(url)) throw Error("unknown or duplicate page");
    seen.add(url);
    const { entityType, entityId, pageTitle, canonicalUrl, sectionPath } = prior[0]?.meta ?? {
      ...docs.get(key(old.root))![0].meta,
      sectionPath: children.get(url)!,
    };
    const t = Date.parse(page.crawledAt);
    if (!Number.isFinite(t) || prior.some((c) => !(t >= Date.parse(c.meta.crawledAt))))
      throw Error("stale capture");
    const p = prepareTier2Chunks(
      {
        entityType,
        entityId,
        pageTitle,
        canonicalUrl,
        sectionPath,
        revision: `crawled:${page.crawledAt}`,
        crawledAt: page.crawledAt,
        asOf: page.crawledAt.slice(0, 10),
        rawText: page.body,
      },
      "full",
    );
    if (!p.ok) throw Error(p.reason);
    for (const chunk of p.chunks) chunk.contentChars = corpusContentLength(chunk.content);

    if (prior[0]?.documentContentHash !== p.chunks[0].documentContentHash) changed.set(url, p.chunks);
  }
  if (!seen.has(key(old.root))) throw Error("missing root");
  checkChanges(docs, changed, reviews);
  return changed;
}

const input = (c: PreparedChunk) => formatDocumentInput(c.content.trim(), c.meta.pageTitle);

// No embeddings, network, dummy vectors or persistence. Same validation and input keys as stage().
export function previewRoot(old: Snapshot, page: Page) {
  const chunks = prepareChanges(old, [page], new Map()).get(key(old.root));
  if (!chunks) throw Error("unchanged capture");
  const replaced = old.rows.filter((r) => documentKey(r, old.root) === key(old.root));
  const known = new Set(old.rows.map(input));
  const inputs = [...new Set(chunks.map(input))].filter((text) => !known.has(text));
  return {
    before: old.count,
    after: old.count - replaced.length + chunks.length,
    replaced: replaced.length,
    inserted: chunks.length,
    changed: chunks.filter((c, i) => c.meta.contentHash !== replaced[i]?.meta.contentHash).length,
    embeddings: inputs.length,
    bytes: inputs.reduce((sum, text) => sum + Buffer.byteLength(text), 0),
  };
}

async function stagePages(
  old: Snapshot,
  pages: Page[],
  embed: Embed,
  children: Map<string, string>,
  reviews: readonly ShrinkReview[] = [],
): Promise<Snapshot> {
  const changed = prepareChanges(old, pages, children, reviews);
  if (!changed.size) return old;
  const vectors = new Map(old.rows.map((c) => [input(c), c.vector]));
  const rows: Row[] = [];
  const emitted = new Set<string>();
  const emit = async (url: string, chunks: PreparedChunk[], row?: Row) => {
    for (const c of chunks) {
      const k = input(c);
      const vector = vectors.get(k) ?? valid(await embed(c.content, c.meta.pageTitle));
      vectors.set(k, vector);
      const meta = { ...c.meta };
      Reflect.deleteProperty(meta, "rawText");
      rows.push({
        ...c,
        meta,
        vector,
        metadata: {
          documentCanonicalUrl:
            row?.metadata?.documentCanonicalUrl ??
            "https://namu.wiki" + url.split("/").map(encodeURIComponent).join("/"),
        },
      });
    }
  };
  for (const row of old.rows) {
    const url = documentKey(row, old.root),
      chunks = changed.get(url);
    if (!chunks) {
      rows.push(row);
      continue;
    }
    if (emitted.has(url)) continue;
    emitted.add(url);
    await emit(url, chunks, row);
  }
  for (const [url, chunks] of changed) if (!emitted.has(url)) await emit(url, chunks);
  return { ...old, count: rows.length, rows };
}

// A private offline mirror. Keep immutable before-images and compare both sides
// of each transition so an old rollback cannot overwrite a newer refresh.
export class LocalIndex {
  constructor(private db: MirrorDB) {
    db.exec(`CREATE TABLE IF NOT EXISTS active(root TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS backup(id INTEGER PRIMARY KEY, root TEXT NOT NULL, prior TEXT NOT NULL, prior_hash TEXT NOT NULL, after_hash TEXT NOT NULL)`);
  }
  seed(s: Snapshot) {
    group(s);
    this.db.prepare("INSERT INTO active VALUES(?,?)").run(key(s.root), JSON.stringify(s));
  }
  read(root: string): Snapshot {
    const row = this.db.prepare("SELECT payload FROM active WHERE root=?").get(key(root));
    if (!row) throw Error("missing root");
    const s = JSON.parse(String(row.payload));
    group(s);
    return s;
  }
  replace(old: Snapshot, next: Snapshot, reviews: readonly ShrinkReview[] = []) {
    const before = group(old),
      after = group(next);
    if (old.root !== next.root || before.size > after.size) throw Error("missing document");
    for (const url of before.keys()) if (!after.has(url)) throw Error("missing document");
    checkChanges(before, after, reviews);
    return this.swap(old, next);
  }
  private swap(old: Snapshot, next: Snapshot) {
    const a = JSON.stringify(old),
      b = JSON.stringify(next),
      root = key(old.root);
    if (a === b) throw Error("unchanged");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const id = this.db
        .prepare("INSERT INTO backup(root,prior,prior_hash,after_hash) VALUES(?,?,?,?)")
        .run(root, a, contentHash(a), contentHash(b)).lastInsertRowid;
      if (!this.db.prepare("UPDATE active SET payload=? WHERE root=? AND payload=?").run(b, root, a).changes)
        throw Error("stale snapshot");
      this.db.exec("COMMIT");
      return id;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  restore(root: string, id: number | bigint) {
    const row = this.db
      .prepare("SELECT prior,prior_hash,after_hash FROM backup WHERE root=? AND id=?")
      .get(key(root), id);
    const current = this.read(root);
    if (!row || contentHash(JSON.stringify(current)) !== row.after_hash) throw Error("stale backup");
    if (contentHash(String(row.prior)) !== row.prior_hash) throw Error("corrupt backup");
    const prior: Snapshot = JSON.parse(String(row.prior));
    group(prior);
    if (prior.root !== current.root) throw Error("wrong root");
    return this.swap(current, prior);
  }
  close() {
    this.db.close();
  }
}
