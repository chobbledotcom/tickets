// effects: pure
/**
 * Per-request flash message context via AsyncLocalStorage.
 * Populated automatically by middleware from the flash cookie.
 * Consumed by templates via getFlash() — no manual reading needed in handlers.
 */

import {
  currentRequestStore,
  patchRequestSlot,
  requestField,
  requestSlotAction,
  storeSlot,
} from "#shared/request-context.ts";

/** Flash message shape — fields are only present when a message exists */
export type Flash = {
  success?: string | undefined;
  error?: string | undefined;
  info?: string | undefined;
  result?: string | undefined;
};

/**
 * Internal store shape: the flash message and its display state.
 * The `formId` field names the form a redirect targeted (`?form=`), so a
 * matching CsrfForm renders the flash inline. The `consumed` flag is set once
 * any component renders it, so the Layout backstop does not render it twice.
 */
export type FlashStore = Flash & {
  formId?: string;
  consumed?: boolean;
  conflictPage?: string;
  staleEdit?: boolean;
};

const FLASH_SLOT = storeSlot("flash", () => ({}));
const patchFlash = patchRequestSlot(FLASH_SLOT);

/** A full date or a busy task can also give 409, but a reload cannot fix it. */
export const staleEditMessage = (message: string): string => {
  patchFlash({ staleEdit: true });
  return message;
};

export const getLatestEditPage = requestField(
  (store) => (store.flash?.staleEdit ? store.flash.conflictPage : undefined),
  undefined,
);

/** Only an authorised GET page can offer a fresh copy of the record. */
export const setConflictPage = (conflictPage: string): void => {
  patchFlash({ conflictPage });
};

export const getConflictPage = requestField(
  (store) => store.flash?.conflictPage,
  undefined,
);

/** Record which form a redirect targeted. The matching CsrfForm then renders
 *  the flash inline instead of the Layout rendering it at the top of the
 *  page. */
export const setFlashFormId = (formId: string | null): void => {
  if (formId) patchFlash({ formId });
};

export const getFlashFormId = requestField(
  (store) => store.flash?.formId,
  undefined,
);

/** Mark the flash as rendered, so the Layout backstop will not render it again. */
export const consumeFlash = requestSlotAction(FLASH_SLOT, { consumed: true });

/** Whether the flash has already been rendered this request. */
export const flashConsumed = (): boolean =>
  currentRequestStore()?.flash?.consumed === true;

/** Set the flash context for the current request (called by middleware).
 *  Throws outside a request scope: a silent drop hides the buyer's
 *  message. */
export const setFlashContext = (flash: Flash): void => {
  const updated = patchFlash({
    error: flash.error,
    info: flash.info,
    result: flash.result,
    success: flash.success,
  });
  if (!updated) {
    throw new Error("setFlashContext ran outside a request scope");
  }
};

/** Get the current flash message (for use in templates/handlers) */
export const getFlash = (): Flash => {
  const store = currentRequestStore()?.flash;
  return {
    error: store?.error,
    info: store?.info,
    result: store?.result,
    success: store?.success,
  };
};

/** Whether the current request has a flash message */
export const hasFlash = (): boolean => {
  const store = currentRequestStore()?.flash;
  return (
    store?.success !== undefined ||
    store?.error !== undefined ||
    store?.info !== undefined
  );
};
