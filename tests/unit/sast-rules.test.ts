import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { check } from 'recheck';

// Use recheck's pure-JS backend on every OS (its Java fallback fails on Windows CI).
process.env.RECHECK_BACKEND ??= 'pure';
import { analyzeFile } from '../../src/core/sast/engine.js';
import { SAST_LANGUAGES } from '../../src/core/sast/rule.js';
import { SAST_RULES } from '../../src/core/sast/rules/index.js';
import { REPO_ROOT } from '../helpers.js';

/**
 * Every SAST rule has fixtures in tests/sast/<rule id with "/" → "__">/:
 *   bad.<ext>  — must produce at least one finding for the rule (one per line marked `ruleid` if any)
 *   good.<ext> — must produce none for the rule (safe variants of the same code)
 * Extra files bad-*.ext / good-*.ext are checked the same way.
 */
const FIXTURES = path.join(REPO_ROOT, 'tests', 'sast');
const dirOf = (id: string) => path.join(FIXTURES, id.replaceAll('/', '__'));

describe('SAST rule catalog', () => {
  it('has unique, well-formed ids and complete metadata', () => {
    const ids = SAST_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of SAST_RULES) {
      expect(r.id, r.id).toMatch(/^sast\/(js|py|go|java|php|rb)\/[a-z0-9-]+$/);
      expect(r.languages.length, r.id).toBeGreaterThan(0);
      for (const l of r.languages) expect(SAST_LANGUAGES, r.id).toContain(l);
      expect(r.title.length, r.id).toBeGreaterThan(5);
      expect(r.description.length, r.id).toBeGreaterThan(20);
      expect(r.help.length, r.id).toBeGreaterThan(20);
      expect(r.cwe.length, r.id).toBeGreaterThan(0);
      for (const c of r.cwe) expect(c, r.id).toMatch(/^CWE-\d+$/);
      expect(r.prefilter.length, r.id).toBeGreaterThan(0);
      // The first release ships only rules with at least medium default confidence.
      expect(['high', 'medium'], r.id).toContain(r.confidence);
    }
  });

  it.each(SAST_RULES.filter((r) => r.kind === 'pattern').map((r) => [r.id, r] as const))('%s: pattern is linear (recheck)', async (_id, rule) => {
    if (rule.kind !== 'pattern') return;
    const diag = await check(rule.pattern.source, rule.pattern.flags.replace('g', ''), { timeout: 10_000 });
    expect(diag.status, `${rule.id}: ${JSON.stringify(diag)}`).not.toBe('vulnerable');
  });

  it.each(SAST_RULES.map((r) => [r.id, r] as const))('%s: bad fixtures match, good fixtures do not', async (id) => {
    const dir = dirOf(id);
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    const bad = names.filter((n) => /^bad([-.])/.test(n));
    const good = names.filter((n) => /^good([-.])/.test(n));
    expect(bad.length, `missing ${path.relative(REPO_ROOT, dir)}/bad.*`).toBeGreaterThan(0);
    expect(good.length, `missing ${path.relative(REPO_ROOT, dir)}/good.*`).toBeGreaterThan(0);
    for (const n of bad) {
      const text = await fs.readFile(path.join(dir, n), 'utf8');
      const hits = analyzeFile(`src/${n}`, text).matches.filter((m) => m.ruleId === id);
      expect(hits.length, `${id}: no finding in ${n}`).toBeGreaterThan(0);
      // Lines annotated with "ruleid" must each be reported.
      const marked = text.split('\n').flatMap((l, i) => (/\bruleid\b/.test(l) ? [i + 1] : []));
      for (const line of marked) expect(hits.some((h) => h.line === line), `${id}: line ${line} of ${n} not reported`).toBe(true);
    }
    for (const n of good) {
      const text = await fs.readFile(path.join(dir, n), 'utf8');
      const hits = analyzeFile(`src/${n}`, text).matches.filter((m) => m.ruleId === id);
      expect(hits, `${id}: false positive in ${n}`).toEqual([]);
    }
  });
});
