/**
 * module: [[memod-tag-syntax]]
 * boundary: pure
 * imports: ./types.ts
 */
import type { MemoRef, Tag, TopicSlug } from "./types.ts";

export type ParseResult =
  | { readonly ok: true; readonly tags: readonly Tag[] }
  | { readonly ok: false; readonly line: number; readonly reason: string };

const TOPIC = /^\[\[([a-z0-9]+(?:-[a-z0-9]+)+)\]\]$/;
const MEMO_REF = /^\d+\+\d+$/;
const CHECK = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TAG_LINE = /^([a-z]+):\s*(.*)$/;

type Read = { readonly tag: Tag } | { readonly reason: string } | undefined;

function readTag(key: string, value: string): Read {
  switch (key) {
    case "owns":
    case "module": {
      const m = TOPIC.exec(value);
      if (m === null) return { reason: `${key}: expects [[scope-thing]], got "${value}"` };
      return { tag: { kind: key, topic: m[1] as TopicSlug } };
    }
    case "boundary":
      if (value === "pure") return { tag: { kind: "boundary", pure: true } };
      if (value === "io") return { tag: { kind: "boundary", pure: false } };
      return { reason: `boundary: expects pure or io, got "${value}"` };
    case "imports": {
      if (value === "none") return { tag: { kind: "imports", specifiers: [] } };
      const specifiers = value.split(",").map((s) => s.trim());
      if (specifiers.some((s) => s === "")) return { reason: "imports: expects none or a comma list" };
      return { tag: { kind: "imports", specifiers } };
    }
    case "decided": {
      const at = value.indexOf(" because ");
      if (at <= 0 || at + 9 >= value.length) return { reason: "decided: expects <what> because <why>" };
      return { tag: { kind: "decided", what: value.slice(0, at), because: value.slice(at + 9) } };
    }
    case "premise":
      if (!MEMO_REF.test(value)) return { reason: `premise: expects a memo ref such as 1234+1, got "${value}"` };
      return { tag: { kind: "premise", ref: value as MemoRef } };
    case "pre":
    case "post":
      if (value === "") return { reason: `${key}: expects text` };
      return { tag: { kind: key, text: value } };
    case "verified":
      if (!CHECK.test(value)) return { reason: `verified: expects a check name such as verify-event-log, got "${value}"` };
      return { tag: { kind: "verified", check: value } };
    default:
      return undefined;
  }
}

/**
 * owns: [[memod-tag-syntax]]
 * pre: `comment` is the body of one doc comment, without the comment markers.
 * post: each `key: value` line with a known key yields one Tag, in source order.
 * post: a known key with a malformed value fails with its 1-based line in the comment; unknown keys are prose and are ignored.
 */
export function parseTags(comment: string): ParseResult {
  const tags: Tag[] = [];
  const lines = comment.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!.replace(/^\s*\*?\s?/, "").trimEnd();
    const m = TAG_LINE.exec(text);
    if (m === null) continue;
    const read = readTag(m[1]!, m[2]!.trim());
    if (read === undefined) continue;
    if ("reason" in read) return { ok: false, line: i + 1, reason: read.reason };
    tags.push(read.tag);
  }
  return { ok: true, tags };
}
