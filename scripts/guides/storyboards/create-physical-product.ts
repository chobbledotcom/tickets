/**
 * An organiser creates one physical product and opens its public page. The
 * form hides the date and location boxes and seeds the delivery-address
 * contact field, so the guide shows the price, the pictures, and the saved
 * product page.
 *
 * The two evidence actions name the Cucumber captures that the editor's
 * add-listing scenario leaves behind.
 */

import type { GuideStoryboard } from "#scripts/guides/storyboard.ts";

/* jscpd:ignore-start -- a guide is a static list of real user actions */
export const createPhysicalProductGuide: GuideStoryboard = {
  actions: [
    { kind: "click", selector: 'a[href="/admin/listing/new"]' },
    { kind: "wait", ms: 2500 },
    {
      kind: "click",
      selector: 'a[href="/admin/listing/new?template=physical-product"]',
    },
    { kind: "wait", ms: 700 },
    { kind: "focus", selector: 'label:has(input[name="name"])' },
    { kind: "wait", ms: 900 },
    {
      kind: "type",
      selector: 'input[name="name"]',
      text: "Hand-thrown Mug",
    },
    { kind: "blur" },
    { kind: "focus", selector: 'label:has(textarea[name="description"])' },
    { kind: "wait", ms: 900 },
    {
      kind: "type",
      selector: ".md-editor .ProseMirror",
      text: "A stoneware mug made in Bristol. Holds 350ml. Dishwasher safe.",
    },
    { kind: "blur" },
    { kind: "type", selector: 'input[name="maxAttendees"]', text: "40" },
    { kind: "type", selector: 'input[name="maxQuantity"]', text: "3" },
    { kind: "wait", ms: 600 },
    { kind: "focus", selector: 'label:has(input[name="unitPrice"])' },
    { kind: "wait", ms: 900 },
    { kind: "type", selector: 'input[name="unitPrice"]', text: "24.00" },
    { kind: "blur" },
    {
      altText: "A stoneware mug on a wooden table",
      kind: "upload",
      name: "Hand-thrown Mug",
      selector: "[data-listing-images-trigger]",
    },
    {
      altText: "The Bristol studio where the mugs are made",
      kind: "upload",
      name: "Bristol Studio",
      selector: "[data-listing-images-trigger]",
    },
    {
      captureId: "physical-product-form",
      caseId: "editors.adding-a-listing",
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
      selector: 'a[href^="/admin/listing/"]:has-text("Hand-thrown Mug")',
    },
    { kind: "wait", ms: 3000 },
    {
      kind: "openLink",
      selector: 'a[href*="/ticket/"]:not([href$="/qr"])',
    },
    { kind: "wait", ms: 1200 },
    {
      captureId: "physical-product-page",
      caseId: "editors.adding-a-listing",
      kind: "evidence",
    },
    { kind: "wait", ms: 5000 },
  ],
  fps: 30,
  setup: [
    { kind: "open", path: "/admin/features/site" },
    { kind: "check", selector: 'input[name="enabled"][value="true"]' },
    {
      kind: "click",
      selector: 'form[action="/admin/features/site"] button[type="submit"]',
    },
    { kind: "wait", ms: 400 },
  ],
  slug: "create-a-physical-product",
  title: "Create a physical product",
};
/* jscpd:ignore-end */
