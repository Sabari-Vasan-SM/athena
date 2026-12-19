import { SAST_LANGUAGES, type SastLanguage, type SastRule } from '../sast/rule.js';
import { SAST_RULES } from '../sast/rules/index.js';
import { SECRET_PATTERNS } from '../security/secrets.js';
import { listRules } from './rules.js';
import { IAC_RULES } from '../iac/rules.js';

/**
 * `docs/coverage.md`, generated from the rule registries so it can't drift from the
 * code (a test fails when the committed file is stale; regenerate with
 * `npm run docs:coverage`). It says what Athena checks and, as plainly, what it doesn't.
 */

const LANGUAGE_NAME: Record<SastLanguage, string> = {
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  python: 'Python',
  go: 'Go',
  java: 'Java',
  php: 'PHP',
  ruby: 'Ruby',
};

const cell = (s: string) => s.replaceAll('|', '\\|').replace(/\s+/g, ' ').trim();

function ruleTable(rules: Array<Pick<SastRule, 'id' | 'title' | 'severity' | 'confidence' | 'cwe'>>): string[] {
  return [
    '| Rule | What it finds | Severity | Default confidence | CWE |',
    '| --- | --- | --- | --- | --- |',
    ...rules.map((r) => `| \`${r.id}\` | ${cell(r.title)} | ${r.severity} | ${r.confidence} | ${r.cwe.join(', ')} |`),
  ];
}

export function renderCoverageMatrix(): string {
  const byLang = new Map<SastLanguage, SastRule[]>();
  for (const r of SAST_RULES) for (const l of r.languages) byLang.set(l, [...(byLang.get(l) ?? []), r]);
  const reviewRules = listRules().filter((r) => r.category === 'review');

  const out: string[] = [
    '# What Athena checks',
    '',
    '<!-- Generated from the rule registries by `npm run docs:coverage`. Do not edit by hand. -->',
    '',
    'Athena covers check categories similar to those of tools such as SonarQube and CodeRabbit, but it is not equivalent to them and does not claim to be. Every scan also prints its own coverage: which engines ran, which files they skipped and why, and which categories nothing covered.',
    '',
    '## Summary',
    '',
    '| Category | Built-in engine | Optional external engines (used when installed) |',
    '| --- | --- | --- |',
    `| Secrets | \`athena-secrets\`: ${SECRET_PATTERNS.length} patterns | Gitleaks, Trivy |`,
    '| Vulnerable dependencies | Ecosystem audit tools: npm, pnpm, pip-audit, govulncheck, cargo audit, composer audit | OSV-Scanner, Trivy |',
    `| Code (SAST) | \`athena-sast\`: ${SAST_RULES.length} rules for ${SAST_LANGUAGES.map((l) => LANGUAGE_NAME[l]).join(', ')} | Semgrep (local config only) |`,
    `| Infrastructure as code | \`athena-iac\`: ${IAC_RULES.length} rules for Dockerfiles, Kubernetes, Terraform, GitHub Actions and Compose | Trivy (misconfiguration) |`,
    `| Change review | \`athena-review\`: ${reviewRules.length} checks on a diff | — |`,
    '| Licences | `athena-licenses`: local-only check against `licenses.deny` / `licenses.warn` | — |',
    '| SBOM | `athena sbom`: deterministic CycloneDX 1.6 and SPDX 2.3 from lockfiles | — |',
    '| Maintainability | `athena-quality`: JS/TS complexity, length and duplicate-block checks (off in default gate) | — |',
    '',
    '## Static analysis (SAST)',
    '',
    'JavaScript and TypeScript rules run on a syntax tree with scope resolution and local data flow inside one function (sources such as `req.query`, `process.argv` or `location.hash` reaching a sink). Python, Go, Java, PHP and Ruby rules are linear patterns applied to code whose comments and string contents are masked first.',
    '',
    'Confidence: **high** when the dangerous input is used directly in the sink; **medium** when it reaches the sink through local variables, or the pattern is unambiguous; **low** results are shown as *Potential* (worth a look, not a confirmed problem).',
    '',
    '**Not covered:** data flow across functions or files, framework-specific sanitizers, and languages not listed below. These checks complement a full SAST product; they do not replace one.',
    '',
  ];
  for (const lang of SAST_LANGUAGES) {
    const rules = (byLang.get(lang) ?? []).sort((a, b) => a.id.localeCompare(b.id));
    if (lang === 'typescript') continue; // shares the JavaScript rules
    out.push(`### ${lang === 'javascript' ? 'JavaScript and TypeScript' : LANGUAGE_NAME[lang]} (${rules.length})`, '');
    out.push(...(rules.length ? ruleTable(rules) : ['No rules yet.']), '');
  }
  out.push(
    '## Infrastructure as code',
    '',
    'Only literal configuration is evaluated. Values that come from Terraform variables, locals, modules or functions, `${…}` substitutions in Compose and Kubernetes files, and Helm/Go templates are **not evaluated** (counted in each scan\'s coverage, never guessed). Settings that are merely absent (for example no `allowPrivilegeEscalation`) are not flagged.',
    '',
    ...ruleTable([...IAC_RULES].sort((a, b) => a.id.localeCompare(b.id))),
    '',
    '## Secrets',
    '',
    `${SECRET_PATTERNS.length} patterns for known credential formats, plus two keyword heuristics whose findings are *Potential*. Values are never stored or printed; fingerprints hash the line with the value masked. Gitignored, binary, oversized, minified and lock files are not scanned.`,
    '',
    '## Change review',
    '',
    ...reviewRules.map((r) => `- \`${r.id}\` — ${cell(r.title)}`),
    '',
    '## External engines',
    '',
    '- **Semgrep** runs only with a local configuration (`.semgrep.yml`, `.semgrep/`); Athena never downloads rule packs.',
    '- **Gitleaks** runs with `--redact`; Athena never copies the secret, the match or the line into a finding.',
    '- **Trivy** filesystem scan (vulnerabilities, misconfigurations, secrets). With `--offline` or `external.network: "deny"` in the policy it uses only its cached database.',
    '- **OSV-Scanner** source scan.',
    '',
    'A tool that is not installed is reported as *unavailable*, never as "no findings". Findings that several engines report are merged and list every engine.',
    '',
  );
  return out.join('\n');
}
