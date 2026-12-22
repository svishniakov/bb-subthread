import { describe, expect, it } from "vitest";
import { createSubthreadCreator } from "../src/create-subthread.js";
import { createFakeThreads, makeThread, type FakeThread } from "./fake-threads.js";

const FORKABLE = new Set(["claude-code"]);
const LATEST = { sourceThreadId: "source", forkableProviderIds: FORKABLE };

function setup(source: Partial<FakeThread> = {}) {
  const threads = createFakeThreads([makeThread({ id: "source", ...source })]);
  return { threads, create: createSubthreadCreator() };
}

describe("creating a subthread", () => {
  it.each([
    ["the latest turn", {}],
    ["a chosen reply", { sourceSeqEnd: 42 }],
  ])("starts with an empty timeline from %s", async (_label, point) => {
    const { threads, create } = setup();
    await create(threads.api, { ...LATEST, ...point });
    expect(threads.showsSourceTimeline("fork-1")).toBe(false);
    expect(threads.read("fork-1")).toMatchObject({
      visibility: "visible",
      parentThreadId: "source",
      parentNotifications: "off",
    });
  });

  it("forks without a prompt, title or environment and nests the fork", async () => {
    const { threads, create } = setup();

    await expect(create(threads.api, LATEST)).resolves.toEqual({
      kind: "created",
      threadId: "fork-1",
    });

    expect(threads.api.fork.mock.calls).toEqual([
      [{ sourceThreadId: "source", visibility: "hidden" }],
    ]);
    expect(threads.api.update.mock.calls).toEqual([
      [
        {
          threadId: "fork-1",
          parentThreadId: "source",
          visibility: "visible",
          parentNotifications: "off",
        },
      ],
    ]);
  });

  it("anchors the fork at the chosen reply", async () => {
    const { threads, create } = setup();
    await create(threads.api, { ...LATEST, sourceSeqEnd: 42 });
    expect(threads.api.fork).toHaveBeenCalledExactlyOnceWith({
      sourceThreadId: "source",
      visibility: "hidden",
      sourceSeqEnd: 42,
    });
  });

  it("never falls back to the latest turn when the chosen point is refused", async () => {
    const { threads, create } = setup();
    const refused = new Error("HTTP 400: no provider checkpoint");
    threads.api.fork.mockRejectedValueOnce(refused);

    await expect(
      create(threads.api, { ...LATEST, sourceSeqEnd: 42 }),
    ).rejects.toBe(refused);
    expect(threads.api.fork).toHaveBeenCalledOnce();
    expect(threads.api.update).not.toHaveBeenCalled();
  });

  it.each([
    ["archived", { archivedAt: 1 }],
    ["hidden", { visibility: "hidden" }],
    ["too-deep", { canSpawnChild: false }],
    ["no-environment", { environmentId: null }],
    ["provider-cannot-fork", { providerId: "acp-basic" }],
  ] as const)("refuses a source that is %s before forking", async (reason, source) => {
    const { threads, create } = setup(source);
    await expect(create(threads.api, LATEST)).resolves.toEqual({
      kind: "refused",
      reason,
    });
    expect(threads.api.fork).not.toHaveBeenCalled();
  });

  it("leaves the provider check to bb while the directory is not loaded", async () => {
    const { threads, create } = setup({ providerId: "acp-basic" });
    await create(threads.api, { ...LATEST, forkableProviderIds: null });
    expect(threads.api.fork).toHaveBeenCalledOnce();
  });

  it("ignores a repeated click while the first one is running", async () => {
    const { threads, create } = setup();
    const results = await Promise.all([
      create(threads.api, LATEST),
      create(threads.api, LATEST),
    ]);
    expect(results.map((result) => result.kind)).toEqual(["created", "busy"]);
    expect(threads.api.fork).toHaveBeenCalledOnce();
  });

  it("creates another subthread for a new click after success", async () => {
    const { threads, create } = setup();
    await create(threads.api, LATEST);
    await expect(create(threads.api, LATEST)).resolves.toMatchObject({
      threadId: "fork-2",
    });
  });
});

describe("a fork that could not be nested", () => {
  async function setupUnlinked() {
    const context = setup();
    const error = new Error("HTTP 503: unavailable");
    context.threads.api.update.mockRejectedValueOnce(error);
    await expect(context.create(context.threads.api, LATEST)).resolves.toEqual({
      kind: "unlinked",
      threadId: "fork-1",
      error,
    });
    return context;
  }

  it("stays hidden and is nested by the next click instead of forking again", async () => {
    const { threads, create } = await setupUnlinked();
    expect(threads.read("fork-1")).toMatchObject({
      visibility: "hidden",
      archivedAt: null,
      parentThreadId: null,
    });

    await expect(create(threads.api, LATEST)).resolves.toEqual({
      kind: "created",
      threadId: "fork-1",
    });
    expect(threads.api.fork).toHaveBeenCalledOnce();
    expect(threads.read("fork-1")).toMatchObject({
      visibility: "visible",
      parentThreadId: "source",
    });
  });

  it("is opened without a second update when only the response was lost", async () => {
    const { threads, create } = setup();
    threads.loseUpdateResponse(new TypeError("Failed to fetch"));
    await expect(create(threads.api, LATEST)).resolves.toMatchObject({
      kind: "unlinked",
      threadId: "fork-1",
    });
    await expect(create(threads.api, LATEST)).resolves.toEqual({
      kind: "created",
      threadId: "fork-1",
    });
    expect(threads.api.update).toHaveBeenCalledOnce();
  });

  it("is not opened while it has the right parent but is still hidden", async () => {
    const { threads, create } = await setupUnlinked();
    threads.write("fork-1", { parentThreadId: "source" });
    await create(threads.api, LATEST);
    expect(threads.api.update).toHaveBeenCalledTimes(2);
    expect(threads.api.fork).toHaveBeenCalledOnce();
    expect(threads.read("fork-1")?.visibility).toBe("visible");
  });

  it.each([
    ["archived", { archivedAt: 1 }],
    ["moved elsewhere", { parentThreadId: "other" }],
  ] as const)("is left alone once the user has %s it", async (_label, changes) => {
    const { threads, create } = await setupUnlinked();
    threads.write("fork-1", changes);
    await expect(create(threads.api, LATEST)).resolves.toEqual({
      kind: "created",
      threadId: "fork-2",
    });
    expect(threads.read("fork-1")).toMatchObject(changes);
  });
});
