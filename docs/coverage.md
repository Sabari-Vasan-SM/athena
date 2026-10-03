# What Athena checks

<!-- Generated from the rule registries by `npm run docs:coverage`. Do not edit by hand. -->

Athena covers check categories similar to those of tools such as SonarQube and CodeRabbit, but it is not equivalent to them and does not claim to be. Every scan also prints its own coverage: which engines ran, which files they skipped and why, and which categories nothing covered.

## Summary

| Category | Built-in engine | Optional external engines (used when installed) |
| --- | --- | --- |
| Secrets | `athena-secrets`: 19 patterns | Gitleaks, Trivy |
| Vulnerable dependencies | Ecosystem audit tools: npm, pnpm, pip-audit, govulncheck, cargo audit, composer audit | OSV-Scanner, Trivy |
| Code (SAST) | `athena-sast`: 22 rules for JavaScript, TypeScript, Python, Go, Java, PHP, Ruby | Semgrep (local config only) |
| Infrastructure as code | `athena-iac`: 25 rules for Dockerfiles, Kubernetes, Terraform, GitHub Actions and Compose | Trivy (misconfiguration) |
| Change review | `athena-review`: 14 checks on a diff | — |
| Licences, SBOM, maintainability | Not yet (planned for 0.7.0) | — |

## Static analysis (SAST)

JavaScript and TypeScript rules run on a syntax tree with scope resolution and local data flow inside one function (sources such as `req.query`, `process.argv` or `location.hash` reaching a sink). Python, Go, Java, PHP and Ruby rules are linear patterns applied to code whose comments and string contents are masked first.

Confidence: **high** when the dangerous input is used directly in the sink; **medium** when it reaches the sink through local variables, or the pattern is unambiguous; **low** results are shown as *Potential* (worth a look, not a confirmed problem).

**Not covered:** data flow across functions or files, framework-specific sanitizers, and languages not listed below. These checks complement a full SAST product; they do not replace one.

### JavaScript and TypeScript (22)

| Rule | What it finds | Severity | Default confidence | CWE |
| --- | --- | --- | --- | --- |
| `sast/js/command-injection` | OS command injection | critical | high | CWE-78 |
| `sast/js/cors-credentials-wildcard` | CORS allows any origin with credentials | medium | high | CWE-942, CWE-346 |
| `sast/js/eval` | Dynamic code evaluation | high | high | CWE-95 |
| `sast/js/hardcoded-jwt-secret` | Hardcoded JWT secret | high | high | CWE-798, CWE-321 |
| `sast/js/insecure-cookie` | Cookie without Secure or HttpOnly | medium | high | CWE-614, CWE-1004 |
| `sast/js/insecure-random` | Insecure randomness for a secret value | medium | medium | CWE-338 |
| `sast/js/jwt-none-or-unverified` | JWT accepted without a valid signature | high | high | CWE-347 |
| `sast/js/nosql-injection` | NoSQL injection | high | high | CWE-943 |
| `sast/js/open-redirect` | Open redirect | medium | high | CWE-601 |
| `sast/js/path-traversal` | Path traversal | high | high | CWE-22 |
| `sast/js/prototype-pollution` | Prototype pollution | high | high | CWE-1321 |
| `sast/js/regex-injection` | Regular expression injection | medium | high | CWE-1333, CWE-400 |
| `sast/js/sql-injection` | SQL injection | high | high | CWE-89 |
| `sast/js/ssrf` | Server-side request forgery | high | high | CWE-918 |
| `sast/js/tls-reject-unauthorized` | TLS certificate validation disabled | high | high | CWE-295 |
| `sast/js/unsafe-deserialize` | Unsafe deserialization | high | high | CWE-502, CWE-94 |
| `sast/js/weak-cipher` | Weak or broken cipher | high | high | CWE-327 |
| `sast/js/weak-hash` | Weak hash algorithm | medium | medium | CWE-328, CWE-327 |
| `sast/js/xss-dangerously-set-inner-html` | Unsanitized HTML in dangerouslySetInnerHTML | medium | medium | CWE-79 |
| `sast/js/xss-dom` | DOM-based cross-site scripting | medium | medium | CWE-79 |
| `sast/js/xss-response` | Reflected cross-site scripting | high | high | CWE-79 |
| `sast/js/xxe` | XML external entity (XXE) processing | high | high | CWE-611 |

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

Only literal configuration is evaluated. Values that come from Terraform variables, locals, modules or functions, `${…}` substitutions in Compose and Kubernetes files, and Helm/Go templates are **not evaluated** (counted in each scan's coverage, never guessed). Settings that are merely absent (for example no `allowPrivilegeEscalation`) are not flagged.

| Rule | What it finds | Severity | Default confidence | CWE |
| --- | --- | --- | --- | --- |
| `iac/compose/docker-socket` | Docker socket mounted into a container | high | high | CWE-668 |
| `iac/compose/privileged` | Privileged Compose service | high | high | CWE-250 |
| `iac/docker/add-remote` | ADD downloads a remote file without a checksum | medium | high | CWE-494 |
| `iac/docker/curl-pipe-shell` | Remote script piped into a shell | high | high | CWE-494 |
| `iac/docker/latest-tag` | Base image not pinned to a version | low | high | CWE-1357 |
| `iac/docker/root-user` | Container runs as root | medium | high | CWE-250 |
| `iac/docker/secret-in-env` | Secret baked into the image | high | high | CWE-798 |
| `iac/gha/pull-request-target-checkout` | pull_request_target checks out the pull request’s code | high | medium | CWE-829 |
| `iac/gha/script-injection` | Untrusted input expanded into a script | high | high | CWE-78 |
| `iac/gha/unpinned-action` | Action not pinned to a commit SHA | medium | high | CWE-829 |
| `iac/gha/write-all-permissions` | Workflow grants write-all permissions | medium | high | CWE-272 |
| `iac/k8s/allow-privilege-escalation` | Privilege escalation explicitly allowed | medium | high | CWE-250 |
| `iac/k8s/host-namespaces` | Pod shares host namespaces | high | high | CWE-668 |
| `iac/k8s/host-path` | hostPath volume | medium | high | CWE-668 |
| `iac/k8s/latest-tag` | Container image not pinned to a version | low | high | CWE-1357 |
| `iac/k8s/literal-secret-env` | Secret as a literal environment value | high | high | CWE-798 |
| `iac/k8s/no-resource-limits` | Container without resource limits | low | medium | CWE-770 |
| `iac/k8s/privileged` | Privileged container | high | high | CWE-250 |
| `iac/k8s/run-as-root` | Pod or container configured to run as root | high | high | CWE-250 |
| `iac/terraform/hardcoded-credentials` | Credentials hardcoded in a provider block | critical | high | CWE-798 |
| `iac/terraform/iam-wildcard` | IAM policy allows every action on every resource | high | high | CWE-269 |
| `iac/terraform/open-ingress` | Security group open to the internet | high | high | CWE-284 |
| `iac/terraform/rds-unencrypted` | Database storage encryption disabled | medium | high | CWE-311 |
| `iac/terraform/s3-public` | S3 bucket made public | high | high | CWE-284 |
| `iac/terraform/storage-unencrypted` | Volume encryption disabled | medium | high | CWE-311 |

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
