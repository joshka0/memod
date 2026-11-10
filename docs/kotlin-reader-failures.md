# Kotlin reader: failure list

The Kotlin reader turns one `.kt` file into the same `Extracted` record as
the TypeScript reader. Each item is a way the reader can fail. An
independent author turns each item into a test.

## File header

- K1. The first `/** */` comment in the file gives the header when it holds
  `module: [[t]]`. It can stand before `package`, or after `package` and the
  `import` lines. License comments (`//`, `/* */`) and `@file:` annotations
  before it are allowed. That comment is then not the doc comment of the
  declaration below it.
- K2. A first `/** */` with no `module:` tag is no header: it is the doc
  comment of the declaration below it. A file with no `/** */` has no
  header.
- K3. `boundary: pure` sets the header pure; `imports: kotlin.math.max`
  lists the allowed imports.
- K4. A malformed tag in the header gives one `malformed-tag` finding at the
  file line of that tag line.
- K5. A `/** */` with `module:` after the first declaration is not a
  header.

## Declarations

- K6. Top-level `fun`, `val`, `var`, `const val`, `class`, `interface`,
  `object` and `typealias` give one symbol each at the keyword line.
- K7. A symbol is exported unless it is `private`. So no modifier, `public`
  and `internal` are exported.
- K8. Modifiers and inline annotations keep the declaration:
  `data class`, `enum class`, `sealed class`, `sealed interface`,
  `value class`, `annotation class`, `abstract class`, `open class`,
  `fun interface`, `suspend fun`, `inline fun`, `internal suspend fun`,
  `private const val`, `lateinit var`, `@Composable fun Screen()`,
  `@JvmInline value class`, `expect fun`, `actual fun`.
- K9. `interface`, `fun interface`, `typealias`, and a `data`, `enum`,
  `sealed`, `value` or `annotation` class carry `typeOnly`. A plain,
  `open` or `abstract` `class`, an `object`, `fun`, `val` and `var` do not.
- K10. Only top-level declarations count. A `fun`, `val` or nested class in
  a class body, an `object`, a `companion object`, a function body or a
  lambda gives no symbol, also with wrong indentation.
- K11. An extension has its receiver in the name: `fun String.slug()` is
  `String.slug`, `fun <T> List<T>.second()` is `List.second`,
  `val Context.dataStore by ...` is `Context.dataStore`, and a nullable
  receiver `fun String?.orDash()` is `String.orDash`. A generic function
  `fun <T> first(xs: List<T>)` is `first`.
- K12. `package`, `import`, `init`, a destructuring `val (a, b) = f()`, and
  a `@file:JvmName("X")` line give no symbol. A name in backticks
  (`` fun `is ready`() ``) gives the symbol without the backticks.
- K12b. Overloads of one name (`fun show(a: Int)` and `fun show(a: String)`)
  give one symbol, at the first one. A `val` or `fun` in a multi-line
  constructor or parameter list (`class A(` then `val id: String,`) gives no
  symbol. Known limit, tested as it is: the hash of a `verified` overload
  covers only the first one.
- K13. Braces and declaration words in a string, a raw string (`"""`), a
  string template (`"${f("}")}"`, also in a raw string), a char literal
  (`'{'`, `'\''`), a `//` comment and a nested block comment do not open or
  close anything, and give no symbol. A declaration after them is found.

## Doc comments

- K14. The `/** */` comment directly before a declaration gives its tags,
  over one line (`/** owns: [[t]] */`) or several, with or without a
  leading `*` on each line.
- K15. Annotation lines (`@Composable`, `@OptIn(X::class)`, an annotation
  over several lines such as `@Preview(` ... `)`) between the comment and
  the declaration keep the tags. The symbol line is the keyword line.
- K16. A blank line or a `//` line between them detaches the tags.
- K17. A malformed tag gives one `malformed-tag` finding at its file line.
- K18. A plain `/* */` comment and `//` lines give no tags.

## Code hash

- K19. A declaration with a `verified:` tag carries `codeHash`; others
  carry none.
- K20. The hash stays the same when only the doc comment, an annotation
  line above, or another declaration changes.
- K21. The hash changes when one character changes in the signature, in the
  body, or on the last line of the body.
- K22. The hash covers: a function with a multi-line parameter list; a
  one-line `val limit = 10`; an expression body on the same line
  (`fun f(x: Int) = x + 1`); an expression body that opens a block on the
  same line (`fun f() = run {` ... `}`, `val x by lazy {` ... `}`); a class
  with a constructor and a body; a `val` whose value is a multi-line call
  in parentheses.
- K23. Known limit, tested as it is: an expression body or value that
  continues on the next line with no open bracket (`fun f() =` then the
  value) is hashed only to the end of its first line.

## Imports and links

- K24. Each `import` line is one import with its full name: `import a.b.C`,
  `import a.b.*` (the specifier keeps `.*`), `import a.b.C as D` (the
  specifier is `a.b.C`). An `import` text in a string or a comment is not an
  import.
- K25. The record lists what the file declares for other files
  (`modules`): `<package>.<name>` for each top-level declaration that is not
  `private`; an extension by its bare name (`a.b.slug` for
  `fun String.slug()`). A file with no `package` lists bare names.
- K26. Two `.kt` files are import-linked when one imports a name that the
  other declares, whatever the file path; when it imports a member of it
  (`import a.b.Colors.Primary`); or when it imports the other's package
  with `.*`. An import of another package, or of a name that no file
  declares, links nothing.
- K27. Two `.kt` files of one package are linked with no import when the
  code of one uses a name that the other declares: a capitalised name
  (`UserCard(...)`, `val s: UiState`) or a call (`formatPrice(x)`,
  `"a".slug()`). A use in a string or a comment does not link. Two files of
  one package that use nothing of each other are not linked. A file of
  another package is not linked by a bare name.
- K28. A private declaration links nothing: it is not in `modules`.
- K29. A `.kt` file and a `.ts`, `.ex` or `.swift` file are never linked by
  a name.
- K30. A pure file that imports a name its header does not list gives
  `boundary-violation`. A same-package use with no import gives none.
- K31. Known limit, tested as it is: a same-package use of a lowercase
  property with no call (`val a = defaultPadding`) does not link the files.

## Index and hooks

- K32. `memod lint` indexes tracked and untracked `.kt` files; a finding
  prints as `file:line  rule  message`. `.kts` files are not read.
- K33. Two `.kt` files that own one topic give `duplicate-owner` on both
  when they are not linked, and none when they are linked by an import or by
  a same-package use.
- K34. An untagged top-level `fun` in a changed `.kt` file gives
  `untagged-export`; a `private fun`, an `interface` and a `data class`
  give none.
- K35. Files under `src/test/` and `src/androidTest/`, and files named
  `*Test.kt` or `*Tests.kt`, need no tags.
- K36. The reader never throws on bad input: unbalanced braces, an
  unterminated string, raw string or block comment, an empty file, a file
  of only comments.
- K37. The pre-commit hook checks staged `.kt` files; the edit hook advises
  on an edited `.kt` file.
- K38. `memod verify` records a tagged Kotlin declaration, and an edit of
  its body then gives `stale-verification`.
- K39. `memod view` draws a connection between two `.kt` files when one
  imports a name of the other, and a package node for an import that no
  file declares.
- K40. Rust and Swift files still read as before: `///` docs, not
  `/** */`.
