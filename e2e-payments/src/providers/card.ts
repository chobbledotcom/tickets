/**
 * Resilient helpers for filling a hosted-checkout card form. Hosted pages differ
 * across providers and change over time — some put card inputs at the top level
 * (Stripe Checkout), others inside iframes (Square/SumUp Web Payments SDK). Each
 * logical field is therefore tried against a list of candidate selectors, in the
 * top document and inside every same-origin-accessible iframe, so a provider
 * tweak to one selector doesn't break the whole flow.
 */

import { fillLocator } from "#e2e/browser.ts";
import { log, warn } from "#e2e/log.ts";
import {
  tryFirstVisibleIn,
  type VisibleAction,
} from "#e2e/providers/visible-action.ts";
import { pollUntil } from "#e2e/util.ts";
import type { Frame, Locator, Page } from "#scripts/playwright.ts";

const REQUIRED_FILL_TIMEOUT = 15_000;
const OPTIONAL_FILL_TIMEOUT = 8_000;
const UNCHECK_TIMEOUT = 3_000;

/** All frames worth searching: the main frame plus every child frame. */
const searchRoots = (page: Page): (Page | Frame)[] => [page, ...page.frames()];

/**
 * Poll the page and its frames until `act` succeeds on the first visible
 * locator matching any candidate selector, then return its result. Returns null
 * if nothing matched before timeoutMs — the caller decides whether that is
 * fatal.
 */
const withFirstVisible = <T>(
  page: Page,
  selectors: string[],
  timeoutMs: number,
  act: VisibleAction<T, Locator>,
): Promise<T | null> =>
  pollUntil(
    timeoutMs,
    async () => {
      for (const root of searchRoots(page)) {
        const attempted = await tryFirstVisibleIn(root, selectors, act);
        if (attempted.matched) return attempted.value;
      }
      return null;
    },
    250,
  );

const uncheckMatched =
  (label: string, timeoutMs: number): VisibleAction<boolean, Locator> =>
  async (loc: Locator, selector: string): Promise<boolean> => {
    if (!(await loc.isChecked({ timeout: timeoutMs }))) return false;
    await loc.uncheck({ timeout: timeoutMs });
    log(`  unchecked ${label} via "${selector}"`);
    return true;
  };

/** Try each selector across the page and its frames; fill the first that shows. */
export const fillFirst = async (
  page: Page,
  label: string,
  selectors: string[],
  value: string,
  {
    required = true,
    type = false,
  }: { required?: boolean; type?: boolean } = {},
): Promise<boolean> => {
  const timeoutMs = required ? REQUIRED_FILL_TIMEOUT : OPTIONAL_FILL_TIMEOUT;
  const filled = await withFirstVisible(
    page,
    selectors,
    timeoutMs,
    async (loc, selector) => {
      if (type) {
        // Some hosted fields (Stripe's card iframe) track real keystrokes and
        // ignore a programmatic .fill(), reporting the field as still "Required" —
        // so click and type the value character by character.
        await loc.click({ timeout: timeoutMs });
        await loc.pressSequentially(value, {
          delay: 25,
          timeout: timeoutMs,
        });
      } else {
        await fillLocator(loc, value, { timeout: timeoutMs });
      }
      log(`  filled ${label} via "${selector}"`);
      return true;
    },
  );
  if (filled) return true;
  const msg = `could not locate field "${label}" on the hosted checkout page`;
  if (required) throw new Error(msg);
  warn(`  ${msg} (optional — continuing)`);
  return false;
};

/** Uncheck the first visible checkbox matching any selector across frames. */
export const uncheckFirst = async (
  page: Page,
  label: string,
  selectors: string[],
  timeoutMs = UNCHECK_TIMEOUT,
): Promise<boolean> =>
  (await withFirstVisible(
    page,
    selectors,
    timeoutMs,
    uncheckMatched(label, timeoutMs),
  )) === true;

/** Click the first visible submit control matching any candidate selector. */
export const clickFirst = async (
  page: Page,
  label: string,
  selectors: string[],
): Promise<void> => {
  const clicked = await withFirstVisible(
    page,
    selectors,
    REQUIRED_FILL_TIMEOUT,
    async (loc, selector) => {
      await loc.click({ timeout: REQUIRED_FILL_TIMEOUT });
      log(`  clicked ${label} via "${selector}"`);
      return true;
    },
  );
  if (!clicked) {
    throw new Error(
      `could not locate "${label}" control on the hosted checkout page`,
    );
  }
};

/**
 * Fill a single input that lives inside a cross-origin iframe, located by the
 * iframe's title (case-insensitive substring). frameLocator auto-waits for the
 * iframe and its input to attach, which is more robust than enumerating
 * page.frames() and racing their load — the approach that works for the card
 * fields on Stripe Checkout and the Braintree hosted fields SumUp embeds.
 * Returns false (rather than throwing) if the frame/input never shows, so
 * callers can fall back to a same-frame search.
 */
export const fillFrameInput = async (
  page: Page,
  label: string,
  titleSubstrings: string[],
  inputSelector: string,
  value: string,
  timeoutMs = 8_000,
): Promise<boolean> => {
  const selector = titleSubstrings
    .map((t) => `iframe[title*="${t}" i]`)
    .join(", ");
  const input = page.frameLocator(selector).locator(inputSelector).first();
  try {
    await fillLocator(input, value, { timeout: timeoutMs });
    log(`  filled ${label} (iframe by title)`);
    return true;
  } catch {
    return false;
  }
};

/** Sandbox card details to enter on a hosted checkout page. */
export interface CardDetails {
  cvc: string;
  email?: string;
  /** Expiry as digits or MM/YY — fields auto-format on input. */
  expiry: string;
  name?: string;
  number: string;
  postal?: string;
}

/**
 * Standard, provider-agnostic candidate selectors for each card field. Payment
 * forms follow the WHATWG autocomplete tokens (cc-number/cc-exp/cc-csc/cc-name),
 * so those are tried first; the rest are common name/id/placeholder/aria
 * fallbacks. fillFirst also searches child frames, covering SDK iframes.
 */
/* jscpd:ignore-start -- static hosted-checkout card input CSS selectors, not code */
const CARD_SELECTORS = {
  cvc: [
    'input[autocomplete="cc-csc"]',
    'input[name="cvc"]',
    'input[name="cvv"]',
    'input[name="cvcNumber"]',
    'input[name="securityCode"]',
    'input[id*="cvc" i]',
    'input[id*="cvv" i]',
    'input[placeholder*="cvc" i]',
    'input[placeholder*="cvv" i]',
    'input[aria-label*="security code" i]',
    "#cardCvc",
  ],
  email: [
    'input[autocomplete="email"]',
    'input[type="email"]',
    'input[name="email"]',
    "#email",
  ],
  expiry: [
    'input[autocomplete="cc-exp"]',
    'input[name="exp-date"]',
    'input[name="expiry"]',
    'input[name="expiration"]',
    'input[name="expirationDate"]',
    'input[name="expiryDate"]',
    'input[name="cardExpiry"]',
    'input[id*="expir" i]',
    'input[placeholder*="mm / yy" i]',
    'input[placeholder*="mm/yy" i]',
    'input[aria-label*="expir" i]',
    "#cardExpiry",
  ],
  name: [
    'input[autocomplete="cc-name"]',
    'input[name="cardholder-name"]',
    'input[name="cardHolder"]',
    'input[name="card-holder-name"]',
    'input[name="name"]',
    'input[id*="cardholder" i]',
    'input[placeholder*="name on card" i]',
    'input[aria-label*="cardholder" i]',
    "#billingName",
  ],
  number: [
    'input[autocomplete="cc-number"]',
    'input[name="cardnumber"]',
    'input[name="cardNumber"]',
    'input[name="number"]',
    'input[id*="card-number" i]',
    'input[id*="cardnumber" i]',
    'input[name*="cardnumber" i]',
    'input[placeholder*="card number" i]',
    'input[aria-label*="card number" i]',
    "#cardNumber",
  ],
  postal: [
    'input[autocomplete="postal-code"]',
    'input[autocomplete="billing postal-code"]',
    'input[name="postal"]',
    'input[name="postalCode"]',
    'input[name="postal-code"]',
    'input[name="zip"]',
    'input[id*="postal" i]',
    'input[id*="zip" i]',
    "#billingPostalCode",
  ],
} satisfies Record<keyof CardDetails, string[]>;
/* jscpd:ignore-end */

/**
 * Fill a hosted checkout's card form using the standard selectors. Pass
 * `type: true` to enter values as real keystrokes (needed for Stripe Checkout,
 * whose card iframe ignores a programmatic fill).
 */
export const fillCard = async (
  page: Page,
  card: CardDetails,
  { type = false }: { type?: boolean } = {},
): Promise<void> => {
  if (card.email) {
    await fillFirst(page, "email", CARD_SELECTORS.email, card.email, {
      required: false,
      type,
    });
  }
  await fillFirst(page, "card number", CARD_SELECTORS.number, card.number, {
    type,
  });
  await fillFirst(page, "expiry", CARD_SELECTORS.expiry, card.expiry, { type });
  await fillFirst(page, "cvc", CARD_SELECTORS.cvc, card.cvc, { type });
  if (card.name) {
    await fillFirst(page, "cardholder name", CARD_SELECTORS.name, card.name, {
      required: false,
      type,
    });
  }
  if (card.postal) {
    await fillFirst(page, "postal code", CARD_SELECTORS.postal, card.postal, {
      required: false,
      type,
    });
  }
};
