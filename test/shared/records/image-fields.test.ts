import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { IMAGE_FIELDS } from "#shared/records/image-fields.ts";
import { fieldsToBoxes } from "#templates/fields/record-fields.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

await allEnglishMessages();

describe("image fields", () => {
  it("declares required name and optional altText boxes capped at the input limit", () => {
    expect(fieldsToBoxes(IMAGE_FIELDS)).toEqual([
      {
        label: "Image name",
        maxlength: MAX_INPUT_LENGTH,
        name: "name",
        required: true,
        type: "text",
      },
      {
        label: "Alt text",
        maxlength: MAX_INPUT_LENGTH,
        name: "altText",
        required: false,
        type: "text",
      },
    ]);
  });
});
