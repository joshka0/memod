# Copied apps failure list

A copied app is a folder whose `package.json` has `"memod": { "copyOf": "<folder>" }`.

- C1: An export in a copied app with no `owns` tag must not give `untagged-export`, also when the file is changed or staged.
- C2: An export in a copied app that owns the same topic as its original must not give `duplicate-owner`.
- C3: The original stays checked: an untagged export there still gives `untagged-export` when changed.
- C4: A folder whose name starts with the copy's name (`sites/demo` copied as `sites/bakery`; a sibling `sites/bakery2`) is not left out.
- C5: A `package.json` that is not valid JSON, has no `memod.copyOf`, has an empty or non-string `copyOf`, or names its own folder, does not make a copy.
- C6: Files in subfolders of a copied app are left out too.
- C7: The pre-commit hook passes when the staged files are only a new copied app.
- C8: An untracked copied app (not yet added) is left out as well.
