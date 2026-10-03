# What Athena checks

<!-- Generated from the rule registries by `npm run docs:coverage`. Do not edit by hand. -->

Athena covers check categories similar to those of tools such as SonarQube and CodeRabbit, but it is not equivalent to them and does not claim to be. Every scan also prints its own coverage: which engines ran, which files they skipped and why, and which categories nothing covered.

## Summary

| Category | Built-in engine | Optional external engines (used when installed) |
| --- | --- | --- |
| Secrets | `athena-secrets`: 19 patterns | Gitleaks, Trivy |
| Vulnerable dependencies | Ecosystem audit tools: npm, pnpm, pip-audit, govulncheck, cargo audit, composer audit | OSV-Scanner, Trivy |
| Code (SAST) | `athena-sast`: 0 rules for JavaScript, TypeScript, Python, Go, Java, PHP, Ruby | Semgrep (local config only) |
| Infrastructure as code | See [Infrastructure as code](#infrastructure-as-code) | Trivy (misconfiguration) |
| Change review | `athena-review`: 14 checks on a diff | — |
| Licences, SBOM, maintainability | Not yet (planned for 0.7.0) | — |

## Static analysis (SAST)

JavaScript and TypeScript rules run on a syntax tree with scope resolution and local data flow inside one function (sources such as `req.query`, `process.argv` or `location.hash` reaching a sink). Python, Go, Java, PHP and Ruby rules are linear patterns applied to code whose comments and string contents are masked first.

Confidence: **high** when the dangerous input is used directly in the sink; **medium** when it reaches the sink through local variables, or the pattern is unambiguous; **low** results are shown as *Potential* (worth a look, not a confirmed problem).

**Not covered:** data flow across functions or files, framework-specific sanitizers, and languages not listed below. These checks complement a full SAST product; they do not replace one.

### JavaScript and TypeScript (0)

No rules yet.

### Python (0)

No rules yet.

### Go (0)

No rules yet.

### Java (0)

No rules yet.

### PHP (0)

No rules yet.

### Ruby (0)

No rules yet.

## Infrastructure as code

Not covered by a built-in engine in this version. Trivy reports misconfigurations when it is installed.

## Secrets

19 patterns for known credential formats, plus two keyword heuristics whose findings are *Potential*. Values are never stored or printed; fingerprints hash the line with the value masked. Gitignored, binary, oversized, minified and lock files are not scanned.

## Change review

- `review/api` — API surface changed
- `review/auth` — Authentication or authorization code changed
- `review/database` — Database schema or migrations changed
- `review/dependencies` — New dependencies
- `review/env-file` — Environment file in the change
- `review/invalid-suppression` — Inline suppression with no valid rule id
- `review/knowledge` — Project knowledge out of date
- `review/large-files` — Large files added
- `review/leftovers` — TODO/FIXME or debug statements added
- `review/policy-weakened` — Security policy changed on this branch
- `review/skipped` — Changed files not checked
- `review/suppression-without-reason` — Inline suppression without a reason
- `review/tests` — Source changed without tests
- `review/vulnerabilities` — Known vulnerable dependencies

## External engines

- **Semgrep** runs only with a local configuration (`.semgrep.yml`, `.semgrep/`); Athena never downloads rule packs.
- **Gitleaks** runs with `--redact`; Athena never copies the secret, the match or the line into a finding.
- **Trivy** filesystem scan (vulnerabilities, misconfigurations, secrets). With `--offline` or `external.network: "deny"` in the policy it uses only its cached database.
- **OSV-Scanner** source scan.

A tool that is not installed is reported as *unavailable*, never as "no findings". Findings that several engines report are merged and list every engine.
