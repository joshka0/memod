# Elixir reader: failure list

The Elixir reader turns one `.ex` file into the same `Extracted` record as
the TypeScript reader. Each item is a way the reader can fail. An
independent author turns each item into a test.

Terms: a module is a `defmodule`, `defprotocol` or `defimpl` block. The
first module is the first one that opens in the file. A function is a `def`,
`defp`, `defmacro`, `defmacrop`, `defguard`, `defguardp` or `defdelegate`
line directly in a module body.

## File header

- E1. The `@moduledoc` of the first module gives the header when it holds
  `module: [[t]]`. A heredoc (`"""`), a one-line string and a sigil
  (`~S"""`) all count. `use`, `alias` and comment lines before it are
  allowed.
- E2. A `@moduledoc` with no `module:` tag, `@moduledoc false`, and no
  `@moduledoc` give no header.
- E3. `boundary: pure` sets the header pure; `imports: Enum, Map` lists the
  allowed imports. Prose lines in the `@moduledoc` are ignored.
- E4. A malformed tag in the header gives one `malformed-tag` finding at the
  file line of that tag line, also in a heredoc that starts lines below
  `defmodule`.
- E5. The `@moduledoc` of a second or nested module is never the header.

## Functions

- E6. Each function gives one symbol at the line of its first clause. Later
  clauses of the same name in the same module, of any arity, give no second
  symbol.
- E7. `def`, `defmacro`, `defguard` and `defdelegate` are exported. `defp`,
  `defmacrop` and `defguardp` are not.
- E8. A function whose first clause stands under `@impl` (`@impl true`,
  `@impl GenServer`) is not exported: the behaviour calls it, and no other
  code names it. `@impl` holds for that function only, not for the next one.
- E9. A function in a `defimpl` is not exported. A function head in a
  `defprotocol` is exported and carries `typeOnly`.
- E10. A function in the first module has its bare name (`register`,
  `valid?`, `save!`). A function in another module has the module name in
  front: `Inner.run` for `defmodule Inner` nested in the first module,
  `Other.Mod.run` for a second top-level `defmodule Other.Mod`,
  `String.Chars.User.to_string` for `defimpl String.Chars, for: User`.
- E11. Only lines directly in a module body count. A `def` in a `quote do`
  block (as in `__using__`), in a function body, in an `fn`, in a string, a
  heredoc, a sigil or a comment gives no symbol, also with wrong
  indentation. Code outside every module gives no symbol.
- E12. `def unquote(name)(...)`, operator definitions (`def a + b`),
  `defstruct`, `defexception`, `@type`, `@callback` and `defoverridable`
  give no symbol.
- E13. All clause forms count: `def f(x) do ... end`, `def f(x), do: x`,
  a `do:` on the next line, a head with no body (`def f(x \\ 1)`), a guard
  (`def f(x) when is_integer(x) do`), no parentheses (`def version do`).

## Block structure

- E14. `do ... end` and `fn ... end` nest. The keyword forms `do:`, `end:`
  and `fn:`, the atoms `:do`, `:end` and `:fn`, a field such as `x.end`,
  and names such as `end_date`, `done` and `do_work` open and close
  nothing. A function after such a line is still found.
- E15. `do`, `end`, `fn`, `def` and quotes in a string, a charlist, a
  heredoc, a sigil (`~s(...)`, `~r/.../`, `~w[...]`, `~H"""`), a comment or
  a char literal (`?"`, `?'`, `?#`, `?\\`) do not change the structure. A
  `?` that ends a name (`valid?("x")`) is not a char literal.
- E16. An interpolation `#{...}` can hold a string with a quote, a `}` or
  `end` of its own (`"a #{f("}")} b"`); the literal ends at its real end.
  An uppercase sigil (`~S(a #{b)`) has no interpolation.
- E17. A sigil ends at its first closing delimiter; its modifiers
  (`~r/x/iu`, `~w(a b)a`) are part of it.

## Docs and tags

- E18. The `@doc` before a function gives its tags: a heredoc, a one-line
  string, or a sigil. Other attributes (`@spec`, also over several lines,
  `@impl`, `@deprecated`, `@doc since: "1.2"`) and blank lines between the
  `@doc` and the function keep the tags.
- E19. A `@doc` belongs to the next function of the same module only. It is
  used once: the function after that one has no tags from it. A `@doc` on a
  later clause of a known function is ignored.
- E20. `@doc false` gives no tags and no finding. `@typedoc` and
  `@moduledoc` are never the doc of a function.
- E21. A function with no `@doc` takes its tags from the run of `#` comment
  lines directly above it, or above the attribute lines above it. This is
  the only way to tag a `defp`, because Elixir discards its `@doc`. A blank
  line or a code line that is not an attribute detaches the comment run.
  When both exist, the `@doc` wins.
- E22. A malformed tag gives one `malformed-tag` finding at its file line,
  in a heredoc `@doc`, a one-line `@doc` and a `#` comment.
- E23. A tag line is read with its indentation removed, so a heredoc at any
  depth works.

## Code hash

- E24. A function with a `verified:` tag carries `codeHash`; others carry
  none.
- E25. The hash stays the same when only its `@doc`, its comment, its
  `@spec`, or another function changes.
- E26. The hash changes when one character changes in the head, in the
  body, or on the last line of the body.
- E27. The hash covers every clause of the function in its module: a change
  in the second or last clause changes it, also when another function
  stands between the clauses. A new clause changes it.
- E28. The hash covers a `do:` body on the same line; a `do:` on the next
  line; a body that continues after a trailing operator or comma (`+`,
  `|>`, `<>`, `,`); a body whose next line starts with `|>`; a head with a
  multi-line parameter list; a body that holds a heredoc with a blank line.
- E29. Known limit, tested as it is: a `do:` body that continues on the
  next line with no trailing operator, no leading operator and no open
  bracket is hashed only to the end of its first line.

## Imports

- E30. Each module name that the code uses is one import, at its first
  line: `alias A.B`, `import A`, `require A`, `use A`, a call `A.B.f()`, a
  struct `%A.B{}`, a type `A.t()`, a capture `&A.f/1`. A name used twice is
  one import.
- E31. An alias expands: after `alias MyApp.Accounts.User`, `User.new()` is
  the import `MyApp.Accounts.User`, and `User.Admin` is
  `MyApp.Accounts.User.Admin`. `alias A.B, as: C` and
  `alias A.{B, C.D}` expand the same way.
- E32. The file's own modules are not imports: the name in `defmodule`,
  `__MODULE__`, and a nested module named by its short name.
- E33. A module name in a string, a heredoc, a sigil, a comment or a doc is
  not an import. An atom (`:erlang`, `:ok`) is not an import.
- E34. The record lists the modules the file defines (`modules`): each
  `defmodule` and `defprotocol` by its full name, a nested one with its
  parent's name in front. A `defimpl` defines none.
- E35. Two `.ex` files are import-linked when one uses a module that the
  other defines, whatever the file path (`MyAppWeb.UserController` in
  `lib/my_app_web/controllers/user_controller.ex`). Two files that use the
  same third module are not linked. A `.ts` file and an `.ex` file are never
  linked by a module name.
- E36. A pure file that uses a module its header does not list gives
  `boundary-violation` at the first use.

## Index and hooks

- E37. `memod lint` indexes tracked and untracked `.ex` files; a finding
  prints as `file:line  rule  message`. `.exs` files (scripts, `mix.exs`,
  tests, config) are not read.
- E38. Two `.ex` files that own one topic give `duplicate-owner` on both
  when neither uses the other's module, and none when one does.
- E39. An untagged `def` in a changed `.ex` file gives `untagged-export`; a
  `defp`, an `@impl` function, a `defimpl` function and a `defprotocol`
  head give none.
- E40. A file under `test/` needs no tags.
- E41. The reader never throws on bad input: a missing `end`, one `end` too
  many, an unterminated string, heredoc or sigil, an empty file, a file of
  only comments.
- E42. The pre-commit hook checks staged `.ex` files; the edit hook advises
  on an edited `.ex` file.
- E43. `memod verify` records a tagged Elixir function, and an edit of its
  second clause then gives `stale-verification`.
- E44. `memod view` draws a connection between two `.ex` files when one
  uses a module of the other, and a package node for a module no file
  defines.
