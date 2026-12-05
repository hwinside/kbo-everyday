import { createHash } from 'node:crypto';

export function canonical(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint' || (typeof value === 'number' && !Number.isFinite(value))) throw new Error('unsupported snapshot value');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}
export const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
export const clone = value => JSON.parse(canonical(value));

export function validateCases(rows) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('nonempty cases required');
  const ids = new Set(), turns = new Map();
  for (const r of rows) {
    if (!r || !['caseId', 'conversationId', 'question', 'evidenceSnapshotId'].every(k => typeof r[k] === 'string' && r[k].trim()) || ids.has(r.caseId)) throw new Error('invalid/duplicate case');
    if (!Number.isInteger(r.turnIndex) || r.turnIndex !== (turns.get(r.conversationId) ?? 0)) throw new Error('conversation turns must be contiguous from zero');
    if (r.asOf !== null && (typeof r.asOf !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(r.asOf) || !Number.isFinite(Date.parse(r.asOf)))) throw new Error('invalid asOf');
    if (r.profileSnapshot !== null) throw new Error('v0 supports neutral profile only');
    ids.add(r.caseId); turns.set(r.conversationId, r.turnIndex + 1);
  }
  return rows;
}

// Sticky failure prevents pipeline catch/fallback from laundering a missing snapshot.
export function evidenceTape(mode, initial = {}) {
  const entries = clone(initial), violations = [];
  return {
    entries, violations,
    async read(port, args, live) {
      const key = digest({ port, args });
      if (Object.hasOwn(entries, key)) {
        const entry = entries[key];
        if (entry.port !== port || digest(entry.args) !== digest(args) || digest(entry.value) !== entry.valueHash) {
          violations.push(`corrupt:${port}`); throw new Error(`corrupt snapshot: ${port}`);
        }
        return clone(entry.value);
      }
      if (mode !== 'capture') { violations.push(`missing:${port}`); throw new Error(`missing snapshot: ${port}`); }
      try {
        const value = clone(await live());
        entries[key] = { port, args: clone(args), value, valueHash: digest(value), capturedAt: new Date().toISOString() };
        return clone(value);
      } catch (e) { violations.push(`capture-failed:${port}`); throw e; }
    },
  };
}

export function pairRuns(base, head) {
  for (const k of ['schema', 'scope', 'casesHash', 'snapshotHash', 'clock', 'modelConfigId']) {
    if (!base[k] || base[k] !== head[k]) throw new Error(`not comparable: ${k}`);
  }
  if (base.mode !== 'replay' || head.mode !== 'replay') throw new Error('both scored arms must replay');
  if (base.schema !== 'yaj-quality-run/v1' || !base.complete || !head.complete) throw new Error('incomplete run');
  if (base.rows.length !== head.rows.length || new Set(base.rows.map(r => r.caseId)).size !== base.rows.length || new Set(head.rows.map(r => r.caseId)).size !== head.rows.length) throw new Error('case coverage mismatch');
  return base.rows.map((b, i) => {
    const h = head.rows[i];
    if (b.caseId !== h.caseId) throw new Error('case order mismatch');
    return { caseId: b.caseId, comparable: b.status === 'collected' && h.status === 'collected', base: b, head: h, grade: null };
  });
}
