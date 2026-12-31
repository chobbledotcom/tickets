import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { ensureMessageGroups, t } from "#i18n";
import { MESSAGE_GROUPS } from "#locales/message-groups.generated.ts";
import { FormParams } from "#shared/forms/data.ts";
import { RESERVATION_AMOUNT_HINT } from "#shared/reservation/amount-hint.ts";
import type { FormField, ShownField } from "#shared/rest/field-specs.ts";
import {
  fieldsForm,
  fieldsFormWithSlug,
  fieldsToBoxes,
  sluggedFieldsForms,
} from "#templates/fields/record-fields.ts";
import { getSlugField, validateDate } from "#templates/fields/validators.ts";

await ensureMessageGroups(MESSAGE_GROUPS);

const FIELDS = [
  {
    header: "common.name",
    key: "title",
    kind: "name",
    label: "fields.holiday.name",
    placeholder: "fields.holiday.name_placeholder",
  },
  {
    header: "holidays.col.end_date",
    hint: "fields.holiday.end_date_hint",
    key: "ends",
    kind: "date",
    label: "fields.holiday.end_date",
  },
] as const satisfies readonly ShownField[];

describe("fieldsForm", () => {
  it("builds one required box per field, in declaration order", () => {
    expect(fieldsForm(FIELDS)().fields).toEqual([
      {
        label: "Holiday name",
        maxlength: 250,
        name: "title",
        placeholder: "Bank holiday",
        required: true,
        type: "text",
      },
      {
        hint: "Must be on or after the start date",
        label: "End date",
        name: "ends",
        required: true,
        type: "date",
        validate: validateDate,
      },
    ]);
  });

  it("gives a box only the texts and rule its field declares", () => {
    const boxKeys = fieldsForm(FIELDS)().fields.map((box) =>
      Object.keys(box).sort(),
    );
    expect(boxKeys).toEqual([
      ["label", "maxlength", "name", "placeholder", "required", "type"],
      ["hint", "label", "name", "required", "type", "validate"],
    ]);
  });

  it("a date box refuses text that is not a date", () => {
    const form = fieldsForm(FIELDS)();
    const refused = form.validate(
      new FormParams({ ends: "soon", title: "Fair" }),
    );
    expect(refused).toEqual({
      error: "Please enter a valid date (YYYY-MM-DD)",
      valid: false,
    });
    const accepted = form.validate(
      new FormParams({ ends: "2026-01-02", title: "Fair" }),
    );
    expect(accepted).toEqual({
      valid: true,
      values: { ends: "2026-01-02", title: "Fair" },
    });
  });

  it("a switch is the status page's one-option checkbox group", () => {
    const [box] = fieldsForm([
      {
        exclusive: {
          other: "isPaidDefault",
          why: "statuses.error_paid_default_reservation",
        },
        key: "isReservation",
        kind: "switch",
        label: "statuses.form_reservation_checkbox",
      },
    ] as const satisfies readonly FormField[])().fields;
    expect(box).toEqual({
      exclusive: {
        other: "isPaidDefault",
        why: t("statuses.error_paid_default_reservation"),
      },
      label: "",
      name: "isReservation",
      options: [
        {
          label: t("statuses.form_reservation_checkbox"),
          value: "1",
        },
      ],
      type: "checkbox-group",
    });
  });

  it("a text box joins its literal hint prefix to the translated hint", () => {
    const [box] = fieldsForm([
      {
        default: "0",
        hint: "statuses.form_reservation_amount_hint",
        hintPrefix: RESERVATION_AMOUNT_HINT,
        key: "reservationAmount",
        kind: "text",
        label: "statuses.form_reservation_amount_label",
      },
    ] as const satisfies readonly FormField[])().fields;
    expect(box).toEqual({
      defaultValue: "0",
      hint: `${RESERVATION_AMOUNT_HINT}${t(
        "statuses.form_reservation_amount_hint",
      )}`,
      label: t("statuses.form_reservation_amount_label"),
      name: "reservationAmount",
      required: false,
      type: "text",
    });
  });

  it("a select takes its choices, a count its minimum, and a price its decimal hint", () => {
    const [select, count, price] = fieldsForm([
      {
        choices: [{ label: "common.name", value: "one" }],
        key: "choice",
        kind: "select",
        label: "common.name",
      },
      { key: "count", kind: "count", label: "common.name" },
      { key: "price", kind: "price", label: "common.name" },
    ] as const satisfies readonly FormField[])().fields;
    expect(select).toEqual({
      label: t("common.name"),
      name: "choice",
      options: [{ label: t("common.name"), value: "one" }],
      type: "select",
    });
    expect(count).toMatchObject({
      min: 0,
      name: "count",
      required: true,
      type: "number",
    });
    expect(price).toMatchObject({
      inputmode: "decimal",
      name: "price",
      required: true,
      type: "text",
    });
  });

  it("a required box keeps the field's own refusal", () => {
    const form = fieldsForm([
      {
        key: "name",
        kind: "name",
        label: "common.name",
        requiredMessageKey: "statuses.name_required",
      },
    ] as const satisfies readonly FormField[])();
    expect(form.validate(new FormParams({ name: "" }))).toEqual({
      error: "Please enter a name",
      valid: false,
    });
  });
});

describe("fieldsForm for optional and long fields", () => {
  const form = () =>
    fieldsForm([
      {
        autocomplete: "off",
        key: "who",
        kind: "name",
        label: "reviews.field.name",
      },
      { key: "stars", kind: "rating", label: "reviews.field.rating" },
      {
        hint: "reviews.field.text_hint",
        hintFirst: true,
        key: "words",
        kind: "sealedText",
        label: "reviews.field.text",
        markdown: true,
        maxLength: 2000,
      },
      { key: "link", kind: "optionalUrl", label: "reviews.field.url" },
    ] as const satisfies readonly FormField[])();

  it("a rating and a web address take a blank box, Markdown takes a text area, and each box takes its cap", () => {
    expect(form().fields).toEqual([
      {
        autocomplete: "off",
        label: t("reviews.field.name"),
        maxlength: 250,
        name: "who",
        required: true,
        type: "text",
      },
      {
        label: t("reviews.field.rating"),
        max: 5,
        min: 1,
        name: "stars",
        required: false,
        type: "number",
      },
      {
        hint: t("reviews.field.text_hint"),
        hintFirst: true,
        label: t("reviews.field.text"),
        markdown: true,
        maxlength: 2000,
        name: "words",
        required: true,
        type: "textarea",
      },
      {
        label: t("reviews.field.url"),
        maxlength: 250,
        name: "link",
        required: false,
        type: "url",
      },
    ]);
  });

  it("a blank rating and a blank web address hold no value", () => {
    expect(
      form().validate(
        new FormParams({ link: "", stars: "", who: "Ann", words: "Good." }),
      ),
    ).toEqual({
      valid: true,
      values: { link: "", stars: null, who: "Ann", words: "Good." },
    });
  });
});

describe("fieldsToBoxes for listing-shaped kinds and copy parameters", () => {
  it("merges form and per-field copyParams and preserves box attributes", () => {
    const [price, optionalPrice, url, duration, kind, interval, days, contact] =
      fieldsToBoxes(
        [
          {
            copyParams: { amount: "£100" },
            default: "100.00",
            hint: "fields.listing.max_price_hint",
            key: "maxPrice",
            kind: "price",
            label: "fields.listing.max_price",
            pattern: "\\d+",
            required: true,
            section: "tickets",
            title: "fields.listing.max_price_title",
          },
          {
            default: 0,
            key: "recurringPrice",
            kind: "price",
            label: "fields.listing.price",
            visible: false,
          },
          {
            autofocus: true,
            hintHtml: "<b>Help</b>",
            inputType: "url",
            key: "website",
            kind: "privateText",
            label: "fields.listing.thank_you_url",
          },
          {
            default: 1,
            key: "durationDays",
            kind: "durationDays",
            label: "fields.listing.duration_days",
          },
          {
            key: "listingType",
            kind: "listingType",
            label: "fields.listing.type",
          },
          {
            key: "recurringInterval",
            kind: "recurringInterval",
            label: "fields.listing.recurring_interval",
          },
          {
            key: "bookableDays",
            kind: "weekdays",
            label: "fields.listing.bookable_days",
          },
          {
            hintHtml: "<em>Fields</em>",
            key: "fields",
            kind: "contactFields",
            label: "fields.listing.contact_fields",
          },
        ] as const satisfies readonly FormField[],
        { people: "guests", unit: "seat", units: "seats", unitTitle: "Seat" },
      );

    expect(price).toMatchObject({
      defaultValue: "100.00",
      hint: t("fields.listing.max_price_hint", {
        amount: "£100",
        people: "guests",
        unit: "seat",
        units: "seats",
      }),
      inputmode: "decimal",
      pattern: "\\d+",
      required: true,
      section: "tickets",
      title: t("fields.listing.max_price_title"),
      type: "text",
    });
    expect(optionalPrice).not.toHaveProperty("defaultValue");
    expect(optionalPrice).not.toHaveProperty("required");
    expect(optionalPrice).toMatchObject({ visible: false });
    expect(url).toMatchObject({
      autofocus: true,
      hintHtml: "<b>Help</b>",
      type: "url",
    });
    expect(url).not.toHaveProperty("required");
    expect(duration).toMatchObject({
      defaultValue: "1",
      max: 90,
      min: 1,
      required: true,
      type: "number",
    });
    expect(duration.validate?.("1.5")).toBe(
      t("fields.validation.duration_whole"),
    );
    expect(kind.options.map((option) => option.value)).toEqual([
      "standard",
      "daily",
    ]);
    expect(interval.options.map((option) => option.value)).toEqual([
      "",
      "week",
      "month",
      "year",
    ]);
    expect(days.options).toHaveLength(7);
    expect(days.validate?.("")).toBe(t("fields.validation.days_required"));
    expect(contact.options.map((option) => option.value)).toEqual([
      "email",
      "phone",
      "address",
      "special_instructions",
    ]);
    expect(contact).toMatchObject({ hintHtml: "<em>Fields</em>" });
    expect(contact.validate?.("fax")).toBe(
      t("fields.validation.invalid_contact_field", { part: "fax" }),
    );
  });

  it("omits required on datetime kinds and passes count max and optional bounds through", () => {
    const [date, closes, months, optionalCount, optionalCap] = fieldsToBoxes([
      { key: "date", kind: "datetime", label: "fields.listing.date" },
      {
        key: "closesAt",
        kind: "optionalDatetime",
        label: "fields.listing.registration_closes",
      },
      {
        default: 0,
        key: "monthsPerUnit",
        kind: "count",
        label: "fields.listing.months_per_unit",
        max: 24,
        min: 0,
      },
      {
        key: "stock",
        kind: "count",
        label: "modifiers.stock.label",
        required: false,
      },
      {
        key: "limit",
        kind: "optionalCount",
        label: "modifiers.stock.label",
        max: 50,
        min: 1,
      },
    ] as const satisfies readonly FormField[]);

    expect(date).not.toHaveProperty("required");
    expect(closes).not.toHaveProperty("required");
    expect(date.validate?.("bad")).toBe(t("fields.validation.datetime"));
    expect(closes.validate?.("bad")).toBe(t("fields.validation.datetime"));
    expect(months).toMatchObject({ max: 24, min: 0, required: true });
    expect(months).not.toHaveProperty("maxlength");
    expect(optionalCount).toMatchObject({ min: 0, required: false });
    expect(optionalCap).toMatchObject({ max: 50, min: 1, required: false });
  });

  it("supports plain multiline textareas and shared formattingHelp hints", () => {
    const [snippet, body] = fieldsToBoxes([
      {
        key: "snippet",
        kind: "text",
        label: "news.field.snippet",
        maxLength: 500,
        multiline: true,
        required: false,
      },
      {
        formattingHelp: true,
        key: "content",
        kind: "text",
        label: "fields.content",
        markdown: true,
        required: false,
      },
    ] as const satisfies readonly FormField[]);

    expect(snippet).toEqual({
      label: t("news.field.snippet"),
      maxlength: 500,
      name: "snippet",
      required: false,
      type: "textarea",
    });
    expect(body).toMatchObject({
      hintHtml: `<a href="/admin/formatting" target="_blank" rel="noopener">${t("common.formatting_help")}</a>`,
      markdown: true,
      name: "content",
      required: false,
      type: "textarea",
    });
  });

  it("places a default or custom slug box after the first field", () => {
    const forms = sluggedFieldsForms(FIELDS);
    expect(forms.create().fields.map((f) => f.name)).toEqual(["title", "ends"]);
    expect(forms.edit().fields.map((f) => f.name)).toEqual([
      "title",
      "slug",
      "ends",
    ]);
    const defaultSlug = getSlugField();
    expect(forms.edit().fields[1]).toMatchObject({
      hint: defaultSlug.hint,
      label: defaultSlug.label,
      name: "slug",
      required: true,
      type: "text",
    });

    const custom = fieldsFormWithSlug(FIELDS, () => ({
      ...getSlugField(),
      hint: "Custom slug hint",
    }));
    expect(custom().fields[1]).toMatchObject({
      hint: "Custom slug hint",
      name: "slug",
    });
  });
});
