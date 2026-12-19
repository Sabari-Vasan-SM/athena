# Migrating from 0.2.x to 1.0.0

## 1. AI Trust Boundary (`0.2.1+`)
- `ai.baseUrl` and `ai.consent` in the committed `.athena/config.json` are **ignored** so a malicious repository cannot exfiltrate API keys or knowledge.
- Move them to environment variables (`ATHENA_AI_BASE_URL`, `ATHENA_AI_CONSENT=1`), `.athena/local.json` (gitignored), or your user config (`~/.config/athena/config.json` / `%APPDATA%\athena\config.json`).

## 2. State & Cache (`0.3.0+`)
- `state.json` schema v2 moves the file index to `.athena/cache/v1/files.json` (gitignored). Existing v1 `state.json` files are migrated automatically on first run.
- If you use the pre-commit hook, re-run `athena git-hook install` so it uses `athena sync --check --staged`.

## 3. Agent Memory (`0.4.0+`)
- Run `athena analyze` (or `athena agents add <agent>`) to refresh agent instructions with `recall` and `remember`.
- Agent-written entries in `.athena/memory/*.md` are `unreviewed` (`INFERRED`) until confirmed by a developer (`athena memory review` or the web UI).

## 4. Unified Findings, SAST, IaC, Licenses & SBOM (`0.5.0` – `0.7.0`)
- Use `athena scan` for unified findings, policy/baseline/triage, SARIF 2.1.0, and quality gates.
- `athena review --base <ref>` exits with code `2` when `<ref>` cannot be resolved or lacks a merge base (CI workflows should check out with `fetch-depth: 0`).
- Use `athena sbom --format cyclonedx|spdx` to generate deterministic SBOMs from lockfiles.
