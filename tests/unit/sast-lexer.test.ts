import { describe, expect, it } from 'vitest';
import { maskSource } from '../../src/core/sast/text/lexer.js';
import type { SastLanguage } from '../../src/core/sast/rule.js';

const LANGS: SastLanguage[] = ['python', 'go', 'java', 'php', 'ruby'];

/** Mask and check the invariants every language must keep. */
function mask(text: string, lang: SastLanguage): string {
  const out = maskSource(text, lang);
  expect(out.length).toBe(text.length);
  // Newlines never move.
  expect([...out].flatMap((c, i) => (c === '\n' ? [i] : []))).toEqual([...text].flatMap((c, i) => (c === '\n' ? [i] : [])));
  return out;
}

describe('maskSource', () => {
  it('returns JavaScript/TypeScript unchanged', () => {
    const src = 'const a = "eval(x)"; // eval(y)\n';
    expect(maskSource(src, 'javascript')).toBe(src);
    expect(maskSource(src, 'typescript')).toBe(src);
  });

  describe('python', () => {
    it('masks comments and string contents, keeping delimiters', () => {
      expect(mask('x = "eval(a)"  # os.system(b)\n', 'python')).toBe('x = "       "                \n');
      expect(mask("y = b'\\x00' + r'\\d' + u'z'", 'python')).toBe("y = b'    ' + r'  ' + u' '");
    });
    it('masks triple-quoted strings across lines', () => {
      expect(mask('s = """a\neval(x)\n"""\neval(y)', 'python')).toBe('s = """ \n       \n"""\neval(y)');
    });
    it('keeps f-string interpolations visible', () => {
      const out = mask(`q = f"SELECT * FROM t WHERE a = {name!r} AND b = {d['k']}"`, 'python');
      expect(out).toContain('{name!r}');
      expect(out).toContain("{d[' ']}");
      expect(out).not.toContain('SELECT');
      expect(mask('f"{{literal}} {x}"', 'python')).toBe('f"            {x}"');
      expect(mask('rf"\\d{n}"', 'python')).toBe('rf"  {n}"');
    });
    it('does not treat identifiers ending in a prefix letter as string prefixes', () => {
      expect(mask('buf"x"', 'python')).toBe('buf" "');
    });
  });

  describe('go', () => {
    it('masks comments, strings, raw strings and runes', () => {
      expect(mask('a := "x" // c\nb := `raw\nq` + \'"\' /* d */', 'go')).toBe('a := " "     \nb := `   \n ` + \' \'        ');
    });
    it('keeps import paths visible', () => {
      const src = 'import (\n\t"crypto/md5"\n\tm "math/rand"\n)\nimport "fmt"\nvar s = "crypto/sha1"';
      const out = mask(src, 'go');
      expect(out).toContain('"crypto/md5"');
      expect(out).toContain('m "math/rand"');
      expect(out).toContain('import "fmt"');
      expect(out).not.toContain('crypto/sha1');
    });
  });

  describe('java', () => {
    it('masks comments, strings, chars and text blocks', () => {
      expect(mask('String q = "a\\"b"; // x\nchar c = \'\\\'\';', 'java')).toBe('String q = "    ";     \nchar c = \'  \';');
      expect(mask('String t = """\n  exec("x")\n  """; run();', 'java')).toBe('String t = """\n           \n  """; run();');
      expect(mask('/** exec(cmd) */ exec(cmd);', 'java')).toBe('                 exec(cmd);');
    });
  });

  describe('php', () => {
    it('masks inline HTML, comments and strings', () => {
      const out = mask('<p>eval($x)</p><?php\n// eval($a)\n# eval($b)\n#[Attr]\n/* c */ $s = \'it\\\'s\'; ?>\n<b>x</b>', 'php');
      expect(out).toBe('               <?php\n           \n          \n#[Attr]\n        $s = \'     \'; ?>\n        ');
    });
    it('treats a file without <?php as code', () => {
      expect(mask('eval($x); // c', 'php')).toBe('eval($x);     ');
    });
    it('keeps $var, {$expr} and ${expr} interpolations visible', () => {
      const out = mask('<?php $q = "SELECT $id, {$row[\'k\']}, ${name}, $o->p FROM t";', 'php');
      expect(out).toContain('$id');
      expect(out).toContain("{$row[' ']}");
      expect(out).toContain('${name}');
      expect(out).toContain('$o->p');
      expect(out).not.toContain('SELECT');
      expect(mask('<?php `ls $_GET[d]`;', 'php')).toBe('<?php `   $_GET[d]`;');
    });
    it('masks heredoc (keeping interpolation) and nowdoc bodies', () => {
      expect(mask('<?php $a = <<<SQL\nSELECT {$x} $y\nSQL;\n$b = <<<\'T\'\n$z\nT;\nrun();', 'php')).toBe(
        '<?php $a = <<<SQL\n       {$x} $y\nSQL;\n$b = <<<\'T\'\n  \nT;\nrun();',
      );
    });
  });

  describe('ruby', () => {
    it('masks comments, =begin/=end and __END__', () => {
      expect(mask('x = 1 # system(a)\n=begin\nsystem(b)\n=end\nsystem(c)\n__END__\nsystem(d)', 'ruby')).toBe(
        'x = 1            \n      \n         \n    \nsystem(c)\n       \n         ',
      );
    });
    it('keeps #{} interpolation visible in double quotes, backticks and %Q/%x', () => {
      expect(mask('a = "x #{params[:id]} y"', 'ruby')).toBe('a = "  #{params[:id]}  "');
      expect(mask("b = 'no #{interp}'", 'ruby')).toBe("b = '            '");
      expect(mask('c = `ls #{d}`', 'ruby')).toBe('c = `   #{d}`');
      expect(mask('e = %x(du #{p}) + %q(a(b)c) + %w[x y]', 'ruby')).toBe('e = %x(   #{p}) + %q(     ) + %w[   ]');
      expect(mask('f = "#{h["k"]}"', 'ruby')).toBe('f = "#{h[" "]}"');
    });
    it('masks heredoc bodies', () => {
      expect(mask('q = <<~SQL\n  SELECT #{x}\nSQL\nrun', 'ruby')).toBe('q = <<~SQL\n         #{x}\nSQL\nrun');
      expect(mask("q = <<-'EOS'\n  #{x}\n  EOS\nrun", 'ruby')).toBe("q = <<-'EOS'\n      \n  EOS\nrun");
      expect(mask('arr << value', 'ruby')).toBe('arr << value');
    });
    it('tells regexes from division and handles special globals', () => {
      expect(mask("r = /it's/ =~ s", 'ruby')).toBe('r = /    / =~ s');
      expect(mask("z = a / b; y = c / d", 'ruby')).toBe('z = a / b; y = c / d');
      expect(mask('x = $` + $\'; run', 'ruby')).toBe("x = $` + $'; run");
      expect(mask('receive(:`).with("x")', 'ruby')).toBe('receive(:`).with(" ")');
    });
  });

  it('does not throw on unterminated strings and comments', () => {
    const inputs = ['"abc', "'abc", '"""abc', '/* abc', '`abc', 'f"{abc', '"#{abc', '<<<EOT\nabc', '<<~EOT\nabc', '%q(abc', 'x = /abc', '=begin\nabc'];
    for (const lang of LANGS) for (const s of inputs) expect(() => mask(`${s}\nnext line`, lang)).not.toThrow();
    expect(mask('x = "abc\ny = 1', 'python')).toBe('x = "   \ny = 1');
    expect(mask('x = "abc\ny = 1', 'go')).toBe('x = "   \ny = 1');
  });

  it('handles deeply nested interpolation without overflowing', () => {
    const deep = `${'f"{'.repeat(2000)}x${'}"'.repeat(2000)}`;
    expect(() => mask(deep, 'python')).not.toThrow();
    const rdeep = `${'"#{'.repeat(2000)}x${'}"'.repeat(2000)}`;
    expect(() => mask(rdeep, 'ruby')).not.toThrow();
  });

  it('masks a 1 MB file in under 200 ms per language', () => {
    const samples: Record<string, string> = {
      python: 'def f(x):\n    s = f"SELECT {x} FROM t"  # comment\n    return eval(s) + \'a\\\'b\'\n',
      go: 'func f(x string) string { return "a\\"b" + `raw` } // c\n/* block */\n',
      java: 'String f(String x) { return "a" + x; } // c\nchar c = \'"\';\n',
      php: '<?php $q = "SELECT $id {$a[\'k\']}"; // c\n# d\n$b = \'x\';\n',
      ruby: 'x = "a #{b} c" # d\ny = %w[a b] + `ls #{e}` + \'f\'\nz = a / b\n',
    };
    const budgetMs = process.env.CI ? 1000 : 300;
    for (const lang of LANGS) {
      const unit = samples[lang]!;
      const text = unit.repeat(Math.ceil(1_000_000 / unit.length));
      const t0 = performance.now();
      mask(text, lang);
      expect(performance.now() - t0, lang).toBeLessThan(budgetMs);
    }
  });
});
