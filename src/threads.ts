import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";

export type ThreadsApi = Pick<
  PluginBrowserBbSdk["threads"],
  "fork" | "get" | "list" | "update"
>;
export type SourceThread = Awaited<ReturnType<ThreadsApi["get"]>>;
export type ListedThread = Awaited<ReturnType<ThreadsApi["list"]>>[number];

export type NestingRefusal = "archived" | "hidden" | "too-deep";

export function nestingRefusal(
  source: Pick<SourceThread, "archivedAt" | "canSpawnChild" | "visibility">,
): NestingRefusal | null {
  if (source.archivedAt !== null) return "archived";
  if (source.visibility === "hidden") return "hidden";
  if (!source.canSpawnChild) return "too-deep";
  return null;
}

export async function findLiveThread(
  threads: ThreadsApi,
  threadId: string,
): Promise<ListedThread | null> {
  const [thread] = await threads.list({
    threadIds: [threadId],
    includeHidden: true,
    archived: false,
    limit: 1,
  });
  return thread ?? null;
}

export async function nestInTree(
  threads: ThreadsApi,
  args: { threadId: string; parentThreadId: string },
): Promise<void> {
  await threads.update({
    threadId: args.threadId,
    parentThreadId: args.parentThreadId,
    visibility: "visible",
    parentNotifications: "off",
  });
}
