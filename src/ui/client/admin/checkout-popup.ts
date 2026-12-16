// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Stripe checkout popup: opens Stripe in a new window when embedded in an iframe.
 * No-JS fallback: the Pay Now link has target="_blank" and works as a plain link. */
import { stateCell } from "#shared/fp-cells.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  navigateTo,
  requiredAttribute,
  requiredChild,
} from "#src/ui/client/dom.ts";

export const initCheckoutPopup = (): void => {
  const checkoutPopup = document.querySelector<HTMLElement>(
    "[data-checkout-popup]",
  );
  if (!checkoutPopup) return;

  const checkoutUrl = requiredAttribute(checkoutPopup, "data-checkout-popup");
  // Rendered by checkoutPopupPage with the iframe param already applied.
  const successHref = requiredAttribute(checkoutPopup, "data-success-href");
  const waitingEl = requiredChild<HTMLElement>(
    checkoutPopup,
    "[data-checkout-waiting]",
  );
  const openLink = requiredChild<HTMLAnchorElement>(
    checkoutPopup,
    "[data-open-checkout]",
  );
  const openLinkParent = requireValue(
    openLink.parentElement,
    "Checkout link has no parent element",
  );
  const popup = stateCell<Window | null>(null);

  const showPayButton = () => {
    waitingEl.hidden = true;
    openLinkParent.hidden = false;
  };

  // Listen for postMessage from the popup success/cancel page
  window.addEventListener("message", (e) => {
    if (e.origin !== location.origin) return;
    if (e.data?.type === "payment-success") {
      // Navigate the iframe to the real success page — single code path
      navigateTo(successHref);
    } else if (e.data?.type === "payment-cancel") {
      showPayButton();
    }
  });

  // Track popup and detect when it closes without completing
  const pollPopup = () => {
    const current = popup.get();
    if (!current || current.closed) {
      showPayButton();
      return;
    }
    setTimeout(pollPopup, 500);
  };

  openLink.addEventListener("click", (e) => {
    // Open without noopener so the popup can access window.opener for postMessage
    const w = window.open(checkoutUrl, "_blank");
    if (w) {
      e.preventDefault();
      popup.write(w);
      openLinkParent.hidden = true;
      waitingEl.hidden = false;
      pollPopup();
    }
    // If popup blocked (w is null), default link action fires — graceful fallback
  });
};
