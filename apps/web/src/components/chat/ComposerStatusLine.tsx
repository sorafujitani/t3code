import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { part, plural, useGT } from "gt-react";
import { Fragment } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { formatContextWindowTokens } from "~/lib/contextWindow";
import { resolveCacheHitPercentage } from "./ComposerStatusLine.logic";

export function ComposerStatusLine(props: {
  harness: string | null;
  contextWindow: ContextWindowSnapshot | null;
  turns: number;
  /** Older turns are not loaded, so the count is a lower bound. */
  hasUnloadedTurns: boolean;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { contextWindow } = props;
  const cacheHit = resolveCacheHitPercentage(contextWindow);
  const context =
    contextWindow === null
      ? gt`ctx n/a`
      : contextWindow.maxTokens != null && contextWindow.usedPercentage !== null
        ? `ctx ${formatContextWindowTokens(contextWindow.maxTokens, locale)} ${contextWindow.usedPercentage.toFixed(1)}%`
        : gt`ctx ${{ tokens: formatContextWindowTokens(contextWindow.usedTokens, locale) }} used`;
  const turns = props.hasUnloadedTurns
    ? gt`${{ count: props.turns }}+ turns`
    : gt`${plural({ count: props.turns }, { one: "1 turn", other: part`${{ count: props.turns }} turns` })}`;
  const entries: ReadonlyArray<readonly [key: string, text: string | null]> = [
    ["harness", props.harness],
    ["context", context],
    [
      "cache",
      cacheHit === null ? gt`cache hit n/a` : gt`cache hit ${{ percent: Math.round(cacheHit) }}%`,
    ],
    ["turns", turns],
  ];
  const parts = entries.flatMap(([key, text]) => (text ? [[key, text] as const] : []));

  return (
    <div
      data-chat-composer-status-line="true"
      className="hidden min-w-0 items-center gap-2 overflow-hidden px-4 pt-1 pb-2 font-mono text-2xs text-muted-foreground tabular-nums sm:flex"
    >
      {parts.map(([key, text], index) => (
        <Fragment key={key}>
          {index > 0 ? (
            <span aria-hidden="true" className="shrink-0 text-muted-foreground/40">
              ·
            </span>
          ) : null}
          <span className={key === "harness" ? "min-w-0 truncate" : "shrink-0"}>{text}</span>
        </Fragment>
      ))}
    </div>
  );
}
