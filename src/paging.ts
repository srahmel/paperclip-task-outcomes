import type { Issue } from "./outcomes.ts";

export const openStatuses = ["backlog", "todo", "in_progress", "in_review", "blocked"];
export const closedStatuses = ["done", "cancelled"];

// Statuses that can produce each outcome; null means any status can.
const outcomeStatuses: Record<string, string[] | null> = {
  open: ["backlog", "todo", "in_progress", "blocked"],
  verification: null,
  unverified: ["done"],
  verified: ["done"],
  accepted: ["done"], rework: ["done"], evidence: ["done"],
  failed: null,
  cancelled: ["cancelled"],
};

export type StreamSpec = Record<string, string>;
export type Stream = { params: StreamSpec; buffer: Issue[]; offset: number; done: boolean };
export type Fetch = (params: StreamSpec, offset: number, limit: number) => Promise<Issue[]>;

export function activity(issue: Pick<Issue, "lastActivityAt" | "updatedAt">) {
  return Date.parse(issue.lastActivityAt ?? issue.updatedAt) || 0;
}

/**
 * Split the overview query into server-side streams. "Recent" keeps every open task
 * but only closed tasks updated since `since`, so it needs two status-filtered streams.
 */
export function streamSpecs(filters: { projectId?: string; q?: string; outcome?: string; period: string }, since: Date): StreamSpec[] {
  const base: StreamSpec = { sortField: "updated", sortDir: "desc" };
  if (filters.projectId) base.projectId = filters.projectId;
  if (filters.q?.trim()) base.q = filters.q.trim();
  const allowed = outcomeStatuses[filters.outcome ?? ""] ?? null;
  const pick = (statuses: string[]) => allowed ? statuses.filter((status) => allowed.includes(status)) : statuses;
  if (filters.period !== "recent") {
    return [allowed ? { ...base, status: allowed.join(",") } : base];
  }
  const open = pick(openStatuses);
  const closed = pick(closedStatuses);
  return [
    ...(open.length ? [{ ...base, status: open.join(",") }] : []),
    ...(closed.length ? [{ ...base, status: closed.join(","), updatedSince: since.toISOString() }] : []),
  ];
}

export function createStreams(specs: StreamSpec[]): Stream[] {
  return specs.map((params) => ({ params, buffer: [], offset: 0, done: false }));
}

export function hasMore(streams: Stream[]) {
  return streams.some(({ done, buffer }) => !done || buffer.length > 0);
}

/** Merge the streams by latest activity, fetching each stream lazily one page at a time. */
export async function nextPage(streams: Stream[], count: number, fetchPage: Fetch, batch = 50): Promise<Issue[]> {
  const page: Issue[] = [];
  while (page.length < count) {
    await Promise.all(streams.filter((stream) => !stream.done && !stream.buffer.length).map(async (stream) => {
      const items = await fetchPage(stream.params, stream.offset, batch);
      stream.offset += items.length;
      stream.buffer.push(...items);
      if (items.length < batch) stream.done = true;
    }));
    const live = streams.filter(({ buffer }) => buffer.length);
    if (!live.length) break;
    live.sort((a, b) => activity(b.buffer[0]) - activity(a.buffer[0]));
    page.push(live[0].buffer.shift()!);
  }
  return page;
}

/** Run tasks with bounded concurrency. */
export async function eachLimited<T>(items: T[], limit: number, task: (item: T) => Promise<void>, signal?: AbortSignal) {
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length && !signal?.aborted) await task(items[index++]);
  }));
}
