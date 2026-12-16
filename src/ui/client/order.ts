// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * External order library widget (served as `/order.js`). The server prepends a
 * `const CATALOG = {…};` statement to this module body (see
 * `src/features/public/order-js.ts`).
 *
 * The trailing named export keeps this a true ES module. A disallowed site
 * loading `/order.js` as a classic `<script>` past CORS hits module-only
 * syntax and fails to run.
 *
 * Catalog text is rendered with `textContent` and DOM nodes, never `innerHTML`,
 * so an owner's listing name cannot inject markup on a host page.
 */

// Type-only import — erased at bundle time, so it pulls no server code into the
// browser bundle while keeping the catalog shape in one place.
import type {
  Catalog,
  CatalogListing,
  CatalogPackage,
} from "#shared/external-order.ts";
import { type RecordCell, recordCell } from "#shared/fp-cells.ts";
import { parseJsonResult } from "#shared/read-json.ts";
import {
  buildActionButton,
  buildCartRow,
  buildCartShell,
  bumpButton,
  setText,
  textElement,
} from "./cart-dom.ts";
import { forEachMatch } from "./dom.ts";

// Injected by the server immediately above this module body.
declare const CATALOG: Catalog;

/** Verbose console logging, gated on the `?debug=true` catalog flag. Off by
 * default so production embeds stay silent. When on, it traces enhancement,
 * cart changes, and navigation to explain why `data-add-listing` links fail. */
const debugLog = (...args: unknown[]): void => {
  if (CATALOG.debug) console.debug("[chobble-order]", ...args);
};

interface CartLine {
  quantity: number;
  slug: string;
}

/** One cart line with its catalog entry: a priced listing, or a whole package
 *  whose count and price its own page owns. */
type ResolvedLine =
  | { entry: CatalogListing; kind: "listing"; quantity: number }
  | { entry: CatalogPackage; kind: "package"; quantity: number };

/** Type guard for a stored cart line, rejecting corrupt host sessionStorage
 * values. Hand-rolled instead of valibot: this widget ships to external
 * sites, and valibot adds +1.3 KB gzipped (~50% more) for two tiny checks. */
const isCartLine = (value: unknown): value is CartLine => {
  const line = value as Partial<CartLine> | null;
  return (
    typeof line === "object" &&
    line !== null &&
    typeof line.slug === "string" &&
    typeof line.quantity === "number" &&
    Number.isInteger(line.quantity) &&
    line.quantity > 0
  );
};

const parseAddQuantity = (raw: string | undefined): number => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : 1;
};

const STORAGE_PREFIX = "tickets:external-order:v1:";
const REGISTRY_KEY = "__chobbleExternalOrder";
const NUMBER_LOCALE = "en";

/** Format minor units the same way the server's `formatCurrency` does, so the
 * widget shows the same numbers as the canonical pages. */
const formatMoney = (minorUnits: number): string =>
  new Intl.NumberFormat(NUMBER_LOCALE, {
    currency: CATALOG.currency,
    style: "currency",
    trailingZeroDisplay: "stripIfInteger",
  }).format(minorUnits / 10 ** CATALOG.decimalPlaces);

/** Look up a slug in a catalog record with an own-property check, so inherited
 * Object.prototype keys (`constructor`, `__proto__`, …) never resolve to a
 * bogus entry. */
const catalogRecord = <TEntry>(
  records: Record<string, TEntry>,
  slug: string,
): TEntry | undefined =>
  Object.hasOwn(records, slug) ? records[slug] : undefined;

/** Parse `raw` as a URL, or null when it is not a valid one. */
const parseUrl = (raw: string): URL | null => {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
};

/** The `/ticket/<slug>` slug of a single-listing-or-package URL on the tickets
 * origin, or null when `raw` is not such a URL. A cross-origin, multi-slug, or
 * malformed value falls through to the link's normal navigation. */
const ticketSlug = (raw: string): string | null => {
  const url = parseUrl(raw);
  if (!url || url.origin !== CATALOG.origin) return null;
  return url.pathname.match(/^\/ticket\/([^/+]+)$/)?.[1] ?? null;
};

/** Resolve a `data-add-listing` URL to an entry of `records`, or null when it
 * is not an enhanceable single-slug URL on the tickets origin. */
const resolveEntry = <TEntry>(
  records: Record<string, TEntry>,
  raw: string,
): TEntry | null => {
  const slug = ticketSlug(raw);
  return slug ? (catalogRecord(records, slug) ?? null) : null;
};

/** A package entry carries no listing id: its count and price belong to its
 * own page, so the cart treats it as one bundle. */
const isPackageEntry = (
  entry: CatalogListing | CatalogPackage,
): entry is CatalogPackage => !("id" in entry);

/** Explain why a `data-add-listing` value cannot be enhanced, so the skip log
 * says WHY rather than just naming the link. Mirrors the checks in
 * `ticketSlug` and `resolveEntry`. */
const skipReason = (raw: string): string => {
  if (!raw) return "no data-add-listing value";
  const url = parseUrl(raw);
  if (!url) return "not a valid URL";
  if (url.origin !== CATALOG.origin)
    return `origin ${url.origin} is not the tickets origin ${CATALOG.origin}`;
  const slug = url.pathname.match(/^\/ticket\/([^/+]+)$/)?.[1];
  if (!slug) return `path ${url.pathname} is not a /ticket/<slug> URL`;
  return `slug "${slug}" is not a known listing or package`;
};

type CartStateData = {
  lines: CartLine[];
  memoryOnly: boolean;
  notice: string;
};

type CartState = RecordCell<CartStateData>;

type CartContext = {
  bodyEl: HTMLDivElement;
  button: HTMLButtonElement;
  dialog: HTMLDialogElement;
  state: CartState;
  storageKey: string;
};

/** Whether a resolved line has a fixed unit price known before checkout. */
const hasFixedPrice = (
  item: ResolvedLine,
): item is Extract<ResolvedLine, { kind: "listing" }> =>
  item.kind === "listing" && !item.entry.variablePrice;

/** Whether a stored slug still exists in the catalog as a package or listing. */
const catalogKind = (slug: string): "listing" | "package" | null => {
  if (catalogRecord(CATALOG.packages, slug) !== undefined) return "package";
  return catalogRecord(CATALOG.listings, slug) !== undefined ? "listing" : null;
};

/** Read raw stored cart JSON, flipping to memory-only on storage errors. */
const readStoredCart = (
  storageKey: string,
  state: CartState,
): { ok: true; raw: string | null } | { ok: false } => {
  try {
    return { ok: true, raw: sessionStorage.getItem(storageKey) };
  } catch {
    state.patch({ memoryOnly: true });
    debugLog("sessionStorage unavailable; cart is memory-only");
    return { ok: false };
  }
};

/** Read the stored cart. A storage *access* failure flips to memory-only,
 * but a corrupt JSON value is just dropped (storage still works). */
const loadCart = (storageKey: string, state: CartState): CartLine[] => {
  const stored = readStoredCart(storageKey, state);
  if (!stored.ok || !stored.raw) return [];
  const parsed = parseJsonResult(stored.raw);
  if (!parsed.ok) {
    // Bad JSON from the host page — discard it but keep using storage.
    debugLog("discarding corrupt stored cart");
    try {
      sessionStorage.removeItem(storageKey);
    } catch {
      state.patch({ memoryOnly: true });
    }
    return [];
  }
  // Untrusted host-page state, not app data: keep only well-formed entries
  // so a corrupt value like `[null]` cannot throw in reconcileLines().
  return Array.isArray(parsed.value) ? parsed.value.filter(isCartLine) : [];
};

const saveCart = (storageKey: string, state: CartState): void => {
  const { lines, memoryOnly } = state.get();
  if (memoryOnly) return;
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(lines));
  } catch {
    state.patch({ memoryOnly: true });
  }
};

/** Drop stored slugs missing from the catalog (hidden, removed, or inactive)
 * and merge duplicate lines for one slug. Corrupt storage can hold both.
 * Unmerged duplicates emit `q_<id>` twice in the Continue URL, where only
 * the first counts. Records a notice when items are dropped. */
const reconcileLines = (lines: CartLine[], state: CartState): CartLine[] => {
  const valid = lines.flatMap((line) => {
    const kind = catalogKind(line.slug);
    return kind !== null ? [{ kind, line }] : [];
  });
  if (valid.length < lines.length) {
    state.patch({
      notice: "Some items are no longer available and were removed.",
    });
    debugLog("reconcile dropped unavailable cart items");
  }
  return [...Map.groupBy(valid, (item) => item.line.slug)].map(
    ([slug, group]) => ({
      // A package is one bundle per line, so corrupt or doubled stored lines
      // never raise its count past one.
      quantity: group.some((item) => item.kind === "package")
        ? 1
        : group.reduce((total, item) => total + item.line.quantity, 0),
      slug,
    }),
  );
};

const resolvedLines = (lines: readonly CartLine[]): ResolvedLine[] =>
  lines.flatMap((line): ResolvedLine[] => {
    const listing = catalogRecord(CATALOG.listings, line.slug);
    if (listing) {
      return [{ entry: listing, kind: "listing", quantity: line.quantity }];
    }
    const pkg = catalogRecord(CATALOG.packages, line.slug);
    return pkg
      ? [{ entry: pkg, kind: "package", quantity: line.quantity }]
      : [];
  });

const continueUrl = (lines: readonly ResolvedLine[]): string | null => {
  if (lines.length === 0) return null;
  const slugs = lines.map((line) => line.entry.slug).join("+");
  // A package carries no `q_` prefill — its page's count selector already
  // defaults to one bundle, exactly as the internal /order gallery books it.
  const query = lines
    .filter((line) => line.kind === "listing")
    .map((line) => `q_${line.entry.id}=${line.quantity}`)
    .join("&");
  return `${CATALOG.origin}/ticket/${slugs}${
    query.length > 0 ? `?${query}` : ""
  }`;
};

const continueButton = (lines: readonly ResolvedLine[]): HTMLElement => {
  const url = continueUrl(lines);
  return buildActionButton("Continue", "continue", () => {
    debugLog("continue ->", url);
    if (url) globalThis.location.assign(url);
  });
};

const renderCartRow = (
  item: ResolvedLine,
  onSetQuantity: (slug: string, quantity: number) => void,
): HTMLElement =>
  buildCartRow({
    isPackage: item.kind === "package",
    name: item.entry.name,
    onSetQuantity: (next) => onSetQuantity(item.entry.slug, next),
    priceText: hasFixedPrice(item)
      ? formatMoney(item.entry.unitPrice * item.quantity)
      : "Price set at checkout",
    quantity: item.quantity,
  });

const renderCartBody = (
  ctx: CartContext,
  onSetQuantity: (slug: string, quantity: number) => void,
): void => {
  const { bodyEl, dialog, state } = ctx;
  bodyEl.replaceChildren(textElement("h2", "Your cart"));

  const { lines: cartLines, notice } = state.get();
  if (notice) {
    bodyEl.appendChild(textElement("p", notice, "notice"));
    state.patch({ notice: "" });
  }

  const lines = resolvedLines(cartLines);
  // A package's price is fixed on its own page, so it keeps the subtotal
  // indicative exactly as a variable-price listing does.
  const hasVariable = lines.some((item) => !hasFixedPrice(item));
  const subtotal = lines.reduce(
    (total, item) =>
      hasFixedPrice(item)
        ? total + item.entry.unitPrice * item.quantity
        : total,
    0,
  );
  for (const item of lines) {
    bodyEl.appendChild(renderCartRow(item, onSetQuantity));
  }

  if (lines.length > 0) {
    const subtotalText = hasVariable
      ? `Subtotal from ${formatMoney(subtotal)}`
      : `Subtotal ${formatMoney(subtotal)}`;
    bodyEl.append(
      textElement("p", subtotalText, "subtotal"),
      textElement(
        "p",
        "Final total, fees, and availability are confirmed at checkout.",
        "caveat",
      ),
      continueButton(lines),
    );
  } else {
    bodyEl.appendChild(textElement("p", "Your cart is empty."));
  }

  bodyEl.appendChild(buildActionButton("Close", "close", () => dialog.close()));
};

/** Rebuild the button label and (if open) the dialog body. */
const renderCart = (ctx: CartContext): void => {
  const count = ctx.state
    .get()
    .lines.reduce((sum, line) => sum + line.quantity, 0);
  ctx.button.hidden = count === 0;
  ctx.button.setAttribute(
    "aria-label",
    `View cart, ${count} item${count === 1 ? "" : "s"}`,
  );
  setText(ctx.button.querySelector(".count"), String(count));
  renderCartBody(ctx, (slug, quantity) => setCartQuantity(ctx, slug, quantity));
};

const setCartQuantity = (
  ctx: CartContext,
  slug: string,
  quantity: number,
): void => {
  ctx.state.update((current) => ({
    ...current,
    lines: current.lines.flatMap((line) => {
      if (line.slug !== slug) return [line];
      return quantity > 0 ? [{ quantity, slug }] : [];
    }),
  }));
  saveCart(ctx.storageKey, ctx.state);
  renderCart(ctx);
};

const addCartEntry = (
  ctx: CartContext,
  entry: CatalogListing | CatalogPackage,
  quantity: number,
): void => {
  const { lines } = ctx.state.get();
  const existing = lines.find((line) => line.slug === entry.slug);
  // A package is one bundle per line — its own page owns the count — so its
  // quantity stays at one however often its link is clicked.
  const added = isPackageEntry(entry)
    ? 1
    : (existing?.quantity ?? 0) + quantity;
  const nextLines = existing
    ? lines.map((line) =>
        line.slug === entry.slug ? { ...line, quantity: added } : line,
      )
    : [...lines, { quantity: added, slug: entry.slug }];
  ctx.state.patch({ lines: nextLines });
  saveCart(ctx.storageKey, ctx.state);
  renderCart(ctx);
  bumpButton(ctx.button);
  debugLog("add", entry.slug, `x${quantity}`, "cart now", nextLines);
};

const createCartController = (): ((
  entry: CatalogListing | CatalogPackage,
  quantity: number,
) => void) => {
  const storageKey = STORAGE_PREFIX + CATALOG.origin;
  const state = recordCell<CartStateData>({
    lines: [],
    memoryOnly: false,
    notice: "",
  });
  state.patch({ lines: reconcileLines(loadCart(storageKey, state), state) });
  // Persist the reconciled cart so a pruned/normalised list replaces the
  // stale stored value instead of being re-pruned on every navigation.
  saveCart(storageKey, state);

  const { bodyEl, button, dialog, host } = buildCartShell(() => {
    renderCart(ctx);
    dialog.showModal();
  });
  const ctx: CartContext = { bodyEl, button, dialog, state, storageKey };
  renderCart(ctx);
  document.body.appendChild(host);
  return (entry, quantity) => addCartEntry(ctx, entry, quantity);
};

const init = (): void => {
  // The registry is keyed by tickets origin. Duplicate tags for one origin
  // reuse one controller, while two ticket sites on one page get separate
  // carts. The key is a const, so the slot is read and written dynamically.
  const registry: Record<string, unknown> =
    Reflect.get(globalThis, REGISTRY_KEY) ?? {};
  // single-assignment-ignore: registers global cross-script external order map
  Reflect.set(globalThis, REGISTRY_KEY, registry);
  if (registry[CATALOG.origin]) {
    debugLog("already initialised for", CATALOG.origin);
    return;
  }

  debugLog("init", {
    listings: Object.keys(CATALOG.listings).length,
    origin: CATALOG.origin,
  });
  const addEntry = createCartController();
  // single-assignment-ignore: records initialized origin in global registry
  registry[CATALOG.origin] = addEntry;

  const enhance = (link: HTMLAnchorElement): void => {
    if (link.dataset.chobbleEnhanced) return;
    const raw = link.dataset.addListing ?? "";
    if (
      !resolveEntry(CATALOG.listings, raw) &&
      !resolveEntry(CATALOG.packages, raw)
    ) {
      debugLog(
        "skipped un-enhanceable link",
        link.dataset.addListing,
        `- ${skipReason(raw)}`,
      );
      return;
    }
    link.dataset.chobbleEnhanced = "1";
    debugLog("enhanced", link.dataset.addListing);
    link.addEventListener("click", (event) => {
      // Re-resolve at click time: an SPA can repoint `data-add-listing` after
      // enhancement, and re-scans skip already-enhanced links. If it now points
      // outside the catalog, fall through to normal navigation.
      const current = link.dataset.addListing ?? "";
      const entry =
        resolveEntry(CATALOG.listings, current) ??
        resolveEntry(CATALOG.packages, current);
      if (entry) {
        event.preventDefault();
        addEntry(entry, parseAddQuantity(link.dataset.addQuantity));
      }
    });
  };

  const scan = (): void =>
    forEachMatch<HTMLAnchorElement>("a[data-add-listing]", enhance);

  scan();
  new MutationObserver(scan).observe(document.body, {
    childList: true,
    subtree: true,
  });
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}

// Keep a named export instead of `export {}` (which the minifier drops) so
// the bundle keeps module-only syntax. A disallowed site loading `/order.js`
// as a classic `<script>` hits ESM syntax and the browser refuses to run it.
export function isExternalOrderModule(): boolean {
  return true;
}
