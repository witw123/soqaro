import { describe, expect, it, vi } from "vitest";
import {
  executeQueueBatchRemoval,
  hasOpenModalDialog,
  pruneSelectedQueueItemIds,
  shouldDismissQueueDrawerOnPointerDown
} from "./queue-batch-utils";

describe("queue-batch-utils", () => {
  it("does not dismiss the queue drawer when clicking inside a portaled confirmation dialog", () => {
    const rootElement = { contains: vi.fn(() => false) };
    const portalTarget = {
      closest: vi.fn((selector: string) =>
        selector.includes('[role="alertdialog"]') ? { role: "alertdialog" } : null
      )
    } as unknown as EventTarget;

    expect(
      shouldDismissQueueDrawerOnPointerDown({
        target: portalTarget,
        rootElement,
        isConfirmDialogOpen: true
      })
    ).toBe(false);

    expect(
      shouldDismissQueueDrawerOnPointerDown({
        target: portalTarget,
        rootElement,
        isConfirmDialogOpen: false
      })
    ).toBe(false);

    const outsideTarget = { closest: vi.fn(() => null) } as unknown as EventTarget;
    expect(
      shouldDismissQueueDrawerOnPointerDown({
        target: outsideTarget,
        rootElement,
        isConfirmDialogOpen: false
      })
    ).toBe(true);

    const insideTarget = { closest: vi.fn(() => null) } as unknown as EventTarget;
    expect(
      shouldDismissQueueDrawerOnPointerDown({
        target: insideTarget,
        rootElement: { contains: () => true },
        isConfirmDialogOpen: false
      })
    ).toBe(false);
  });

  it("detects open modal alertdialogs before closing underlying overlays", () => {
    expect(hasOpenModalDialog({ querySelector: () => ({}) as Element })).toBe(true);
    expect(hasOpenModalDialog({ querySelector: () => null })).toBe(false);
    expect(hasOpenModalDialog(null)).toBe(false);
  });

  it("prunes removed queue item IDs while preserving reference identity when unchanged", () => {
    const selected = new Set(["q-1", "q-2", "q-stale"]);
    const pruned = pruneSelectedQueueItemIds(selected, [{ id: "q-1" }, { id: "q-2" }, { id: "q-3" }]);
    expect(Array.from(pruned)).toEqual(["q-1", "q-2"]);

    const unchanged = pruneSelectedQueueItemIds(pruned, [{ id: "q-1" }, { id: "q-2" }]);
    expect(unchanged).toBe(pruned);

    expect(pruneSelectedQueueItemIds(selected, []).size).toBe(0);
  });

  it("chunks large batch removals and falls back to single removals when needed", async () => {
    const onRemoveQueueItems = vi.fn<(queueItemIds: string[]) => Promise<void>>(async () => undefined);
    const onRemoveQueueItem = vi.fn<(queueItemId: string) => Promise<void>>(async () => undefined);
    const ids = Array.from({ length: 105 }, (_, idx) => `q-${idx + 1}`);

    await executeQueueBatchRemoval({
      ids,
      onRemoveQueueItems,
      onRemoveQueueItem,
      batchLimit: 50
    });

    expect(onRemoveQueueItems).toHaveBeenCalledTimes(3);
    expect(onRemoveQueueItems.mock.calls.map(([batch]) => batch.length)).toEqual([50, 50, 5]);
    expect(onRemoveQueueItem).not.toHaveBeenCalled();

    await executeQueueBatchRemoval({
      ids: ["q-a", "q-b"],
      onRemoveQueueItem
    });
    expect(onRemoveQueueItem).toHaveBeenCalledTimes(2);
    expect(onRemoveQueueItem).toHaveBeenNthCalledWith(1, "q-a");
    expect(onRemoveQueueItem).toHaveBeenNthCalledWith(2, "q-b");
  });
});
