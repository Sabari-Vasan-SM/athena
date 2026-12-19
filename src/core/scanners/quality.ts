import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { CoverageInput, FindingInput } from '../findings/finding.js';
import { codeFingerprint, occurrenceCounter } from '../findings/fingerprint.js';
import { mapLimit, sniffBinary, walkProject } from '../fs/walker.js';
import { TEST_FILE } from '../patterns.js';
import { analyzeJsQuality, QUALITY_THRESHOLDS } from '../quality/complexity.js';
import { findDuplicateBlocks } from '../quality/duplicates.js';
import { languageOf, looksMinified, MAX_SAST_FILE_BYTES } from '../sast/engine.js';
import type { Scanner, ScanContext, ScannerOutput } from './types.js';

export const QUALITY_ENGINE = 'athena-quality';

export async function scanQuality(ctx: ScanContext): Promise<ScannerOutput> {
  const started = Date.now();
  let files = (await walkProject(ctx.root, { config: ctx.config, signal: ctx.signal })).files;
  if (ctx.files) {
    const scope = new Set(ctx.files);
    files = files.filter((f) => scope.has(f.path));
  }

  const skipped = { tooLarge: 0, binary: 0, minified: 0, unreadable: 0, unsupported: 0 };
  let testFiles = 0;

  const candidates = files.filter((f) => {
    const lang = languageOf(f.path);
    if (lang !== 'javascript' && lang !== 'typescript') return false;
    if (!ctx.includeTests && TEST_FILE.test(f.path)) {
      testFiles++;
      return false;
    }
    return true;
  });

  const loaded = await mapLimit(candidates, 16, async (f) => {
    ctx.signal?.throwIfAborted();
    if (f.large || f.size > MAX_SAST_FILE_BYTES) return (skipped.tooLarge++, null);
    if (f.binary) return (skipped.binary++, null);
    let buf: Buffer;
    try {
      buf = await fs.readFile(path.join(ctx.root, f.path));
    } catch {
      return (skipped.unreadable++, null);
    }
    if (sniffBinary(buf)) return (skipped.binary++, null);
    const text = buf.toString('utf8');
    if (looksMinified(text)) return (skipped.minified++, null);
    return { file: f.path, text };
  });

  const validFiles = loaded.filter((x): x is { file: string; text: string } => x !== null);
  const findings: FindingInput[] = [];
  const next = occurrenceCounter();
  let scanned = 0;
  const parseErrors: string[] = [];

  for (const { file, text } of validFiles) {
    const metrics = analyzeJsQuality(file, text);
    if (!metrics) {
      skipped.unsupported++;
      parseErrors.push(file);
      continue;
    }
    scanned++;
    const lines = text.split('\n');

    if (metrics.lines > QUALITY_THRESHOLDS.fileLines.medium) {
      const high = metrics.lines > QUALITY_THRESHOLDS.fileLines.high;
      const lineText = `${file}:lines:${metrics.lines}`;
      findings.push({
        fingerprint: codeFingerprint({ ruleId: 'quality/file-length', file, lineText, occurrence: next('quality/file-length', file, lineText) }),
        ruleId: 'quality/file-length',
        category: 'quality',
        severity: high ? 'medium' : 'low',
        confidence: 'high',
        label: 'DETECTED',
        potential: false,
        title: 'File exceeds recommended line count',
        message: `${file} is ${metrics.lines} lines long (threshold: >${QUALITY_THRESHOLDS.fileLines.medium})`,
        cwe: [],
        owasp: [],
        location: { file, startLine: 1 },
        engine: { id: QUALITY_ENGINE },
        help: { text: 'Split large modules into smaller, single-purpose files.' },
      });
    }

    for (const fn of metrics.functions) {
      const rawLine = lines[fn.line - 1] ?? fn.name;

      if (fn.cyclomatic > QUALITY_THRESHOLDS.cyclomatic.medium) {
        const high = fn.cyclomatic > QUALITY_THRESHOLDS.cyclomatic.high;
        const ruleId = 'quality/cyclomatic-complexity';
        findings.push({
          fingerprint: codeFingerprint({ ruleId, file, lineText: rawLine, occurrence: next(ruleId, file, rawLine) }),
          ruleId,
          category: 'quality',
          severity: high ? 'medium' : 'low',
          confidence: 'high',
          label: 'DETECTED',
          potential: false,
          title: 'High cyclomatic complexity',
          message: `Function ${fn.name} has cyclomatic complexity ${fn.cyclomatic} (threshold: >${QUALITY_THRESHOLDS.cyclomatic.medium}) (${file}:${fn.line})`,
          cwe: [],
          owasp: [],
          location: { file, startLine: fn.line, endLine: fn.endLine },
          engine: { id: QUALITY_ENGINE },
          help: { text: 'Reduce branching by using early returns or extracting helper functions.' },
        });
      }

      if (fn.cognitive > QUALITY_THRESHOLDS.cognitive.medium) {
        const high = fn.cognitive > QUALITY_THRESHOLDS.cognitive.high;
        const ruleId = 'quality/cognitive-complexity';
        findings.push({
          fingerprint: codeFingerprint({ ruleId, file, lineText: rawLine, occurrence: next(ruleId, file, rawLine) }),
          ruleId,
          category: 'quality',
          severity: high ? 'medium' : 'low',
          confidence: 'high',
          label: 'DETECTED',
          potential: false,
          title: 'High cognitive complexity',
          message: `Function ${fn.name} has cognitive complexity ${fn.cognitive} (threshold: >${QUALITY_THRESHOLDS.cognitive.medium}) (${file}:${fn.line})`,
          cwe: [],
          owasp: [],
          location: { file, startLine: fn.line, endLine: fn.endLine },
          engine: { id: QUALITY_ENGINE },
          help: { text: 'Flatten nested control flow and extract cohesive helpers.' },
        });
      }

      if (fn.lines > QUALITY_THRESHOLDS.functionLines.medium) {
        const high = fn.lines > QUALITY_THRESHOLDS.functionLines.high;
        const ruleId = 'quality/function-length';
        findings.push({
          fingerprint: codeFingerprint({ ruleId, file, lineText: rawLine, occurrence: next(ruleId, file, rawLine) }),
          ruleId,
          category: 'quality',
          severity: high ? 'medium' : 'low',
          confidence: 'high',
          label: 'DETECTED',
          potential: false,
          title: 'Function exceeds recommended length',
          message: `Function ${fn.name} is ${fn.lines} lines long (threshold: >${QUALITY_THRESHOLDS.functionLines.medium}) (${file}:${fn.line})`,
          cwe: [],
          owasp: [],
          location: { file, startLine: fn.line, endLine: fn.endLine },
          engine: { id: QUALITY_ENGINE },
          help: { text: 'Break long functions into smaller, single-purpose functions.' },
        });
      }
    }
  }

  const dupes = findDuplicateBlocks(validFiles);
  for (const b of dupes.blocks) {
    const ruleId = 'quality/duplicate-block';
    const keyLine = `${b.fileA}:${b.startLineA}-${b.endLineA}:${b.fileB}:${b.startLineB}-${b.endLineB}`;
    findings.push({
      fingerprint: codeFingerprint({ ruleId, file: b.fileA, lineText: keyLine, occurrence: next(ruleId, b.fileA, keyLine) }),
      ruleId,
      category: 'quality',
      severity: 'low',
      confidence: 'medium',
      label: 'DETECTED',
      potential: false,
      title: 'Duplicate code block',
      message: `${b.tokens} duplicated tokens between ${b.fileA}:${b.startLineA}-${b.endLineA} and ${b.fileB}:${b.startLineB}-${b.endLineB}`,
      cwe: [],
      owasp: [],
      location: { file: b.fileA, startLine: b.startLineA, endLine: b.endLineA },
      engine: { id: QUALITY_ENGINE },
      help: { text: 'Extract the repeated logic into a shared helper.' },
    });
  }

  const notes: string[] = [
    `thresholds: cyclomatic >${QUALITY_THRESHOLDS.cyclomatic.medium}, cognitive >${QUALITY_THRESHOLDS.cognitive.medium}, function >${QUALITY_THRESHOLDS.functionLines.medium} lines, file >${QUALITY_THRESHOLDS.fileLines.medium} lines, duplicates ≥${QUALITY_THRESHOLDS.duplicateTokens} tokens`,
  ];
  if (testFiles) notes.push(`${testFiles} test file(s) not analyzed`);
  if (parseErrors.length) notes.push(`${parseErrors.length} file(s) could not be parsed`);
  if (dupes.truncated) notes.push('duplicate check truncated at token memory cap');
  notes.push('off in default gate (enable by adding "quality" to policy.gate.categories)');

  const coverage: CoverageInput = {
    engine: QUALITY_ENGINE,
    category: 'quality',
    status: 'ok',
    reason: notes.join('; '),
    languages: scanned ? ['javascript', 'typescript'] : [],
    filesScanned: scanned,
    filesSkipped: skipped,
    network: false,
    durationMs: Date.now() - started,
  };
  return { findings, coverage: [coverage] };
}

export const qualityScanner: Scanner = {
  id: QUALITY_ENGINE,
  category: 'quality',
  title: 'Maintainability (JS/TS complexity & duplicates)',
  run: (ctx) => scanQuality(ctx),
};
