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
- R11. Only top-level items count. An `fn` in an `impl` block, a `trait`
  body, an inline `mod name { ... }` (also `#[cfg(test)] mod tests`) or a
  function body gives no symbol, also with wrong indentation.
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
