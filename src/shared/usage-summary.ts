import { groupCost, PRICE_TABLE_DATE } from "./prices.js";
import type { SessionUsage, SessionView, UsageGroup } from "./protocol.js";

export interface TokenTotals {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface UsageTotals extends TokenTotals {
  cost: number;
  /** Sessions with usage but a cost that couldn't be fully worked out. */
  leftOutOfCost: number;
  /** Sessions with no usage at all, such as one with no readable transcript. */
  noUsage: number;
  /** Sessions whose transcript stopped being readable before it was fully counted. */
  partial: number;
  counting: boolean;
  sessions: number;
}

/** "9 November 2026", from the price table's date. */
export function priceDateLabel(date: string = PRICE_TABLE_DATE): string {
  const [year, month, day] = date.split("-").map(Number);
  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  return `${String(day)} ${months[(month ?? 1) - 1] ?? ""} ${String(year)}`;
}

export const ESTIMATE_NOTE = `Estimated cost at API list prices of ${priceDateLabel()}, covering tokens and web searches. Not what a Pro or Max plan costs.`;

export function tokenTotals(groups: UsageGroup[]): TokenTotals {
  const totals: TokenTotals = {
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
  };
  for (const group of groups) {
    totals.input += group.input;
    totals.output += group.output;
    totals.cacheWrite += group.cacheWrite5m + group.cacheWrite1h;
    totals.cacheRead += group.cacheRead;
  }
  return totals;
}

function allTokens(totals: TokenTotals): number {
  return totals.input + totals.output + totals.cacheWrite + totals.cacheRead;
}

/** "950", "12.3K", "1.04M", "2.6B". */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  const units: [number, string][] = [
    [1e3, "K"],
    [1e6, "M"],
    [1e9, "B"],
  ];
  for (const [index, [size, unit]] of units.entries()) {
    const value = count / size;
    const digits = value < 10 ? 2 : value < 100 ? 1 : 0;
    let text = value.toFixed(digits);
    // Rounding can cross a boundary: 99.999 becomes 100, and 999.5 belongs to the next unit.
    if (Number(text) >= 1000 && index < units.length - 1) continue;
    if (digits > 0 && Number(text) >= (digits === 2 ? 10 : 100)) {
      text = value.toFixed(digits - 1);
      if (digits === 2 && Number(text) >= 100) text = value.toFixed(0);
    }
    return `${text}${unit}`;
  }
  return String(count);
}

/** "$0.42", "less than $0.01", "$1,234". */
export function formatCost(dollars: number): string {
  if (dollars === 0) return "$0.00";
  if (dollars < 0.01) return "less than $0.01";
  if (dollars >= 999.995) {
    return `$${Math.round(dollars).toLocaleString("en-US")}`;
  }
  return `$${dollars.toFixed(2)}`;
}

function describeTokens(totals: TokenTotals): string {
  return [
    `${formatTokens(totals.input)} input`,
    `${formatTokens(totals.output)} output`,
    `${formatTokens(totals.cacheWrite)} cache write`,
    `${formatTokens(totals.cacheRead)} cache read`,
  ].join(", ");
}

/** The lines a session's details show about its usage (FR-23, FR-24). */
export function sessionUsageLines(usage: SessionUsage | undefined): string[] {
  if (!usage) return ["Token use unavailable"];
  const totals = tokenTotals(usage.groups);
  const counting = usage.counting
    ? " (still counting)"
    : usage.partial === true
      ? " (partly counted: the transcript couldn't be read)"
      : "";
  const lines = [`Tokens: ${describeTokens(totals)}${counting}`];

  const all = allTokens(totals);
  const subagents = allTokens(
    tokenTotals(usage.groups.filter((group) => group.source === "subagent")),
  );
  if (subagents > 0 && all > 0) {
    const percent = Math.round((subagents / all) * 100);
    let share = `${String(percent)}%`;
    if (percent < 1) share = "less than 1%";
    else if (percent > 99 && subagents < all) share = "more than 99%";
    lines.push(`Subagents: ${share} of tokens`);
  }

  if (usage.unpriced.length > 0) {
    const models = usage.unpriced.join(", ");
    const somePriced = usage.groups.some((group) => groupCost(group) !== null);
    lines.push(
      somePriced
        ? `Estimated cost ${formatCost(usage.cost)}, leaving out ${models}${counting}`
        : `Cost unavailable for ${models}${counting}`,
    );
  } else {
    lines.push(`Estimated cost ${formatCost(usage.cost)}${counting}`);
  }
  return lines;
}

/** The totals of some sessions, such as those listed on the page (FR-25) or in a folder (FR-53). */
export function usageTotals(
  sessions: Pick<SessionView, "usage">[],
): UsageTotals {
  const totals: UsageTotals = {
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    cost: 0,
    leftOutOfCost: 0,
    noUsage: 0,
    partial: 0,
    counting: false,
    sessions: sessions.length,
  };
  for (const session of sessions) {
    const usage = session.usage;
    if (!usage) {
      totals.noUsage += 1;
      continue;
    }
    const tokens = tokenTotals(usage.groups);
    totals.input += tokens.input;
    totals.output += tokens.output;
    totals.cacheWrite += tokens.cacheWrite;
    totals.cacheRead += tokens.cacheRead;
    totals.cost += usage.cost;
    if (usage.unpriced.length > 0) totals.leftOutOfCost += 1;
    if (usage.counting) totals.counting = true;
    if (usage.partial === true) totals.partial += 1;
  }
  return totals;
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? "" : "s"}`;
}

/** "Estimated cost $1.20, leaving out 2 sessions". */
export function totalCostLine(totals: UsageTotals): string {
  const cost = `Estimated cost ${formatCost(totals.cost)}`;
  return totals.leftOutOfCost > 0
    ? `${cost}, leaving out ${plural(totals.leftOutOfCost, "session")}`
    : cost;
}

/** What the totals couldn't count, or not in full. */
function leftOutNotes(totals: UsageTotals): string[] {
  const notes: string[] = [];
  if (totals.noUsage > 0) {
    notes.push(
      `${plural(totals.noUsage, "session")} ${totals.noUsage === 1 ? "has" : "have"} no usage`,
    );
  }
  if (totals.partial > 0) {
    notes.push(`${plural(totals.partial, "session")} partly counted`);
  }
  return notes;
}

/** The summary bar's text: tokens, then cost, then what the totals leave out. */
export function totalsLines(totals: UsageTotals): string[] {
  const lines = [
    `Tokens for listed sessions: ${describeTokens(totals)}`,
    totalCostLine(totals),
  ];
  const notes = leftOutNotes(totals);
  if (totals.counting) notes.push("still counting");
  if (notes.length > 0) lines.push(`${notes.join("; ")}.`);
  return lines;
}

/** The totals of every session in one folder of History (FR-53). */
export interface FolderTotals {
  /** When the folder's first session started, and its last activity. */
  firstStartedAt: number | null;
  lastActivityAt: number;
  sessions: number;
  /** Sessions counted to the end. */
  counted: number;
  /** `failed` when usage couldn't be read this time, so the totals are the last ones known. */
  state: "counting" | "done" | "failed";
  /** Over the sessions read so far. */
  usage: UsageTotals;
}

/** What a folder's totals say about its usage: cost, tokens, and what they leave out. */
export function folderTotalsLines(
  totals: FolderTotals,
  failed: boolean = totals.state === "failed",
): string[] {
  const lines = [
    totalCostLine(totals.usage),
    `Tokens: ${describeTokens(totals.usage)}`,
  ];
  const notes = leftOutNotes(totals.usage);
  if (notes.length > 0) lines.push(`${notes.join("; ")}.`);
  if (totals.state === "done") return lines;
  lines.push(
    failed
      ? "Incomplete: History couldn't be read. Trying again."
      : `Still counting: ${String(totals.counted)} of ${plural(totals.sessions, "session")} counted so far.`,
  );
  return lines;
}

/** Whether a details line states a cost, so it can point to the price note. */
export function isCostLine(line: string): boolean {
  return (
    line.startsWith("Estimated cost") || line.startsWith("Cost unavailable")
  );
}
