/**
 * One guide for each named listing template other than the physical product.
 * The actions follow the real form: choose the template card, fill the boxes a
 * person would fill, save, and open the public page.
 *
 * A template that needs a site feature turns it on in the setup. The recorder
 * runs the setup before the camera starts, so the picker offers the card.
 */

import type {
  GuideAction,
  GuideStoryboard,
} from "#scripts/guides/storyboard.ts";
import { LISTING_GUIDE_SLUGS } from "#shared/listing-guide-video.ts";
import type { TemplateId } from "#shared/listing-templates.ts";

const PUBLIC_SITE_SETUP: GuideAction[] = [
  { kind: "open", path: "/admin/features/site" },
  { kind: "check", selector: 'input[name="enabled"][value="true"]' },
  {
    kind: "click",
    selector: 'form[action="/admin/features/site"] button[type="submit"]',
  },
  { kind: "wait", ms: 400 },
];

const featureSetup = (
  feature: "logistics" | "subscriptions",
): GuideAction[] => [
  { kind: "open", path: `/admin/features/${feature}` },
  { kind: "check", selector: 'input[name="enabled"][value="true"]' },
  {
    kind: "click",
    selector: `form[action="/admin/features/${feature}"] button[type="submit"]`,
  },
  { kind: "wait", ms: 400 },
];

const fieldFocus = (name: string): string => `label:has(input[name="${name}"])`;

const textField = (name: string, text: string): GuideAction[] => [
  { kind: "focus", selector: fieldFocus(name) },
  { kind: "wait", ms: 900 },
  { kind: "type", selector: `input[name="${name}"]`, text },
  { kind: "blur" },
];

const dateField = (name: string, value: string): GuideAction => ({
  kind: "fill",
  selector: `input[name="${name}"]`,
  value,
});

const dayCheck = (day: string): GuideAction => ({
  kind: "check",
  selector: `input[name="bookableDays"][value="${day}"]`,
});

interface ListingTypeGuideData {
  description: string;
  feature: "logistics" | "subscriptions" | null;
  fields: readonly GuideAction[];
  listingName: string;
  templateId: TemplateId;
  title: string;
}

/* jscpd:ignore-start -- static data, one row per guide */
const LISTING_TYPE_GUIDE_DATA: readonly ListingTypeGuideData[] = [
  {
    description: "Live music in the park.",
    feature: null,
    fields: [
      dateField("dateDate", "2030-07-12"),
      dateField("dateTime", "19:30"),
      ...textField("location", "The Old Park, Bristol"),
      ...textField("maxAttendees", "200"),
      ...textField("maxQuantity", "6"),
      ...textField("unitPrice", "20.00"),
    ],
    listingName: "Summer Concert",
    templateId: "one-off-event",
    title: "Create an event",
  },
  {
    description: "A two-hour class every week.",
    feature: null,
    fields: [
      ...textField("location", "The Old Kiln, Bristol"),
      dayCheck("Wednesday"),
      dayCheck("Friday"),
      ...textField("maxAttendees", "12"),
      ...textField("maxQuantity", "4"),
      ...textField("unitPrice", "30.00"),
    ],
    listingName: "Weekly Pottery Class",
    templateId: "weekly-event",
    title: "Create a weekly class",
  },
  {
    description: "One day of exhibits and talks.",
    feature: null,
    fields: [
      ...textField("location", "The Old Kiln, Bristol"),
      ...textField("maxAttendees", "100"),
      ...textField("maxQuantity", "10"),
      ...textField("unitPrice", "12.00"),
    ],
    listingName: "Museum Day Pass",
    templateId: "day-pass",
    title: "Create a day pass",
  },
  {
    description: "A PDF guide to throwing on the wheel.",
    feature: null,
    fields: [
      ...textField("maxAttendees", "500"),
      ...textField("maxQuantity", "1"),
      ...textField("unitPrice", "9.00"),
    ],
    listingName: "Pottery Handbook",
    templateId: "online-digital",
    title: "Create a digital product",
  },
  {
    description: "A four-person tent for your trip.",
    feature: "logistics",
    fields: [
      ...textField("location", "Bristol Depot"),
      ...textField("maxAttendees", "10"),
      ...textField("maxQuantity", "2"),
      ...textField("unitPrice", "25.00"),
    ],
    listingName: "Camping Tent Hire",
    templateId: "hireable-item",
    title: "Create a hireable item",
  },
  {
    description: "A new piece every month.",
    feature: "subscriptions",
    fields: [
      ...textField("recurringPrice", "30.00"),
      {
        kind: "select",
        selector: 'select[name="recurringInterval"]',
        value: "month",
      },
      ...textField("maxAttendees", "100"),
      ...textField("maxQuantity", "1"),
      ...textField("unitPrice", "30.00"),
    ],
    listingName: "Monthly Pottery Club",
    templateId: "subscription",
    title: "Create a subscription",
  },
  {
    description: "Help keep the kiln running.",
    feature: null,
    fields: [
      ...textField("maxPrice", "50.00"),
      ...textField("maxAttendees", "1000"),
      ...textField("maxQuantity", "10"),
      ...textField("unitPrice", "5.00"),
    ],
    listingName: "Support the Studio",
    templateId: "donation",
    title: "Create a donation",
  },
];
/* jscpd:ignore-end */

const actionsFor = (guide: ListingTypeGuideData): GuideAction[] => [
  { kind: "click", selector: 'a[href="/admin/listing/new"]' },
  { kind: "wait", ms: 2500 },
  {
    kind: "click",
    selector: `a[href="/admin/listing/new?template=${guide.templateId}"]`,
  },
  { kind: "wait", ms: 700 },
  ...textField("name", guide.listingName),
  { kind: "focus", selector: 'label:has(textarea[name="description"])' },
  { kind: "wait", ms: 900 },
  {
    kind: "type",
    selector: ".md-editor .ProseMirror",
    text: guide.description,
  },
  { kind: "blur" },
  ...guide.fields,
  {
    captureId: `${guide.templateId}-form`,
    caseId: `guide-listing-type.${guide.templateId}`,
    kind: "evidence",
  },
  { deltaY: 1400, kind: "scroll", settleMs: 130, steps: 10 },
  { kind: "blur" },
  { kind: "wait", ms: 2000 },
  {
    kind: "click",
    selector: 'form[action="/admin/listing"] button[type="submit"]',
  },
  { kind: "wait", ms: 1800 },
  { kind: "wait", ms: 1500 },
  {
    kind: "click",
    selector: `a[href^="/admin/listing/"]:has-text("${guide.listingName}")`,
  },
  { kind: "wait", ms: 3000 },
  {
    kind: "openLink",
    selector: 'a[href*="/ticket/"]:not([href$="/qr"])',
  },
  { kind: "wait", ms: 1200 },
  {
    captureId: `${guide.templateId}-page`,
    caseId: `guide-listing-type.${guide.templateId}`,
    kind: "evidence",
  },
  { kind: "wait", ms: 5000 },
];

const setupFor = (guide: ListingTypeGuideData): GuideAction[] =>
  guide.feature === null
    ? PUBLIC_SITE_SETUP
    : [...PUBLIC_SITE_SETUP, ...featureSetup(guide.feature)];

/* jscpd:ignore-start -- a guide is a static list of real user actions */
export const LISTING_TYPE_GUIDES: readonly GuideStoryboard[] =
  LISTING_TYPE_GUIDE_DATA.map((guide) => ({
    actions: actionsFor(guide),
    fps: 30,
    setup: setupFor(guide),
    slug: LISTING_GUIDE_SLUGS[guide.templateId],
    title: guide.title,
  }));
/* jscpd:ignore-end */
