/**
 * Dockerfile line parser: parser directives (`# escape=`, `# syntax=`), comments, line
 * continuations (with the configured escape character), BuildKit heredocs, and a word
 * splitter for shell-form arguments. Every instruction remembers which physical lines its
 * arguments came from, so a check can point at (and mask) the exact line of a value.
 *
 * Linear in the input: each physical line is visited once.
 */

export interface DockerSegment {
  /** Offset in `args` where this physical line's text starts. */
  start: number;
  /** 1-based line number. */
  line: number;
  /** 0-based column in the physical line where the text starts. */
  col: number;
}

export interface DockerInstruction {
  /** Upper-case keyword (FROM, RUN, USER, …). */
  keyword: string;
  /** Arguments with continuations joined by a space and heredoc bodies by "\n". */
  args: string;
  line: number;
  endLine: number;
  segments: DockerSegment[];
}

export interface DockerWord {
  /** The word with quotes removed and escapes resolved. */
  text: string;
  /** [start, end) offsets of the raw word in `args`. */
  start: number;
  end: number;
}

export interface ParsedDockerfile {
  instructions: DockerInstruction[];
  escape: string;
}

const DIRECTIVE = /^#\s*([a-zA-Z]+)\s*=\s*(\S+)\s*$/;
const KEYWORD = /^([A-Za-z]+)(?=\s|$)/;
const HEREDOC = /<<(-?)(["']?)([A-Za-z_][A-Za-z0-9_]*)\2/g;

export function parseDockerfile(text: string): ParsedDockerfile {
  const lines = text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  let escape = '\\';
  let i = 0;
  // Parser directives: only at the very top, before any comment, blank line or instruction.
  for (; i < lines.length; i++) {
    const m = DIRECTIVE.exec(lines[i]!.trim());
    if (!m) break;
    if (m[1]!.toLowerCase() === 'escape' && (m[2] === '`' || m[2] === '\\')) escape = m[2];
  }
  const instructions: DockerInstruction[] = [];
  const isComment = (l: string) => l.trimStart().startsWith('#');
  const continues = (l: string) => {
    const t = l.trimEnd();
    return t.endsWith(escape) ? t.slice(0, -1) : null;
  };

  while (i < lines.length) {
    const raw = lines[i]!;
    const trimmed = raw.trimStart();
    if (!trimmed || trimmed.startsWith('#')) {
      i++;
      continue;
    }
    const km = KEYWORD.exec(trimmed);
    if (!km) {
      i++;
      continue;
    }
    const keyword = km[1]!.toUpperCase();
    const startLine = i + 1;
    const indent = raw.length - trimmed.length;
    let argCol = indent + km[1]!.length;
    while (argCol < raw.length && (raw[argCol] === ' ' || raw[argCol] === '\t')) argCol++;
    let args = '';
    const segments: DockerSegment[] = [];
    let current = raw.slice(argCol);
    let col = argCol;
    let line = i;
    for (;;) {
      const cut = continues(current);
      segments.push({ start: args.length, line: line + 1, col });
      args += cut ?? current;
      if (cut === null) break;
      // Continuation: skip comment and blank lines, then append the next line.
      line++;
      while (line < lines.length && (isComment(lines[line]!) || !lines[line]!.trim())) line++;
      if (line >= lines.length) break;
      args += ' ';
      current = lines[line]!;
      col = 0;
    }
    i = line + 1;
    // BuildKit heredocs (RUN <<EOF … EOF): the body belongs to the instruction.
    if (args.includes('<<')) {
      HEREDOC.lastIndex = 0;
      const words = [...args.matchAll(HEREDOC)].map((m) => m[3]!);
      for (const word of words) {
        while (i < lines.length) {
          const body = lines[i]!;
          i++;
          if (body.trim() === word) break;
          segments.push({ start: args.length + 1, line: i, col: 0 });
          args += `\n${body}`;
        }
      }
    }
    instructions.push({ keyword, args, line: startLine, endLine: Math.max(startLine, i), segments });
  }
  return { instructions, escape };
}

/** Map an offset in `args` back to its 1-based line and 0-based column. */
export function locate(ins: DockerInstruction, offset: number): { line: number; col: number } {
  let seg = ins.segments[0]!;
  for (const s of ins.segments) {
    if (s.start > offset) break;
    seg = s;
  }
  return { line: seg.line, col: seg.col + (offset - seg.start) };
}

/** Split shell-form arguments into words, honouring quotes and the escape character. */
export function splitWords(args: string, escape = '\\'): DockerWord[] {
  const words: DockerWord[] = [];
  let i = 0;
  const n = args.length;
  while (i < n) {
    while (i < n && /\s/.test(args[i]!)) i++;
    if (i >= n) break;
    const start = i;
    let text = '';
    let quote: string | null = null;
    while (i < n) {
      const c = args[i]!;
      if (quote) {
        if (c === quote) quote = null;
        else if (c === escape && quote === '"' && i + 1 < n) text += args[++i];
        else text += c;
      } else if (/\s/.test(c)) break;
      else if (c === '"' || c === "'") quote = c;
      else if (c === escape && i + 1 < n) text += args[++i];
      else text += c;
      i++;
    }
    words.push({ text, start, end: i });
  }
  return words;
}

/** Parse JSON (exec) form `["a", "b"]`; null when the arguments are shell form. */
export function jsonForm(args: string): string[] | null {
  const t = args.trim();
  if (!t.startsWith('[')) return null;
  try {
    const v: unknown = JSON.parse(t);
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null;
  } catch {
    return null;
  }
}
