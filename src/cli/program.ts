import { Command, Option } from 'commander';
import { ATHENA_VERSION } from '../services/version.js';
import { AthenaError, EXIT } from '../services/errors.js';
import * as ui from './ui/term.js';
import type { GlobalOptions } from './context.js';

const controller = new AbortController();
let interrupted = false;

function onSignal(): void {
  if (interrupted) process.exit(EXIT.INTERRUPTED); // second Ctrl+C: exit immediately
  interrupted = true;
  controller.abort(new Error('Interrupted'));
  if (process.stdout.isTTY) process.stdout.write('\x1b[?25h');
  if (!ui.isJson()) process.stderr.write(`\n${ui.c.yellow('Interrupted.')} ${ui.dim(ui.getInterruptMessage())}\n`);
}
// `athena … | head` closes stdout early; exit quietly instead of crashing on EPIPE.
process.stdout.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') {
    if (process.env.ATHENA_DEBUG) process.stderr.write('athena: stdout was closed by the reader (EPIPE); exiting quietly\n');
    process.exit(0);
  }
  throw err;
});
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);

const PLANNED: Array<{ name: string; description: string; phase: number }> = [
];

function globals(cmd: Command): GlobalOptions {
  return cmd.optsWithGlobals() as GlobalOptions;
}

function run<A extends unknown[]>(fn: (...args: A) => Promise<void | number>) {
  return async (...args: A) => {
    const cmd = args[args.length - 1] as Command;
    const g = globals(cmd);
    ui.setOutputMode({ json: g.json, quiet: g.quiet });
    const code = await fn(...args);
    if (typeof code === 'number') process.exitCode = code;
  };
}

export function buildProgram(): Command {
  const program = new Command();
  program
    .name('athena')
    .description('Athena — local-first project intelligence for AI coding agents')
    .version(ATHENA_VERSION, '-v, --version', 'Print the Athena version')
    .addOption(new Option('-C, --cwd <dir>', 'Run as if started in <dir>'))
    .option('--json', 'Machine-readable JSON output')
    .option('-q, --quiet', 'Only print warnings, errors and results')
    .option('--no-color', 'Disable colors (also respects NO_COLOR)')
    .showHelpAfterError('(run `athena --help` for usage)')
    .configureHelp({ sortSubcommands: false });

  program
    .command('init')
    .description('Analyze the project and create .athena/ knowledge')
    .option('--agents <list>', 'Agents to configure: comma-separated ids (claude-code, cursor, codex, copilot, gemini-cli, antigravity, windsurf, cline, agents-md), "all" or "none". Default: detected agents + AGENTS.md')
    .option('--no-agents', 'Do not configure any agent integration')
    .option('--dry-run', 'Analyze and show what would be written, without writing')
    .action(
      run(async (cmdOpts: { agents?: string | boolean; dryRun?: boolean }, cmd: Command) => {
        const g = globals(cmd);
        await (await import('./commands/init.js')).initCommand({ ...g, agents: typeof cmdOpts.agents === 'string' ? cmdOpts.agents : undefined, noAgents: cmdOpts.agents === false, dryRun: cmdOpts.dryRun, signal: controller.signal });
      }),
    );

  program
    .command('analyze')
    .description('Re-analyze the project and refresh generated knowledge (developer edits are preserved)')
    .option('--force', 'Regenerate sections even if they were edited by hand')
    .option('--agents <list>', 'Reconfigure these agent integrations')
    .action(run(async (o: { force?: boolean; agents?: string }, cmd: Command) => (await import('./commands/analyze.js')).analyzeCommand({ ...globals(cmd), ...o, signal: controller.signal })));

  program
    .command('sync')
    .description('Review and apply knowledge updates for changes since the last analysis')
    .option('-y, --yes', 'Apply without asking')
    .option('--dry-run', 'Show the plan without writing')
    .option('--check', 'Exit with code 1 if knowledge is out of date (for CI/hooks)')
    .option('--staged', 'With --check: check the staged knowledge against the staged code (the index), ignoring untracked and unstaged changes')
    .option('--diff', 'Print full diffs of proposed document changes')
    .option('--force', 'Also regenerate sections that were edited by hand')
    .action(run(async (o: { yes?: boolean; dryRun?: boolean; check?: boolean; staged?: boolean; diff?: boolean; force?: boolean }, cmd: Command) => (await import('./commands/sync.js')).syncCommand({ ...globals(cmd), ...o, signal: controller.signal })));

  program
    .command('watch')
    .description('Watch the project and propose knowledge updates as files change')
    .option('--auto-apply', 'Apply updates automatically instead of proposing them')
    .option('--debounce <ms>', 'Quiet period before checking changes (default 1500)')
    .action(run(async (o: { autoApply?: boolean; debounce?: string }, cmd: Command) => (await import('./commands/watch.js')).watchCommand({ ...globals(cmd), ...o, signal: controller.signal })));

  program
    .command('context <task>')
    .description('Show which knowledge an agent should read for a task (deterministic)')
    .option('--full', 'Print the full context an agent would receive')
    .option('--max-chars <n>', 'Character budget for selected sections')
    .action(run(async (task: string, o: { full?: boolean; maxChars?: string }, cmd: Command) => (await import('./commands/context.js')).contextCommand(task, { ...globals(cmd), ...o, signal: controller.signal })));

  program
    .command('graph')
    .description('Inspect the project graph (packages, files, routes, entities and their relationships)')
    .option('--build', 'Rebuild the graph from the current code')
    .option('--node <id>', 'Show one node and its relationships')
    .option('--kind <kind>', 'Filter by node kind (package, file, route, entity, framework, command, infra)')
    .option('--search <term>', 'Filter nodes by name or path')
    .action(run(async (o: { build?: boolean; node?: string; kind?: string; search?: string }, cmd: Command) => (await import('./commands/context.js')).graphCommand({ ...globals(cmd), ...o, signal: controller.signal })));

  program
    .command('architecture')
    .description('Summarize the project graph')
    .action(run(async (_o: unknown, cmd: Command) => (await import('./commands/context.js')).architectureCommand({ ...globals(cmd), signal: controller.signal })));

  program
    .command('mcp')
    .description('Serve Athena project intelligence over MCP (stdio) for AI agents')
    .option('--allow-write', 'Permit the update_knowledge tool to apply changes (read-only by default)')
    .option('--no-memory-write', 'Disable the remember tool (agents cannot record unreviewed memories)')
    .action(run(async (o: { allowWrite?: boolean; memoryWrite?: boolean }, cmd: Command) => (await import('./commands/mcp.js')).mcpCommand({ ...globals(cmd), ...o, signal: controller.signal })));

  const ai = program.command('ai').description('Optional AI provider integration (never required)');
  ai.command('status', { isDefault: true }).description('Show configured and available AI providers').action(run(async (_o: unknown, cmd: Command) => (await import('./commands/ai.js')).aiStatusCommand(globals(cmd))));
  ai.command('enrich')
    .description('Ask the configured provider for INFERRED suggestions based on your knowledge documents')
    .option('--docs <list>', 'Documents to send (default: project,architecture,database,api)')
    .option('--consent', 'Consent to sending redacted knowledge to a remote provider for this run')
    .option('--dry-run', 'Show exactly what would be sent, and send nothing')
    .action(run(async (o: { docs?: string; consent?: boolean; dryRun?: boolean }, cmd: Command) => (await import('./commands/ai.js')).aiEnrichCommand({ ...globals(cmd), ...o, signal: controller.signal })));

  program
    .command('security')
    .description('Scan dependencies with the audit tools installed for this project, and report secret findings')
    .option('--no-audit', 'Skip dependency audits (report secrets only)')
    .option('--fail-on <severity>', 'Exit 1 when a finding at or above this severity exists (critical, high, moderate, low)')
    .option('--last', 'Show the last scan instead of running a new one')
    .option('--unrated <policy>', 'With --fail-on: "fail" (default) also fails on findings the tool did not rate (pip-audit, govulncheck); "warn" only reports them', 'fail')
    .action(run(async (o: { audit?: boolean; failOn?: string; last?: boolean; unrated?: string }, cmd: Command) => (await import('./commands/security.js')).securityCommand({ ...globals(cmd), noAudit: o.audit === false, failOn: o.failOn, unrated: o.unrated, last: o.last, signal: controller.signal })));

  const scanCmds = () => import('./commands/scan.js');
  program
    .command('scan')
    .description('Scan for secrets, vulnerable dependencies, code (SAST) and infrastructure (IaC) issues, plus review checks on a change; apply the policy, baseline and triage; evaluate the quality gate')
    .option('--only <scanners>', 'Comma-separated: secrets, deps, sast, iac, licenses, quality, external, review (default: all but review; review is added when scanning a change)')
    .option('--base <ref>', 'Scan the changes since this ref (merge-base..HEAD, like a pull request)')
    .option('--staged', 'Scan what is staged for commit')
    .option('--changed', 'Scan working-tree changes')
    .option('-f, --format <format>', 'text, json, markdown, github or sarif')
    .option('-o, --output <file>', 'Write the report to a file')
    .option('--fail-on <severity>', 'Override the gate threshold: critical, high, medium, low, info')
    .option('--min-confidence <level>', 'Override the gate confidence: high, medium, low')
    .option('--unrated <policy>', 'Override how unrated findings affect the gate: fail or warn')
    .option('--no-baseline', 'Ignore .athena/baseline.json (every finding counts as new)')
    .option('--policy-from <ref>', 'Use the policy, baseline and triage committed at this ref, and report changes to them (CI)')
    .option('--offline', 'Do not contact the network (dependency audits are skipped and reported as skipped)')
    .option('--include-tests', 'Also analyze test files with SAST rules (skipped by default)')
    .option('--ai-explain', 'Add consent-gated INFERRED AI explanations for medium+ non-secret findings')
    .option('--ai-provider <provider>', 'AI provider override for --ai-explain (anthropic, openai, google, ollama)')
    .option('--no-fail', 'Always exit 0, even when the gate fails')
    .option('--list-rules', 'List the rules Athena knows and exit')
    .action(run(async (o: { only?: string; base?: string; staged?: boolean; changed?: boolean; format?: string; output?: string; failOn?: string; minConfidence?: string; unrated?: string; baseline?: boolean; policyFrom?: string; offline?: boolean; includeTests?: boolean; aiExplain?: boolean; aiProvider?: string; fail?: boolean; listRules?: boolean }, cmd: Command) =>
      (await scanCmds()).scanCommand({ ...globals(cmd), ...o, noBaseline: o.baseline === false, noFail: o.fail === false, signal: controller.signal }),
    ));

  program
    .command('explain <ruleId>')
    .description('Explain a rule: what it detects, why it matters and what to do')
    .action(run(async (ruleId: string, _o: unknown, cmd: Command) => (await scanCmds()).explainCommand(ruleId, globals(cmd))));

  program
    .command('sbom')
    .description('Generate a deterministic Software Bill of Materials (CycloneDX 1.6 or SPDX 2.3)')
    .option('-f, --format <format>', 'cyclonedx or spdx (default: cyclonedx)')
    .option('-o, --output <file>', 'Write the SBOM to a file')
    .action(run(async (o: { format?: string; output?: string }, cmd: Command) =>
      (await import('./commands/sbom.js')).sbomCommand({ ...globals(cmd), ...o, signal: controller.signal }),
    ));

  const baseline = program.command('baseline').description('Record existing findings so only new ones fail the gate (.athena/baseline.json)');
  baseline.command('show', { isDefault: true }).description('Summarize the baseline').action(run(async (_o: unknown, cmd: Command) => (await scanCmds()).baselineShowCommand(globals(cmd))));
  baseline
    .command('create')
    .description('Scan the whole project and baseline every current finding')
    .option('--reason <text>', 'Why these findings are accepted for now')
    .option('--last', 'Use the last full scan instead of scanning again')
    .option('--offline', 'Do not contact the network')
    .option('--force', 'Add to an existing baseline')
    .action(run(async (o: { reason?: string; last?: boolean; offline?: boolean; force?: boolean }, cmd: Command) => (await scanCmds()).baselineCreateCommand({ ...globals(cmd), ...o, signal: controller.signal })));
  baseline
    .command('update')
    .description('Add findings that are not in the baseline yet')
    .option('--reason <text>', 'Why these findings are accepted for now')
    .option('--last', 'Use the last full scan instead of scanning again')
    .option('--offline', 'Do not contact the network')
    .action(run(async (o: { reason?: string; last?: boolean; offline?: boolean }, cmd: Command) => (await scanCmds()).baselineCreateCommand({ ...globals(cmd), ...o, update: true, signal: controller.signal })));
  baseline
    .command('prune')
    .description('Remove entries a full scan no longer reports')
    .option('--last', 'Use the last full scan instead of scanning again')
    .option('--offline', 'Do not contact the network')
    .action(run(async (o: { last?: boolean; offline?: boolean }, cmd: Command) => (await scanCmds()).baselinePruneCommand({ ...globals(cmd), ...o, signal: controller.signal })));

  const findings = program.command('findings').description('Inspect and triage findings from the last scan');
  findings
    .command('list', { isDefault: true })
    .description('List active findings with their fingerprints')
    .option('--status <status>', 'open, baselined, suppressed, excluded, triaged, or a triage decision such as to-review')
    .option('--severity <severity>', 'Only this severity')
    .option('--category <category>', 'Only this category')
    .option('--all', 'Include baselined, suppressed, triaged and excluded findings')
    .action(run(async (o: { status?: string; severity?: string; category?: string; all?: boolean }, cmd: Command) => (await scanCmds()).findingsListCommand({ ...globals(cmd), ...o, signal: controller.signal })));
  findings.command('show <fingerprint>').description('Show one finding (a fingerprint prefix of 6+ characters is enough)').action(run(async (fp: string, _o: unknown, cmd: Command) => (await scanCmds()).findingsShowCommand(fp, { ...globals(cmd), signal: controller.signal })));
  findings
    .command('triage <fingerprint> <status>')
    .description('Record a review decision: safe, false-positive, accepted-risk, fixed, to-review (or "clear")')
    .option('--reason <text>', 'Why (required; committed in .athena/triage.json)')
    .option('--by <name>', 'Who decided')
    .action(run(async (fp: string, status: string, o: { reason?: string; by?: string }, cmd: Command) => (await scanCmds()).findingsTriageCommand(fp, status, { ...globals(cmd), ...o, signal: controller.signal })));

  program
    .command('review')
    .description('Check the current diff for facts worth reviewing, and list the project rules and checklist')
    .option('--base <ref>', 'Compare against this Git ref instead of the working tree')
    .option('--staged', 'Review only what is staged for commit (used by the pre-commit hook)')
    .option('--no-sync', 'Skip the knowledge freshness check')
    .option('--no-fail', 'Always exit 0, even when blockers are found')
    .action(run(async (o: { base?: string; staged?: boolean; sync?: boolean; fail?: boolean }, cmd: Command) => (await import('./commands/review.js')).reviewCommand({ ...globals(cmd), base: o.base, staged: o.staged, noSync: o.sync === false, noFail: o.fail === false, signal: controller.signal })));

  program
    .command('status')
    .description('Show knowledge health and changes since the last analysis')
    .action(run(async (_o: unknown, cmd: Command) => (await import('./commands/status.js')).statusCommand({ ...globals(cmd), signal: controller.signal })));

  program
    .command('doctor')
    .description('Check the Athena installation, project and integrations')
    .action(run(async (_o: unknown, cmd: Command) => (await import('./commands/doctor.js')).doctorCommand(globals(cmd))));

  const rules = program.command('rules').description('List and edit project rules (.athena/rules.md)');
  rules.command('list', { isDefault: true }).description('List rules with their numbers').action(run(async (_o: unknown, cmd: Command) => (await import('./commands/rules.js')).rulesListCommand(globals(cmd))));
  rules.command('add <text>').description('Add a rule').option('-s, --section <name>', 'Section heading', 'General').action(run(async (text: string, o: { section?: string }, cmd: Command) => (await import('./commands/rules.js')).rulesAddCommand(text, { ...globals(cmd), ...o })));
  rules.command('edit <number> <text>').description('Replace the text of a rule').action(run(async (n: string, text: string, _o: unknown, cmd: Command) => (await import('./commands/rules.js')).rulesEditCommand(n, text, globals(cmd))));
  rules.command('enable <number>').description('Enable a rule').action(run(async (n: string, _o: unknown, cmd: Command) => (await import('./commands/rules.js')).rulesEnableCommand(n, globals(cmd))));
  rules.command('disable <number>').description('Disable a rule without deleting it').action(run(async (n: string, _o: unknown, cmd: Command) => (await import('./commands/rules.js')).rulesDisableCommand(n, globals(cmd))));
  rules.command('remove <number>').description('Delete a rule').action(run(async (n: string, _o: unknown, cmd: Command) => (await import('./commands/rules.js')).rulesRemoveCommand(n, globals(cmd))));

  // Project memory: decisions, gotchas, bug causes, conventions… (.athena/memory/, committed).
  const repeat = (value: string, prev: string[] = []) => [...prev, ...value.split(',').map((s) => s.trim()).filter(Boolean)];
  const mem = () => import('./commands/memory.js');
  const memory = program.command('memory').description('Record, review and recall project memory (.athena/memory/)');
  memory
    .command('list', { isDefault: true })
    .description('List memory entries with their label (FACT/INFERRED), status and staleness')
    .option('--kind <kind>', 'Only this kind (decision, gotcha, bug, convention, todo, fact)')
    .option('--status <status>', 'Only this status (unreviewed, confirmed, superseded)')
    .option('--stale', 'Only entries whose linked files changed since')
    .action(run(async (o: { kind?: string; status?: string; stale?: boolean }, cmd: Command) => (await mem()).memoryListCommand({ ...globals(cmd), ...o })));
  memory.command('show <id>').description('Show one entry in full: files, tags, evidence, staleness, warnings').action(run(async (id: string, _o: unknown, cmd: Command) => (await mem()).memoryShowCommand(id, globals(cmd))));
  memory
    .command('add')
    .description('Record a memory as the developer (confirmed, FACT)')
    .option('--kind <kind>', 'decision, gotcha, bug, convention, todo or fact')
    .option('--title <title>', 'One-line summary')
    .option('--details <text>', 'Longer explanation ("-" reads it from stdin)')
    .option('--file <path>', 'Linked project file (repeatable); the entry goes stale when it changes', repeat)
    .option('--tag <tag>', 'Tag (repeatable)', repeat)
    .option('--evidence <text>', 'Where this was observed (commit, issue, test, log)')
    .option('--supersedes <id>', 'Older memory this one replaces')
    .action(run(async (o: { kind?: string; title?: string; details?: string; file?: string[]; tag?: string[]; evidence?: string; supersedes?: string }, cmd: Command) => (await mem()).memoryAddCommand({ ...globals(cmd), ...o })));
  memory.command('search <query>').description('Find entries whose title, details, tags or files contain the text').action(run(async (q: string, _o: unknown, cmd: Command) => (await mem()).memorySearchCommand(q, globals(cmd))));
  memory
    .command('recall <task...>')
    .description('Rank the memory relevant to a task (what an agent would be given), with reasons')
    .option('--file <path>', 'File you are about to work on (repeatable)', repeat)
    .option('--tag <tag>', 'Tag to match (repeatable)', repeat)
    .option('-n, --limit <count>', 'Maximum entries (default 8)')
    .action(run(async (task: string[], o: { file?: string[]; tag?: string[]; limit?: string }, cmd: Command) => (await mem()).memoryRecallCommand(task, { ...globals(cmd), ...o })));
  memory.command('confirm <ids...>').description('Confirm entries as FACT (and re-anchor them to the current files)').action(run(async (ids: string[], _o: unknown, cmd: Command) => (await mem()).memoryConfirmCommand(ids, globals(cmd))));
  memory
    .command('supersede <id>')
    .description('Mark an entry as replaced by a newer one (kept as history)')
    .option('--by <id>', 'The newer memory')
    .action(run(async (id: string, o: { by?: string }, cmd: Command) => (await mem()).memorySupersedeCommand(id, { ...globals(cmd), ...o })));
  memory
    .command('forget <ids...>')
    .description('Delete entries')
    .option('-y, --yes', 'Skip confirmation')
    .action(run(async (ids: string[], o: { yes?: boolean }, cmd: Command) => (await mem()).memoryForgetCommand(ids, { ...globals(cmd), ...o })));
  memory
    .command('edit <id>')
    .description('Change an entry (fields you pass replace the old values)')
    .option('--title <title>', 'New title')
    .option('--details <text>', 'New details ("-" reads them from stdin)')
    .option('--file <path>', 'Linked files (repeatable; replaces the list)', repeat)
    .option('--tag <tag>', 'Tags (repeatable; replaces the list)', repeat)
    .option('--evidence <text>', 'New evidence')
    .action(run(async (id: string, o: { title?: string; details?: string; file?: string[]; tag?: string[]; evidence?: string }, cmd: Command) => (await mem()).memoryEditCommand(id, { ...globals(cmd), ...o })));
  memory.command('stale').description('Entries whose linked files changed since they were recorded or confirmed').action(run(async (_o: unknown, cmd: Command) => (await mem()).memoryStaleCommand(globals(cmd))));
  memory.command('review').description('Walk through unreviewed (agent-written) entries: confirm, forget or skip').action(run(async (_o: unknown, cmd: Command) => (await mem()).memoryReviewCommand(globals(cmd))));

  const agents = program.command('agents').description('Manage AI agent integrations');
  agents.command('list', { isDefault: true }).description('Show supported agents and integration status').action(run(async (_o: unknown, cmd: Command) => (await import('./commands/agents.js')).agentsListCommand(globals(cmd))));
  agents.command('add <agents...>').description('Configure integrations (claude-code, cursor, codex, copilot, gemini-cli, antigravity, windsurf, cline, agents-md, or "all")').action(run(async (names: string[], _o: unknown, cmd: Command) => (await import('./commands/agents.js')).agentsAddCommand(names, globals(cmd))));
  agents.command('remove <agents...>').description('Remove Athena-managed integration files/blocks').action(run(async (names: string[], _o: unknown, cmd: Command) => (await import('./commands/agents.js')).agentsRemoveCommand(names, globals(cmd))));

  const gitHook = program.command('git-hook').description('Install a Git pre-commit hook that blocks commits when knowledge is out of date');
  gitHook.command('status', { isDefault: true }).description('Show whether the Athena pre-commit hook is installed').action(run(async (_o: unknown, cmd: Command) => (await import('./commands/git-hook.js')).gitHookStatusCommand(globals(cmd))));
  gitHook
    .command('install')
    .description('Add the Athena pre-commit hook (existing hooks are kept; Athena adds a marked block)')
    .option('--review', 'Also run `athena review` and block commits with possible secrets or env files')
    .action(run(async (o: { review?: boolean }, cmd: Command) => (await import('./commands/git-hook.js')).gitHookInstallCommand({ ...globals(cmd), review: o.review })));
  gitHook.command('uninstall').description("Remove Athena's pre-commit hook or block").action(run(async (_o: unknown, cmd: Command) => (await import('./commands/git-hook.js')).gitHookUninstallCommand(globals(cmd))));

  program
    .command('open')
    .description('Start (or reuse) the local web UI and open it in your browser')
    .option('-p, --port <port>', 'Port to bind (default: first free port from 7432)')
    .option('--host <host>', 'Interface to bind (default: 127.0.0.1)')
    .option('--allow-remote', 'Allow binding to a non-loopback interface')
    .option('--no-open', 'Do not launch a browser')
    .option('--no-watch', 'Do not watch the project for changes')
    .action(run(async (o: { port?: string; host?: string; open?: boolean; allowRemote?: boolean; watch?: boolean }, cmd: Command) => (await import('./commands/open.js')).openCommand({ ...globals(cmd), ...o, signal: controller.signal })));

  program
    .command('activity')
    .description('Show AI agent activity observed through hooks')
    .option('-n, --limit <count>', 'Number of events to show (default 30)')
    .option('--agent <id>', 'Only show events from this agent')
    .action(run(async (o: { limit?: string; agent?: string }, cmd: Command) => (await import('./commands/activity.js')).activityCommand({ ...globals(cmd), ...o })));

  program
    .command('event')
    .description('Record an agent hook event (called by AI coding agents, reads JSON on stdin)')
    .option('--agent <id>', 'Agent that fired the hook')
    .option('--hook <name>', 'Hook event name')
    .option('--athena-hook', 'Marker used to identify Athena-managed hook entries')
    .option('--verbose-errors', 'Print errors to stderr (hooks stay silent by default)')
    .action(
      run(async (o: { agent?: string; hook?: string; verboseErrors?: boolean }, cmd: Command) => {
        const g = globals(cmd);
        await (await import('./commands/event.js')).eventCommand({ agent: o.agent, hook: o.hook, cwd: g.cwd, verbose: o.verboseErrors });
      }),
    );

  program
    .command('clean')
    .description('Remove .athena/ and Athena agent integrations')
    .option('-y, --yes', 'Skip confirmation')
    .option('--keep-agents', 'Keep agent integration files/blocks')
    .action(run(async (o: { yes?: boolean; keepAgents?: boolean }, cmd: Command) => (await import('./commands/clean.js')).cleanCommand({ ...globals(cmd), ...o })));

  program
    .command('version')
    .description('Print the Athena version')
    .action(run(async (_o: unknown, cmd: Command) => {
      if (globals(cmd).json) ui.json({ version: ATHENA_VERSION, node: process.versions.node, platform: process.platform });
      else ui.line(ATHENA_VERSION);
    }));

  for (const p of PLANNED) {
    program
      .command(p.name)
      .description(`${p.description} ${ui.dim(`(planned — Phase ${p.phase})`)}`)
      .allowUnknownOption()
      .allowExcessArguments()
      .action(
        run(async (_o: unknown, cmd: Command) => {
          if (globals(cmd).json) ui.json({ available: false, command: p.name, plannedPhase: p.phase });
          else ui.line(`${ui.c.yellow('Not available yet')} — \`athena ${p.name}\` is planned for Phase ${p.phase}.`);
          return EXIT.NOT_AVAILABLE;
        }),
      );
  }
  return program;
}

/** Parse `process.argv` and run the command. Command modules are imported only when their command runs. */
export async function main(): Promise<void> {
  const program = buildProgram();
  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    if (process.stdout.isTTY) process.stdout.write('\x1b[?25h');
    if (controller.signal.aborted) {
      process.exitCode = EXIT.INTERRUPTED;
      return;
    }
    if (err instanceof AthenaError) {
      if (ui.isJson()) ui.json({ error: err.message, hint: err.hint });
      else {
        process.stderr.write(`${ui.c.red(`${ui.sym.err} ${err.message}`)}\n`);
        if (err.hint) process.stderr.write(`  ${ui.dim(err.hint)}\n`);
      }
      process.exitCode = err.exitCode;
      return;
    }
    process.stderr.write(`${ui.c.red(`${ui.sym.err} Unexpected error: ${(err as Error).message}`)}\n`);
    if (process.env.ATHENA_DEBUG) process.stderr.write(`${(err as Error).stack}\n`);
    else process.stderr.write(`  ${ui.dim('Set ATHENA_DEBUG=1 for a stack trace. Please report this issue.')}\n`);
    process.exitCode = EXIT.ERROR;
  }
}
