import type { QueueItem } from "@soqaro/shared";

export const QUEUE_BATCH_REMOVE_LIMIT = 1000;

const MODAL_DIALOG_ELEMENT_SELECTOR = '[role="alertdialog"], [role="dialog"]';
const OPEN_MODAL_DIALOG_SELECTOR = '[role="alertdialog"][data-state="open"], [role="dialog"][data-state="open"]';

export function hasOpenModalDialog(doc: Pick<Document, "querySelector"> | null | undefined = typeof document !== "undefined" ? document : null): boolean {
  return Boolean(doc?.querySelector(OPEN_MODAL_DIALOG_SELECTOR));
}

export function shouldDismissQueueDrawerOnPointerDown({
  target,
  rootElement,
  isConfirmDialogOpen
}: {
  target: EventTarget | null;
  rootElement: Pick<HTMLElement, "contains"> | null;
  isConfirmDialogOpen: boolean;
}): boolean {
  if (isConfirmDialogOpen) {
    return false;
  }

  const targetElement = target as { closest?: (selector: string) => unknown } | null;
  if (targetElement?.closest?.(MODAL_DIALOG_ELEMENT_SELECTOR)) {
    return false;
  }

  if (!rootElement) {
    return false;
  }

  return !rootElement.contains(target as Node);
}

export function pruneSelectedQueueItemIds(
  previous: Set<string>,
  queue: ReadonlyArray<Pick<QueueItem, "id">>
): Set<string> {
  if (previous.size === 0 || queue.length === 0) {
    return previous.size === 0 ? previous : new Set();
  }

  const activeIds = new Set(queue.map((item) => item.id));
  let hasStaleId = false;
  for (const id of previous) {
    if (!activeIds.has(id)) {
      hasStaleId = true;
      break;
    }
  }
  if (!hasStaleId) {
    return previous;
  }

  const next = new Set<string>();
  for (const id of previous) {
    if (activeIds.has(id)) {
      next.add(id);
    }
  }
  return next;
}

export async function executeQueueBatchRemoval({
  ids,
  onRemoveQueueItems,
  onRemoveQueueItem,
  batchLimit = QUEUE_BATCH_REMOVE_LIMIT
}: {
  ids: string[];
  onRemoveQueueItems?: (queueItemIds: string[]) => Promise<void>;
  onRemoveQueueItem: (queueItemId: string) => Promise<void>;
  batchLimit?: number;
}): Promise<void> {
  if (ids.length === 0) return;

  if (onRemoveQueueItems) {
    for (let index = 0; index < ids.length; index += batchLimit) {
      await onRemoveQueueItems(ids.slice(index, index + batchLimit));
    }
    return;
  }

  for (const id of ids) {
    await onRemoveQueueItem(id);
  }
}
