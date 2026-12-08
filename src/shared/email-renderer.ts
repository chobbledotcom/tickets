/**
 * Email template renderer using LiquidJS
 *
 * Renders Liquid templates for registration emails. Templates have access to
 * a safe, explicitly-scoped data object — no access to process.env, filesystem,
 * or network. LiquidJS parses templates to an AST (no eval/new Function).
 */

import {
  type PackageDisplay,
  packageDisplaysForRows,
} from "#db/groups/package-display.ts";
import { settingsRead } from "#db/settings/read.ts";
import { map, mapNotNullish, requiredMapValue, sumOf } from "#fp";
import { bookedRangeLabel } from "#shared/date-labels.ts";
import { widestDatedEntry } from "#shared/dates.ts";
import {
  type AnswerLine,
  eachAnswerOnce,
  entryAnswerLines,
  type OrderAnswerLines,
  withoutMemberNames,
} from "#shared/email/answers.ts";
import type { EmailEntry } from "#shared/email.ts";
import { htmlLiquidEngine, plainLiquidEngine } from "#shared/liquid-engine.ts";
import { nameList } from "#shared/name-list.ts";
import {
  groupPackageRows,
  type PackageRowGroup,
} from "#shared/package-rows.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { defaultEmailTemplate } from "#templates/email/defaults.ts";
import type { EmailContent } from "#templates/email/shared.ts";
import {
  type ContactInfo,
  clampDurationDays,
  type EmailTemplateType,
  isPaidListing,
} from "#types";

/** Template entry shape exposed to Liquid templates */
type TemplateEntry = {
  attendee: ContactInfo & {
    /** The buyer's answers to this listing's questions, in the operator's
     * question order. Empty when the listing asks nothing they answered. */
    answers: AnswerLine[];
    quantity: number;
    price_paid: string;
    date: string | null;
    /** Human-readable booking date (or range for multi-day). Empty string when no date. */
    date_range_label: string;
  };
  listing: {
    name: string;
    slug: string;
    is_paid: boolean;
  };
};

/**
 * Data object passed to Liquid templates
 *
 * @unread-fields dynamic-read: Liquid reads each TemplateData field and nested entry field by
 * template name.
 */
export type TemplateData = {
  entries: TemplateEntry[];
  listing_names: string;
  attendee: TemplateEntry["attendee"];
  ticket_url: string;
  currency: string;
  /** Order-level outstanding balance in minor units (as a string, for the
   * `currency` filter). "0" when nothing is owed. Positive when a booking was
   * taken without collecting payment (for example no payment provider
   * configured). */
  amount_owed: string;
};

/** Whether an entry's price cell renders. A package override can charge a
 * member whose base listing is free, so the booking's actual `price_paid` makes
 * the row paid even when `isPaidListing(listing)` is false. */
const entryIsPaid = ({ listing, attendee }: EmailEntry): boolean =>
  isPaidListing(listing) || Number(attendee.price_paid) > 0;

const toTemplateEntry = (
  entry: EmailEntry,
  answers: AnswerLine[],
): TemplateEntry => {
  const { listing, attendee } = entry;
  // Render the booking's actual span from its stored range so customisable-days
  // bookings show the chosen length instead of the listing's maximum duration.
  // Legacy rows without a stored end fall back to the listing's fixed span.
  const dateRangeLabel = bookedRangeLabel(
    attendee.date,
    attendee.end_date,
    clampDurationDays(listing.durationDays),
  );
  return {
    attendee: {
      address: attendee.address,
      answers,
      date: attendee.date,
      date_range_label: dateRangeLabel,
      email: attendee.email,
      name: attendee.name,
      phone: attendee.phone,
      price_paid: attendee.price_paid,
      quantity: attendee.quantity,
      special_instructions: attendee.special_instructions,
    },
    listing: {
      is_paid: entryIsPaid(entry),
      name: listing.name,
      slug: listing.slug,
    },
  };
};

/** The buyer's summed price (minor units) across an order's entries. */
export const sumEntryPrices = sumOf((entry: EmailEntry) =>
  Number(entry.attendee.price_paid),
);

/** The bundle's summed booked quantity across an order's entries. */
export const sumEntryQuantities = sumOf(
  (entry: EmailEntry) => entry.attendee.quantity,
);

/** Single-row summary for a hidden package shown to buyers: summed price,
 * summed quantity, and the widest dated member stay. Hiding members must not
 * lose the booked date. Shared by the email body row and the SVG ticket so the
 * two never disagree. */
export const collapsedPackageSummary = (
  entries: EmailEntry[],
): {
  pricePaid: string;
  quantity: number;
  widestDated: EmailEntry | null;
} => ({
  pricePaid: String(sumEntryPrices(entries)),
  quantity: sumEntryQuantities(entries),
  widestDated: widestDatedEntry(entries),
});

/** One buyer-facing row group. A hidden package's rows gather behind its name.
 * Every other row stands alone. */
export type BuyerEntryGroup = {
  entries: EmailEntry[];
  hiddenPackageName?: string;
};

type EntryGroup = { entries: EmailEntry[]; display?: PackageDisplay };

/** A projection over an order's entries and their package displays — the shared
 * shape of the buyer grouping and the heading-names reads. */
type FromOrderEntries<T> = (
  entries: EmailEntry[],
  displays: ReadonlyMap<number, PackageDisplay>,
) => T;

/** Walk an order's entries once and gather every collapsing package into one
 * group where its first row was. Every other row stands alone.
 * {@link groupPackageRows} does the grouping, and this adds each collapsed
 * group's display. Both buyer grouping and heading names map over it. */
const entryGroupsBy = (
  entries: EmailEntry[],
  displays: ReadonlyMap<number, PackageDisplay>,
  collapses: (display: PackageDisplay) => boolean,
): EntryGroup[] =>
  map((group: PackageRowGroup<EmailEntry>): EntryGroup => {
    if (group.groupId === undefined) return { entries: group.rows };
    // A group only collapses when its display resolves (the predicate
    // checks), so the display is always present here.
    return {
      display: requiredMapValue(displays, group.groupId),
      entries: group.rows,
    };
  })(
    groupPackageRows(
      entries,
      (entry) => entry.attendee.package_group_id,
      (groupId) => {
        const display = displays.get(groupId);
        return display !== undefined && collapses(display);
      },
    ),
  );

/** Group an order's entries for buyer-facing rendering (confirmation body and
 * SVG tickets). Each hidden package's rows collapse into one group where its
 * first row was. A mixed order conceals hidden bundles while other rows render
 * normally. */
export const buyerEntryGroups: FromOrderEntries<BuyerEntryGroup[]> = (
  entries,
  displays,
) =>
  map(
    (group: EntryGroup): BuyerEntryGroup =>
      group.display === undefined
        ? { entries: group.entries }
        : { entries: group.entries, hiddenPackageName: group.display.name },
  )(entryGroupsBy(entries, displays, (display) => display.hideListings));

const firstEntry = (entries: readonly EmailEntry[]): EmailEntry =>
  firstOf(entries, "Email order has no entries")[0];

/** The names heading the email: each package once (by its display name, in
 * first-booked order — hidden or not) beside the plain rows' listing names. */
const orderDisplayNames: FromOrderEntries<string> = (entries, displays) =>
  nameList(
    map((group: EntryGroup) =>
      group.display === undefined
        ? firstEntry(group.entries).listing.name
        : group.display.name,
    )(entryGroupsBy(entries, displays, () => true)),
  );

/** Single row standing in for a hidden package's members: package name, buyer
 * contact, and summed quantity and price. Buyer confirmations never reveal
 * member listings, while admin emails keep them. The row lists every member's
 * answers once, with no member names. */
const collapsedPackageEntry = (
  entries: EmailEntry[],
  packageName: string,
  answers: AnswerLine[],
): TemplateEntry => {
  const base = toTemplateEntry(firstEntry(entries), []);
  const summary = collapsedPackageSummary(entries);
  const dated = summary.widestDated
    ? toTemplateEntry(summary.widestDated, []).attendee
    : null;
  return {
    attendee: {
      ...base.attendee,
      answers: eachAnswerOnce(answers.map(withoutMemberNames)),
      date: dated?.date ?? null,
      date_range_label: dated?.date_range_label ?? "",
      price_paid: summary.pricePaid,
      quantity: summary.quantity,
    },
    listing: {
      is_paid: entries.some(entryIsPaid),
      name: packageName,
      slug: "",
    },
  };
};

/**
 * Build the data object exposed to Liquid templates. Rows booked through a
 * package head the email by the package's name (`listing_names`). An order can
 * carry several bundles beside plain rows. `hidePackageMembers` (used for buyer
 * confirmations, not admin notifications) collapses each hidden package's
 * member rows into one package row. Members are not revealed regardless of
 * other rows in the order.
 */
export const buildTemplateData = async (
  entries: EmailEntry[],
  currency: string,
  ticketUrl: string,
  options: {
    answerLines: OrderAnswerLines;
    hidePackageMembers?: boolean;
    packageDisplays?: ReadonlyMap<number, PackageDisplay>;
  },
): Promise<TemplateData> => {
  const displays =
    options.packageDisplays ?? (await packageDisplaysForRows(entries));
  const entryAnswers = entryAnswerLines(options.answerLines);
  const templateEntries: TemplateEntry[] = options.hidePackageMembers
    ? buyerEntryGroups(entries, displays).map((group) => {
        if (group.hiddenPackageName === undefined) {
          const entry = firstEntry(group.entries);
          return toTemplateEntry(entry, entryAnswers(entry));
        }
        return collapsedPackageEntry(
          group.entries,
          group.hiddenPackageName,
          group.entries.flatMap(entryAnswers),
        );
      })
    : map((entry: EmailEntry) => toTemplateEntry(entry, entryAnswers(entry)))(
        entries,
      );

  return {
    // remaining_balance is order-level (identical on every entry), so read it
    // from the first booking rather than summing across listings.
    amount_owed: String(firstEntry(entries).attendee.remaining_balance),
    attendee: requireValue(
      templateEntries[0],
      "Email template data has no entries",
    ).attendee,
    currency,
    entries: templateEntries,
    listing_names: orderDisplayNames(entries, displays),
    ticket_url: ticketUrl,
  };
};

/** Render a single Liquid template string with the given data. Module-private:
 * `renderEmailContent` is how a template reaches the outside world. Pass
 * `escapeHtml` for a template whose output is HTML. */
const renderTemplate = async (
  template: string,
  data: TemplateData,
  escapeHtml: boolean,
): Promise<string> => {
  const engine = escapeHtml ? htmlLiquidEngine() : plainLiquidEngine();
  const result = await engine.parseAndRender(template, data);
  return result.trim();
};

/** Render all 3 parts (subject, html, text) using custom templates with fallback to defaults */
export interface RenderedEmailContent extends EmailContent {
  errors: readonly unknown[];
}

interface RenderedTemplate {
  error?: unknown;
  value: string;
}

export const renderEmailContent = async (
  type: EmailTemplateType,
  data: TemplateData,
): Promise<RenderedEmailContent> => {
  const defaults = defaultEmailTemplate(type);
  const custom = settingsRead.email.templateSet(type);

  const [subject, html, text] = await Promise.all([
    safeRender(
      custom.subject || defaults.subject,
      data,
      defaults.subject,
      false,
    ),
    safeRender(custom.html || defaults.html, data, defaults.html, true),
    safeRender(custom.text || defaults.text, data, defaults.text, false),
  ]);

  return {
    errors: mapNotNullish(({ error }: RenderedTemplate) => error)([
      subject,
      html,
      text,
    ]),
    html: html.value,
    subject: subject.value,
    text: text.value,
  };
};

/** Render a template, falling back to default on error */
const safeRender = async (
  template: string,
  data: TemplateData,
  fallbackTemplate: string,
  escapeHtml: boolean,
): Promise<RenderedTemplate> => {
  try {
    return { value: await renderTemplate(template, data, escapeHtml) };
  } catch (error) {
    return {
      error,
      value: await renderTemplate(fallbackTemplate, data, escapeHtml),
    };
  }
};
