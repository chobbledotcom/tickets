/**
 * The organiser adds one customer through the Add new customer form. The setup
 * creates the listing the customer buys, before the camera starts. The two
 * evidence actions name the Cucumber captures of the form and the customer
 * record.
 */

import type { GuideStoryboard } from "#scripts/guides/storyboard.ts";

/* jscpd:ignore-start -- a guide is a static list of real user actions */
export const addCustomerGuide: GuideStoryboard = {
  actions: [
    { kind: "click", selector: 'a[href="/admin/attendees/new"]' },
    { kind: "wait", ms: 2500 },
    { kind: "focus", selector: 'label:has(input[name="name"])' },
    { kind: "wait", ms: 900 },
    { kind: "type", selector: 'input[name="name"]', text: "Alice Hart" },
    { kind: "blur" },
    { kind: "focus", selector: 'label:has(input[name="email"])' },
    { kind: "wait", ms: 900 },
    {
      kind: "type",
      selector: 'input[name="email"]',
      text: "alice@example.com",
    },
    { kind: "blur" },
    {
      kind: "fill",
      selector: 'input.line-qty[aria-label*="Pottery"]',
      value: "1",
    },
    { kind: "wait", ms: 600 },
    {
      captureId: "attendee-form",
      caseId: "add-customer.form-and-record",
      kind: "evidence",
    },
    { deltaY: 1200, kind: "scroll", settleMs: 130, steps: 10 },
    { kind: "blur" },
    { kind: "wait", ms: 2000 },
    {
      kind: "click",
      selector: 'form#attendee-form button[type="submit"]',
    },
    { kind: "wait", ms: 1800 },
    { kind: "wait", ms: 1500 },
    {
      captureId: "attendee-record",
      caseId: "add-customer.form-and-record",
      kind: "evidence",
    },
    { kind: "wait", ms: 5000 },
  ],
  fps: 30,
  setup: [
    { kind: "open", path: "/admin/" },
    { kind: "click", selector: 'a[href="/admin/listing/new"]' },
    { kind: "wait", ms: 2500 },
    {
      kind: "click",
      selector: 'a[href="/admin/listing/new?template=custom"]',
    },
    { kind: "wait", ms: 700 },
    { kind: "focus", selector: 'label:has(input[name="name"])' },
    { kind: "wait", ms: 900 },
    { kind: "type", selector: 'input[name="name"]', text: "Pottery" },
    { kind: "blur" },
    { kind: "focus", selector: 'label:has(input[name="unitPrice"])' },
    { kind: "wait", ms: 900 },
    { kind: "type", selector: 'input[name="unitPrice"]', text: "15.00" },
    { kind: "blur" },
    { kind: "type", selector: 'input[name="maxAttendees"]', text: "20" },
    { kind: "type", selector: 'input[name="maxQuantity"]', text: "4" },
    {
      kind: "click",
      selector: 'form[action="/admin/listing"] button[type="submit"]',
    },
    { kind: "wait", ms: 1800 },
  ],
  slug: "add-a-customer",
  title: "Add a customer",
};
/* jscpd:ignore-end */
