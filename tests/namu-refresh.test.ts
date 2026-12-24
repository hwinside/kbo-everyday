import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
// ubuntu-24.04 hosted runners ship Chrome, not the Playwright browser cache.
const launch = () => chromium.launch(process.env.GITHUB_ACTIONS === "true" ? { channel: "chrome" } : {});
import * as cdp from "../scripts/baseball-qa/rag/fetch-namu-cdp";

test("rendered article ignores chrome, hidden tables and volatile counters", async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage();
    for (const n of [1, 42]) {
      await page.setContent(`<nav>메뉴</nav><div class="_6c7xLhr+"><div><h1>구자욱</h1>
        <div>최근 수정 시각: 2026-12-24 00:00:${n}</div><div>${n}</div><div>편집 권한이 부족합니다. ACL</div><div>편집 요청닫기</div><div>토론역사</div></div>
        <div><div hidden>접힌 표</div><p>소개와 프로필</p><h2><a id="s-1"></a>개요</h2>
        <p>첫 문단</p><p>다음 문단</p><div>이 저작물은 CC BY-NC-SA</div></div></div><div>하단 안내</div>`);
      const body = await page.evaluate<string>(cdp.visibleArticle);
      assert.match(body, /소개와 프로필/);
      assert.match(body, /첫 문단\n\n다음 문단/);
      assert.doesNotMatch(body, /메뉴|수정|편집|토론|역사|접힌|하단|CC|[0-9]/);
    }
    await page.setContent("<div>메뉴</div>");
    assert.equal(await page.evaluate(cdp.visibleArticle), "");
  } finally {
    await browser.close();
  }
});
import { createRequire } from "node:module";
import type { MirrorDB } from "../scripts/baseball-qa/rag/namu-refresh";
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => MirrorDB;
};
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareTier2Chunks } from "../src/lib/baseball-qa/rag/ingest";
import {
  collectPlayerPages,
  stagePlayer,
  stage,
  LocalIndex,
  profile,
} from "../scripts/baseball-qa/rag/namu-refresh";

const root = "https://namu.wiki/w/구자욱";
const now = "2026-12-24T01:00:00Z";
const text = "가".repeat(900) + "나".repeat(400);
const page = (url = root, body = text) => ({ url, body, crawledAt: now });
function fixture() {
  const rows = [root, root + "/경력"].flatMap((canonicalUrl, i) => {
    const p = prepareTier2Chunks({
      entityId: "123",
      entityType: "player",
      pageTitle: "구자욱",
      canonicalUrl,
      sectionPath: decodeURIComponent(new URL(canonicalUrl).pathname.slice(3)),
      revision: "old",
      asOf: "2026-08-19",
      crawledAt: "2026-08-19T00:00:00Z",
      rawText: i ? "경력".repeat(200) : text,
    });
    assert.ok(p.ok);
    return p.chunks.map((c, j) => ({ ...c, vector: Array(768).fill(j + 1) }));
  });
  return { root, profile, rows, count: rows.length };
}
const noCall = async (): Promise<number[]> => assert.fail("unexpected embedding");
test("unchanged skips, lost children retained, exact input reused, disk rollback", async () => {
  const old = fixture();
  assert.deepEqual(await stage(old, [page()], noCall), old);
  let calls = 0;
  const next = await stage(old, [page(root, text + "변경")], async () => {
    calls++;
    return Array(768).fill(3);
  });
  assert.equal(calls, 1);
  assert.deepEqual(next.rows.at(-1), old.rows.at(-1));
  assert.deepEqual(next.rows[0].vector, old.rows[0].vector);
  assert.ok(next.rows[1].content.endsWith("변경"));
  const dir = mkdtempSync(join(tmpdir(), "namu-"));
  const open = () => new LocalIndex(new DatabaseSync(join(dir, "pilot.db")));
  let index = open();
  try {
    index.seed(old);
    const id = index.replace(old, next);
    assert.throws(() => index.replace(old, next), /stale/);
    index.close();
    index = open();
    assert.deepEqual(index.read(root), next);
    index.restore(root, id);
    assert.deepEqual(index.read(root), old);
    assert.throws(() => index.restore(root, id), /stale/);
    const larger = await stage(old, [page(root, text.repeat(3))], async () => Array(768).fill(4));
    const largeId = index.replace(old, larger);
    index.restore(root, largeId);
    assert.deepEqual(index.read(root), old);
  } finally {
    index.close();
    rmSync(dir, { recursive: true });
  }
});
test("incomplete baseline, missing root, wrong identity, shrink and invalid vectors stop", async () => {
  const old = fixture();
  await assert.rejects(stage({ ...old, count: 99 }, [page()], noCall), /snapshot/);
  await assert.rejects(stage(old, [], noCall), /root/);
  await assert.rejects(stage(old, [page(), page(root + "2")], noCall), /unknown/);
  await assert.rejects(stage(old, [page(root, "잘린 본문")], noCall), /shrink/);
  await assert.rejects(
    stage(old, [page(root, text + "추가")], async () => [1]),
    /vector/,
  );
  const db = new LocalIndex(new DatabaseSync(":memory:"));
  db.seed(old);
  assert.throws(() => db.replace(old, { ...old, rows: old.rows.slice(0, 2), count: 2 }), /missing/);
  assert.deepEqual(db.read(root), old);
  db.close();
});
test("child-only change and failed swap leave a recoverable complete generation", async () => {
  const old = fixture();
  const child = page(root + "/경력", "새 경력".repeat(130));
  const next = await stage(old, [page(), child], async () => Array(768).fill(7));
  assert.deepEqual(next.rows.slice(0, 2), old.rows.slice(0, 2));
  assert.equal(next.rows.at(-1)?.meta.crawledAt, now);
  assert.equal(next.rows.at(-1)?.vector[0], 7);
  const sqlite = new DatabaseSync(":memory:");
  const mirror = new LocalIndex(sqlite);
  mirror.seed(old);
  sqlite.exec("CREATE TRIGGER fail BEFORE UPDATE ON active BEGIN SELECT RAISE(ABORT,'interrupted'); END");
  assert.throws(() => mirror.replace(old, next), /interrupted/);
  assert.deepEqual(mirror.read(root), old);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM backup").get()?.n, 0);
  mirror.close();
});
test("ledger parent URL and document metadata stay distinct through a child refresh", async () => {
  const old = fixture();
  const rows = old.rows.map((c) => ({
    ...c,
    metadata: { documentCanonicalUrl: c.meta.canonicalUrl },
    meta: { ...c.meta, canonicalUrl: root },
  }));
  const s = { ...old, rows };
  const wrong = rows.map((row, i) =>
    i === rows.length - 1 ? { ...row, metadata: { documentCanonicalUrl: root + "/다른 문서" } } : row,
  );
  await assert.rejects(stage({ ...s, rows: wrong }, [page()], noCall), /identity/);
  const updated = await stage(s, [page(), page(root + "/경력", "경력 추가".repeat(100))], async () =>
    Array(768).fill(9),
  );
  assert.deepEqual(updated.rows[0], rows[0]);
  assert.equal(updated.rows.at(-1)?.meta.canonicalUrl, root);
  assert.equal(updated.rows.at(-1)?.metadata?.documentCanonicalUrl, root + "/경력");
  assert.deepEqual(await stage(updated, [page()], noCall), updated);
  const flat = rows.map(({ meta, content, contentChars, documentContentHash, vector }) => ({
    meta,
    content,
    contentChars,
    documentContentHash,
    vector,
  }));
  assert.deepEqual(await stage({ ...s, rows: flat }, [page()], noCall), { ...s, rows: flat });
});
test("Postgres character counts include one code point per emoji", async () => {
  const old = fixture();
  const updated = await stage(old, [page(root, text + "⚾🏆")], async () => Array(768).fill(5));
  const row = updated.rows[1];
  assert.equal(row.contentChars, Array.from(row.content).length);
  assert.deepEqual(await stage(updated, [page(root, text + "⚾🏆")], noCall), updated);
});
test("server-rendered rotating card groups do not change the article or hide real links", async () => {
  const b = await launch();
  try {
    const p = await b.newPage();
    const card = (n: number) => `<td><div><table><tbody>
      <tr><td><a href="#s-4">추천 ${n}</a></td></tr>
      <tr><td><a href="#s-1">${n}.example.org</a></td></tr>
      <tr><td>설명 ${n}</td></tr></tbody></table></div></td>`;
    const read = async (cards: string) => {
      await p.setContent(`<article><h1>구자욱</h1><p>소개</p><a id="s-1"></a>
        <table><tr><td><a href="#s-1">통산 기록</a></td><td><a href="https://example.org">example.org</a></td></tr></table>
        ${cards}<p>경력</p></article>`);
      return p.evaluate<string>(cdp.visibleArticle);
    };
    const clean = await read("");
    const empty = "<tr><td><table><tr><td></td></tr></table></td></tr>";
    assert.equal(
      await read(
        `<table><tr><td></td><td><a href="#s-1"><img alt=""></a></td></tr><tr>${card(1)}</tr>${empty}${empty}</table>`,
      ),
      clean,
    );
    const record = `<td><table><tr><td><a href="#s-2">시즌 기록</a></td></tr>
      <tr><td>타율 0.371</td></tr><tr><td>안타 120</td></tr></table></td>`;
    const records = `<table><tr><td></td><td><a href="#s-1"><img alt=""></a></td></tr>
      <tr>${record}${record}</tr></table>`;
    assert.match(await read(records), /타율 0.371/);
    assert.equal(await read(`<a href="#s-7" hidden>hidden.example.org</a>`), clean);
    for (const address of ["mobile.example.org", "https://광고.example.org/path"]) {
      assert.equal(await read(`<div><a href="#s-7">${address}</a></div>`), "");
    }
    // Missing card header: reject the document rather than removing an unrecognized table.
    assert.equal(await read(`<table><tr><td></td><td></td></tr><tr>${card(1)}${card(2)}</tr></table>`), "");
    assert.match(clean, /통산 기록.*example.org/);
    for (const n of [2, 3]) {
      const cards = Array.from({ length: n }, (_, i) => card(i + n)).join("");
      assert.equal(
        await read(
          `<table><tr><td></td><td><a href="#s-1"><img alt=""></a></td></tr><tr>${cards}</tr></table>`,
        ),
        clean,
      );
    }
  } finally {
    await b.close();
  }
});

test("compare cleaned ledger text without relaxing 70% retention", async () => {
  const old = fixture();
  const prior = await stage(
    old,
    [page(root, text + "\n이 저작물은 CC BY-NC-SA 2.0 KR에 따라 이용할 수 있습니다.\n" + "하단".repeat(500))],
    async () => Array(768).fill(1),
  );
  const fresh = (n: number) => page(root, "가".repeat(n));
  await assert.rejects(stage(prior, [fresh(909)], noCall), /shrink/);
  await stage(prior, [fresh(910)], async () => Array(768).fill(1));
});
const player = { entityId: "123", name: "구자욱", birthYear: "1993" };
const capture = (url: string) => ({
  ...page(url),
  finalUrl: url,
  html: `<link rel="canonical" href="${url}"><title>${url.split("/w/")[1]}</title>
    <a href="/w/분류:1993년 출생"></a><a href="/w/분류:대한민국의 야구 선수"></a>`,
});
test("verified player adds a child, checks without re-embedding and restores the old set", async () => {
  const old = fixture();
  const child = root + "/2026년";
  const captures = [capture(root), { ...capture(child), body: "시즌 기록 ".repeat(90) }];
  await assert.rejects(
    stagePlayer(old, { ...player, birthYear: "1994" }, captures, noCall),
    /birth_year_mismatch/,
  );
  await assert.rejects(
    stagePlayer(old, player, [capture(root), capture(root + "동명이인/기록")], noCall),
    /prefix/,
  );
  const next = await stagePlayer(old, player, captures, async () => Array(768).fill(2));
  assert.ok(next.rows.some((c) => c.meta.sectionPath === "구자욱/2026년"));
  assert.deepEqual(next.rows.slice(0, old.count), old.rows);
  const later = "2026-12-25T01:00:00Z";
  const again = await stagePlayer(next, player, [{ ...capture(root), crawledAt: later }], noCall);
  assert.deepEqual(again.rows, next.rows);
  assert.deepEqual(again.checkedAt, { "/w/구자욱": later, "/w/구자욱/2026년": now });
  await assert.rejects(stagePlayer(again, player, captures, noCall), /stale/);
  const db = new LocalIndex(new DatabaseSync(":memory:"));
  try {
    db.seed(old);
    const id = db.replace(old, again);
    db.restore(root, id);
    assert.deepEqual(db.read(root), old);
  } finally {
    db.close();
  }
});
test("collect known and linked child pages once; do not cross players or continue after denial", async () => {
  const calls: string[] = [];
  const read = async (url: string) => {
    const u = decodeURI(url);
    calls.push(u);
    const link = u === root + "/경력" ? "/계약" : "/경력";
    const p = capture(u);
    p.html += `<a href="/w/구자욱${link}"></a><a href="/w/구자욱동명/기록"></a><a href="https://example.org/w/구자욱/외부"></a>`;
    return p;
  };
  const pages = await collectPlayerPages(fixture(), player, read);
  assert.deepEqual(calls, [root, root + "/경력", root + "/계약"]);
  assert.equal(pages.length, 3);
  calls.length = 0;
  await assert.rejects(
    collectPlayerPages(fixture(), player, async (url) => {
      if (calls.length) throw Error("blocked");
      return read(url);
    }),
    /blocked/,
  );
  assert.equal(calls.length, 1);
});

test("credit only lost sentences present in a newly verified child; bind review to both revisions", async () => {
  const lines = Array.from({ length: 30 }, (_, i) => `선수는 시즌 ${i}번째 경기에서 안타를 기록했다.`);
  const cap = (suffix: string, body: string) => ({ ...capture(root + suffix), body });
  const embed = async () => Array(768).fill(2);
  const old = await stagePlayer(fixture(), player, [capture(root), cap("/경력", lines.join(" "))], embed);
  const lost = cap("/경력", lines.slice(0, 12).join(" "));
  const child = cap("/경력/시즌", lines.slice(12).join(" "));
  const next = await stagePlayer(old, player, [capture(root), lost, child], embed);
  const db = new LocalIndex(new DatabaseSync(":memory:"));
  try {
    db.seed(old);
    db.restore(root, db.replace(old, next));
    assert.deepEqual(db.read(root), old);
  } finally {
    db.close();
  }
  const missing = [capture(root), lost, { ...child, body: lines.slice(0, 12).join(" ") }];
  const issue = await stagePlayer(old, player, missing, noCall).catch((e) => e.issues?.[0]);
  assert.equal(issue?.url, "/w/구자욱/경력");
  assert.equal(issue.moved, 0);
  await assert.rejects(
    stagePlayer(old, player, missing, noCall, [{ ...issue, afterHash: issue.afterHash.slice(0, 8) }]),
    /shrink/,
  );
  await assert.rejects(
    stagePlayer(old, player, [capture(root), { ...lost, body: lost.body + " 변경" }], noCall, [issue]),
    /shrink/,
  );
  const approved = await stagePlayer(old, player, missing, embed, [issue]);
  const replay = await stage(old, [capture(root), lost], embed, [issue]);
  const mirror = new LocalIndex(new DatabaseSync(":memory:"));
  try {
    mirror.seed(old);
    assert.throws(() => mirror.replace(old, approved), /shrink/);
    mirror.restore(root, mirror.replace(old, replay, [issue]));
    assert.deepEqual(mirror.read(root), old);
  } finally {
    mirror.close();
  }
});
