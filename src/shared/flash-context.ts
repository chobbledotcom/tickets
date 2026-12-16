// effects: pure
/**
 * Per-request flash message context via AsyncLocalStorage.
 * Populated automatically by middleware from the flash cookie.
 * Consumed by templates via getFlash() — no manual reading needed in handlers.
 */

import {
  currentRequestStore,
  requestSlot,
  storeSlot,
  withRequestStore,
} from "#shared/request-context.ts";

/** Flash message shape — fields are only present when a message exists */
export type Flash = {
  success?: string | undefined;
  error?: string | undefined;
  info?: string | undefined;
  result?: string | undefined;
  /**
   * Redemption token for the in-memory form re-fill stash. Carried in the
   * flash cookie and consumed at the read seam. Never stored in the flash
   * context itself.
   */
  formToken?: string;
};

/**
 * Internal store shape: the flash message plus two render-coordination fields.
 * The `formId` field names the form a redirect targeted (`?form=`), so a
 * matching CsrfForm renders the flash inline. The `consumed` flag is set once
 * any component renders it, so the Layout backstop does not render it twice.
 */
export type FlashStore = Flash & { formId?: string; consumed?: boolean };

const FLASH_SLOT = storeSlot("flash", () => ({}));

const patchFlashStore = (patch: Partial<FlashStore>): void => {
  const existing = requestSlot(FLASH_SLOT);
  if (existing === undefined) return;
  withRequestStore((store) => {
    FLASH_SLOT.write(store, { ...existing, ...patch });
  });
};

/** Record which form a redirect targeted. The matching CsrfForm then renders
 *  the flash inline instead of the Layout rendering it at the top of the
 *  page. */
export const setFlashFormId = (formId: string | null): void => {
  if (formId) patchFlashStore({ formId });
};

export const getFlashFormId = (): string | undefined =>
  currentRequestStore()?.flash?.formId;

/** Mark the flash as rendered, so the Layout backstop will not render it again. */
export const consumeFlash = (): void => {
  patchFlashStore({ consumed: true });
};

/** Whether the flash has already been rendered this request. */
export const flashConsumed = (): boolean =>
  currentRequestStore()?.flash?.consumed === true;

/** Set the flash context for the current request (called by middleware).
 *  Throws outside a request scope: a silent drop hides the buyer's
 *  message. */
export const setFlashContext = (flash: Flash): void => {
  const existing = requestSlot(FLASH_SLOT);
  if (existing === undefined) {
    throw new Error("setFlashContext ran outside a request scope");
  }
  withRequestStore((store) => {
    FLASH_SLOT.write(store, {
      ...existing,
      error: flash.error,
      info: flash.info,
      result: flash.result,
      success: flash.success,
    });
  });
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
