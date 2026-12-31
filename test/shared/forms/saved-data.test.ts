import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FormParams } from "#shared/forms/data.ts";
import { renderFields } from "#shared/forms/rendering.tsx";
import {
  clearSavedFormData,
  getSavedFormData,
  savedFormValue,
  savedFormValueOrNull,
  setSavedFormData,
  stripSensitiveSavedFields,
} from "#shared/forms/saved-data.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { field } from "#test-utils/field.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

describe("saved form data", () => {
  it("restores text values across all non-sensitive field types", async () => {
    await withRequestContext(async () => {
      setSavedFormData(new FormParams("name=Alice&email=alice%40test.com"));
      const html = renderFields([
        field({ label: "Name", name: "name" }),
        field({ label: "Email", name: "email", type: "email" }),
      ]);
      expectIncludesAll(html, ['value="Alice"', 'value="alice@test.com"']);
    });
  });

  it("does not restore password, secret, or file fields", async () => {
    await withRequestContext(async () => {
      setSavedFormData(
        new FormParams("password=secret123&cert=private-pem&photo=hack.jpg"),
      );
      const html = renderFields([
        field({ label: "Password", name: "password", type: "password" }),
        { label: "Cert", name: "cert", secret: true, type: "textarea" },
        field({ label: "Photo", name: "photo", type: "file" }),
      ]);
      assert(!html.includes("secret123"));
      assert(!html.includes("private-pem"));
      assert(!html.includes("hack.jpg"));
    });
  });

  it("stripSensitiveSavedFields removes password, secret, and file entries from the saved form", async () => {
    await withRequestContext(async () => {
      const original = new FormParams(
        "name=Alice&passphrase=top-secret&cert=pem-data&photo=a.jpg&name=Bob&cert=more",
      );
      setSavedFormData(original);
      stripSensitiveSavedFields([
        field({ label: "Name", name: "name" }),
        field({
          label: "Passphrase",
          name: "passphrase",
          secret: true,
          type: "password",
        }),
        { label: "Cert", name: "cert", secret: true, type: "textarea" },
        field({ label: "Photo", name: "photo", type: "file" }),
      ]);
      const saved = getSavedFormData();
      expect(saved?.toString()).toBe("name=Alice&name=Bob");
      expect(original.getAll("cert")).toEqual(["pem-data", "more"]);
    });
  });

  it("stripSensitiveSavedFields leaves absent or clean saved forms unchanged", async () => {
    const fields = [
      field({ label: "Name", name: "name" }),
      field({ label: "Passphrase", name: "passphrase", type: "password" }),
    ];
    stripSensitiveSavedFields(fields);

    await withRequestContext(async () => {
      stripSensitiveSavedFields(fields);
      expect(getSavedFormData()).toBeNull();

      const clean = new FormParams("name=Alice");
      setSavedFormData(clean);
      stripSensitiveSavedFields(fields);
      expect(getSavedFormData()).toBe(clean);
    });
  });

  it("restores textarea, select, and checkbox-group values", async () => {
    await withRequestContext(async () => {
      setSavedFormData(
        new FormParams("notes=My+notes&color=blue&tags=a&tags=c"),
      );

      const notesHtml = renderFields([
        field({ label: "Notes", name: "notes", type: "textarea" }),
      ]);
      assertStringIncludes(notesHtml, "My notes");

      const selectHtml = renderFields([
        field({
          label: "Color",
          name: "color",
          options: [
            { label: "Red", value: "red" },
            { label: "Blue", value: "blue" },
          ],
          type: "select",
        }),
      ]);
      assertStringIncludes(selectHtml, 'value="blue" selected');

      const checkboxHtml = renderFields([
        field({
          label: "Tags",
          name: "tags",
          options: [
            { label: "A", value: "a" },
            { label: "B", value: "b" },
            { label: "C", value: "c" },
          ],
          type: "checkbox-group",
        }),
      ]);
      assertStringIncludes(checkboxHtml, 'value="a" checked');
      assert(!checkboxHtml.includes('value="b" checked'));
      assertStringIncludes(checkboxHtml, 'value="c" checked');
    });
  });

  it("restores datetime date and time separately", async () => {
    await withRequestContext(async () => {
      setSavedFormData(
        new FormParams("startDate=2026-03-21&startTime=14%3A30"),
      );
      const html = renderFields([
        field({ label: "Start", name: "start", type: "datetime" }),
      ]);
      expectIncludesAll(html, ['value="2026-03-21"', 'value="14:30"']);
    });
  });

  it("defaults datetime time to 00:00 when only date was saved", async () => {
    await withRequestContext(async () => {
      setSavedFormData(new FormParams("startDate=2026-03-21"));
      const html = renderFields([
        field({ label: "Start", name: "start", type: "datetime" }),
      ]);
      expectIncludesAll(html, ['value="2026-03-21"', 'value="00:00"']);
    });
  });

  it("renders no value attributes for a datetime the stash cannot fill", async () => {
    // A stash with no datetime fields, or one holding a time without a date
    // (an incomplete datetime), yields no value rather than a lone time.
    for (const stash of ["other=value", "startTime=14%3A30"]) {
      await withRequestContext(async () => {
        setSavedFormData(new FormParams(stash));
        const html = renderFields([
          field({ label: "Start", name: "start", type: "datetime" }),
        ]);
        assert(!html.includes('value="'));
      });
    }
  });

  it("clearSavedFormData stops restoration", async () => {
    await withRequestContext(async () => {
      setSavedFormData(new FormParams("name=Alice"));
      clearSavedFormData();
      assert(
        !renderFields([field({ label: "Name", name: "name" })]).includes(
          'value="Alice"',
        ),
      );
    });
  });

  it("renders no value attributes when nothing was saved", async () => {
    await withRequestContext(async () => {
      assert(
        !renderFields([field({ label: "Name", name: "name" })]).includes(
          'value="',
        ),
      );
    });
  });

  it("escapes HTML in saved values", async () => {
    await withRequestContext(async () => {
      setSavedFormData(
        new FormParams("name=%3Cscript%3Ealert(1)%3C%2Fscript%3E"),
      );
      const html = renderFields([field({ label: "Name", name: "name" })]);
      assertStringIncludes(html, "&lt;script&gt;");
      assert(!html.includes("<script>alert"));
    });
  });

  it("empty explicit values defer to saved data", async () => {
    await withRequestContext(async () => {
      // Admin create/edit pages pass entityToFieldValues, which yields "" for a
      // blank field. That empty value must not shadow a restored submission.
      setSavedFormData(new FormParams("name=Restored"));
      const html = renderFields([field({ label: "Name", name: "name" })], {
        name: "",
      });
      assertStringIncludes(html, 'value="Restored"');
    });
  });

  it("an empty explicit value draws the default when nothing was restored", async () => {
    await withRequestContext(async () => {
      const html = renderFields(
        [field({ defaultValue: "Default", label: "Name", name: "name" })],
        { name: "" },
      );
      assert(html.includes('value="Default"'));
    });
  });

  it("getSavedFormData returns the captured form", async () => {
    await withRequestContext(async () => {
      const form = new FormParams("name=Alice");
      setSavedFormData(form);
      expect(getSavedFormData()).toBe(form);
    });
  });

  it("getSavedFormData returns null once cleared", async () => {
    await withRequestContext(async () => {
      setSavedFormData(new FormParams("name=Alice"));
      clearSavedFormData();
      expect(getSavedFormData()).toBeNull();
    });
  });

  it("savedFormValueOrNull tells an absent field from an empty one", async () => {
    await withRequestContext(async () => {
      setSavedFormData(new FormParams("promo_code=&name=Ada"));
      expect(savedFormValueOrNull("name")).toBe("Ada");
      // An explicitly cleared field is the buyer's choice, not an absence.
      expect(savedFormValueOrNull("promo_code")).toBe("");
      expect(savedFormValueOrNull("phone")).toBeNull();
    });
  });

  it("savedFormValueOrNull refills exactly what was submitted", async () => {
    await withRequestContext(async () => {
      // Markdown indentation is meaning, so the refill keeps surrounding
      // spaces instead of trimming them away.
      setSavedFormData(new FormParams("note=%20%20indented%20%20"));
      expect(savedFormValueOrNull("note")).toBe("  indented  ");
      clearSavedFormData();
    });
  });

  it("savedFormValueOrNull answers null with no saved form", async () => {
    await withRequestContext(async () => {
      expect(savedFormValueOrNull("name")).toBeNull();
    });
  });

  it("savedFormValue answers the trimmed value, or empty with no form", async () => {
    await withRequestContext(async () => {
      setSavedFormData(new FormParams("name=%20Ada%20"));
      expect(savedFormValue("name")).toBe("Ada");
      clearSavedFormData();
      expect(savedFormValue("name")).toBe("");
    });
  });

  it("saved data set inside a scope stays within that scope", async () => {
    const scopedForm = new FormParams("name=Scoped");
    const inside = await withRequestContext(async () => {
      setSavedFormData(scopedForm);
      return getSavedFormData();
    });
    expect(inside).toBe(scopedForm);
    expect(getSavedFormData()).toBeNull(); // no leak outside the request
  });

  it("concurrent request scopes do not leak saved form data", async () => {
    const request = (name: string) =>
      withRequestContext(async () => {
        const form = new FormParams(`name=${name}`);
        setSavedFormData(form);
        // Yield so the two scopes interleave — no real timer needed.
        await Promise.resolve();
        return getSavedFormData()?.getString("name");
      });
    const [a, b] = await Promise.all([request("Alice"), request("Bob")]);
    expect(a).toBe("Alice");
    expect(b).toBe("Bob");
  });
});
