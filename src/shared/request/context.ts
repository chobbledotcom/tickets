// effects: pure
/**
 * The one request context. One AsyncLocalStorage frame carries the facts a
 * request sets once at the boundary and reads anywhere below it (#2280).
 *
 * The pending-work queue is a store slot. The entry composes its exit drain.
 * The subrequest budget and the message groups keep their own scopes. Both
 * nest extra scopes inside one request, so a store field cannot hold them
 * (src/shared/subrequest-budget.ts, src/shared/i18n.ts). Outside a request,
 * accessors fall back to the ambient default and mutators write nothing.
 */

import type { QueryLogState } from "#db/query-log-read.ts";
import type { SessionWithUser } from "#db/sessions.ts";
import type { AuditState } from "#db/settings-audit.ts";
import type { FlashStore } from "#shared/flash/context.ts";
import type { SavedFormState } from "#shared/forms/saved-data.ts";
import type { PublicPageClock } from "#shared/public/page-deadline.ts";
import type { SiteMode } from "#shared/read-only-mode.ts";
import { redactPath } from "#shared/redact-path.ts";
import type { SessionState } from "#shared/session/context.ts";
import type { RequestPrivateKeyState } from "#shared/session/private-key.ts";
import {
  hasControlCharacter,
  localDestinationPath,
  localDestinationUrlOrNull,
} from "#shared/url-safety.ts";
import type { AdminFooterState } from "#templates/admin/footer.tsx";
import { createScope, type PromiseTask } from "./scoped.ts";

/** The safe-to-report identity of one request. */
export type RequestTrace = {
  /** The public host the visitor asked for. */
  host: string;
  method: string;
  /** The path with its secrets removed. Names the route, never the person. */
  route: string;
};

/** The facts one request carries. Minted fresh by runWithRequestContext. */
export type RequestStore = {
  baseUrl: string;
  clientIp: string;
  iframe: boolean;
  locale: string;
  requestId: string;
  trace: RequestTrace;
  /** Slots the per-request caches keep their data in
   * (src/shared/request-cache.ts). */
  cache: Map<symbol, unknown>;
  /** Query recording and guard counters, allocated on the request's first
   * database call (src/shared/db/query-log.ts). */
  queryLog?: QueryLogState;
  /**
   * Settings-audit bookkeeping, allocated only while the audit is enabled
   * (src/shared/db/settings-audit.ts).
   *
   * @unread-fields dynamic-read: storeSlot reads and writes the slot field by key.
   */
  settingsAudit?: AuditState;
  /** The flash message, allocated when middleware populates it
   * (src/shared/flash/context.ts). */
  flash?: FlashStore;
  /** An unverified lookup. The final domain selects the cookie for auth. */
  adminSessionLookup?: {
    cookieName: string;
    token: string;
    found: SessionWithUser | null;
  };
  /** Session memoisation, allocated when the session resolves
   * (src/shared/session-context.ts). */
  session?: SessionState;
  /** Per-request memoised private key derivation
   * (src/shared/session/private-key.ts). */
  privateKey?: RequestPrivateKeyState;
  /** The most recently minted CSRF token, for synchronous JSX rendering
   * (src/shared/csrf.ts). */
  csrfToken?: string;
  /** The stashed submitted form for re-filling a redirected form
   * (src/shared/forms/saved-data.ts). */
  savedForm?: SavedFormState;
  /** Set while an admin page renders, consumed by the Layout footer
   * (src/ui/templates/admin/footer.tsx). */
  adminFooter?: AdminFooterState;
  /** Promises that must settle before the response is sent, allocated by the
   * first queue call (src/shared/pending-work.ts). */
  pending?: PromiseLike<unknown>[];
  /** This request's effective domain, written by the pipeline's domain
   * seeding (src/shared/config.ts). Unset until the request seeds it, so
   * reads fall back instead of carrying another request's domain. */
  effectiveDomain?: string;
  /** Only the first settings read can supply the page revision. */
  publicPageOpening?: "pending" | { revision: string | null };
  /** Publish only after the final revision check accepts this response. */
  saveVerifiedPageRead?: (deadline: number) => void;
  /** The clock and first time limit of a cacheable anonymous page. */
  publicPageClock?: PublicPageClock;
  /** @unread-fields dynamic-read: storeSlot reads the mode by key. */
  siteMode?: SiteMode;
  /** The page content's id→image-URL table, merged in by the page's markdown
   * loaders (src/shared/db/images.ts) and read by renderMarkdown's default.
   * Unset until one writes it, so reads resolve no img#N reference. */
  pageImageUrls?: ReadonlyMap<number, string>;
  /** Extra CSP `frame-src` origins collected from rendered `[embed:...]`
   * shortcodes on the current response. */
  embedFrameOrigins?: readonly string[];
};

const requestScope = createScope<RequestStore>();

/** The facts the request boundary resolved before the context began. */
export type RequestFacts = { clientIp: string; locale: string };

/**
 * Run `fn` inside one request context. The store dies when `fn`'s promise
 * settles (the request-scoped leak trap), so a later, unrelated piece of work
 * always reads as outside any request. `locale` is parsed at the composition
 * site, so this module stays free of the i18n import (i18n reads this module,
 * not the other way round).
 *
 * The caller composes {@link runWithPendingWork} around `fn` — the request
 * pipeline and the test fixture do — so the pending-work queue drains while
 * the store is still alive.
 */
const FORM_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export const runWithRequestContext = <T>(
  request: Request,
  facts: RequestFacts,
  fn: PromiseTask<T>,
): Promise<T> => {
  const url = new URL(request.url);
  const rawFormId = url.searchParams.get("form");
  const formId =
    rawFormId && FORM_ID_PATTERN.test(rawFormId) ? rawFormId : null;
  return requestScope.run(
    {
      baseUrl: `${url.protocol}//${url.host}`,
      cache: new Map(),
      clientIp: facts.clientIp,
      ...(formId ? { flash: { formId } } : {}),
      iframe: url.searchParams.get("iframe") === "true",
      locale: facts.locale,
      requestId: generateRequestId(),
      trace: {
        host: url.host,
        method: request.method,
        route: redactPath(url.pathname),
      },
    },
    fn,
  );
};

/** The current request's store, or undefined outside one. */
export const currentRequestStore = (): RequestStore | undefined =>
  requestScope.current();

/** A lazily-initialised slot on the request store, owned by one module. */
export type RequestSlot<S> = {
  fresh: () => S;
  read: (store: RequestStore) => S | undefined;
  write: (store: RequestStore, value: S) => void;
};

/** The store fields a slot can own: the optional ones, unset until it writes. */
type SlotField = {
  [K in keyof RequestStore]-?: undefined extends RequestStore[K] ? K : never;
}[keyof RequestStore];

/** A slot that lives in one field of the store: allocate it fresh on first
 *  use, read it back from that field. Each module names the field it owns. */
export const storeSlot = <K extends SlotField>(
  field: K,
  fresh: () => NonNullable<RequestStore[K]>,
): RequestSlot<NonNullable<RequestStore[K]>> => ({
  fresh,
  // A generic key makes the compiler read the field as the whole store union,
  // so the field's own type is restored here.
  read: (store) => store[field] as NonNullable<RequestStore[K]> | undefined,
  write: (store, state) => {
    // single-assignment-ignore: Writes lazily initialized slot on request store.
    store[field] = state;
  },
});

/** Get or allocate one slot on the current request's store. Undefined
 * outside a request. */
export const requestSlot = <S>(slot: RequestSlot<S>): S | undefined => {
  const store = currentRequestStore();
  if (!store) return;
  const existing = slot.read(store);
  // Any allocated slot counts, including falsy values such as 0: the slot
  // exists, and re-running `fresh()` throws the stored value away.
  if (existing !== undefined) return existing;
  const value = slot.fresh();
  slot.write(store, value);
  return value;
};

/** Apply `use` to one slot's state, allocating it on first use. No-op
 * outside a request. */
export const withRequestSlot = <S>(
  slot: RequestSlot<S>,
  use: (state: S) => void,
): void => {
  const state = requestSlot(slot);
  if (state !== undefined) use(state);
};

/** Apply `use` to the current request's store. A no-op outside a request, so
 * out-of-request work cannot write into any request's store. */
export const withRequestStore = (use: (store: RequestStore) => void): void => {
  const store = currentRequestStore();
  if (store) use(store);
};

/** Write one field on the live request's store. A no-op outside a request. */
export const writeRequestField = <K extends keyof RequestStore>(
  field: K,
  value: NonNullable<RequestStore[K]>,
): void =>
  withRequestStore((store) => {
    // single-assignment-ignore: Writes one field on the live request store.
    store[field] = value;
  });

/** Update one slot on the live request's store, allocating it first if absent.
 * Returns true when inside a request, false outside one. */
export const updateRequestSlot = <S>(
  slot: RequestSlot<S>,
  update: (current: S) => S,
): boolean => {
  const store = currentRequestStore();
  if (!store) return false;
  const current = slot.read(store) ?? slot.fresh();
  slot.write(store, update(current));
  return true;
};

/** Build a patcher that merges fields into one request-scoped object slot. */
export const patchRequestSlot =
  <S extends object>(slot: RequestSlot<S>) =>
  (patch: Partial<S>): boolean =>
    updateRequestSlot(slot, (existing) => ({ ...existing, ...patch }));

/** Build a zero-argument action that merges `patch` into a request-scoped slot. */
export const requestSlotAction =
  <S extends object>(slot: RequestSlot<S>, patch: Partial<S>): (() => void) =>
  () => {
    patchRequestSlot(slot)(patch);
  };

/** A reader for one field of the live request's store. Outside a request it
 *  gives the fallback. The reader names the field, so the unread-field check
 *  sees every read. */
export const requestField =
  <T>(read: (store: RequestStore) => T | undefined, fallback: T) =>
  (): T => {
    const store = currentRequestStore();
    return store ? (read(store) ?? fallback) : fallback;
  };

/** Generate a 4-char lowercase hex string */
const generateRequestId = (): string => {
  const buf = crypto.getRandomValues(new Uint8Array(2));
  return new DataView(buf.buffer).getUint16(0).toString(16).padStart(4, "0");
};

/** The current request's locale, or "en" outside a request. */
export const getLocale = requestField((store) => store.locale, "en");

/** The current request's origin (`protocol//host`), or "" outside a request. */
export const getRequestBaseUrl = requestField((store) => store.baseUrl, "");

/** The current request's client IP, or "direct" when not in a request scope. */
export const getRequestClientIp = requestField(
  (store) => store.clientIp,
  "direct",
);

/** The current request's log-correlation id, or "" outside a request. */
export const getRequestId = requestField((store) => store.requestId, "");

/** The request being served, or null when nothing is being served. */
export const getRequestTrace = requestField((store) => store.trace, null);

/** Get the current request's iframe mode */
export const getIframeMode = requestField((store) => store.iframe, false);

/** Get the most recently generated CSRF token for synchronous JSX rendering. */
export const getCurrentCsrfToken = requestField((store) => store.csrfToken, "");

/** The live request's effective domain, or undefined when no request is being
 *  served or the request has not seeded its domain yet. */
export const getRequestEffectiveDomain = (): string | undefined => {
  const domain = currentRequestStore()?.effectiveDomain;
  return domain === undefined || domain === "" ? undefined : domain;
};

/** Write the live request's effective domain. A no-op outside a request, so
 *  out-of-request work cannot seed a domain into the ambient fallback for
 *  renderers to pick up. */
export const setRequestEffectiveDomain = (domain: string): void =>
  writeRequestField("effectiveDomain", domain);

/** Private requests and pages without a safe opening read have no revision. */
export const openingRevisionOrNull = (): string | null => {
  const opening = currentRequestStore()?.publicPageOpening;
  return opening === "pending" ? null : (opening?.revision ?? null);
};

/** The shared empty table reads get before a loader writes. */
const noPageImageUrls: ReadonlyMap<number, string> = new Map();

/** The live request's page-image table, or an empty one before any loader
 * writes. Outside a request there is nothing to read, so a render resolves
 * no img#N reference. */
export const getPageImageUrls = (): ReadonlyMap<number, string> =>
  currentRequestStore()?.pageImageUrls ?? noPageImageUrls;

const noEmbedFrameOrigins: readonly string[] = [];

/** Extra CSP `frame-src` origins recorded while rendering the current page. */
export const getEmbedFrameOrigins = (): readonly string[] =>
  currentRequestStore()?.embedFrameOrigins ?? noEmbedFrameOrigins;

/** Record one extra CSP `frame-src` origin for the current request. */
export const addEmbedFrameOrigin = (origin: string): void => {
  const existing = getEmbedFrameOrigins();
  if (existing.includes(origin)) return;
  writeRequestField("embedFrameOrigins", [...existing, origin]);
};

/** Detect iframe mode from a request URL and store it for the current request.
 * A no-op outside a request, so a direct render cannot set the ambient mode. */
export const detectIframeMode = (url: URL): void =>
  writeRequestField("iframe", url.searchParams.get("iframe") === "true");

/** Append iframe=true query param to a site-local URL when in iframe mode.
 *  Whole external URLs keep their host unchanged. */
export const appendIframeParam = (url: string): string => {
  if (!getIframeMode()) return url;
  const parsed = localDestinationUrlOrNull(url);
  if (parsed) {
    parsed.searchParams.set("iframe", "true");
    return localDestinationPath(parsed);
  }
  if (!hasControlCharacter(url) && URL.canParse(url)) return url;
  throw new TypeError("Invalid iframe redirect URL");
};
