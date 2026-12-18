// effects: pure
/**
 * The `[booking:<slug>]` markdown shortcode and its admin picker contract.
 *
 * The shortcode embeds one public booking form (`/ticket/<slug>?iframe=true`)
 * inside a public site page. The slug rule matches `EMBEDDABLE_PATH` so only
 * valid single-target ticket slugs render as iframes.
 */

import type { TokenizerAndRendererExtension, Tokens } from "marked";
import * as v from "valibot";
import { escapeHtml } from "#jsx/escape-html.ts";

/** One slug: letter/number runs joined by single hyphens or underscores. */
export const SLUG_PATTERN = "[a-z0-9]+(?:[-_][a-z0-9]+)*";

const EXACT_SLUG = new RegExp(`^${SLUG_PATTERN}$`);

const SHORTCODE_EXACT = new RegExp(`^\\[booking:(${SLUG_PATTERN})\\]$`);

/** Matches a standalone `[booking:<slug>]` line at the start of a block. */
export const BOOKING_SHORTCODE_BLOCK = new RegExp(
  `^\\[booking:(${SLUG_PATTERN})\\][ \\t]*(?:\\r?\\n|$)`,
);

/** Format a booking shortcode for one validated slug. */
export const bookingShortcode = (slug: string): string => `[booking:${slug}]`;

/** Extract the slug from a standalone `[booking:<slug>]` shortcode, or
 * undefined when the text is not a valid shortcode. */
export const parseBookingShortcode = (text: string): string | undefined =>
  SHORTCODE_EXACT.exec(text.trim())?.[1];

/** Render one booking embed iframe for a validated slug. */
export const renderBookingEmbedIframe = (slug: string, title: string): string =>
  `<iframe class="booking-embed" data-booking-embed="${slug}" loading="lazy" src="/ticket/${slug}?iframe=true" title="${escapeHtml(title)}"></iframe>\n`;

/** Marked block extension that expands standalone `[booking:<slug>]` lines into
 * booking embed iframes. Inline occurrences and invalid slugs stay literal. */
export const bookingEmbedExtension = (
  title: () => string,
): TokenizerAndRendererExtension => ({
  level: "block",
  name: "bookingEmbed",
  renderer(token: Tokens.Generic): string {
    return renderBookingEmbedIframe(String(token.slug), title());
  },
  start(src: string): number | undefined {
    return /^\[booking:/m.exec(src)?.index;
  },
  tokenizer(src: string): Tokens.Generic | undefined {
    const match = BOOKING_SHORTCODE_BLOCK.exec(src);
    if (!match?.[1]) return;
    return {
      raw: match[0],
      slug: match[1],
      type: "bookingEmbed",
    };
  },
});

/** Whether a picker choice is a single listing or a group/package. */
export const BOOKING_OPTION_KINDS = ["listing", "group"] as const;

export type BookingOptionKind = (typeof BOOKING_OPTION_KINDS)[number];

/** One booking target that the markdown editor's booking picker offers. */
const BookingOptionSchema = v.object({
  kind: v.picklist(BOOKING_OPTION_KINDS),
  name: v.string(),
  slug: v.pipe(v.string(), v.regex(EXACT_SLUG)),
});

/** The `GET /admin/bookings/options` answer. */
export const BookingOptionsReplySchema = v.object({
  bookings: v.array(BookingOptionSchema),
});

export type BookingOption = v.InferOutput<typeof BookingOptionSchema>;

/** The id of the `<template>` that holds the booking picker's markup. */
export const BOOKING_PICKER_ID = "md-booking-picker";

/** The `data-copy` name of the booking picker's modal title. */
export const BOOKING_PICKER_TITLE_COPY = "title";

/** The notes that the booking picker list can show instead of options. */
export const BOOKING_PICKER_NOTES = ["empty", "loading", "loadFailed"] as const;

export type BookingPickerNote = (typeof BOOKING_PICKER_NOTES)[number];
