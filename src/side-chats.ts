import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import {
  findLiveThread,
  nestInTree,
  nestingRefusal,
  type ListedThread,
  type NestingRefusal,
  type ThreadsApi,
} from "./threads.js";

const SIDE_CHAT_PLUGIN_ID = "side-chat";
const PAGE_SIZE = 100;
const REFRESH_DELAY_MS = 250;
const RETRY_DELAY_MS = 10_000;
const REFRESHING_CHANGES: ReadonlySet<string> = new Set([
  "archived-changed",
  "parent-changed",
  "thread-created",
  "thread-deleted",
  "title-changed",
]);

export type SideChatsBySource = ReadonlyMap<string, readonly ListedThread[]>;

export function isPromotableSideChat(thread: ListedThread): boolean {
  return (
    thread.originKind === "fork" &&
    thread.originPluginId === SIDE_CHAT_PLUGIN_ID &&
    thread.visibility === "hidden" &&
    thread.archivedAt === null &&
    thread.sourceThreadId !== null &&
    (thread.parentThreadId === null ||
      thread.parentThreadId === thread.sourceThreadId)
  );
}

export async function listSideChats(
  threads: Pick<ThreadsApi, "list">,
  signal?: AbortSignal,
): Promise<SideChatsBySource> {
  const found = new Map<string, ListedThread>();
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await threads.list({
      includeHidden: true,
      originKind: "fork",
      originPluginId: SIDE_CHAT_PLUGIN_ID,
      archived: false,
      limit: PAGE_SIZE,
      offset,
      ...(signal === undefined ? {} : { signal }),
    });
    for (const thread of page) {
      if (isPromotableSideChat(thread)) found.set(thread.id, thread);
    }
    if (page.length < PAGE_SIZE) break;
  }

  const bySource = new Map<string, ListedThread[]>();
  const newestFirst = [...found.values()].sort(
    (a, b) => b.createdAt - a.createdAt,
  );
  for (const thread of newestFirst) {
    if (thread.sourceThreadId === null) continue;
    const siblings = bySource.get(thread.sourceThreadId);
    if (siblings === undefined) bySource.set(thread.sourceThreadId, [thread]);
    else siblings.push(thread);
  }
  return bySource;
}

export interface SideChatSource {
  threads: Pick<ThreadsApi, "list">;
  subscribe: PluginBrowserBbSdk["subscribe"];
}

export function watchSideChats(
  sdk: SideChatSource,
  onChange: (sideChats: SideChatsBySource) => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | undefined;

  const schedule = (delay: number): void => {
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), delay);
  };

  const refresh = async (): Promise<void> => {
    clearTimeout(timer);
    request?.abort();
    const current = new AbortController();
    request = current;
    try {
      const sideChats = await listSideChats(sdk.threads, current.signal);
      if (!current.signal.aborted) onChange(sideChats);
    } catch {
      if (!current.signal.aborted) schedule(RETRY_DELAY_MS);
    }
  };

  const unsubscribeThreads = sdk.subscribe({
    event: "thread:changed",
    callback: ({ changes }) => {
      if (changes.some((change) => REFRESHING_CHANGES.has(change))) {
        schedule(REFRESH_DELAY_MS);
      }
    },
  });
  const unsubscribeConnection = sdk.subscribe({
    event: "realtime:connection",
    callback: ({ reconnected }) => {
      if (reconnected) schedule(REFRESH_DELAY_MS);
    },
  });
  void refresh();

  return () => {
    clearTimeout(timer);
    request?.abort();
    unsubscribeThreads();
    unsubscribeConnection();
  };
}

export type ShowSideChatResult =
  | { kind: "shown" }
  | { kind: "refused"; reason: NestingRefusal }
  | { kind: "unavailable" }
  | { kind: "busy" };

export type ShowSideChat = (
  threads: ThreadsApi,
  input: { sourceThreadId: string; sideChatId: string },
) => Promise<ShowSideChatResult>;

export function createSideChatPromoter(): ShowSideChat {
  const running = new Set<string>();

  async function show(
    threads: ThreadsApi,
    { sourceThreadId, sideChatId }: Parameters<ShowSideChat>[1],
  ): Promise<ShowSideChatResult> {
    const [source, sideChat] = await Promise.all([
      threads.get({ threadId: sourceThreadId }),
      findLiveThread(threads, sideChatId),
    ]);
    if (sideChat === null || sideChat.sourceThreadId !== sourceThreadId) {
      return { kind: "unavailable" };
    }
    if (
      sideChat.visibility === "visible" &&
      sideChat.parentThreadId === sourceThreadId
    ) {
      return { kind: "shown" };
    }
    if (!isPromotableSideChat(sideChat)) return { kind: "unavailable" };
    const refusal = nestingRefusal(source);
    if (refusal !== null) return { kind: "refused", reason: refusal };
    await nestInTree(threads, {
      threadId: sideChatId,
      parentThreadId: sourceThreadId,
    });
    return { kind: "shown" };
  }

  return async (threads, input) => {
    if (running.has(input.sideChatId)) return { kind: "busy" };
    running.add(input.sideChatId);
    try {
      return await show(threads, input);
    } finally {
      running.delete(input.sideChatId);
    }
  };
}
