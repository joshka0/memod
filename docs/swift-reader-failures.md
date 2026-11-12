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
- S10. Only top-level declarations are top-level symbols. A `func`, `var`
  or nested type in a type body, an `extension` body, a function body or a
  closure gives no record without `member: true`, also with wrong
  indentation. (Members: S35 to S50.)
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

## Members (ADR 0005)

A member is a record with `member: true`. `buildIndex` puts it in
`Index.members`, never in `Index.symbols`.

- S35. Each container kind: a `func` in a `class`, `struct`, `enum`,
  `actor`, `protocol` and `extension` body gives the member
  `<Type>.<name>(<labels>)`: `struct Room { func join(_ id: Int, as name:
  String) {} }` gives `Room.join(_:as:)`; `func reset()` gives
  `Room.reset()`.
- S36. `init`, `subscript` and `deinit`: `init(id: Int)` gives
  `Room.init(id:)`, `init?()` gives `Room.init()`, `subscript(i: Int)` gives
  `Room.subscript(i:)`, `deinit` gives `Room.deinit`.
- S37. Properties: `var name: String`, `let id = 1`, `static var shared`
  and a computed `var body: some View { ... }` in a type give `Room.name`,
  `Room.id`, `Room.shared`, `Room.body`; a `var` or `let` in a function
  body, a computed property body or a closure gives none.
- S38. Nested types: `struct Outer { enum Kind { case a; func f() {} } }`
  gives `Outer.Kind` and `Outer.Kind.f()`; `protocol` and `typealias`
  members carry `typeOnly`.
- S39. One method name in two types: `struct A { func run() {} }` and
  `struct B { func run() {} }` give `A.run()` and `B.run()`.
- S40. Overloads: `func toggle(_ c: C)` and `func toggle(id: Int, route: R)`
  in one type give `Room.toggle(_:)` and `Room.toggle(id:route:)`, two
  members.
- S41. Extension of a type from another file: `extension Room { func
  leave() {} }` in `RoomLeave.swift` gives `Room.leave()` in that file;
  `extension Foo.Bar { func f() {} }` gives `Foo.Bar.f()`. The extension
  itself gives no record.
- S42. `private` and `fileprivate` members are not exported and are
  `hidden` in `names`. Known limit, as the spike read it: `private(set) var`
  counts as private too, though its getter is not.
- S43. A member's doc comment: `/// owns: [[x-y]]` above a method, also
  above an `@MainActor` line, gives it the tag; a member that follows other
  code on its line has none.
- S44. A member's malformed tag gives the member no tags and no
  `malformed-tag` finding.
- S45. A member's `codeHash` hashes from its first token (attributes and
  modifiers on its line included) to its closing brace, or to its line end
  when it has no body (a protocol requirement, `let x = 1`).
- S46. Lint is unchanged by members: an untagged method in a changed file
  gives no `untagged-export`; two methods in two files that own one topic
  give no `duplicate-owner`; `memod topics` does not list them.
- S47. Top-level records are unchanged: for every `.swift` file the records
  without `member` equal the reader's records before members, and come
  first.
- S48. `memod history 'Room.swift:Room.join(_:)'` lists the commits that
  changed that method.
- S49. Half-edited file: a type with no closing brace, a `func` cut inside
  its parameter list, an unterminated string or interpolation inside a
  method give records and `file.names`, and never throw.
- S50. Operators (`static func + (...)`) and tuple bindings give no member.

## Names (ADR 0005)

`file.names` holds `items` and `refs`.

- S51. Items: every declaration at any depth, outside function and property
  bodies for `let` and `var`, in source order with `parent`, `symbol`,
  `hidden` for `private` and `fileprivate`, the parameters of a callable
  (label, `optional` when defaulted, `closure` when its type is a function),
  the base names of a type's or extension's inheritance clause, `returns`
  and `property`.
- S52. `returns`: `func make() -> Room?` gives `Room`; `-> Self` gives the
  type around it; an `init` gives the type around it. `property`:
  `var r: some Room` and `let r = Room(...)` give `Room`.
- S53. References: `name(` is `bare`, `.name(` and `.name {` are `member`, a
  capitalised name is `type`; each call records its argument labels (`_`
  for an unlabelled one) and `trailing` when a closure follows it.
- S54. A `bare` call of a name the declaration binds (a parameter, a
  `let`, a closure parameter `{ room in room(...) }`) is not a reference.
- S55. A member reference records what the text says about the receiver:
  `self.a()` the type around it; `let r: Room; r.a()` gives
  `{ type: "Room" }`; `Room(...).a()` gives `{ named: "Room" }`;
  `make().a()` gives `{ call: "make", labels: [] }`; `x.y.a()` gives
  `{ property: "y", of: .. }`; a lone `y.a()` where `y` is no local gives
  `{ property: "y", of: <the type around it> }`; `.a()` with no receiver
  gives none.

