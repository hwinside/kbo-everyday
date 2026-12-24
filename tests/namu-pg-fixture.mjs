// Local replay only. New vectors are deliberately synthetic; never load this output into production.
import fs from "node:fs";
import assert from "node:assert/strict";
import { stage, profile } from "../scripts/baseball-qa/rag/namu-refresh.ts";
import { buildCorpusPreparedSnapshotFingerprint } from "../src/lib/baseball-qa/rag/corpus-loader.ts";
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const [file, dir] = process.argv.slice(2),
  snapshots = read(file),
  result = [];
for (const [name, id, i] of [
  ["임지열", "64340", 1],
  ["정철원", "68242", 2],
]) {
  const { src, rows } = snapshots[name],
    page = read(`${dir}/phone${i}.json`);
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
  const next = await stage(old, [{ url: page.url, body: page.v, crawledAt: page.at }], async () =>
    Array(768).fill(2),
  );
  assert.notEqual(next, old);
  assert.equal(next.count, i === 1 ? 7 : 14);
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
  result.push({
    src,
    rows,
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
  });
}
process.stdout.write(JSON.stringify(result));
