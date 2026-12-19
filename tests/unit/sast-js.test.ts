import { describe, expect, it } from 'vitest';
import { normalizeLine } from '../../src/core/findings/fingerprint.js';
import { analyzeFile } from '../../src/core/sast/engine.js';
import { loadJsFile, runJsRules, type JsFile, type Node } from '../../src/core/sast/js/index.js';
import { extractScripts, parseJs } from '../../src/core/sast/js/parse.js';
import type { AstRule } from '../../src/core/sast/rule.js';
import { JS_RULES } from '../../src/core/sast/rules/js/index.js';

const load = (rel: string, text: string): JsFile => {
  const f = loadJsFile(rel, text);
  if (!f) throw new Error(`parse failed: ${rel}`);
  return f;
};

/** The first call whose callee text is `name`. */
const callNamed = (f: JsFile, name: string): Node => {
  const c = f.ofType('CallExpression', 'NewExpression').find((n) => f.text.slice(n.callee.start, n.callee.end) === name);
  if (!c) throw new Error(`no call ${name}`);
  return c;
};

/** The first argument of the call named `name`. */
const argOf = (f: JsFile, name: string, i = 0): Node => callNamed(f, name).arguments[i];

describe('parse', () => {
  it('parses TypeScript without JSX so angle-bracket casts work', () => {
    const p = parseJs('src/a.ts', 'const x = <string>someValue;\nexport const y: number = 1;');
    expect(p).not.toBeNull();
    expect(p!.recovered).toBe(0);
  });

  it('parses TSX and JSX', () => {
    expect(parseJs('src/a.tsx', 'export const A = (p: { n: string }) => <div title={p.n}>{p.n}</div>;')?.recovered).toBe(0);
    expect(parseJs('src/a.jsx', 'export const A = (p) => <div>{p.n}</div>;')?.recovered).toBe(0);
    expect(parseJs('src/a.js', 'export const A = (p) => <div>{p.n}</div>;')?.recovered).toBe(0);
  });

  it('extracts <script> blocks from .vue/.svelte, keeping line and column positions', () => {
    const vue = ['<template>', '  <div v-html="html"></div>', '</template>', '<script setup lang="ts">', 'const n: number = 1;', 'el.innerHTML = location.hash;', '</script>', '<style>.a { color: red }</style>'].join('\n');
    const ex = extractScripts(vue);
    expect(ex.ts).toBe(true);
    expect(ex.text.length).toBe(vue.length);
    expect(ex.text.split('\n')[5]).toBe('el.innerHTML = location.hash;');
    expect(ex.text.split('\n')[1]!.trim()).toBe('');
    const r = analyzeFile('src/App.vue', vue);
    const hit = r.matches.find((m) => m.ruleId === 'sast/js/xss-dom');
    expect(hit?.line).toBe(6);
    expect(hit?.column).toBe(1);

    const svelte = '<script>\n  let q = new URLSearchParams(location.search).get("q");\n  document.write(q);\n</script>\n<h1>{q}</h1>\n';
    expect(analyzeFile('src/Page.svelte', svelte).matches.filter((m) => m.ruleId === 'sast/js/xss-dom').map((m) => m.line)).toEqual([3]);
  });

  it('recovers from recoverable syntax errors and still analyzes the file', () => {
    const text = 'let a = 1;\nlet a = 2;\nconst cp = require("child_process");\napp.get("/", (req, res) => cp.exec(req.query.cmd));\n';
    expect(parseJs('src/a.js', text)?.recovered).toBeGreaterThan(0);
    const r = analyzeFile('src/a.js', text);
    expect(r.skipped).toBeUndefined();
    expect(r.matches.some((m) => m.ruleId === 'sast/js/command-injection' && m.line === 4)).toBe(true);
  });

  it('returns null (parse-error) when Babel cannot recover', () => {
    const text = 'const cp = require("child_process");\nfunction (( {\n';
    expect(parseJs('src/broken.js', text)).toBeNull();
    expect(runJsRules('src/broken.js', text, JS_RULES)).toBeNull();
    expect(analyzeFile('src/broken.js', text).skipped).toBe('parse-error');
  });
});

describe('scope and alias resolution', () => {
  it('resolves import and require aliases to module members', () => {
    const f = load(
      'src/a.ts',
      [
        "import { exec as run } from 'child_process';",
        "import * as fsNs from 'node:fs';",
        "import { readFile } from 'fs/promises';",
        "import util from 'util';",
        "const cp = require('child_process');",
        "const { execSync, spawn: sp } = require('node:child_process');",
        "const execFile = require('child_process').execFile;",
        'const runAsync = util.promisify(cp.exec);',
        'const alias = cp.exec;',
        'run(a); fsNs.readFileSync(a); readFile(a); cp.exec(a); execSync(a); sp(a); execFile(a); runAsync(a); alias(a); db.query(a); this.db.query(a);',
      ].join('\n'),
    );
    const resolved = f.ofType('CallExpression').filter((c) => c.loc!.start.line === 10).map((c) => f.resolveCallee(c));
    expect(resolved).toEqual([
      'child_process.exec',
      'fs.readFileSync',
      'fs.promises.readFile',
      'child_process.exec',
      'child_process.execSync',
      'child_process.spawn',
      'child_process.execFile',
      'child_process.exec',
      'child_process.exec',
      'db.query',
      'this.db.query',
    ]);
  });

  it('keeps per-function scopes: a local in one function does not leak into another', () => {
    const f = load('src/a.js', 'function a(req) { const x = req.query.x; }\nfunction b() { const x = "safe"; eval(x); }\n');
    expect(f.taint(argOf(f, 'eval'))).toBeNull();
  });

  it('shadowing: a local named like a module is not the module', () => {
    const f = load('src/a.js', "const cp = require('child_process');\nfunction f(cp) { cp.exec(x); }\n");
    // `cp` inside f is a parameter (not the module), so the call doesn't resolve to child_process.
    expect(f.resolveCallee(callNamed(f, 'cp.exec'))).toBe('cp.exec');
  });
});

describe('taint-lite', () => {
  const handler = (body: string) => load('src/h.js', `app.get('/', (req, res) => {\n${body}\n});\n`);

  it('direct source in the sink → high', () => {
    const f = handler('eval("1+" + req.query.x);');
    expect(f.taint(argOf(f, 'eval'))).toEqual({ level: 'high', source: 'req.query' });
  });

  it('through locals, destructuring, templates and concatenation → medium', () => {
    let f = handler('const q = req.body.q;\nconst s = `x${q}`;\neval(s + "!");');
    expect(f.taint(argOf(f, 'eval'))?.level).toBe('medium');
    f = handler('const { id } = req.params;\neval(id);');
    expect(f.taint(argOf(f, 'eval'))).toEqual({ level: 'medium', source: 'req.params' });
    f = handler('const { query } = req;\nlet v;\nv = query.name;\neval(v);');
    expect(f.taint(argOf(f, 'eval'))?.level).toBe('medium');
  });

  it('browser and other sources', () => {
    let f = load('src/a.js', 'eval(window.location.hash.slice(1));');
    expect(f.taint(argOf(f, 'eval'))?.source).toBe('location.hash');
    f = load('src/a.js', 'const p = new URLSearchParams(location.search);\neval(p.get("code"));');
    expect(f.taint(argOf(f, 'eval'))?.source).toBe('URLSearchParams.get');
    f = load('src/a.js', 'eval(process.argv[2]);');
    expect(f.taint(argOf(f, 'eval'))?.source).toBe('process.argv');
    f = load('src/a.js', 'exports.handler = async (event) => eval(JSON.parse(event.body).code);');
    expect(f.taint(argOf(f, 'eval'))?.source).toBe('event.body');
    f = load('src/a.ts', 'router.get("/", async (ctx) => { eval(ctx.request.body.code); eval(ctx.query.x); });');
    expect(f.ofType('CallExpression').filter((c) => f.text.slice(c.callee.start, c.callee.end) === 'eval').map((c) => f.taint(c.arguments[0])?.source)).toEqual(['ctx.request.body', 'ctx.query']);
  });

  it('sanitizers stop taint; parameters and unknown calls are opaque (no cross-function tracking)', () => {
    let f = handler('eval(parseInt(req.query.n, 10));');
    expect(f.taint(argOf(f, 'eval'))).toBeNull();
    f = handler('const n = encodeURIComponent(req.query.n);\neval(n);');
    expect(f.taint(argOf(f, 'eval'))).toBeNull();
    f = load('src/a.js', 'function run(code) { eval(code); }');
    expect(f.taint(argOf(f, 'eval'))).toBeNull();
    f = handler('eval(transform(req.query.x));');
    expect(f.taint(argOf(f, 'eval'))).toBeNull();
  });

  it('hotspot confidence: non-constant with no known source → low; constants → none', () => {
    const f = load('src/a.js', 'const A = "x";\nfunction run(code) { eval(code); eval(A + "1"); eval(`${A}`); }');
    const evals = f.ofType('CallExpression').filter((c) => f.text.slice(c.callee.start, c.callee.end) === 'eval');
    expect(evals.map((c) => f.confidence(c.arguments[0], { hotspot: true }))).toEqual(['low', null, null]);
    expect(evals.map((c) => f.confidence(c.arguments[0]))).toEqual([null, null, null]);
  });
});

describe('runJsRules', () => {
  it('reports a throwing rule in errors and keeps the other rules’ matches', () => {
    const boom: AstRule = {
      kind: 'ast',
      id: 'sast/js/test-boom',
      version: 1,
      languages: ['javascript'],
      title: 'Boom rule',
      description: 'A rule that always throws.',
      help: 'Nothing to do here.',
      cwe: ['CWE-0'],
      owasp: [],
      severity: 'low',
      confidence: 'high',
      prefilter: ['eval'],
      run: () => {
        throw new Error('boom');
      },
    };
    const evalRule = JS_RULES.find((r) => r.id === 'sast/js/eval')!;
    const r = runJsRules('src/a.js', 'app.get("/", (req) => eval(req.query.x));', [boom, evalRule]);
    expect(r?.errors).toEqual(['sast/js/test-boom']);
    expect(r?.matches.map((m) => [m.ruleId, m.confidence])).toEqual([['sast/js/eval', 'high']]);
    const full = analyzeFile('src/a.js', 'app.get("/", (req) => eval(req.query.x));', [boom, evalRule]);
    expect(full.errors).toEqual(['sast/js/test-boom']);
  });

  it('hardcoded JWT secrets are masked: the value never reaches the fingerprint line or the message', () => {
    const text = "const jwt = require('jsonwebtoken');\nconst token = jwt.sign({ sub: 1 }, 'hunter2-signing-key', { expiresIn: '1h' });\n";
    const r = analyzeFile('src/a.js', text);
    const m = r.matches.find((x) => x.ruleId === 'sast/js/hardcoded-jwt-secret')!;
    expect(m).toBeDefined();
    const line = text.split('\n')[m.line - 1]!;
    expect(line.slice(m.mask![0], m.mask![1])).toBe("'hunter2-signing-key'");
    expect(normalizeLine(line, m.mask)).not.toContain('hunter2');
    expect(m.message ?? '').not.toContain('hunter2');
  });

  it('analyzes a 5,000-line file in under a second', () => {
    const block = (i: number) =>
      [
        `app.get('/r${i}', async (req, res) => {`,
        `  const id${i} = req.params.id;`,
        `  const rows = await pool.query('SELECT * FROM t WHERE id = $1', [id${i}]);`,
        `  const file = path.join(BASE, path.basename(req.query.f));`,
        `  const data = fs.readFileSync(file, 'utf8');`,
        `  if (rows.length > ${i}) res.redirect('/items/' + id${i});`,
        `  const html = \`<p>\${escapeHtml(data)}</p>\`;`,
        `  el.innerHTML = html;`,
        `  res.send({ ok: true, n: ${i}, token: crypto.randomBytes(16).toString('hex') });`,
        `});`,
      ].join('\n');
    const text = ["const fs = require('fs');", "const path = require('path');", "const crypto = require('crypto');", 'const BASE = "/srv";', ...Array.from({ length: 500 }, (_, i) => block(i))].join('\n');
    expect(text.split('\n').length).toBeGreaterThanOrEqual(5000);
    analyzeFile('src/warm.js', 'eval(x)'); // warm up the parser
    const started = performance.now();
    const r = analyzeFile('src/big.js', text);
    const elapsed = performance.now() - started;
    expect(r.skipped).toBeUndefined();
    expect(r.errors).toBeUndefined();
    expect(elapsed).toBeLessThan(1000);
  });
});
