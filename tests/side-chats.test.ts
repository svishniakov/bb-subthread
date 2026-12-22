import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSideChatPromoter,
  listSideChats,
  watchSideChats,
  type SideChatSource,
} from "../src/side-chats.js";
import { createFakeThreads, makeSideChat, makeThread } from "./fake-threads.js";

const source = makeThread({ id: "source" });

describe("listing side chats", () => {
  it("keeps only live hidden forks made by bb's side chat, newest first", async () => {
    const { api } = createFakeThreads([
      source,
      makeSideChat({ id: "old", createdAt: 1 }),
      makeSideChat({ id: "new", createdAt: 2 }),
      makeSideChat({ id: "elsewhere", sourceThreadId: "other" }),
      makeSideChat({ id: "archived", archivedAt: 1 }),
      makeSideChat({ id: "shown", visibility: "visible" }),
      makeSideChat({ id: "nested", parentThreadId: "worker" }),
      makeSideChat({ id: "foreign", originPluginId: "bulk-reply" }),
      makeSideChat({ id: "agent", originKind: null, originPluginId: null }),
    ]);

    const bySource = await listSideChats(api);

    expect(bySource.get("source")?.map(({ id }) => id)).toEqual(["new", "old"]);
    expect(bySource.get("other")?.map(({ id }) => id)).toEqual(["elsewhere"]);
    expect(bySource.size).toBe(2);
    expect(api.get).not.toHaveBeenCalled();
  });

  it.each([
    [100, 2],
    [250, 3],
  ])("reads all %i side chats in %i pages", async (count, pages) => {
    const { api } = createFakeThreads(
      Array.from({ length: count }, (_, index) =>
        makeSideChat({ id: `side-${index}` }),
      ),
    );
    const bySource = await listSideChats(api);
    expect(bySource.get("source")).toHaveLength(count);
    expect(api.list).toHaveBeenCalledTimes(pages);
  });

  it("lists a side chat once when it shifts to the next page", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) =>
      makeSideChat({ id: `side-${index}` }),
    );
    const { api } = createFakeThreads([]);
    api.list
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce([firstPage[99]!, makeSideChat({ id: "last" })]);
    const bySource = await listSideChats(api);
    expect(bySource.get("source")).toHaveLength(101);
  });
});

describe("watching side chats", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup() {
    const threads = createFakeThreads([source]);
    const callbacks = new Map<string, (event: never) => void>();
    const unsubscribe = vi.fn();
    const sdk: SideChatSource = {
      threads: threads.api,
      subscribe: ({ event, callback }) => {
        callbacks.set(event, callback as (event: never) => void);
        return unsubscribe;
      },
    };
    const emit = (event: string, payload: unknown) =>
      callbacks.get(event)?.(payload as never);
    return { threads, sdk, emit, unsubscribe };
  }

  it("refreshes once for a burst of relevant changes and ignores the rest", async () => {
    const { threads, sdk, emit, unsubscribe } = setup();
    const onChange = vi.fn();
    const stop = watchSideChats(sdk, onChange);
    await vi.advanceTimersByTimeAsync(0);
    expect(onChange).toHaveBeenCalledTimes(1);

    emit("thread:changed", { changes: ["events-appended", "status-changed"] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(threads.api.list).toHaveBeenCalledTimes(1);

    emit("thread:changed", { changes: ["thread-created"] });
    emit("thread:changed", { changes: ["title-changed"] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(threads.api.list).toHaveBeenCalledTimes(2);

    emit("realtime:connection", { reconnected: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(threads.api.list).toHaveBeenCalledTimes(3);

    emit("thread:changed", { changes: ["thread-created"] });
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(threads.api.list).toHaveBeenCalledTimes(3);
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });

  it("retries after a failed read", async () => {
    const { threads, sdk } = setup();
    threads.api.list.mockRejectedValueOnce(new Error("offline"));
    const onChange = vi.fn();
    const stop = watchSideChats(sdk, onChange);
    await vi.advanceTimersByTimeAsync(0);
    expect(onChange).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onChange).toHaveBeenCalledOnce();
    stop();
  });
});

describe("showing a side chat in the tree", () => {
  const input = { sourceThreadId: "source", sideChatId: "side-1" };

  it("nests the existing thread without forking it", async () => {
    const { api, read } = createFakeThreads([source, makeSideChat()]);
    await expect(createSideChatPromoter()(api, input)).resolves.toEqual({
      kind: "shown",
    });
    expect(api.update).toHaveBeenCalledExactlyOnceWith({
      threadId: "side-1",
      parentThreadId: "source",
      visibility: "visible",
      parentNotifications: "off",
    });
    expect(api.fork).not.toHaveBeenCalled();
    expect(read("side-1")?.sourceThreadId).toBe("source");
  });

  it("only opens a side chat that is already in the tree", async () => {
    const { api } = createFakeThreads([
      source,
      makeSideChat({ visibility: "visible", parentThreadId: "source" }),
    ]);
    await expect(createSideChatPromoter()(api, input)).resolves.toEqual({
      kind: "shown",
    });
    expect(api.update).not.toHaveBeenCalled();
  });

  it.each([
    ["archived", { archivedAt: 1 }],
    ["of another source", { sourceThreadId: "other" }],
    ["owned by another plugin", { originPluginId: "bulk-reply" }],
    ["nested under another thread", { parentThreadId: "worker" }],
  ] as const)("rejects a thread that is %s by the time it is picked", async (_label, changes) => {
    const { api } = createFakeThreads([source, makeSideChat(changes)]);
    await expect(createSideChatPromoter()(api, input)).resolves.toEqual({
      kind: "unavailable",
    });
    expect(api.update).not.toHaveBeenCalled();
  });

  it("refuses a source that cannot take children", async () => {
    const { api } = createFakeThreads([
      makeThread({ id: "source", canSpawnChild: false }),
      makeSideChat(),
    ]);
    await expect(createSideChatPromoter()(api, input)).resolves.toEqual({
      kind: "refused",
      reason: "too-deep",
    });
    expect(api.update).not.toHaveBeenCalled();
  });

  it("updates once for a repeated click and can be retried after a failure", async () => {
    const { api, read } = createFakeThreads([source, makeSideChat()]);
    const show = createSideChatPromoter();
    api.update.mockRejectedValueOnce(new Error("HTTP 503: unavailable"));

    const [first, second] = await Promise.allSettled([
      show(api, input),
      show(api, input),
    ]);
    expect(first.status).toBe("rejected");
    expect(second).toEqual({ status: "fulfilled", value: { kind: "busy" } });
    expect(read("side-1")).toMatchObject({
      visibility: "hidden",
      parentThreadId: null,
    });

    await expect(show(api, input)).resolves.toEqual({ kind: "shown" });
  });
});
