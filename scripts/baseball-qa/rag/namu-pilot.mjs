// The private PG replay and the operator CLI must build exactly the same RPC payload.
import assert from "node:assert/strict";
import { stage, profile, previewRoot } from "./namu-refresh.ts";
import { buildCorpusPreparedSnapshotFingerprint } from "../../../src/lib/baseball-qa/rag/corpus-loader.ts";

export function preparePilot(name, id, { src, rows }, page) {
  assert.equal(page.n, name);
  assert.equal(src.entity_id, id);
  assert.equal(src.canonical_url, page.url);
  assert.equal(src.chunks.length, rows.length);
  assert.equal(src.source_key, "namu:player:" + id);
  assert.match(src.content_hash, /^[0-9a-f]{64}$/);
  assert(Number.isSafeInteger(src.active_claim_generation));
  const old = {
    root: decodeURI(page.url),
    profile,
    count: src.chunks.length,
    rows: rows.map((r) => ({
      content: r.content,
      contentChars: r.content_chars,
      metadata: r.metadata,
      documentContentHash: r.document_content_hash,
      vector: typeof r.embedding === "string" ? JSON.parse(r.embedding) : r.embedding,
      meta: {
        entityType: r.entity_type,
        entityId: r.entity_id,
        pageTitle: r.page_title,
        sectionPath: r.section_path,
        canonicalUrl: r.canonical_url,
        revision: r.revision,
        crawledAt: r.crawled_at,
        asOf: r.as_of,
        sourceGrade: r.source_grade,
        contentHash: r.content_hash,
      },
    })),
  };
  const capture = { url: page.url, body: page.v, crawledAt: page.at };
  const summary = previewRoot(old, capture);
  async function materialize(embed) {
    const next = await stage(old, [capture], embed);
    assert.equal(next.count, summary.after);
    const hash = buildCorpusPreparedSnapshotFingerprint(
      next.rows.map(({ meta: m, documentContentHash }) => ({
        canonicalUrl: m.canonicalUrl,
        revision: m.revision,
        sectionPath: m.sectionPath,
        contentHash: m.contentHash,
        documentContentHash,
        collector: "a17_self_cdp",
      })),
    );
    return {
      hash,
      next: next.rows.map((r, chunk_index) => ({
        revision: r.meta.revision,
        section_path: r.meta.sectionPath,
        chunk_index,
        content: r.content,
        document_content_hash: r.documentContentHash,
        content_hash: r.meta.contentHash,
        crawled_at: r.meta.crawledAt,
        as_of: r.meta.asOf,
        embedding: JSON.stringify(r.vector),
        metadata: r.metadata ?? {},
      })),
    };
  }
  return { summary, materialize };
}
