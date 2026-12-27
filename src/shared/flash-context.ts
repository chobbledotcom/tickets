// effects: pure
/**
 * Per-request flash message context via AsyncLocalStorage.
 * Populated automatically by middleware from the flash cookie.
 * Consumed by templates via getFlash() — no manual reading needed in handlers.
 */

import type { FlashFields } from "#shared/flash-fields.ts";
import {
  currentRequestStore,
  patchRequestSlot,
  requestSlotAction,
  storeSlot,
} from "#shared/request-context.ts";

/** Flash message shape — fields are only present when a message exists */
export type Flash = FlashFields & {
  result?: string | undefined;
  /**
   * Redemption token for the in-memory form re-fill stash. Carried in the
   * flash cookie and consumed at the read seam. Never stored in the flash
   * context itself.
   */
  formToken?: string | undefined;
};

/**
 * Internal store shape: the flash message plus two render-coordination fields.
 * The `formId` field names the form a redirect targeted (`?form=`), so a
 * matching CsrfForm renders the flash inline. The `consumed` flag is set once
 * any component renders it, so the Layout backstop does not render it twice.
 */
export type FlashStore = Flash & { formId?: string; consumed?: boolean };

const FLASH_SLOT = storeSlot("flash", () => ({}));
const patchFlash = patchRequestSlot(FLASH_SLOT);

/** Record which form a redirect targeted. The matching CsrfForm then renders
 *  the flash inline instead of the Layout rendering it at the top of the
 *  page. */
export const setFlashFormId = (formId: string | null): void => {
  if (formId) patchFlash({ formId });
};

export const getFlashFormId = (): string | undefined =>
  currentRequestStore()?.flash?.formId;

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
    warning: flash.warning,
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
    warning: store?.warning,
  };
};

/** Whether the current request has a flash message */
export const hasFlash = (): boolean => {
  const store = currentRequestStore()?.flash;
  return (
    store?.success !== undefined ||
    store?.error !== undefined ||
    store?.info !== undefined ||
    store?.warning !== undefined
  );
};
