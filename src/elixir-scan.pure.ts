/**
 * module: [[memod-extract-elixir]]
 * boundary: pure
 * imports: none
 * decided: Elixir has its own scan, apart from the brace scan of Rust and Swift, because its blocks are `do ... end` words, its comments start with `#`, and its literals are sigils and heredocs
 */

/** A `do ... end` or `fn ... end` block. */
export interface Frame {
  /** `block` for a function body, an `fn`, an `if`, and for a module whose name is not a plain alias. */
  readonly kind: "module" | "protocol" | "impl" | "block";
  /** The full module name; for an `impl`, the protocol and its `for:` type. Empty for a `block`. */
  readonly name: string;
  /** The frame around it; -1 at the top of the file. */
  readonly parent: number;
  /** The index of the `end` that closes it, or the source length. */
  end: number;
}

export interface ElixirScan {
  /** The source with literal and comment text blanked to spaces. */
  readonly code: string;
  /** Per character: 1 in a string, charlist, heredoc, sigil or char literal. */
  readonly literal: Uint8Array;
  /** Per character: 1 in a `#` comment. */
  readonly comment: Uint8Array;
  /** Per character: the innermost frame, -1 outside every frame. A `do` belongs to the frame around it, and so does its `end`. */
  readonly frame: Int32Array;
  /** Per character: the count of open `(`, `[` and `{` before it. */
  readonly bracket: Int32Array;
  readonly frames: readonly Frame[];
}

const SIGIL = /~(?:[a-z]|[A-Z][A-Z0-9]*)("""|'''|["'/|(\[{<])/y;
const CLOSER: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}", "<": ">" };

/** The index after the `}` of the interpolation whose `{` is at `open`; a literal inside it is skipped as a whole. */
function interpolationEnd(source: string, open: number): number {
  let depth = 0;
  for (let k = open; k < source.length; k++) {
    const inner = literalEnd(source, k);
    if (inner !== undefined) k = inner - 1;
    else if (source[k] === "{") depth++;
    else if (source[k] === "}" && --depth === 0) return k + 1;
  }
  return source.length;
}

/** The index after the first `close` at or after `from` that no backslash escapes. */
function quotedEnd(source: string, from: number, close: string, interpolates: boolean): number {
  let k = from;
  while (k < source.length) {
    if (source.startsWith(close, k)) return k + close.length;
    if (source[k] === "\\") k += 2;
    else if (interpolates && source[k] === "#" && source[k + 1] === "{") k = interpolationEnd(source, k + 1);
    else k++;
  }
  return source.length;
}

/**
 * owns: [[memod-extract-elixir]]
 * post: the index after the literal that starts at `at`: a string or charlist, a heredoc, a sigil with its modifiers, or a char literal (`?a`, `?\n`); undefined when none starts there.
 * post: an interpolation `#{...}` in a string, a heredoc or a lowercase sigil is part of the literal, with the literals inside it; an uppercase sigil has none.
 * post: a `?` after a name character (`valid?`) starts no literal; an unterminated literal ends at the end of the source.
 */
export function literalEnd(source: string, at: number): number | undefined {
  const c = source[at];
  if (c === '"' || c === "'") {
    const close = source.startsWith(c.repeat(3), at) ? c.repeat(3) : c;
    return quotedEnd(source, at + close.length, close, true);
  }
  if (c === "~") {
    SIGIL.lastIndex = at;
    const m = SIGIL.exec(source);
    if (m === null) return undefined;
    let end = quotedEnd(source, at + m[0].length, CLOSER[m[1]!] ?? m[1]!, /[a-z]/.test(source[at + 1]!));
    while (/[A-Za-z]/.test(source[end] ?? "")) end++;
    return end;
  }
  if (c === "?" && !/[A-Za-z0-9_?!]/.test(source[at - 1] ?? "")) {
    const next = source[at + 1];
    if (next === undefined || /\s/.test(next)) return undefined;
    return Math.min(source.length, at + (next === "\\" ? 3 : 2));
  }
  return undefined;
}

const TOKEN = /(?<![\w.:@?!])(?:defmodule|defprotocol|defimpl|do|fn|end)(?![\w?!:])|[()[\]{}]/g;
const MODULE_NAME = /^def\w+\s+([A-Z]\w*(?:\.[A-Z]\w*)*)(?![\w.])/;
const IMPL_FOR = /(?<![\w.])for:\s*([A-Z]\w*(?:\.[A-Z]\w*)*)/;

/**
 * owns: [[memod-extract-elixir]]
 * post: `code` has the length and line breaks of `source`; `literal` and `comment` mark each character of a literal or a `#` comment, and `code` holds a space there.
 * post: `do` and `fn` open a frame and `end` closes one; `do:`, `end:`, `:do`, `x.end` and longer names open and close nothing. An `end` with no open frame is ignored; a frame with no `end` closes at the end of the source.
 * post: the `do` after `defmodule`, `defprotocol` or `defimpl` opens a frame of that kind; a module in a module has its parent's name in front. A module whose name is not a plain alias (`unquote(name)`) is a `block`.
 * post: the scan never throws.
 */
export function scanElixir(source: string): ElixirScan {
  const chars = source.split("");
  const literal = new Uint8Array(source.length + 1);
  const comment = new Uint8Array(source.length + 1);
  for (let i = 0; i < source.length; ) {
    let end: number | undefined;
    let mark = literal;
    if (source[i] === "#") {
      const nl = source.indexOf("\n", i);
      end = nl < 0 ? source.length : nl;
      mark = comment;
    } else end = literalEnd(source, i);
    if (end === undefined) i++;
    else
      for (const stop = Math.max(end, i + 1); i < stop; i++) {
        mark[i] = 1;
        if (chars[i] !== "\n") chars[i] = " ";
      }
  }
  const code = chars.join("");

  const frame = new Int32Array(source.length + 1);
  const bracket = new Int32Array(source.length + 1);
  const frames: Frame[] = [];
  let current = -1;
  let round = 0;
  let at = 0;
  let pending: { readonly kind: Frame["kind"]; readonly from: number } | undefined;
  const fill = (to: number) => {
    for (; at < to; at++) {
      frame[at] = current;
      bracket[at] = round;
    }
  };
  for (const m of code.matchAll(TOKEN)) {
    const token = m[0];
    if (token === "(" || token === "[" || token === "{") {
      fill(m.index + 1);
      round++;
    } else if (token === ")" || token === "]" || token === "}") {
      fill(m.index + 1);
      round = Math.max(0, round - 1);
    } else if (token === "end") {
      fill(m.index);
      if (current >= 0) {
        frames[current]!.end = m.index;
        current = frames[current]!.parent;
      }
    } else if (token === "do" || token === "fn") {
      fill(m.index + token.length);
      let made: Frame = { kind: "block", name: "", parent: current, end: source.length };
      if (token === "do" && pending !== undefined) {
        const head = code.slice(pending.from, m.index);
        const name = MODULE_NAME.exec(head)?.[1];
        let outer = current;
        while (outer >= 0 && frames[outer]!.kind === "block") outer = frames[outer]!.parent;
        const prefix = outer >= 0 && frames[outer]!.kind !== "impl" ? `${frames[outer]!.name}.` : "";
        const type = IMPL_FOR.exec(head)?.[1];
        if (name !== undefined)
          made =
            pending.kind === "impl"
              ? { ...made, kind: "impl", name: type === undefined ? name : `${name}.${type}` }
              : { ...made, kind: pending.kind, name: prefix + name };
        pending = undefined;
      }
      frames.push(made);
      current = frames.length - 1;
    } else pending = { kind: token === "defmodule" ? "module" : token === "defprotocol" ? "protocol" : "impl", from: m.index };
  }
  fill(source.length + 1);
  return { code, literal, comment, frame, bracket, frames };
}

const TRAILING = /(?:[,=+\-*/|&.\\<]|[|<\-=]>|::|(?<![\w.:])(?:and|or|not|when|in))$/;
const LEADING = /^(?:\|>|\|\||\||&&|<>|\+\+|--|::|=>|(?:when|and|or|in)(?![\w?!:])|do:|else:)/;

/**
 * owns: [[memod-extract-elixir]]
 * pre: `start` is the first character of a statement.
 * post: the index of the line break that ends the statement, or the end of its frame or of the source: the first line break outside a literal where the frame and the bracket count are those of `start`, the line does not end with an operator or a comma, and the next code line does not start with a binary operator, `when`, `do:` or `else:`.
 */
export function statementEnd(scan: ElixirScan, start: number): number {
  const { code, literal, frame, bracket, frames } = scan;
  const limit = frame[start]! >= 0 ? frames[frame[start]!]!.end : code.length;
  for (let nl = code.indexOf("\n", start); nl >= 0 && nl < limit; nl = code.indexOf("\n", nl + 1)) {
    if (literal[nl] === 1 || frame[nl] !== frame[start] || bracket[nl] !== bracket[start]) continue;
    let last = nl - 1; // the last character of the line that is not a space or in a comment
    while (last >= start && (scan.comment[last] === 1 || /\s/.test(code[last]!)) && literal[last] === 0) last--;
    if (literal[last] === 0 && TRAILING.test(code.slice(code.lastIndexOf("\n", last) + 1, last + 1))) continue;
    let next = nl + 1;
    while (next < code.length && /\s/.test(code[next]!)) next++;
    if (LEADING.test(code.slice(next, next + 6))) continue;
    return nl;
  }
  return limit;
}
