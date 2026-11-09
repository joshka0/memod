# Zig reader: failure list

The Zig reader turns one `.zig` file into the same `Extracted` record as the
TypeScript reader, so every lint, report and view rule applies to Zig too.
Each item is a way the reader can fail. An independent author turns each
item into a test.

## File header

- Z1. A file that starts with `//!` lines holding `module: [[t]]` gets a
  header with that module. Blank lines before the first `//!` line are
  allowed.
- Z2. `//!` lines with no `module:` tag give no header (as in TypeScript).
- Z3. `boundary: pure` sets the header pure; `boundary: io` or no boundary
  tag leaves it not pure.
- Z4. `imports: a.zig, std` lists the allowed import specifiers.
- Z5. A malformed tag in the header (`boundary: maybe`) gives one
  `malformed-tag` finding at the file line of that tag line.
- Z6. `//!` lines after the first declaration are not the header.

## Declarations

- Z7. `pub fn name(`, `pub const name`, `pub var name` give an exported
  symbol at the line of the declaration.
- Z8. `fn`, `const` and `var` without `pub` give a symbol that is not
  exported.
- Z9. Qualifiers before the keyword keep the declaration:
  `pub inline fn`, `pub export fn`, `pub extern "c" fn`, `export fn`,
  `pub noinline fn`, `pub threadlocal var`.
- Z10. Only top-level declarations count. A `const`, `var` or `fn` inside a
  `struct`, `fn` body, `test` block or `comptime` block gives no symbol,
  even when `zig fmt` was not run (wrong indentation).
- Z11. Braces inside string literals, character literals (`'{'`), line
  comments and multiline strings (`\\`) do not change the nesting depth.
- Z12. `test "name" { ... }`, `comptime { ... }` and `usingnamespace`
  give no symbol.

## Doc comments

- Z13. `///` lines directly before a declaration give its tags.
- Z14. A blank line or a `//` comment between the `///` lines and the
  declaration detaches them: the declaration has no tags.
- Z15. A malformed tag in a `///` block gives one `malformed-tag` finding at
  the file line of that tag line.
- Z16. `////` (four slashes) is a plain comment, not a doc comment.
- Z17. Prose lines in a doc comment are ignored; unknown keys are prose.

## Imports

- Z18. `@import("x.zig")` is an import of `x.zig` at its line;
  `@import("std")` is a package import.
- Z19. Every `@import` counts: inside a longer expression
  (`const T = @import("a.zig").Thing;`), and inside a `fn` body, `struct`
  or `test` block. A pure file that imports an unlisted file inside a
  function body gets `boundary-violation`.
- Z20. An `@import` text inside a string or a comment is not an import.
- Z21. A Zig specifier without `./` (`store.zig`, `sub/x.zig`, `../y.zig`)
  resolves against the folder of the importing file, so `importLinked`,
  `boundary-violation` and the view edges work. `std` and `builtin` stay
  packages.

## Index and hooks

- Z22. `memod lint` indexes tracked and untracked `.zig` files beside `.ts`
  files; a Zig finding prints as `file:line  rule  message`.
- Z23. Two files, one `.ts` and one `.zig`, that own the same topic and do
  not import each other give `duplicate-owner` on both.
- Z24. The reader never throws on bad input (unbalanced braces, an
  unterminated string, an empty file, a file of only comments).
- Z25. The pre-commit hook checks staged `.zig` files as it checks `.ts`
  files; the edit hook advises on an edited `.zig` file.
