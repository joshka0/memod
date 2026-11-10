/**
 * module: [[memod-copied-apps]]
 * boundary: pure
 * imports: none
 */

/**
 * The folders that hold a copy of another app: each `package.json` whose `memod.copyOf`
 * names the folder it was copied from. A copy's code is owned by its original, so the
 * index leaves the copy out: its exports need no tags and share their owners with the original.
 * owns: [[memod-copied-apps]]
 * post: a folder is listed only when its package.json is valid JSON with a non-empty string `memod.copyOf` that names another folder.
 */
export function copyFolders(packageJsons: readonly { readonly path: string; readonly text: string }[]): readonly string[] {
  const folders: string[] = [];
  for (const { path, text } of packageJsons) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    const memod = typeof parsed === "object" && parsed !== null ? (parsed as { memod?: unknown }).memod : undefined;
    const copyOf = typeof memod === "object" && memod !== null ? (memod as { copyOf?: unknown }).copyOf : undefined;
    const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
    if (typeof copyOf === "string" && copyOf.trim() !== "" && copyOf.replace(/\/+$/, "") !== folder) folders.push(folder);
  }
  return folders;
}

/**
 * Whether `file` (a repository path) lies in one of `folders`.
 * owns: [[memod-copied-apps]]
 */
export function inCopy(file: string, folders: readonly string[]): boolean {
  return folders.some((folder) => folder === "." || file.startsWith(`${folder}/`));
}
