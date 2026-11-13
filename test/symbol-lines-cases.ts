/** Expected coordinates transcribed from G222–G236 and their source fixtures. */
export interface RangeCase {
  name: string;
  file: string;
  source: string;
  ranges: readonly (readonly [string, number, number])[];
}
export const RANGE_CASES: RangeCase[] = [
  { name: "G223 inclusive closing brace excludes doc comment", file: "a.ts", source: "/** owns: [[x-f]] */\nexport function f() {\n  return 1;\n}\n", ranges: [["f", 2, 4]] },
  ...["ts", "js"].flatMap(ext => [
    { name: `G224 ${ext} separate one-line docs`, file: `a.${ext}`, source: "/** first */\nexport function first() {\n  return 1;\n}\n/** second */\nexport function second() {}\n", ranges: [["first", 2, 4], ["second", 6, 6]] },
    { name: `G224 ${ext} multiline docs`, file: `a.${ext}`, source: "/**\n * first\n */\nexport function first() {}\n/**\n * second\n */\nexport function second() {}\n", ranges: [["first", 4, 4], ["second", 8, 8]] },
    { name: `G225 ${ext} decorator above export`, file: `a.${ext}`, source: "/** d */\n@Component({ x: 1 })\nexport class A {\n  y = 1;\n}\n", ranges: [["A", 3, 5]] },
    { name: `G225 ${ext} nonexport decorator`, file: `a.${ext}`, source: "/** d */\n@dec\nclass A {\n  y = 1;\n}\n", ranges: [["A", 2, 5]] },
    { name: `G225 ${ext} multiline nonexport decorator`, file: `a.${ext}`, source: "/** d */\n@dec({\n  x: 1\n})\nclass A {\n  y = 1;\n}\n", ranges: [["A", 2, 7]] },
    { name: `G225 ${ext} decorator follows default export`, file: `a.${ext}`, source: "export default @dec class A {}\n", ranges: [["A", 1, 1]] },
    { name: `G225 ${ext} multiline decorator follows default export`, file: `a.${ext}`, source: "export default @dec({\n  x: 1\n}) class A {}\n", ranges: [["A", 1, 3]] },
    { name: `G231 ${ext} one line`, file: `a.${ext}`, source: "export const x = 1;\n", ranges: [["x", 1, 1]] },
    { name: `G232 ${ext} multiline class with method`, file: `a.${ext}`, source: "export class Box {\n  get() {\n    return 1;\n  }\n}\nexport function next() {}\n", ranges: [["Box", 1, 5], ["next", 6, 6]] },
    { name: `G233 ${ext} last duplicate declaration wins`, file: `a.${ext}`, source: "function h() {}\nfunction h() {\n  return 1;\n}\nvar x;\nvar x;\n", ranges: [["h", 2, 4], ["x", 6, 6]] },
  ] as RangeCase[]),
  { name: "G224 Rust doc lines exclude next doc", file: "a.rs", source: "/// first\n/// more\npub fn first() {\n  1;\n}\n/// second\npub fn second() {}\n", ranges: [["first", 3, 5], ["second", 7, 7]] },
  { name: "G224 Swift doc lines exclude next doc", file: "a.swift", source: "/// first\n/// more\nfunc first() {\n  print(1)\n}\n/// second\nfunc second() {}\n", ranges: [["first", 3, 5], ["second", 7, 7]] },
  { name: "G224 Kotlin multiline docs", file: "a.kt", source: "/**\n * first\n */\nfun first() {\n  println(1)\n}\n/** second */\nfun second() = 2\n", ranges: [["first", 4, 6], ["second", 8, 8]] },
  { name: "G224 Kotlin one-line docs", file: "a.kt", source: "/** first */\nfun first() = 1\n/** second */\nfun second() = 2\n", ranges: [["first", 2, 2], ["second", 4, 4]] },
  { name: "G224 Zig doc lines exclude next doc", file: "a.zig", source: "/// first\n/// more\npub fn first() u8 {\n  return 1;\n}\n/// second\npub fn second() void {}\n", ranges: [["first", 3, 5], ["second", 7, 7]] },
  { name: "G224 Elixir doc string and hash comments", file: "a.ex", source: 'defmodule Example do\n  @doc "first"\n  def first() do\n    :ok\n  end\n  # second\n  def second(), do: :ok\n  @doc """\n  third\n  """\n  def third(), do: :ok\nend\n', ranges: [["first", 3, 5], ["second", 7, 7], ["third", 11, 11]] },
  { name: "G226 Rust own-line attribute", file: "a.rs", source: "/// doc\n#[inline]\npub fn f() {\n  1;\n}\n", ranges: [["f", 3, 5]] },
  { name: "G226 Rust same-line attribute is unrecognized", file: "a.rs", source: "#[inline] pub fn f() {}\n", ranges: [] },
  { name: "G226 Swift own-line attribute", file: "a.swift", source: "/// doc\n@discardableResult\npublic func f() -> Int {\n  1\n}\n", ranges: [["f", 3, 5]] },
  { name: "G226 Swift same-line attribute", file: "a.swift", source: "@discardableResult public func f() -> Int { 1 }\n", ranges: [["f", 1, 1]] },
  { name: "G226 Kotlin own-line annotation", file: "a.kt", source: '/** doc */\n@Deprecated("x")\nfun f() {\n  println(1)\n}\n', ranges: [["f", 3, 5]] },
  { name: "G226 Kotlin same-line annotation", file: "a.kt", source: '@Deprecated("x") fun f() = 1\n', ranges: [["f", 1, 1]] },
  { name: "G227 G228 Rust members use own range; module has no node", file: "a.rs", source: "struct Store;\nimpl Store {\n  /// doc\n  fn get(&self) {\n    1;\n  }\n  fn put(&self) {}\n}\nstruct Config;\nimpl Default for Config {\n  fn default() -> Self {\n    Config\n  }\n}\nmod tests {\n  fn helper() {\n    1;\n  }\n}\n", ranges: [["Store", 1, 1], ["Store::get", 4, 6], ["Store::put", 7, 7], ["Config", 9, 9], ["<Config as Default>::default", 11, 13], ["tests::helper", 16, 18]] },
  { name: "G227 G228 Swift member bodies, property, initializer and overloads", file: "a.swift", source: "struct Room {\n  var x = 1\n  init(id: Int) {\n    x = id\n  }\n  /// doc\n  func join(_ id: Int) {\n    print(id)\n  }\n  func join(id: Int) {\n    print(id)\n  }\n}\nfunc next() {}\n", ranges: [["Room", 1, 13], ["Room.x", 2, 2], ["Room.init(id:)", 3, 5], ["Room.join(_:)", 7, 9], ["Room.join(id:)", 10, 12], ["next", 14, 14]] },
  { name: "G227 Rust inline member has own range; module has no node", file: "a.rs", source: "impl Store { fn get(&self) {\n    1\n  } }\nmod tests { fn helper() {} }\n", ranges: [["Store::get", 1, 3], ["tests::helper", 4, 4]] },
  { name: "G227 Swift inline property", file: "a.swift", source: "struct Room { var x = 1 }\n", ranges: [["Room", 1, 1], ["Room.x", 1, 1]] },
  { name: "G231 Rust one line", file: "a.rs", source: "pub struct S;\n", ranges: [["S", 1, 1]] },
  { name: "G231 Swift one line", file: "a.swift", source: "let x = 1\n", ranges: [["x", 1, 1]] },
  { name: "G231 Kotlin one line", file: "a.kt", source: "val x = 1\n", ranges: [["x", 1, 1]] },
  { name: "G231 Zig one line", file: "a.zig", source: "pub const n = 1;\n", ranges: [["n", 1, 1]] },
  { name: "G231 Elixir one line", file: "a.ex", source: "defmodule Example do\n  def f, do: :ok\nend\n", ranges: [["f", 2, 2]] },
  { name: "G232 Rust multiline signature", file: "a.rs", source: "pub fn f(\n  x: i32,\n) -> i32 {\n  x\n}\n", ranges: [["f", 1, 5]] },
  { name: "G232 Zig multiline struct includes semicolon", file: "a.zig", source: "pub const S = struct {\n    x: u8,\n};\n", ranges: [["S", 1, 3]] },
  { name: "G233 Kotlin first overload wins", file: "a.kt", source: "fun f() = 1\nfun f(x: Int) {\n  println(x)\n}\n", ranges: [["f", 1, 1]] },
  { name: "G235 Elixir clauses span intervening blank and comment", file: "a.ex", source: "defmodule Example do\n  def f(0), do: 0\n\n  # more clauses\n  def f(n) do\n    n + 1\n  end\n  def next(), do: :ok\nend\n", ranges: [["f", 2, 7], ["next", 8, 8]] },
  { name: "G235 Elixir additional clause extends range", file: "a.ex", source: "defmodule Example do\n  def f(0), do: 0\n  def f(n) do\n    n + 1\n  end\n\n  def f(:other), do: :ok\nend\n", ranges: [["f", 2, 7]] },
];

/** One fixture per reader for cache and before/after command regression tests. */
export const REGRESSION_FILES = {
  "a.ts": '/** owns: [[x-ts]] */\nexport function ts() {\n  return 1;\n}\nexport function naked() {}\n',
  "a.js": '/** owns: [[x-js]] */\nexport function js() {\n  return 1;\n}\n',
  "a.rs": '/// owns: [[x-rust]]\npub fn rust() {\n  1;\n}\nimpl Store {\n  fn get(&self) {}\n}\n',
  "a.swift": '/// owns: [[x-swift]]\nfunc swift() {\n  print(1)\n}\npublic struct Room {\n  var x = 1\n}\n',
  "a.kt": '/** owns: [[x-kotlin]] */\nfun kotlin() {\n  println(1)\n}\n',
  "a.ex": 'defmodule Example do\n  # owns: [[x-elixir]]\n  def elixir() do\n    :ok\n  end\nend\n',
  "a.zig": '/// owns: [[x-zig]]\npub fn zig() u8 {\n  return 1;\n}\n',
};
export const REGRESSION_RANGES = [
  ["a.ts#ts", 2, 4], ["a.ts#naked", 5, 5], ["a.js#js", 2, 4], ["a.rs#rust", 2, 4], ["a.rs#Store::get", 6, 6],
  ["a.swift#swift", 2, 4], ["a.swift#Room", 5, 7], ["a.swift#Room.x", 6, 6],
  ["a.kt#kotlin", 2, 4], ["a.ex#elixir", 3, 5], ["a.zig#zig", 2, 4],
] as const;
