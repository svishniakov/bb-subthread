import {
  findLiveThread,
  nestInTree,
  nestingRefusal,
  type NestingRefusal,
  type ThreadsApi,
} from "./threads.js";

export interface CreateSubthreadInput {
  sourceThreadId: string;
  sourceSeqEnd?: number;
  forkableProviderIds: ReadonlySet<string> | null;
}

export type CreateRefusal =
  | NestingRefusal
  | "no-environment"
  | "provider-cannot-fork";

export type CreateSubthreadResult =
  | { kind: "created"; threadId: string }
  | { kind: "unlinked"; threadId: string; error: unknown }
  | { kind: "refused"; reason: CreateRefusal }
  | { kind: "busy" };

export type CreateSubthread = (
  threads: ThreadsApi,
  input: CreateSubthreadInput,
) => Promise<CreateSubthreadResult>;

export function createSubthreadCreator(): CreateSubthread {
  const running = new Set<string>();
  const unlinkedForks = new Map<string, string>();

  async function reusableFork(
    threads: ThreadsApi,
    key: string,
    sourceThreadId: string,
  ): Promise<{ threadId: string; linked: boolean } | null> {
    const threadId = unlinkedForks.get(key);
    if (threadId === undefined) return null;
    const fork = await findLiveThread(threads, threadId);
    if (fork?.parentThreadId === sourceThreadId) {
      return { threadId, linked: fork.visibility === "visible" };
    }
    if (fork === null || fork.parentThreadId !== null) {
      unlinkedForks.delete(key);
      return null;
    }
    return { threadId, linked: false };
  }

  async function create(
    threads: ThreadsApi,
    key: string,
    { sourceThreadId, sourceSeqEnd, forkableProviderIds }: CreateSubthreadInput,
  ): Promise<CreateSubthreadResult> {
    const earlier = await reusableFork(threads, key, sourceThreadId);
    if (earlier?.linked) {
      unlinkedForks.delete(key);
      return { kind: "created", threadId: earlier.threadId };
    }

    const source = await threads.get({ threadId: sourceThreadId });
    const refusal = nestingRefusal(source);
    if (refusal !== null) return { kind: "refused", reason: refusal };

    let threadId = earlier?.threadId;
    if (threadId === undefined) {
      if (source.environmentId === null) {
        return { kind: "refused", reason: "no-environment" };
      }
      if (
        forkableProviderIds !== null &&
        !forkableProviderIds.has(source.providerId)
      ) {
        return { kind: "refused", reason: "provider-cannot-fork" };
      }
      const fork = await threads.fork({
        sourceThreadId,
        visibility: "hidden",
        ...(sourceSeqEnd === undefined ? {} : { sourceSeqEnd }),
      });
      threadId = fork.id;
      unlinkedForks.set(key, threadId);
    }

    try {
      await nestInTree(threads, { threadId, parentThreadId: sourceThreadId });
    } catch (error) {
      return { kind: "unlinked", threadId, error };
    }
    unlinkedForks.delete(key);
    return { kind: "created", threadId };
  }

  return async (threads, input) => {
    const key = `${input.sourceThreadId}:${input.sourceSeqEnd ?? "latest"}`;
    if (running.has(key)) return { kind: "busy" };
    running.add(key);
    try {
      return await create(threads, key, input);
    } finally {
      running.delete(key);
    }
  };
}
