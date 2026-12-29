/* Calc's numbers, as shown and as typed. PURE.

   What is shown follows the person's language ("1.234,5" in German). What goes back into the
   expression never does: read as an expression, "1.234" is one and a bit. */

const tidy = (v: number) => (Number.isInteger(v) && Math.abs(v) < 1e15 ? v : Number(v.toPrecision(12)));

export function shownNumber(v: number, locale?: string): string {
  const r = tidy(v);
  if (r !== 0 && (Math.abs(r) < 1e-7 || Math.abs(r) >= 1e15)) return r.toExponential(6);
  return r.toLocaleString(locale, { maximumSignificantDigits: 15 });
}
/** The same number as an expression the parser reads: no grouping, "." for decimals, no "1e+21". */
export function typedNumber(v: number): string {
  const [m, e] = String(tidy(v)).split("e");
  return e ? `(${m}*10^${e.replace("+", "")})` : m;
}

/** Commas as this language uses them: decimals, or groups of three. */
export function plainCommas(src: string, locale?: string): string {
  const comma = (1.5).toLocaleString(locale).includes(",");
  // "1.234,5": the points can only be groups when a comma follows them.
  return comma ? src.replace(/\d{1,3}(?:\.\d{3})+(?=,)/g, (n) => n.replace(/\./g, "")).replace(/,(?=\d)/g, ".") : src.replace(/\d{1,3}(?:,\d{3})+(?![\d,])/g, (n) => n.replace(/,/g, ""));
}

/* Recursive-descent parser: expr → term → factor → power → primary. */
export function evaluate(src: string, locale?: string): number {
  const s = plainCommas(src, locale).replace(/[×x]/g, "*").replace(/[÷]/g, "/").replace(/[−–]/g, "-").replace(/\s+/g, "");
  let i = 0;
  const peek = () => s[i];
  const eat = (c: string) => (s[i] === c ? (i++, true) : false);

  function expr(): number {
    let v = term();
    for (;;) {
      if (eat("+")) v += term();
      else if (eat("-")) v -= term();
      else return v;
    }
  }
  function term(): number {
    let v = power();
    for (;;) {
      if (eat("*")) v *= power();
      else if (eat("/")) {
        const d = power();
        if (d === 0) throw new Error("divide by zero");
        v /= d;
      } else if (eat("%")) v %= power();
      else return v;
    }
  }
  function power(): number {
    const base = unary();
    // Right-associative, so 2^3^2 is 512 rather than 64.
    if (eat("^")) return Math.pow(base, power());
    return base;
  }
  function unary(): number {
    if (eat("-")) return -unary();
    if (eat("+")) return unary();
    return primary();
  }
  function primary(): number {
    if (eat("(")) {
      const v = expr();
      if (!eat(")")) throw new Error("unbalanced parenthesis");
      return v;
    }
    const start = i;
    while (i < s.length && /[0-9.]/.test(s[i])) i++;
    if (start === i) throw new Error(`unexpected "${peek() ?? "end"}"`);
    const n = Number(s.slice(start, i));
    if (Number.isNaN(n)) throw new Error("bad number");
    return n;
  }

  const out = expr();
  if (i !== s.length) throw new Error(`trailing input at ${i}`);
  return out;
}
