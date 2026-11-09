/**
 * module: [[memod-telemetry]]
 * boundary: pure
 * imports: ./stats.pure.ts
 * decided: spans carry only counts, timings and outcomes because Maple has no auth and every tailnet sender can read every span
 */
import type { LintEvent } from "./stats.pure.ts";

type Attr = { key: string; value: { stringValue: string } | { intValue: string } };

const int = (key: string, n: number): Attr => ({ key, value: { intValue: String(n) } });
const str = (key: string, s: string): Attr => ({ key, value: { stringValue: s } });

/**
 * owns: [[memod-telemetry]]
 * pre: `traceId` is 32 hex characters and `spanId` 16.
 * post: an OTLP/HTTP JSON body with one root span `memod.lint` under resource `service.namespace=memod`, `service.name=memod`, `service.version=<memodVersion>`.
 * post: attributes are only counts, the run duration, the scope kind, the repo name, and `outcome=ok`; no file path, symbol, topic or message.
 */
export function lintSpan(event: LintEvent, repo: string, traceId: string, spanId: string): unknown {
  const endNs = BigInt(Date.parse(event.at)) * 1_000_000n;
  const startNs = endNs - BigInt(Math.round(event.durationMs * 1e6));
  const count = (xs: readonly { rule: string; outcome?: string }[], by: (x: { rule: string; outcome?: string }) => string) => {
    const m = new Map<string, number>();
    for (const x of xs) m.set(by(x), (m.get(by(x)) ?? 0) + 1);
    return [...m].sort(([a], [b]) => a.localeCompare(b));
  };
  const attributes: Attr[] = [
    str("outcome", "ok"),
    str("memod.repo", repo),
    str("memod.scope", event.wholeRepo ? "all" : "only"),
    int("memod.files", event.scope.length),
    int("memod.exports", event.exports),
    int("memod.tagged", event.tagged),
    int("memod.findings", event.findings.length),
    ...count(event.findings, (f) => f.rule).map(([r, n]) => int(`memod.findings.${r}`, n)),
    ...count(event.resolved, (r) => `${r.rule}.${r.outcome}`).map(([k, n]) => int(`memod.resolved.${k}`, n)),
  ];
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [str("service.namespace", "memod"), str("service.name", "memod"), str("service.version", event.memodVersion)],
        },
        scopeSpans: [
          {
            scope: { name: "memod" },
            spans: [
              {
                traceId,
                spanId,
                name: "memod.lint",
                kind: 1,
                startTimeUnixNano: String(startNs),
                endTimeUnixNano: String(endNs),
                attributes,
                status: { code: 1 },
              },
            ],
          },
        ],
      },
    ],
  };
}
