import { useEffect, useState } from "react";
import {
  definePluginApp,
  experimental_MESSAGE_ACTION_GROUPS as MESSAGE_ACTION_GROUPS,
  experimental_THREAD_ACTION_GROUPS as THREAD_ACTION_GROUPS,
  experimental_useProviders as useProviders,
  experimental_useThread as useThread,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { createActions, sideChatLabel } from "./src/actions.js";
import {
  watchSideChats,
  type SideChatsBySource,
} from "./src/side-chats.js";

const NO_SIDE_CHATS: SideChatsBySource = new Map();

function useForkableProviderIds(): ReadonlySet<string> | null {
  const { status, providers } = useProviders();
  if (status !== "ready") return null;
  return new Set(
    providers
      .filter((provider) => provider.capabilities.supportsFork)
      .map((provider) => provider.id),
  );
}

function useSideChats(): SideChatsBySource {
  const sdk = useSdk();
  const [sideChats, setSideChats] = useState(NO_SIDE_CHATS);
  useEffect(() => watchSideChats(sdk, setSideChats), [sdk]);
  return sideChats;
}

function useCanFork(threadId: string): boolean {
  const { thread } = useThread(threadId);
  const { providers } = useProviders();
  return (
    thread !== null &&
    thread.environmentId !== null &&
    thread.archivedAt === null &&
    thread.visibility === "visible" &&
    providers.some(
      (provider) =>
        provider.id === thread.providerId && provider.capabilities.supportsFork,
    )
  );
}

export default definePluginApp((app) => {
  const actions = createActions();

  app.slots.experimental_threadAction({
    id: "new-subthread",
    title: "New subthread",
    icon: "ChildThread",
    group: THREAD_ACTION_GROUPS.organize,
    order: 100,
    useData: useForkableProviderIds,
    item: ({ thread, data, sdk, navigate }) =>
      thread.archivedAt !== null ||
      thread.isHidden ||
      thread.environment === null
        ? null
        : {
            label: "New subthread",
            icon: "ChildThread",
            run: () =>
              actions.createSubthread(
                { sdk, navigate },
                { sourceThreadId: thread.id, forkableProviderIds: data },
              ),
          },
  });

  app.slots.experimental_threadAction({
    id: "show-side-chat",
    title: "Show side chat in tree",
    icon: "SideChat",
    group: THREAD_ACTION_GROUPS.organize,
    order: 110,
    useData: useSideChats,
    item: ({ thread, data, sdk, navigate }) => {
      const sideChats = data.get(thread.id);
      if (
        sideChats === undefined ||
        thread.archivedAt !== null ||
        thread.isHidden
      ) {
        return null;
      }
      return {
        label: "Show side chat in tree",
        icon: "SideChat",
        choices: {
          heading: "Show side chat in tree",
          items: sideChats.map((sideChat) => ({
            id: sideChat.id,
            label: sideChatLabel(sideChat),
          })),
        },
        run: async ({ value }) => {
          if (value === undefined) return;
          await actions.showSideChat(
            { sdk, navigate },
            { sourceThreadId: thread.id, sideChatId: value },
          );
        },
      };
    },
  });

  app.slots.messageAction({
    id: "new-subthread-from-here",
    title: "New subthread from here",
    icon: "ChildThread",
    experimental_surfaces: ["thread-view"],
    experimental_placement: "menu",
    experimental_group: MESSAGE_ACTION_GROUPS.branch,
    experimental_order: 20,
    experimental_useData: ({ threadId }) => useCanFork(threadId),
    experimental_item: ({ message, data: canFork, sdk, navigate }) =>
      message.role !== "assistant" ||
      !message.experimental_settled ||
      !canFork
        ? null
        : {
            label: "New subthread from here",
            run: () =>
              actions.createSubthread(
                { sdk, navigate },
                {
                  sourceThreadId: message.threadId,
                  sourceSeqEnd: message.sourceSeqEnd,
                  forkableProviderIds: null,
                },
              ),
          },
  });
});
