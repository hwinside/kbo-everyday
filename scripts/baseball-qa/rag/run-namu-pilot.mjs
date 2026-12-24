/** Operator only. Run with node --import tsx. No network or credentials in preview. */
import { createHash } from "node:crypto";
import { readFileSync, openSync, writeFileSync, fsyncSync, closeSync } from "node:fs";
import { parseArgs } from "node:util";
import { isAbsolute } from "node:path";
import { embedDocument, RAG_EMBEDDING_MODEL } from "../../../src/lib/baseball-qa/rag/embed.ts";
import { preparePilot } from "./namu-pilot.mjs";

// Pin both the reviewed A17 capture AND the complete original export including reused vectors.
const allowed = new Map([
  ["64340", ["임지열", "c307cb449af46c919ae0f53417813a603fbf433d91c405c0dd44bd6efb7b7613"]],
  ["68242", ["정철원", "299797e9e5ff6e09b906c8520df4c5b4278dc3a604862977f53250890ef1d2fa"]],
]);
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const requireOk = (ok, reason) => {
  if (!ok) throw new Error(reason);
};

function connection() {
  const url = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  requireOk(
    key &&
      url.protocol === "https:" &&
      url.pathname === "/" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    "invalid Supabase configuration",
  );
  const request = async (path, body) => {
    const response = await fetch(`${url.origin}/rest/v1/${path}`, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(60000),
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    requireOk(response.ok, `database HTTP ${response.status}; check journal and database before retry`);
    return response.json();
  };
  return { request, origin: url.origin };
}

async function main() {
  const str = { type: "string" };
  const { values: v } = parseArgs({
    options: {
      player: str,
      snapshot: str,
      capture: str,
      receipt: str,
      restore: str,
      confirm: str,
      apply: { type: "boolean", default: false },
    },
  });
  requireOk(v.apply === (v.confirm !== undefined), "--apply requires --confirm from preview");
  if (v.restore !== undefined) {
    requireOk(
      [v.player, v.capture, v.snapshot, v.receipt].every((arg) => arg === undefined),
      "restore is exclusive",
    );
    const { backupId, origin, player } = JSON.parse(
      readFileSync(v.restore, "utf8").trimEnd().split("\n").at(-1),
    );
    requireOk(allowed.has(player) && uuid.test(backupId) && typeof origin === "string", "invalid receipt");
    const confirm = digest(["restore", origin, player, backupId]);
    console.log(JSON.stringify({ action: "restore", player, origin, backupId, estimatedUSD: 0, confirm }));
    if (!v.apply) return;
    requireOk(v.confirm === confirm, "restore confirmation mismatch");
    const db = connection();
    requireOk(origin === db.origin, "different database");
    requireOk(
      (await db.request("rpc/restore_namu_player", { p_backup: backupId })) === true,
      "restore failed",
    );
    console.log("restored", backupId);
    return;
  }
  const player = v.player;
  requireOk(
    allowed.has(player) && v.snapshot && v.capture,
    "--player 64340|68242 --snapshot FILE --capture FILE required",
  );
  const [name, pin] = allowed.get(player);
  const source = read(v.snapshot)[name],
    page = read(v.capture);
  requireOk(digest([source, page]) === pin, "capture or baseline differs from reviewed pilot");
  const { src, rows } = source;
  const plan = preparePilot(name, player, source, page);
  const { summary } = plan;
  // Standard text price https://ai.google.dev/gemini-api/docs/pricing ; conservative 1 token/UTF-8 byte, not an invoice.
  requireOk(RAG_EMBEDDING_MODEL === "gemini-embedding-2", "review model pricing");
  const estimatedUSD = Number(((summary.bytes * 0.2) / 1e6).toFixed(8));
  const confirm = digest(["swap", pin, RAG_EMBEDDING_MODEL, summary, estimatedUSD]);
  console.log(
    JSON.stringify({ action: "swap", player, ...summary, model: RAG_EMBEDDING_MODEL, estimatedUSD, confirm }),
  );
  if (!v.apply) return;
  requireOk(
    v.confirm === confirm && v.receipt && isAbsolute(v.receipt),
    "confirm preview and supply an absolute --receipt path",
  );
  requireOk(
    Date.parse(page.at) <= Date.now() && Date.now() - Date.parse(page.at) < 7 * 86400000,
    "expired capture",
  );
  const { request, origin } = connection();
  const query = new URLSearchParams({
    source_key: `eq.${src.source_key}`,
    select: "active_claim_generation,content_hash,ingestion_status,canonical_url",
    limit: "1",
  });
  const [live] = await request(`genius_rag_sources?${query}`);
  requireOk(
    live?.ingestion_status === "ready" &&
      live.active_claim_generation === src.active_claim_generation &&
      live.content_hash === src.content_hash &&
      live.canonical_url === src.canonical_url,
    "stale export",
  );
  // Exclusive journal before any billing. On ambiguous RPC results never auto-retry.
  const fd = openSync(v.receipt, "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify({ player, origin, confirm, started: new Date().toISOString() }) + "\n");
    fsyncSync(fd);
    let calls = 0;
    const { hash, next } = await plan.materialize(async (text, title) => {
      requireOk(++calls <= summary.embeddings, "embedding budget exceeded");
      const result = await embedDocument(text, title);
      if (!result.ok) throw Error(`embedding failed: ${result.reason}`);
      return result.vector;
    });
    requireOk(calls === summary.embeddings, "plan changed");
    const backupId = await request("rpc/swap_namu_player", {
      p_key: src.source_key,
      p_base: src.active_claim_generation,
      p_old_hash: src.content_hash,
      p_old_count: rows.length,
      p_hash: hash,
      p_count: next.length,
      p_rows: next,
    });
    requireOk(uuid.test(backupId), "unknown swap result; reconcile before retry");
    try {
      writeFileSync(fd, JSON.stringify({ player, origin, backupId, hash }) + "\n");
      fsyncSync(fd);
    } finally {
      console.log("backupId", backupId);
    }
  } finally {
    closeSync(fd);
  }
}
main().catch((error) => {
  console.error(error instanceof SyntaxError ? "invalid input or response; check journal" : error.message);
  process.exitCode = 1;
});
