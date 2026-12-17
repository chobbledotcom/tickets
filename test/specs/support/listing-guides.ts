/**
 * One editor journey for each listing type's guide. The step follows the real
 * picker and form, then leaves the form and public page for the evidence
 * capture. The video storyboards name the same captures.
 */

import { t } from "#i18n";
import type { EvidenceCaptureId } from "#scripts/specs/evidence/declarations.ts";
import type { AdminFeatureKey } from "#shared/admin-features.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  openNewListingEditor,
  saveNewListingForGuide,
} from "#test/specs/support/editors.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import {
  enablePublicSite,
  featureSetting,
  setupStripe,
  withSetting,
} from "#test-utils/settings.ts";

interface GuideListingType {
  feature: AdminFeatureKey | null;
  formCapture: EvidenceCaptureId;
  labelKey: string;
  pageCapture: EvidenceCaptureId;
  typed: Readonly<Record<string, string>>;
}

/** The fields each form needs, beside the template's picker label. */
/* jscpd:ignore-start -- static data, one row per listing type */
const GUIDE_LISTING_TYPES: Readonly<Record<string, GuideListingType>> = {
  "day-pass": {
    feature: null,
    formCapture: "day-pass-form",
    labelKey: "listings_table.template_day_pass",
    pageCapture: "day-pass-page",
    typed: { maxAttendees: "100", maxQuantity: "10", unitPrice: "12.00" },
  },
  donation: {
    feature: null,
    formCapture: "donation-form",
    labelKey: "listings_table.template_donation",
    pageCapture: "donation-page",
    typed: { maxAttendees: "1000", maxQuantity: "10", unitPrice: "5.00" },
  },
  "hireable-item": {
    feature: "logistics",
    formCapture: "hireable-item-form",
    labelKey: "listings_table.template_hireable_item",
    pageCapture: "hireable-item-page",
    typed: { maxAttendees: "10", maxQuantity: "2", unitPrice: "25.00" },
  },
  "one-off-event": {
    feature: null,
    formCapture: "one-off-event-form",
    labelKey: "listings_table.template_one_off_event",
    pageCapture: "one-off-event-page",
    typed: {
      dateDate: "2030-07-12",
      dateTime: "19:30",
      maxAttendees: "100",
      maxQuantity: "6",
      unitPrice: "20.00",
    },
  },
  "online-digital": {
    feature: null,
    formCapture: "online-digital-form",
    labelKey: "listings_table.template_online_digital",
    pageCapture: "online-digital-page",
    typed: { maxAttendees: "500", maxQuantity: "1", unitPrice: "9.00" },
  },
  subscription: {
    feature: "subscriptions",
    formCapture: "subscription-form",
    labelKey: "listings_table.template_subscription",
    pageCapture: "subscription-page",
    typed: {
      maxAttendees: "100",
      maxQuantity: "1",
      recurringPrice: "30.00",
      unitPrice: "30.00",
    },
  },
  "weekly-event": {
    feature: null,
    formCapture: "weekly-event-form",
    labelKey: "listings_table.template_weekly_event",
    pageCapture: "weekly-event-page",
    typed: { maxAttendees: "12", maxQuantity: "4", unitPrice: "30.00" },
  },
};
/* jscpd:ignore-end */

const withFeature = async <T>(
  feature: AdminFeatureKey | null,
  run: () => Promise<T>,
): Promise<T> => {
  if (feature === null) return await run();
  return await withSetting(featureSetting("site", feature), run);
};

/** The editor adds one listing of the named type for its guide. */
export const addListingForGuide = async (
  world: TicketsWorld,
  templateId: string,
  name: string,
): Promise<void> => {
  const guide = requireValue(
    GUIDE_LISTING_TYPES[templateId],
    `Unknown guide listing type ${templateId}`,
  );
  await enablePublicSite();
  if (guide.feature === "subscriptions") await setupStripe();

  return await withFeature(guide.feature, async () => {
    const browser = await openNewListingEditor(world);
    await browser.clickLink(t(guide.labelKey));
    const typed = { name, ...guide.typed };
    await saveNewListingForGuide(
      world,
      browser,
      typed,
      name,
      guide.formCapture,
      guide.pageCapture,
    );
  });
};
