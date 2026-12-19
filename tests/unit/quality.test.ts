import { afterAll, describe, expect, it } from 'vitest';
import { AthenaConfig } from '../../src/core/config.js';
import { analyzeJsQuality } from '../../src/core/quality/complexity.js';
import { findDuplicateBlocks } from '../../src/core/quality/duplicates.js';
import { scanQuality } from '../../src/core/scanners/quality.js';
import { cleanupProjects, makeProject } from '../helpers.js';

afterAll(cleanupProjects);

describe('JS/TS complexity & duplicates', () => {
  it('computes cyclomatic and cognitive complexity without inflating outer functions', () => {
    const code = `
      export function complex(a: number, b: number, c: boolean) {
        let out = 0;
        if (a > 0 && b > 0) {
          for (let i = 0; i < a; i++) {
            if (i % 2 === 0 || c) {
              out += i;
            } else {
              out -= i;
            }
          }
        }
        const inner = (x: number) => (x > 1 ? 1 : 0);
        return out + inner(a);
      }
    `;
    const res = analyzeJsQuality('src/a.ts', code)!;
    expect(res.functions).toHaveLength(2);
    expect(res.functions[0]?.name).toBe('complex');
    expect(res.functions[0]?.cyclomatic).toBe(6);
    expect(res.functions[0]?.cognitive).toBeGreaterThan(5);
    expect(res.functions[1]?.cyclomatic).toBe(2);
  });

  it('detects duplicated token blocks across files', () => {
    const body = `
      function processOrder(order, user, taxRate) {
        if (!order || !order.items || order.items.length === 0) return null;
        let subtotal = 0;
        for (const item of order.items) {
          subtotal += item.price * item.qty;
        }
        const tax = subtotal * taxRate;
        const total = subtotal + tax;
        return { id: order.id, user: user.id, subtotal, tax, total };
      }
    `;
    const dupes = findDuplicateBlocks([
      { file: 'src/a.ts', text: body },
      { file: 'src/b.ts', text: body.replaceAll('order', 'cart') },
    ]);
    expect(dupes.blocks.length).toBeGreaterThan(0);
    expect(dupes.blocks[0]).toMatchObject({ fileA: 'src/a.ts', fileB: 'src/b.ts' });
  });

  it('emits quality findings and coverage thresholds', async () => {
    const branches = Array.from({ length: 18 }, (_, i) => `  if (x === ${i}) return ${i};`).join('\n');
    const dir = await makeProject({
      'src/heavy.ts': `export function dispatch(x: number) {\n${branches}\n  return -1;\n}\n`,
    });
    const res = await scanQuality({ root: dir, config: AthenaConfig.parse({}), mode: 'all' });
    expect(res.findings.some((f) => f.ruleId === 'quality/cyclomatic-complexity')).toBe(true);
    expect(res.coverage[0]?.reason).toContain('thresholds:');
    expect(res.coverage[0]?.reason).toContain('off in default gate');
  });
});
