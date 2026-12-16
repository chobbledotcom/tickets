import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { records } from "#db/record-table.ts";
import { t } from "#i18n";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { makeImage, putImage } from "#test-utils/admin-images.ts";
import { assertJson, expectApiError } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv(
  "Admin API - Image update with blank fields",
  { db: true, storage: "cdn" },
  () => {
    it("an empty name is refused, not swapped for the stored one", async () => {
      const image = await makeImage("Named");
      await expectApiError(
        putImage(image.id, { name: "" }),
        400,
        t("images.error.name_required"),
      );
      expect((await records.images.find(image.id))?.name).toBe("Named");
    });

    it("an empty alt text clears the stored alt text", async () => {
      const image = await makeImage("Described");
      await assertJson(putImage(image.id, { alt_text: "" }), 200, (body) => {
        expect(body.image.alt_text).toBe("");
      });
      expect((await records.images.find(image.id))?.altText).toBe("");
    });

    it("trims name and alt_text before enforcing the input length cap", async () => {
      const image = await makeImage("Padded");
      const maxName = "N".repeat(MAX_INPUT_LENGTH);
      const maxAlt = "A".repeat(MAX_INPUT_LENGTH);
      await assertJson(
        putImage(image.id, {
          alt_text: `  ${maxAlt}  `,
          name: `  ${maxName}  `,
        }),
        200,
        (body) => {
          expect(body.image.name).toBe(maxName);
          expect(body.image.alt_text).toBe(maxAlt);
        },
      );
      expect(await records.images.find(image.id)).toMatchObject({
        altText: maxAlt,
        name: maxName,
      });
    });
  },
);
