# Rust reader: failure list

The Rust reader turns one `.rs` file into the same `Extracted` record as the
TypeScript reader, so every lint, report and view rule applies to Rust too.
Each item is a way the reader can fail. An independent author turns each
item into a test.

## File header

- R1. A leading run of `//!` lines that holds `module: [[t]]` gives a header
  with that module. Blank lines, plain `//` lines (a license) and `#![...]`
  lines before the first `//!` line are allowed.
- R2. `//!` lines with no `module:` tag give no header.
- R3. `boundary: pure` sets the header pure; `imports: a, b` lists the
  allowed `use` paths.
- R4. A malformed tag in the header gives one `malformed-tag` finding at the
  file line of that tag line.
- R5. `//!` lines after the first item are not the header.

## Items

- R6. Top-level `fn`, `const`, `static`, `struct`, `enum`, `union`, `trait`
  and `type` give one symbol each at the line of the item keyword line.
- R7. `pub`, `pub(crate)`, `pub(super)` and `pub(in path)` make the symbol
  exported. No `pub` gives a symbol that is not exported.
- R8. Qualifiers keep the item: `pub async fn`, `pub const fn`,
  `pub unsafe fn`, `pub extern "C" fn`, `pub const unsafe fn`,
  `pub static mut X`.
- R9. `struct`, `enum`, `union`, `trait` and `type` carry `typeOnly`, so
  `untagged-export` does not ask them for a topic. `fn`, `const` and
  `static` do not.
- R10. `macro_rules! name` gives a symbol `name`. It is exported only when a
  `#[macro_export]` line is among its attribute lines.
- R11. Only top-level items are top-level symbols. An `fn` in an `impl`
  block, a `trait` body, an inline `mod name { ... }` (also
  `#[cfg(test)] mod tests`) or a function body gives no record without
  `member: true`, also with wrong indentation. (Members: R41 to R58.)
- R12. `impl`, `mod`, `use`, `extern crate` and `const _: T = ...` give no
  symbol.
- R13. Braces in a string, a raw string (`r"{"`, `r#"{"#`, `br##"{"##`), a
  byte string, a char literal (`'{'`, `'\''`, `'\\'`, `'\u{1F600}'`), a line comment
  and a nested block comment (`/* /* { */ */`) do not change the depth.
- R14. A lifetime (`'a`, `'static`, `<'a, T>`) is not a char literal: the
  code after it is read as code.
- R15. A string that spans several lines does not hide the items after it.

## Doc comments

- R16. `///` lines directly before an item give its tags.
- R17. Attribute lines (`#[derive(Debug)]`, `#[inline]`) between the `///`
  lines and the item keep the tags. The symbol line is the keyword line.
- R17b. An attribute over several lines (`#[derive(` then `Debug,` then
  `)]`) between the `///` lines and the item keeps the tags, alone and mixed
  with one-line attributes. `#[macro_export]` is still seen beside one. A
  line that ends with `]` but has no `#[` line above it is no attribute: the
  item then has no tags from above that line.
- R18. A blank line or a plain `//` line between the `///` lines and the
  item (or its attributes) detaches them.
- R19. A malformed tag in a `///` block gives one `malformed-tag` finding at
  the file line of that tag line.
- R20. `////` is a plain comment. `/** */` doc blocks give no tags
  (not supported).
- R21. Prose lines and unknown keys in a doc comment are ignored.

## Code hash

- R22. An item with a `verified:` tag carries `codeHash`; other items carry
  none. No `malformed-tag` finding says that `verified:` is not supported.
- R23. The hash stays the same when only the doc comment, an attribute-free
  line above the item, or another item changes.
- R24. The hash changes when one character of the item changes: in the
  signature, in the body, on the last line of the body, or in a string in
  the body.
- R25. The hash covers the whole item for: a function with a `where` clause
  over several lines, `pub struct A;`, `pub struct A(u32);`,
  `pub const X: T = T { a: 1 };` (a change of `1` changes the hash), and a
  body with nested braces.

## Imports

- R26. Each `use` gives one import per path: `use crate::a::b::C;` gives
  `crate::a::b::C`; a group `use crate::a::{b::C, d};` gives
  `crate::a::b::C` and `crate::a::d`; nested groups expand; `as x` is
  dropped; `self` in a group names the prefix; a glob `a::*` gives `a`.
- R27. `pub use` counts. A `use` in a function body counts. `mod x;` gives
  the import `self::x`. An inline `mod x { }` gives none.
- R28. A `use` text in a string or a comment is not an import.
- R29. `importLinked` is true for `src/a/b.rs` with `use crate::c::Thing;`
  and each of `src/c.rs` and `src/c/mod.rs`; with `use super::d::X;` and
  `src/a/d.rs`; with `use self::e::Y;` or `mod e;` and `src/a/b/e.rs`; from
  `src/a/mod.rs` with `use self::f::Z;` and `src/a/f.rs`; with
  `use crate::Top;` and `src/lib.rs` or `src/main.rs`.
- R30. `use std::fmt;` and `use serde::Serialize;` link to no file.
- R31. In a workspace, `crates/x/src/a.rs` with `use crate::b::T;` links to
  `crates/x/src/b.rs`, not to `src/b.rs` or `crates/y/src/b.rs`.
- R32. A pure file whose header lists `crate::a::b::C` may use it; a `use`
  path that the header does not list gives `boundary-violation`.
- R33. TypeScript and Zig import linking does not change.

## Index and hooks

- R34. `memod lint` indexes tracked and untracked `.rs` files; a finding
  prints as `file:line  rule  message`.
- R35. A `.rs` file and a `.ts` file that own one topic give
  `duplicate-owner` on both. Two `.rs` files that own one topic, where one
  has a `use` of the other, give none.
- R36. An exported untagged `fn` in a changed `.rs` file gives
  `untagged-export`; an exported `struct` gives none.
- R37. Files under `tests/` and `benches/` need no tags.
- R38. The reader never throws on bad input: unbalanced braces, an
  unterminated string or block comment, an empty file, a file of only
  comments.
- R39. The pre-commit hook checks staged `.rs` files; the edit hook advises
  on an edited `.rs` file.
- R40. `memod verify` records a tagged Rust item, and an edit of its body
  then gives `stale-verification`.

## Members (ADR 0005)

A member is a record with `member: true`. `buildIndex` puts it in
`Index.members`, never in `Index.symbols`.

- R41. Inherent `impl`: `impl Store { pub fn get(&self) {} fn put(&self) {} }`
  gives members `Store::get` (exported) and `Store::put` (not exported), each
  at the line of its `fn`, id `<file>#Store::get`.
- R42. Trait `impl`: `impl Default for Config { fn default() -> Self {..} }`
  gives `<Config as Default>::default`, exported though it has no `pub`.
- R43. Trait declaration: `trait Store { fn get(&self); fn all(&self) {} }`
  gives the top-level symbol `Store` and the members `Store::get` and
  `Store::all`, both exported.
- R44. Generic `impl`: `impl<T: Clone> Wrapper<T> { fn new() {} }` gives
  `Wrapper<T>::new`: the type as written, its generics kept, runs of
  whitespace as one space; `impl<T> From<T> for Wrapper<T>` gives
  `<Wrapper<T> as From<T>>::from`. A `where` clause is not in the name.
- R45. One method name in two types: `impl A { fn new() {} }` and
  `impl B { fn new() {} }` in one file give two members, `A::new` and
  `B::new`, with different ids.
- R46. Two trait impls of one type with one method name
  (`impl Display for A { fn fmt }`, `impl Debug for A { fn fmt }`) give
  `<A as Display>::fmt` and `<A as Debug>::fmt`.
- R47. Inline module: `mod tests { fn helper() {} struct Fake; impl Fake {
  fn new() {} } }` gives `tests::helper`, `tests::Fake` (`typeOnly`) and
  `tests::Fake::new`; nested `mod a { mod b { fn f() {} } }` gives `a::b::f`.
  `mod x;` adds nothing.
- R48. Associated items: `impl A { const MAX: u8 = 1; type Out = u8; }`
  give `A::MAX` and `A::Out` (`typeOnly`).
- R49. `extern` block: `extern "C" { pub fn ghostty_new(); }` at the top
  level gives the member `ghostty_new`; inside `mod ffi { }` it gives
  `ffi::ghostty_new`. No top-level symbol appears.
- R50. Items in a body are not members: an `fn`, a `struct` or an `impl`
  inside a `fn` body, a `const` initializer block (`const _: () = { .. }`)
  or a macro invocation or `macro_rules!` body gives no record.
- R51. A member's doc comment: `/// owns: [[x-y]]` and
  `/// decided: a because b` above a method (also above its `#[inline]`
  lines) give it those tags. A blank line between detaches them, as at the
  top level. A member that follows other code on its line
  (`{ fn a() {} fn b() {} }`) has no doc comment.
- R52. A member's malformed tag (`/// owns: x`) gives the member no tags and
  no `malformed-tag` finding; the file's other findings are unchanged.
- R53. A member's `codeHash` hashes from its first token (`pub`, not the
  attribute or doc line) to its closing brace or `;`; editing only the doc
  comment keeps it, editing the body changes it.
- R54. Lint is unchanged by members: an untagged `pub fn` in an `impl` in a
  changed file gives no `untagged-export`; two methods that own one topic in
  two files give no `duplicate-owner`; `memod topics` does not list them;
  the event log's `exports` count is the same as without them.
- R55. Top-level records are unchanged: for every `.rs` file, the records
  without `member` are equal to the reader's records before members (ids,
  lines, tags, imports, code hashes, problems), and they come first.
- R56. `memod history src/store.rs:Store::get` lists the commits that changed
  that method's code or tags; a commit that changes only `Store::put`
  is not listed.
- R57. Half-edited file: an `impl` with no closing brace, a `fn` cut in its
  signature, `impl<T` with no `>`, an unterminated string inside a method,
  an unmatched `)` give records and `file.names`, and never throw; the
  top-level records are those of the same file read before this change.
- R58. Cache: records cached before this change have no `names`; the reader
  modules (`rust-names.pure`) are part of the cache key, so they are
  rebuilt.

## Names (ADR 0005)

`file.names` holds `items`, `uses` and `refs`.

- R59. Items: every item at any depth outside macro bodies is listed in
  source order with its `parent` (-1 at the top), `body` when it has braces,
  and `symbol`, the record its code counts for: a `fn` inside a method body
  has the method's name, an item in an `extern` block its member name.
- R60. `use` entries are listed per scope: one at the top of the file has
  scope -1; one inside `mod a { }` or a `fn` body has that item's index.
  `use a::{b, c as d, e::*}` gives `b`, `d` (path `a::c`) and a glob on
  `a::e`; `use x as _` gives none.
- R61. A reference records its form: `f(x)` bare, `a::b::f()` path with
  path `["a", "b"]`, `v.f()` method, `m!()` macro. `use` lines, attributes
  and a declaration's own name give none. `$crate::x` reads as
  `crate::x`.
- R62. A method reference records what the text says about the receiver:
  `self.a()` gives `{ type: <impl type> }`; `let s: Store = ..; s.a()`
  gives `{ type: "Store" }`; `let s = make(); s.a()` gives `{ call: "make" }`;
  `x.f.a()` gives `{ field: "f", of: .. }`; `g()?.a()` gives
  `{ try: { call: "g" } }`; `Self::new().a()` gives
  `{ path: ["Self", "new"] }`; a closure parameter's receiver gives none.
- R63. A local that a later `let` shadows: the receiver is read from the
  `let` before the call, not the later one.
- R64. A lone name that is not a call and that the item binds (`let f = 1;
  g(f)`) is marked `bound`.
- R65. Equal references of one item are stored once; references of two
  items are not merged.

