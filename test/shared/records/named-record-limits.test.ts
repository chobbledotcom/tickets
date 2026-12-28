/**
 * Every named record refuses a name past the input limit, before its own rule
 * or write command runs. No record can store a name that its edit form then
 * refuses.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { attributeRecord } from "#features/attributes/record.ts";
import { builtSiteRecord } from "#features/built-sites/record.ts";
import { externalSourceRecord } from "#features/external-sources/record.ts";
import { groupRecord } from "#features/groups/record.ts";
import { holidayRecord } from "#features/holidays/record.ts";
import { imageRecord } from "#features/images/record.ts";
import { logisticsAgentRecord } from "#features/logistics/agent-record.ts";
import { modifierRecord } from "#features/modifiers/record.ts";
import { newsRecord } from "#features/news/record.ts";
import { sitePageRecord } from "#features/site-pages/record.ts";
import { statusRecord } from "#features/statuses/record.ts";
import { t } from "#i18n";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { listingRecord } from "#shared/records/listings.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { nonEmptyString } from "#shared/validation/string.ts";
import { groupInput } from "#test/features/admin/groups/helpers.ts";
import { builtSiteFormInput } from "#test/shared/db/built-sites/fixtures.ts";
import { inputFor } from "#test/shared/listings-actions/helpers.ts";
import { statusInput } from "#test-utils/db-helpers/attendee-statuses.ts";

const SOURCE_PATTERN = "https://dashboard.stripe.com/invoices/{external_id}";

/** One named record, and a create of it that carries a name. `label` is the
 *  name box label that the refusal names, when the record's field list
 *  declares one other than "Name". */
type NamedRecordCase = {
  create: (name: string) => Promise<unknown>;
  label?: string;
  name: string;
};

const CASES: readonly NamedRecordCase[] = [
  {
    create: (name) => attributeRecord.create({ name }),
    label: "Attribute name",
    name: "Attribute",
  },
  {
    create: (name) => builtSiteRecord.create(builtSiteFormInput({ name })),
    name: "Built site",
  },
  {
    create: (name) =>
      externalSourceRecord.create({ name, urlPattern: SOURCE_PATTERN }),
    name: "Source",
  },
  {
    create: async (name) => groupRecord.create(await groupInput({ name })),
    name: "Group",
  },
  {
    create: (name) =>
      holidayRecord.create({
        endDate: parseDateStringOrThrow("2026-07-02", "the holiday end date"),
        name,
        startDate: parseDateStringOrThrow(
          "2026-07-01",
          "the holiday start date",
        ),
      }),
    label: "Holiday name",
    name: "Holiday",
  },
  {
    create: (name) =>
      imageRecord.create({
        altText: "",
        filename: nonEmptyString("name.webp"),
        filenameThumb: nonEmptyString("name-thumb.webp"),
        name,
      }),
    label: "Image name",
    name: "Image",
  },
  {
    create: (name) => listingRecord.create(inputFor({ name })),
    name: "Listing",
  },
  {
    create: (name) => logisticsAgentRecord.create({ name }),
    label: "Agent name",
    name: "Logistics agent",
  },
  {
    create: (name) =>
      modifierRecord.create({
        active: true,
        calcKind: "fixed",
        calcValue: 5,
        direction: "charge",
        minVisits: 0,
        name,
        scope: "listings",
        trigger: "automatic",
      }),
    name: "Modifier",
  },
  {
    create: (name) =>
      newsRecord.create({
        content: "",
        metaDescription: "",
        metaTitle: "",
        name,
        snippet: "",
      }),
    label: "Post Name",
    name: "News post",
  },
  {
    create: (name) =>
      sitePageRecord.create({
        content: "",
        hidden: false,
        metaDescription: "",
        metaTitle: "",
        name,
        slug: "about",
      }),
    label: "Page Name",
    name: "Page",
  },
  {
    create: (name) => statusRecord.create(statusInput(name)),
    name: "Customer status",
  },
];

describe("the name limit every named record applies", () => {
  for (const { create, label = "Name", name } of CASES) {
    it(`${name} refuses a name past the input limit`, async () => {
      expect(await create("x".repeat(MAX_INPUT_LENGTH + 1))).toEqual({
        kind: "refused",
        message: t("fields.validation.max_length", {
          label,
          max: MAX_INPUT_LENGTH,
        }),
      });
    });
  }
});

describe("the name limit on an update", () => {
  const refusalNaming = (label: string) => ({
    kind: "refused",
    message: t("fields.validation.max_length", {
      label,
      max: MAX_INPUT_LENGTH,
    }),
  });
  const longName = "x".repeat(MAX_INPUT_LENGTH + 1);

  it("a table record refuses it before reading the row", async () => {
    expect(await attributeRecord.update(1, { name: longName })).toEqual(
      refusalNaming("Attribute name"),
    );
  });

  it("a record with a write command refuses it before its command", async () => {
    expect(
      await sitePageRecord.update(1, {
        content: "",
        hidden: false,
        metaDescription: "",
        metaTitle: "",
        name: longName,
        slug: "about",
      }),
    ).toEqual(refusalNaming("Page Name"));
  });
});
