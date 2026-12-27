import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  getSitePageEditForm,
  getSitePageForm,
} from "#features/admin/site-pages-form.ts";
import { FormParams } from "#shared/form-data.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { builderForm } from "#templates/fields/builder.ts";
import { inputNamed } from "#test-utils/assertions.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

await allEnglishMessages();

const contentCaps = {
  metaDescription: 160,
  metaTitle: 64,
  name: MAX_INPUT_LENGTH,
};

describe("single-line form limits", () => {
  for (const [label, form, caps] of [
    ["Builder", builderForm, { siteName: MAX_INPUT_LENGTH }],
    ["Create content", getSitePageForm(), contentCaps],
    ["Edit content", getSitePageEditForm(), contentCaps],
  ] as const) {
    for (const [field, cap] of Object.entries(caps)) {
      it(`${label} accepts ${field} at its declared cap`, () => {
        const values = {
          name: "Name",
          slug: "page",
          [field]: "x".repeat(cap),
        };
        const result = form.validate(new FormParams(values));
        expect(result).toMatchObject({
          valid: true,
          values: { [field]: values[field] },
        });
      });

      it(`${label} rejects ${field} above its declared cap`, () => {
        const result = form.validate(
          new FormParams({
            name: "Name",
            slug: "page",
            [field]: "x".repeat(cap + 1),
          }),
        );
        expect(result).toMatchObject({ valid: false });
      });

      it(`${label} renders the declared cap for ${field}`, () => {
        assertStringIncludes(
          inputNamed(form.render(), field),
          `maxlength="${cap}"`,
        );
      });
    }
  }
});
