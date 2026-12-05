import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

async function main() {
  const db = new PGlite();
  const read = (path: string) => readFileSync(path, 'utf8');
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
    await db.exec(read('src/lib/supabase/migration-cs-reply-drafts.sql'));
    await db.exec(read('src/lib/supabase/migration-cs-reply-drafts-escalate.sql'));
    await db.exec(`INSERT INTO cs_reply_drafts(token,cs_id,kind,body) VALUES
      ('legacy1','legacy','store_review','one'),('legacy2','legacy','store_review','two')`);
    const migration = read('src/lib/supabase/migration-cs-reply-drafts-dedupe.sql');
    await db.exec(migration);
    await db.exec(migration);
    assert.equal((await db.query<{ n: number }>('SELECT count(*)::int n FROM cs_reply_drafts')).rows[0].n, 2);
    await db.exec(read('scripts/qa/cs-draft-dedupe.sql'));
    // A legacy duplicate group returns one stable existing link, not a third.
    const result = await db.query<{ r: { outcome: string; token: string } }>(`SELECT create_cs_reply_draft(
      '{"cs_id":"legacy","kind":"store_review","token":"third","body":"third"}'::jsonb) r`);
    assert.equal(result.rows[0].r.outcome, 'reused');
    assert.ok(['legacy1','legacy2'].includes(result.rows[0].r.token));
    console.log('CS draft retry/reissue/permissions/legacy regression PASS');
  } finally { await db.close(); }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
