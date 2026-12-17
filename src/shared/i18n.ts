// effects: pure
/**
 * Internationalization module using ICU MessageFormat
 *
 * Provides request-scoped locale detection and message formatting: the locale
 * rides the request scope instead of being threaded through every function.
 */

// @ts-types="./intl-messageformat-surface.d.ts"
import { IntlMessageFormat } from "intl-messageformat";
import { lazyRef } from "#fp";
import {
  ENGLISH_MESSAGE_LOADERS,
  type Messages,
  SYSTEM_MESSAGES,
} from "#locales/manifest.ts";
import type { MessageGroup } from "#locales/message-groups.generated.ts";
import { getEnv } from "#shared/env.ts";
import { buildReplacer, needsIcu, type Replacer } from "#shared/rebrand.ts";
import { getLocale } from "#shared/request-context.ts";
import { createScopedValue } from "#shared/request-scoped.ts";
import { requireValue } from "#shared/required-value.ts";

const LOCALE_LOADERS = { en: ENGLISH_MESSAGE_LOADERS };

interface I18nState {
  readonly loaded: Set<MessageGroup>;
  readonly messages: Map<string, string>;
  readonly owners: Map<string, MessageGroup>;
  readonly pending: Map<MessageGroup, Promise<void>>;
}

const createI18nState = (): I18nState => ({
  loaded: new Set(["system"]),
  messages: new Map(Object.entries(SYSTEM_MESSAGES)),
  owners: new Map(
    Object.keys(SYSTEM_MESSAGES).map((key) => [key, "system"] as const),
  ),
  pending: new Map(),
});

const [getI18nState, setI18nState] = lazyRef(createI18nState);

/**
 * A resolved message is either a plain string (needs no ICU processing at all)
 * or a compiled ICU format. Around 88% of our copy is plain, so keeping the two
 * apart lets the common key skip constructing — and later invoking — a formatter.
 */
type Resolved = string | IntlMessageFormat;

/** ICU parsing is non-trivial, so cache the resolved message by locale + key. */
const formatCache = new Map<string, Map<string, Resolved>>();

/** Get the list of registered locale codes */
export const getRegisteredLocales = (): string[] => Object.keys(LOCALE_LOADERS);

/** Drop every compiled formatter so the next lookups recompile. */
const clearFormatCache = (): void => {
  // single-assignment-ignore: test hook clears compiled format cache
  formatCache.clear();
};

/** Add one catalog to message and ownership maps, rejecting invalid overlap. */
export const addMessageGroup = (
  messages: Map<string, string>,
  owners: Map<string, MessageGroup>,
  group: MessageGroup,
  extra: Messages,
): void => {
  const entries = Object.entries(extra);
  for (const [key, message] of entries) {
    if (typeof message !== "string") {
      throw new TypeError(`en/${group} message "${key}" is not a string`);
    }
    const owner = owners.get(key);
    if (owner !== undefined && owner !== group) {
      throw new Error(
        `Message key "${key}" belongs to both en/${owner} and en/${group}`,
      );
    }
  }
  for (const [key, message] of entries) {
    // single-assignment-ignore: Adds loaded message to catalog map.
    messages.set(key, message);
    // single-assignment-ignore: Records message group ownership in catalog map.
    owners.set(key, group);
  }
};

const registerGroup = (
  state: I18nState,
  group: MessageGroup,
  extra: Messages,
): void => {
  addMessageGroup(state.messages, state.owners, group, extra);
  // single-assignment-ignore: Marks message group loaded in isolate cache.
  state.loaded.add(group);
};

const ensureMessageGroup = (
  state: I18nState,
  group: MessageGroup,
): Promise<void> => {
  if (state.loaded.has(group)) return Promise.resolve();
  const inFlight = state.pending.get(group);
  if (inFlight) return inFlight;

  const load = async (): Promise<void> => {
    try {
      registerGroup(state, group, await LOCALE_LOADERS.en[group]());
    } finally {
      // single-assignment-ignore: Clears settled in-flight group loader promise.
      state.pending.delete(group);
    }
  };
  const pending = load();
  // single-assignment-ignore: Deduplicates concurrent loads for same group.
  state.pending.set(group, pending);
  return pending;
};

/** Load message groups before importing or invoking the route that uses them. */
export const ensureMessageGroups = async (
  groups: readonly MessageGroup[],
): Promise<void> => {
  const state = getI18nState();
  await Promise.all(groups.map((group) => ensureMessageGroup(state, group)));
};

const requestMessageGroups =
  createScopedValue<ReadonlySet<MessageGroup> | null>(() => null);

/** Load a route's copy, then make only those groups visible inside its work. */
export const withMessageGroups = async <T>(
  groups: readonly MessageGroup[],
  fn: () => T | Promise<T>,
): Promise<T> => {
  await ensureMessageGroups(groups);
  return await requestMessageGroups.run(new Set(["system", ...groups]), fn);
};

/** Compiled replacer, built once from the env on first use (resettable in tests). */
const [getReplacer, setReplacer] = lazyRef<Replacer>(() =>
  buildReplacer(getEnv("I18N_REPLACEMENTS")),
);

/**
 * Test hook: drop the cached replacer and every compiled format so the next
 * render re-reads `I18N_REPLACEMENTS` from the environment. Pass true when a
 * loader test also needs to return to the system-only startup state.
 */
export const resetI18nForTest = (resetMessages = false): void => {
  setReplacer(null);
  clearFormatCache();
  if (resetMessages) setI18nState(null);
};

const resolveMessage = (locale: string, key: string): Resolved | null => {
  const cached = formatCache.get(locale)?.get(key);
  if (cached !== undefined) return cached;

  const raw = getI18nState().messages.get(key);
  if (raw === undefined) return null;

  // Rebrand the copy once, here, so interpolated values stay untouched and the
  // compiled (and cached) format does no extra per-render work. A rebranded
  // ICU template arrives as a parse tree, which the formatter takes as-is.
  const msg = getReplacer()(raw);

  // Plain copy is cached and returned as-is. Only genuine ICU needs a formatter.
  // ignoreTag: treat <tags> in messages as literal text (locale values can
  // contain HTML rendered via <Raw>), not ICU rich-text tag syntax.
  const resolved: Resolved =
    typeof msg !== "string" || needsIcu(msg)
      ? new IntlMessageFormat(msg, locale, undefined, { ignoreTag: true })
      : msg;
  const byLocale = formatCache.get(locale) ?? new Map<string, Resolved>();
  // single-assignment-ignore: caches compiled message formats per locale
  formatCache.set(locale, byLocale);
  // single-assignment-ignore: caches compiled message format by key
  byLocale.set(key, resolved);
  return resolved;
};

/** Names which of the two causes applies, so a reader does not search for copy
 * that is already in the catalog. */
const missingKeyReason = (owner: MessageGroup | undefined): string =>
  owner === undefined
    ? "No loaded message group holds the key. The key is wrong, or its group is not loaded."
    : `Group "${owner}" holds the key, but this scope does not declare it.`;

/**
 * Translate a key with optional ICU MessageFormat parameters.
 *
 * A key absent from both the active locale and the `en` fallback is a bug.
 * Often it is a typo or a dynamic key (`listing_defaults.field.${field}.label`)
 * that the static forward scan cannot catch. Rather than rendering a raw key
 * that ships to production unnoticed, throw loudly. Page renders in tests and
 * browsers then fail immediately so the missing translation is fixed.
 */
export const t = (key: string, values?: Record<string, unknown>): string => {
  const locale = getLocale();
  const owner = getI18nState().owners.get(key);
  const allowed = requestMessageGroups.read();
  const resolved =
    allowed !== null && owner !== undefined && !allowed.has(owner)
      ? null
      : resolveMessage(locale, key);
  if (resolved === null) {
    throw new Error(
      `Missing translation for key "${key}" (locale "${locale}"). ` +
        missingKeyReason(owner),
    );
  }
  return typeof resolved === "string"
    ? resolved
    : String(resolved.format(values));
};

/** Translate a key whose `{name}`-style holes stay open, so browser code
 * fills them later with the values it learns. */
export const tWithHoles = (key: string, ...holes: string[]): string =>
  t(key, Object.fromEntries(holes.map((hole) => [hole, `{${hole}}`])));

/**
 * Parse the Accept-Language header and return the best matching registered locale.
 * Falls back to "en" if no match is found.
 *
 * `registered` defaults to the live locale list. Tests pass an explicit list
 * to exercise parsing and sorting against a non-fallback locale. Otherwise
 * every parse bug lands on "en" and hides.
 */
export const parseAcceptLanguage = (
  header: string | null,
  registered: string[] = getRegisteredLocales(),
): string => {
  if (!header) return "en";

  const parsed = header.split(",").map((part) => {
    const [lang = "", ...rest] = part.trim().split(";");
    const qMatch = rest.join(";").match(/q\s*=\s*([\d.]+)/);
    return {
      lang: lang.trim().toLowerCase(),
      q: qMatch ? Number(qMatch[1]) : 1,
    };
  });
  const entries = parsed
    .filter((e) => e.lang && e.q > 0)
    .toSorted((a, b) => b.q - a.q);

  for (const { lang } of entries) {
    if (registered.includes(lang)) return lang;
    const base = requireValue(lang.split("-")[0], "Language tag has no base");
    if (registered.includes(base)) return base;
  }

  return "en";
};
