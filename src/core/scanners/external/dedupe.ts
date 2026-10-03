import { compareFindings, CONFIDENCE_RANK, dedupeFindings, SEVERITY_RANK, type Finding } from '../../findings/finding.js';
import { EXTERNAL_ENGINES } from '../../policy/policy.js';

/**
 * Cross-engine de-duplication, after the exact-fingerprint merge:
 *
 * - Code findings (sast / secret / iac with a file and start line) from different engines
 *   on the same file, within ±2 lines, that share a CWE are one problem.
 * - Package findings with the same ecosystem + package name (+ manifest when both have
 *   one) that share any advisory id or alias (GHSA / CVE / …) are one problem.
 *
 * The primary is the built-in finding when there is one (Athena's own scanners and
 * audits), otherwise the first in report order. It keeps its fingerprint; the others'
 * engines are recorded in `alsoReportedBy`, and the strongest severity / confidence
 * wins. For code findings at most one finding per other engine is absorbed (the closest),
 * so two distinct problems one engine reports side by side are not collapsed; findings
 * from the primary's own engine are never absorbed. Output order is deterministic
 * (compareFindings).
 */

const EXTERNAL = new Set<string>(EXTERNAL_ENGINES);
const isBuiltin = (f: Finding) => !EXTERNAL.has(f.engine.id);
const LINE_WINDOW = 2;

const normName = (ecosystem: string, name: string) => {
  const n = name.toLowerCase();
  return ecosystem === 'python' ? n.replace(/[-_.]+/g, '-') : n;
};

function absorb(primary: Finding, other: Finding): void {
  for (const e of [other.engine.id, ...other.alsoReportedBy]) {
    if (e !== primary.engine.id && !primary.alsoReportedBy.includes(e)) primary.alsoReportedBy.push(e);
  }
  if (SEVERITY_RANK[other.severity] > SEVERITY_RANK[primary.severity]) primary.severity = other.severity;
  if (CONFIDENCE_RANK[other.confidence] > CONFIDENCE_RANK[primary.confidence]) primary.confidence = other.confidence;
  primary.cwe = [...new Set([...primary.cwe, ...other.cwe])].sort();
  primary.owasp = [...new Set([...primary.owasp, ...other.owasp])];
  if (primary.package && other.package) {
    const p = primary.package;
    p.advisoryIds = [...new Set([...p.advisoryIds, ...other.package.advisoryIds])];
    if (!p.fixedIn && other.package.fixedIn) p.fixedIn = other.package.fixedIn;
    if (p.fixAvailable === undefined && other.package.fixAvailable !== undefined) p.fixAvailable = other.package.fixAvailable;
    if (!p.version && other.package.version) p.version = other.package.version;
  }
}

type Matcher = (a: Finding, b: Finding) => number | null; // distance, or null for "not the same problem"

const codeMatch: Matcher = (a, b) => {
  if (!a.location?.startLine || !b.location?.startLine) return null;
  if (a.location.file !== b.location.file) return null;
  const d = Math.abs(a.location.startLine - b.location.startLine);
  if (d > LINE_WINDOW) return null;
  if (!a.cwe.some((c) => b.cwe.includes(c))) return null;
  return d;
};

const packageMatch: Matcher = (a, b) => {
  const pa = a.package;
  const pb = b.package;
  if (!pa || !pb || pa.ecosystem !== pb.ecosystem) return null;
  if (normName(pa.ecosystem, pa.name) !== normName(pb.ecosystem, pb.name)) return null;
  if (pa.manifest && pb.manifest && pa.manifest !== pb.manifest) return null;
  const ids = new Set(pa.advisoryIds.map((x) => x.toUpperCase()));
  if (!pb.advisoryIds.some((x) => ids.has(x.toUpperCase()))) return null;
  return 0;
};

/**
 * `onePerEngine`: absorb at most the closest match per other engine (code findings).
 * Otherwise (packages) absorb every match, repeating until nothing changes, so an alias
 * picked up from one engine (GHSA ↔ CVE) can link a third.
 */
function mergeGroup(items: Finding[], match: Matcher, onePerEngine: boolean): Finding[] {
  // Primaries: built-in first, then report order — deterministic.
  const order = [...items].sort((a, b) => Number(isBuiltin(b)) - Number(isBuiltin(a)) || compareFindings(a, b));
  const consumed = new Set<Finding>();
  const out: Finding[] = [];
  for (const primary of order) {
    if (consumed.has(primary)) continue;
    consumed.add(primary);
    const merged: Finding = { ...primary, alsoReportedBy: [...primary.alsoReportedBy], cwe: [...primary.cwe], owasp: [...primary.owasp], ...(primary.package ? { package: { ...primary.package, advisoryIds: [...primary.package.advisoryIds] } } : {}) };
    if (onePerEngine) {
      const best = new Map<string, { f: Finding; d: number }>();
      for (const other of order) {
        if (consumed.has(other) || other.engine.id === primary.engine.id) continue;
        const d = match(primary, other);
        if (d === null) continue;
        const prev = best.get(other.engine.id);
        if (!prev || d < prev.d) best.set(other.engine.id, { f: other, d });
      }
      for (const engine of [...best.keys()].sort()) {
        const { f } = best.get(engine)!;
        consumed.add(f);
        absorb(merged, f);
      }
    } else {
      for (let changed = true; changed; ) {
        changed = false;
        for (const other of order) {
          if (consumed.has(other) || other.engine.id === primary.engine.id || match(merged, other) === null) continue;
          consumed.add(other);
          absorb(merged, other);
          changed = true;
        }
      }
    }
    merged.alsoReportedBy.sort();
    out.push(merged);
  }
  return out;
}

export function mergeAcrossEngines(findings: Finding[]): Finding[] {
  const exact = dedupeFindings(findings);
  const code: Finding[] = [];
  const pkgs: Finding[] = [];
  const rest: Finding[] = [];
  for (const f of exact) {
    if (f.package && f.category === 'dependency') pkgs.push(f);
    else if (f.location?.startLine && f.cwe.length && (f.category === 'sast' || f.category === 'secret' || f.category === 'iac')) code.push(f);
    else rest.push(f);
  }
  // Group by file / package key first so matching stays cheap on large reports.
  const byKey = <T>(xs: Finding[], key: (f: Finding) => T) => {
    const m = new Map<T, Finding[]>();
    for (const f of xs) {
      const k = key(f);
      const list = m.get(k);
      if (list) list.push(f);
      else m.set(k, [f]);
    }
    return [...m.values()];
  };
  const merged = [
    ...byKey(code, (f) => f.location!.file).flatMap((g) => (g.length > 1 ? mergeGroup(g, codeMatch, true) : g)),
    ...byKey(pkgs, (f) => `${f.package!.ecosystem}\u0000${normName(f.package!.ecosystem, f.package!.name)}`).flatMap((g) => (g.length > 1 ? mergeGroup(g, packageMatch, false) : g)),
    ...rest,
  ];
  return merged.sort(compareFindings);
}
