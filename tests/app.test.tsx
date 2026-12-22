// @vitest-environment jsdom
import {
  loadPluginApp,
  renderSlot,
  type CapturedPluginApp,
  type RenderSlotOptions,
} from "@get-bb/plugin-sdk/testing/app";
import type { ComponentType } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeThreads, makeSideChat, makeThread } from "./fake-threads.js";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

type ThreadActionRegistration = CapturedPluginApp["threadActions"][number];
type ThreadActionInput = Parameters<ThreadActionRegistration["item"]>[0];
type MessageActionRegistration = CapturedPluginApp["messageActions"][number];
type MessageActionInput = Parameters<
  NonNullable<MessageActionRegistration["experimental_item"]>
>[0];

const MENU_RUN = { requestRename: () => {} };
const MESSAGE_RUN = { invokedFrom: "menu", confirm: () => {} } as const;
const PROVIDERS = [
  { id: "claude-code", capabilities: { supportsFork: true } },
  { id: "acp-basic", capabilities: { supportsFork: false } },
] as unknown as NonNullable<
  NonNullable<RenderSlotOptions["providers"]>["providers"]
>;

const target = {
  id: "source",
  archivedAt: null,
  isHidden: false,
  environment: { id: "env-1" },
};
const reply = {
  id: "message-1",
  threadId: "source",
  role: "assistant",
  text: "Done",
  sourceSeqEnd: 42,
  experimental_settled: true,
};

let app: CapturedPluginApp;
let threads: ReturnType<typeof createFakeThreads>;
let toThread: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  vi.mocked(toast.error).mockClear();
  app = await loadPluginApp(() => import("../app.js"));
  threads = createFakeThreads([makeThread({ id: "source" }), makeSideChat()]);
  toThread = vi.fn();
});

afterEach(() => {
  document.body.replaceChildren();
});

function threadAction(id: string): ThreadActionRegistration {
  const action = app.threadActions.find((entry) => entry.id === id);
  if (action === undefined) throw new Error(`Missing thread action ${id}`);
  return action;
}

function evaluate(id: string, data: unknown, overrides: object = {}) {
  return threadAction(id).item({
    thread: { ...target, ...overrides },
    data,
    sdk: { threads: threads.api },
    navigate: { toThread },
  } as unknown as ThreadActionInput);
}

function evaluateReply(data: unknown, overrides: object = {}) {
  return app.messageActions[0]!.experimental_item!({
    message: { ...reply, ...overrides },
    data,
    sdk: { threads: threads.api },
    navigate: { toThread },
  } as unknown as MessageActionInput);
}

async function readHook<Value>(
  useValue: () => Value,
  options: RenderSlotOptions,
): Promise<{ current(): Value; unmount(): void }> {
  let value!: Value;
  const Probe: ComponentType = () => {
    value = useValue();
    return null;
  };
  const slot = renderSlot({ component: Probe }, {}, options);
  await vi.waitFor(() => expect(value).toBeDefined());
  return { current: () => value, unmount: () => slot.lifecycle.unmount() };
}

describe("menus", () => {
  it("adds two thread actions and one reply action", () => {
    expect(app.threadActions.map(({ title }) => title)).toEqual([
      "New subthread",
      "Show side chat in tree",
    ]);
    expect(app.messageActions).toMatchObject([
      {
        title: "New subthread from here",
        experimental_placement: "menu",
        experimental_surfaces: ["thread-view"],
      },
    ]);
  });

  it.each([
    ["archived", { archivedAt: 1 }],
    ["hidden", { isHidden: true }],
  ])("hides both thread actions on an %s thread", (_label, overrides) => {
    const sideChats = new Map([["source", [makeSideChat()]]]);
    expect(evaluate("new-subthread", null, overrides)).toBeNull();
    expect(evaluate("show-side-chat", sideChats, overrides)).toBeNull();
  });

  it("offers side chats only on the thread they came from", () => {
    const sideChats = new Map([
      [
        "source",
        [
          makeSideChat({
            createdAt: Date.UTC(2026, 11, 20, 12),
            titleFallback:
              "Replying to this earlier message in the conversation: Pricing tiers",
          }),
        ],
      ],
    ]);
    expect(evaluate("show-side-chat", sideChats, { id: "other" })).toBeNull();
    const items = evaluate("show-side-chat", sideChats)?.choices?.items;
    expect(items).toHaveLength(1);
    expect(items?.[0]?.id).toBe("side-1");
    expect(items?.[0]?.label).toMatch(/^Pricing tiers · Dec 20, 2026/u);
  });

  it.each([
    ["a user message", { role: "user" }],
    ["a streaming reply", { experimental_settled: false }],
  ])("does not offer a subthread from %s", (_label, overrides) => {
    expect(evaluateReply(true, overrides)).toBeNull();
  });

  it("does not offer a subthread from a reply when the thread cannot fork", () => {
    expect(evaluateReply(false)).toBeNull();
  });
});

describe("menu data", () => {
  it.each([
    ["a forkable thread", {}, true],
    ["a provider without forks", { providerId: "acp-basic" }, false],
    ["an archived thread", { archivedAt: 1 }, false],
    ["a hidden thread", { visibility: "hidden" }, false],
    ["a thread without an environment", { environmentId: null }, false],
  ] as const)("reports whether %s can fork", async (_label, overrides, canFork) => {
    const useData = app.messageActions[0]!.experimental_useData!;
    const data = await readHook(() => useData({ threadId: "source" }), {
      providers: { providers: PROVIDERS },
      threads: {
        source: {
          status: "ready",
          thread: makeThread({ id: "source", ...overrides }) as never,
        },
      },
    });
    expect(data.current()).toBe(canFork);
    data.unmount();
  });

  it("loads side chats with one list request for every thread on screen", async () => {
    const useData = threadAction("show-side-chat").useData!;
    const data = await readHook(
      () =>
        useData({
          threadIds: ["source", "a", "b"],
          experimental_threads: [],
        }) as ReadonlyMap<string, readonly { id: string }[]>,
      {
        sdk: { threads: threads.api, subscribe: () => () => {} } as never,
      },
    );
    await vi.waitFor(() =>
      expect(data.current().get("source")?.[0]?.id).toBe("side-1"),
    );
    expect(threads.api.list).toHaveBeenCalledOnce();
    expect(threads.api.get).not.toHaveBeenCalled();
    data.unmount();
  });
});

describe("running an action", () => {
  it("opens the new subthread", async () => {
    await evaluate("new-subthread", new Set(["claude-code"]))?.run(MENU_RUN);
    expect(toThread.mock.calls).toEqual([["fork-1"]]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("passes the clicked reply's sequence to the fork", async () => {
    await evaluateReply(true)?.run(MESSAGE_RUN);
    expect(threads.api.fork).toHaveBeenCalledExactlyOnceWith({
      sourceThreadId: "source",
      visibility: "hidden",
      sourceSeqEnd: 42,
    });
    expect(toThread.mock.calls).toEqual([["fork-1"]]);
  });

  it("opens the picked side chat", async () => {
    const sideChats = new Map([["source", [makeSideChat()]]]);
    await evaluate("show-side-chat", sideChats)?.run({
      ...MENU_RUN,
      value: "side-1",
    });
    expect(threads.api.fork).not.toHaveBeenCalled();
    expect(toThread.mock.calls).toEqual([["side-1"]]);
  });

  it("explains a refusal without leaving the thread", async () => {
    threads.write("source", { canSpawnChild: false });
    await evaluate("new-subthread", null)?.run(MENU_RUN);
    expect(toThread).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("Could not create a subthread", {
      description: "The source thread is already at bb's deepest nesting level",
    });
  });

  it("stays in the source thread when the fork was not nested and offers Retry", async () => {
    threads.api.update.mockRejectedValueOnce(
      new Error("HTTP 400: Parent thread is invalid"),
    );
    await evaluate("new-subthread", null)?.run(MENU_RUN);
    expect(toThread).not.toHaveBeenCalled();

    const options = vi.mocked(toast.error).mock.calls[0]?.[1];
    expect(options?.description).toBe("Parent thread is invalid");
    const retry = options?.action as unknown as { onClick(): void };
    retry.onClick();
    await vi.waitFor(() =>
      expect(toThread.mock.calls).toEqual([["fork-1"]]),
    );
    expect(threads.read("fork-1")).toMatchObject({
      visibility: "visible",
      parentThreadId: "source",
    });
    expect(threads.api.fork).toHaveBeenCalledOnce();
  });
});
