# Swift reader: failure list

The Swift reader turns one `.swift` file into the same `Extracted` record as
the TypeScript reader. Each item is a way the reader can fail. An
independent author turns each item into a test.

## File header

- S1. The first run of `///` lines in the file gives the header when it
  holds `module: [[t]]`. Blank lines and plain `//` lines (a license) before
  it are allowed. That run is then not the doc comment of the declaration
  below it.
- S2. A first `///` run with no `module:` tag is no header: it is the doc
  comment of the declaration below it.
- S3. `boundary: pure` sets the header pure; `imports: Foundation` lists the
  allowed imports.
- S4. A malformed tag in the header gives one `malformed-tag` finding at the
  file line of that tag line.
- S5. A `///` run with `module:` after the first declaration is not a
  header.

## Declarations

- S6. Top-level `func`, `let`, `var`, `class`, `struct`, `enum`, `actor`,
  `protocol` and `typealias` give one symbol each at the keyword line.
- S7. A symbol is exported unless it is `private` or `fileprivate`. So no
  modifier, `internal`, `package`, `public` and `open` are exported.
- S8. Modifiers and inline attributes keep the declaration:
  `public final class`, `@MainActor final class`, `@objc public func`,
  `public private(set) var`, `indirect enum`, `nonisolated func`,
  `@available(iOS 17, *) public func`.
- S9. `protocol` and `typealias` carry `typeOnly`. `class`, `struct`,
  `enum`, `actor`, `func`, `let` and `var` do not.
- S10. Only top-level declarations count. A `func`, `var` or nested type in
  a type body, an `extension` body, a function body or a closure gives no
  symbol, also with wrong indentation.
- S11. `extension`, `import`, `init`, operator functions (`func + (...)`),
  tuple bindings (`let (a, b) = f()`), `precedencegroup` and `#if` lines
  give no symbol. Declarations inside `#if ... #endif` at top level count.
- S12. Braces in a string, a multi-line string (`"""`), a raw string
  (`#"{"#`), a line comment and a nested block comment do not change the
  depth.
- S12b. A string in an interpolation does not end the outer string:
  after `let s = "v: \(f("{"))"`, the next declaration still gives a symbol.
  The same holds in a multi-line string and in a raw string (`#"\#(f("{"))"#`).
- S13. A name in backticks (`` func `default`() ``) gives the symbol
  `default`.

## Doc comments

- S14. `///` lines directly before a declaration give its tags.
- S15. Attribute lines (`@MainActor`, `@available(iOS 17, *)`) between the
  `///` lines and the declaration keep the tags. The symbol line is the
  keyword line.
- S16. A blank line or a plain `//` line between them detaches the tags.
- S17. A malformed tag gives one `malformed-tag` finding at its file line.
- S18. `////` is a plain comment. `/** */` doc blocks give no tags
  (not supported).

## Code hash

- S19. A declaration with a `verified:` tag carries `codeHash`; others carry
  none.
- S20. The hash stays the same when only the doc comment or another
  declaration changes.
- S21. The hash changes when one character changes in the signature, in the
  body, or on the last line of the body.
- S22. The hash covers: a function with a multi-line parameter list; a
  one-line `public let limit = 10` (a change of `10` changes the hash); a
  computed `var x: Int { 1 }`; a `let` whose value is a multi-line array or
  call in brackets or parentheses; a type with nested braces.
- S23. Known limit, tested as it is: a value that continues on the next
  line with no open bracket (`let a = b` then `+ c`) is hashed only to the
  end of its first line.

## Imports

- S24. `import Foundation`, `@testable import App`,
  `import struct Foundation.Date` and `public import UIKit` (an access level,
  Swift 6) give the imports `Foundation`, `App`, `Foundation` and `UIKit`.
  They never link two files.
- S25. An `import` text in a string or a comment is not an import.
- S26. A pure file that imports a module its header does not list gives
  `boundary-violation`.
- S27. Known limit, tested as it is: two `.swift` files that own one topic
  always give `duplicate-owner`, because Swift has no file imports.

## Index and hooks

- S28. `memod lint` indexes tracked and untracked `.swift` files; a finding
  prints as `file:line  rule  message`.
- S29. A `.swift` file and a `.ts` file that own one topic give
  `duplicate-owner` on both.
- S30. An untagged top-level `func` with no modifier in a changed `.swift`
  file gives `untagged-export`; a `private func` and a `protocol` give none.
- S31. Files under `Tests/` and files named `*Tests.swift` or `*Test.swift`
  need no tags.
- S32. The reader never throws on bad input: unbalanced braces, an
  unterminated string or block comment, an empty file, a file of only
  comments.
- S33. The pre-commit hook checks staged `.swift` files; the edit hook
  advises on an edited `.swift` file.
- S34. `memod verify` records a tagged Swift declaration, and an edit of its
  body then gives `stale-verification`.
