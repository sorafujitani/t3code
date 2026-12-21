import type { ThreadStructure, ThreadStructureTurnItem } from "@t3tools/client-runtime/state/shell";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Run,
  type TurnTokenUsage,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

const TOOL_TYPES = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
]);
const CHECK =
  /^(?:(?:vp|npm|pnpm|yarn|bun|deno|cargo|go|dotnet|make|uv|poetry|npx)(?:\s+(?:run|exec|--filter\s+\S+|-F\s+\S+))*\s+)?(?:vitest|jest|pytest|playwright\s+test|unittest|rspec|phpunit|tsc|eslint|ruff\s+check|lint|typecheck|verify|check|test)(?:[:.-][\w.-]+)?(?:\s|$)/u;
const SCRIPT =
  /^(?:(?:python3?|node|bash|sh|bun)\s+)?(?:[\w./-]+\/)?(?:test|check|verify|validate|run-tests)(?:[-_.][\w.-]+)?\.(?:sh|py|[cm]?[jt]s)(?:\s|$)/u;

function verificationCommand(raw: string) {
  const command = commandDisplayText(raw).trim();
  // A pipeline or a later shell statement can mask the check's exit code.
  if (/[;|\n]/u.test(command)) return null;
  const last = command.split("&&").at(-1)?.trim() ?? "";
  const program = last.replace(
    /^(?:\w+=\S+\s+)*(?:python3?\s+-m\s+|\.\/node_modules\/\.bin\/)?/u,
    "",
  );
  if (/^(?:test|check)(?:\s|$)/u.test(program)) return null;
  return CHECK.test(program) || SCRIPT.test(program) ? command : null;
}

type Check = { command: string; passed: boolean | null };
type Span = { start: number; end: number };
function elapsed(spans: Span[]) {
  let total = 0;
  let until = -Infinity;
  for (const { start, end } of spans.sort((a, b) => a.start - b.start)) {
    total += Math.max(0, end - Math.max(start, until));
    until = Math.max(until, end);
  }
  return total;
}

function measureRun(run: OrchestrationV2Run, items: ThreadStructureTurnItem[]) {
  const start = run.startedAt && DateTime.toEpochMillis(run.startedAt);
  const live = run.completedAt === null && ["starting", "running", "waiting"].includes(run.status);
  const end = run.completedAt && DateTime.toEpochMillis(run.completedAt);
  let asOf = end ?? start ?? 0;
  let openTool: number | null = null;
  const spans: Span[] = [];
  const checks = new Map<string, Check>();
  let tools = 0;
  let complete = start !== null && (live || (end !== null && end >= start));
  let anchor: string | undefined;
  let slowest: { command: string; ms: number } | undefined;
  for (const item of items) {
    if (item.deferredWork) anchor = item.id;
    if (!TOOL_TYPES.has(item.type) || item.toolNonExecutionKind) continue;
    tools++;
    if (item.type === "command_execution") {
      const command = verificationCommand(item.input);
      if (command) {
        const passed =
          item.status === "failed"
            ? false
            : item.status === "completed"
              ? !item.outputIndicatesFailure && (item.exitCode === undefined || item.exitCode === 0)
              : null;
        checks.set(command, { command, passed });
      }
    }
    if (!item.startedAt || start === null) {
      complete = false;
      continue;
    }
    const from = DateTime.toEpochMillis(item.startedAt);
    if (!item.completedAt) {
      if (live && isOrchestrationV2WorkActive(item.status)) {
        openTool = Math.min(openTool ?? from, from);
        asOf = Math.max(asOf, from);
      } else complete = false;
      continue;
    }
    const to = DateTime.toEpochMillis(item.completedAt);
    if (live) asOf = Math.max(asOf, to);
    if (to < from) complete = false;
    spans.push({ start: Math.max(start, from), end: Math.min(asOf, to) });
    if (item.type === "command_execution" && to - from > (slowest?.ms ?? 0)) {
      slowest = { command: commandDisplayText(item.input), ms: to - from };
    }
  }
  // Once a tool is open, every tick extends the union by exactly one tick.
  if (openTool !== null && start !== null)
    spans.push({ start: Math.max(openTool, start), end: asOf });
  const final = [...checks.values()];
  const scored =
    !anchor &&
    (run.status === "completed" || run.status === "failed") &&
    final.length > 0 &&
    final.every((check) => check.passed !== null);
  return {
    run,
    live,
    tools,
    anchor,
    slowest,
    checks: final,
    passed: scored ? final.every((check) => check.passed) : null,
    timing:
      complete && !anchor && start !== null
        ? {
            total: asOf - start,
            tools: elapsed(spans),
            since: live ? asOf : null,
            toolRunning: openTool !== null,
          }
        : null,
  };
}

function tokenMetrics(usage: readonly (TurnTokenUsage | undefined)[]) {
  const measured = usage.filter(
    (u): u is TurnTokenUsage => u !== undefined && u.usageStatus !== "unavailable",
  );
  function sum(
    key:
      | "inputTokens"
      | "cachedInputTokens"
      | "cacheCreationTokens"
      | "outputTokens"
      | "modelApiMs",
  ) {
    if (!measured.length) return null;
    let total = 0;
    for (const entry of measured) {
      const count = entry[key];
      if (count === undefined) return null;
      total += count;
    }
    return total;
  }
  const trips = measured.flatMap((entry) => entry.modelRoundTrips ?? []);
  const input = sum("inputTokens");
  const read = sum("cachedInputTokens");
  return {
    partial: measured.length !== usage.length || measured.some((u) => u.usageStatus !== "complete"),
    input,
    read,
    write: sum("cacheCreationTokens"),
    output: sum("outputTokens"),
    hit: input && read !== null && read <= input ? read / input : null,
    trips: trips.length ? trips.reduce((a, b) => a + b, 0) : null,
    incompleteTrips: trips.length !== usage.length,
    apiMs: measured.length === usage.length ? sum("modelApiMs") : null,
  };
}

export function timelineMetrics(projection: ThreadStructure, selection: string) {
  const items = new Map<string, ThreadStructureTurnItem[]>();
  const prompts = new Map<string, string>();
  for (const { item, visibility } of projection.visibleTurnItems) {
    if (visibility !== "local" || !item.runId) continue;
    const group = items.get(item.runId);
    if (group) group.push(item);
    else items.set(item.runId, [item]);
    if (item.type === "user_message" && !prompts.has(item.runId)) {
      prompts.set(item.runId, item.text.slice(0, 80).replace(/\s+/gu, " ").trim());
    }
  }
  const runs = projection.runs.filter((run) => run.status !== "rolled_back" && items.has(run.id));
  const selected = runs.find((run) => run.id === selection);
  const group = selected ? [selected] : runs;
  const rows = group.map((run) => measureRun(run, items.get(run.id) ?? []));
  const attempts = new Map(projection.attempts.map((attempt) => [attempt.id, attempt.runId]));
  for (const run of runs) if (run.activeAttemptId) attempts.set(run.activeAttemptId, run.id);
  const samples = new Map<string, number>();
  const byRun = new Map<string, (TurnTokenUsage | undefined)[]>();
  for (const turn of projection.providerTurns) {
    const id = turn.runAttemptId && attempts.get(turn.runAttemptId);
    if (!id || turn.turnTokenUsage?.localCommand) continue;
    if (turn.tokenUsage?.inputTokens !== undefined) samples.set(id, turn.tokenUsage.inputTokens);
    const values = byRun.get(id);
    if (values) values.push(turn.turnTokenUsage);
    else byRun.set(id, [turn.turnTokenUsage]);
  }
  const usage = group.flatMap((run) => byRun.get(run.id) ?? [undefined]);
  const tokens = {
    ...tokenMetrics(usage),
    first: usage[0]?.firstInputTokens ?? samples.get(group[0]?.id ?? ""),
    last: usage.at(-1)?.lastInputTokens ?? samples.get(group.at(-1)?.id ?? ""),
  };
  const timed = rows.flatMap((row) => (row.timing ? [row.timing] : []));
  const scored = rows.filter((row) => row.passed !== null);
  return {
    runs,
    selected,
    prompts,
    tokens,
    turns: rows.length,
    live: rows.some((row) => row.live),
    clocks: timed.filter((t) => t.since !== null),
    tools: rows.reduce((n, row) => n + row.tools, 0),
    anchor: rows.findLast((row) => row.anchor)?.anchor,
    scored: scored.length,
    passed: scored.filter((row) => row.passed).length,
    checks: rows.flatMap((row) =>
      row.checks.map((check) => ({ ...check, ordinal: row.run.ordinal })),
    ),
    slowest: rows.reduce<(typeof rows)[number]["slowest"]>(
      (best, row) => ((row.slowest?.ms ?? 0) > (best?.ms ?? 0) ? row.slowest : best),
      undefined,
    ),
    timed: timed.length,
    duration: timed.reduce((n, t) => n + t.total, 0),
    toolMs: timed.reduce((n, t) => n + t.tools, 0),
  };
}
