import { vi } from "vitest";
import type { ListedThread, SourceThread, ThreadsApi } from "../src/threads.js";

export type FakeThread = SourceThread & ListedThread;

export function makeThread(overrides: Partial<FakeThread> = {}): FakeThread {
  return {
    id: "thread-1",
    archivedAt: null,
    canSpawnChild: true,
    createdAt: 0,
    deletedAt: null,
    environmentId: "env-1",
    originKind: null,
    originPluginId: null,
    parentThreadId: null,
    providerId: "claude-code",
    sourceThreadId: null,
    title: null,
    titleFallback: null,
    visibility: "visible",
    ...overrides,
  } as FakeThread;
}

export function makeSideChat(overrides: Partial<FakeThread> = {}): FakeThread {
  return makeThread({
    id: "side-1",
    originKind: "fork",
    originPluginId: "side-chat",
    sourceThreadId: "source",
    visibility: "hidden",
    ...overrides,
  });
}

export function createFakeThreads(initial: readonly FakeThread[]) {
  const stored = new Map(initial.map((thread) => [thread.id, thread]));
  const withSourceTimeline = new Set<string>();
  let forkCount = 0;

  const api = {
    get: vi.fn<ThreadsApi["get"]>(async ({ threadId }) => {
      const thread = stored.get(threadId);
      if (thread === undefined) throw new Error("HTTP 404: Thread not found");
      return thread;
    }),
    list: vi.fn<ThreadsApi["list"]>(async (args) =>
      [...stored.values()]
        .filter(
          (thread) =>
            (args.threadIds?.includes(thread.id) ?? true) &&
            (args.includeHidden === true || thread.visibility === "visible") &&
            (args.archived === undefined ||
              args.archived === (thread.archivedAt !== null)) &&
            (args.originKind === undefined ||
              thread.originKind === args.originKind) &&
            (args.originPluginId === undefined ||
              thread.originPluginId === args.originPluginId) &&
            (args.sourceThreadId === undefined ||
              thread.sourceThreadId === args.sourceThreadId),
        )
        .slice(args.offset ?? 0, (args.offset ?? 0) + args.limit),
    ),
    fork: vi.fn<ThreadsApi["fork"]>(async ({ sourceThreadId, visibility }) => {
      forkCount += 1;
      const fork = makeThread({
        id: `fork-${forkCount}`,
        originKind: "fork",
        originPluginId: "subthread",
        sourceThreadId,
        visibility: visibility ?? "visible",
      });
      stored.set(fork.id, fork);
      if (fork.visibility === "visible") withSourceTimeline.add(fork.id);
      return fork;
    }),
    update: vi.fn<ThreadsApi["update"]>(async ({ threadId, ...changes }) => {
      const thread = stored.get(threadId);
      if (thread === undefined) throw new Error("HTTP 404: Thread not found");
      const updated = { ...thread, ...changes } as FakeThread;
      stored.set(threadId, updated);
      return updated;
    }),
  };

  return {
    api,
    read: (threadId: string) => stored.get(threadId),
    showsSourceTimeline: (threadId: string) => withSourceTimeline.has(threadId),
    loseUpdateResponse: (error: unknown) => {
      const update = api.update.getMockImplementation();
      api.update.mockImplementationOnce(async (args) => {
        await update?.(args);
        throw error;
      });
    },
    write: (threadId: string, changes: Partial<FakeThread>) => {
      const thread = stored.get(threadId);
      if (thread === undefined) throw new Error(`Unknown thread ${threadId}`);
      stored.set(threadId, { ...thread, ...changes } as FakeThread);
    },
  };
}
