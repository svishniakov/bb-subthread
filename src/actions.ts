import {
  experimental_showErrorToast as showErrorToast,
  experimental_threadDisplayTitle as threadDisplayTitle,
  type BbNavigate,
  type PluginBrowserBbSdk,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import {
  createSubthreadCreator,
  type CreateRefusal,
  type CreateSubthreadInput,
} from "./create-subthread.js";
import { createSideChatPromoter } from "./side-chats.js";
import type { ListedThread } from "./threads.js";

const MAX_TITLE_LENGTH = 60;
const SIDE_CHAT_SEED_PREFIX =
  /^Replying to this earlier message in the conversation:\s*(?=\S)/u;
const REFUSAL_TEXT: Record<CreateRefusal, string> = {
  archived: "The source thread is archived",
  hidden: "The source thread is hidden from the thread tree",
  "too-deep": "The source thread is already at bb's deepest nesting level",
  "no-environment": "The source thread has no environment to continue in",
  "provider-cannot-fork": "This thread's agent provider does not support forks",
};

export interface ActionContext {
  sdk: Pick<PluginBrowserBbSdk, "threads">;
  navigate: Pick<BbNavigate, "toThread">;
}

export interface SubthreadActions {
  createSubthread(
    context: ActionContext,
    input: CreateSubthreadInput,
  ): Promise<void>;
  showSideChat(
    context: ActionContext,
    input: { sourceThreadId: string; sideChatId: string },
  ): Promise<void>;
}

const createdAtFormat = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function sideChatLabel(
  sideChat: Pick<ListedThread, "createdAt" | "id" | "title" | "titleFallback">,
): string {
  const title = Array.from(
    threadDisplayTitle(sideChat)
      .replace(SIDE_CHAT_SEED_PREFIX, "")
      .replace(/\s+/gu, " ")
      .trim(),
  );
  const shortTitle =
    title.length > MAX_TITLE_LENGTH
      ? `${title.slice(0, MAX_TITLE_LENGTH - 1).join("")}…`
      : title.join("");
  return `${shortTitle} · ${createdAtFormat.format(sideChat.createdAt)}`;
}

function failureText(error: unknown): string {
  return error instanceof Error
    ? error.message.replace(/^HTTP \d+: /u, "")
    : String(error);
}

export function createActions(): SubthreadActions {
  const create = createSubthreadCreator();
  const show = createSideChatPromoter();

  const createSubthread: SubthreadActions["createSubthread"] = async (
    context,
    input,
  ) => {
    try {
      const result = await create(context.sdk.threads, input);
      switch (result.kind) {
        case "busy":
          return;
        case "refused":
          toast.error("Could not create a subthread", {
            description: REFUSAL_TEXT[result.reason],
          });
          return;
        case "created":
          context.navigate.toThread(result.threadId);
          return;
        case "unlinked":
          context.navigate.toThread(result.threadId);
          toast.error("Subthread created, but not placed in the tree", {
            description: failureText(result.error),
            action: {
              label: "Retry",
              onClick: () => void createSubthread(context, input),
            },
          });
      }
    } catch (error) {
      showErrorToast({
        error,
        fallbackMessage: "Could not create a subthread",
      });
    }
  };

  const showSideChat: SubthreadActions["showSideChat"] = async (
    context,
    input,
  ) => {
    try {
      const result = await show(context.sdk.threads, input);
      switch (result.kind) {
        case "busy":
          return;
        case "refused":
          toast.error("Could not show the side chat", {
            description: REFUSAL_TEXT[result.reason],
          });
          return;
        case "unavailable":
          toast.error("Could not show the side chat", {
            description: "It was archived, deleted, or moved",
          });
          return;
        case "shown":
          context.navigate.toThread(input.sideChatId);
      }
    } catch (error) {
      showErrorToast({
        error,
        fallbackMessage: "Could not show the side chat",
      });
    }
  };

  return { createSubthread, showSideChat };
}
