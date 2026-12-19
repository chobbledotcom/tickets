import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FormParams } from "#shared/form-data.ts";
import type { Field } from "#shared/forms/field.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { storedListingFields } from "#shared/listing-fields.ts";
import { getAddAttendeeFields } from "#templates/fields/add-attendee.ts";
import {
  getBuiltSiteForm,
  getChangePasswordForm,
  getInviteUserForm,
  getLoginForm,
  getSetupForm,
  getSquareWebhookFields,
  getStripeKeyFields,
  squareAccessTokenFields,
  sumupFields,
} from "#templates/fields/admin.ts";
import {
  validateHttpsDomainUrl,
  validateUpdateTier,
  validateUsername,
} from "#templates/fields/validators.ts";
import { byName, hasField } from "#test-utils/fields.ts";
import { expectInvalid } from "#test-utils/validation.ts";
import { AdminLevelSchema } from "#types";

describe("fields contracts", () => {
  describe("field lookup helpers", () => {
    it("byName throws loudly when the named field is absent", () => {
      expect(() => byName([], "missing")).toThrow('no "missing" field');
    });
  });

  describe("getAddAttendeeFields", () => {
    const fields = storedListingFields("email,phone");

    it("quantity is a required number of at least 1", () => {
      const quantity = byName(getAddAttendeeFields(fields, false), "quantity");
      expect(quantity.type).toBe("number");
      expect(quantity.required).toBe(true);
      expect(quantity.min).toBe(1);
    });

    it("the date field appears — and is required — only for daily listings", () => {
      expect(hasField(getAddAttendeeFields(fields, false), "date")).toBe(false);
      const date = byName(getAddAttendeeFields(fields, true), "date");
      expect(date.type).toBe("date");
      expect(date.required).toBe(true);
    });

    it("the day-count select appears only when day counts are supplied", () => {
      // Daily but no day counts → no selector.
      expect(hasField(getAddAttendeeFields(fields, true), "dayCount")).toBe(
        false,
      );
      // A single day count (length 1) still adds it — guards the `> 0` bound.
      const one = byName(getAddAttendeeFields(fields, true, [1]), "dayCount");
      expect(one.type).toBe("select");
      expect(one.required).toBe(true);
    });

    it("day-count options are labelled singular/plural by day count", () => {
      const select = byName(
        getAddAttendeeFields(fields, true, [1, 3]),
        "dayCount",
      );
      expect(select.options).toEqual([
        { label: "1 day", value: "1" },
        { label: "3 days", value: "3" },
      ]);
    });
  });

  describe("getBuiltSiteForm", () => {
    it("requires name and HTTPS domain URL and validates update channels", () => {
      const fields = getBuiltSiteForm().fields;
      expect(byName(fields, "name").required).toBe(true);
      const siteUrl = byName(fields, "siteUrl");
      expect(siteUrl.required).toBe(true);
      expect(siteUrl.validate).toBe(validateHttpsDomainUrl);
      const updates = byName(fields, "updates");
      expect((updates.options ?? []).map((o) => o.value)).toEqual([
        "release",
        "beta",
        "alpha",
      ]);
      expect(updates.validate).toBe(validateUpdateTier);
    });
  });

  describe("password fields", () => {
    it("a new-password field enforces an 8-char minimum; its confirm twin does not", () => {
      const setup = getSetupForm().fields;
      const password = byName(setup, "adminPassword");
      expect(password.type).toBe("password");
      expect(password.required).toBe(true);
      expect(password.minlength).toBe(8);

      const confirm = byName(setup, "adminPasswordConfirm");
      expect(confirm.required).toBe(true);
      // The confirm field must NOT carry a minlength — it only has to match.
      expect("minlength" in confirm).toBe(false);
    });

    it("change-password reuses the same new-password rules", () => {
      const fields = getChangePasswordForm().fields;
      expect(byName(fields, "currentPassword").required).toBe(true);
      expect(byName(fields, "newPassword").minlength).toBe(8);
      expect("minlength" in byName(fields, "newPasswordConfirm")).toBe(false);
    });

    it("setup and change-password forms enforce password length and confirmation match", () => {
      expect(
        getSetupForm().validate(
          new FormParams({
            adminPassword: "short",
            adminPasswordConfirm: "short",
            adminUsername: "admin",
          }),
        ),
      ).toEqual({
        error: "Admin password must be at least 8 characters",
        valid: false,
      });
      expect(
        getSetupForm().validate(
          new FormParams({
            adminPassword: "longpassword",
            adminPasswordConfirm: "differentpassword",
            adminUsername: "admin",
          }),
        ),
      ).toEqual({ error: "Passwords do not match", valid: false });
      expect(
        getChangePasswordForm().validate(
          new FormParams({
            currentPassword: "oldpassword",
            newPassword: "short",
            newPasswordConfirm: "short",
          }),
        ),
      ).toEqual({
        error: "New password must be at least 8 characters",
        valid: false,
      });
      expect(
        getChangePasswordForm().validate(
          new FormParams({
            currentPassword: "oldpassword",
            newPassword: "newpassword123",
            newPasswordConfirm: "differentpassword",
          }),
        ),
      ).toEqual({ error: "New passwords do not match", valid: false });
    });

    it("caps chosen passwords but not the credential being checked", () => {
      const login = byName(getLoginForm().fields, "password");
      expect("maxlength" in login).toBe(false);
      const change = getChangePasswordForm().fields;
      expect("maxlength" in byName(change, "currentPassword")).toBe(false);
      expect(byName(change, "newPassword").maxlength).toBe(MAX_INPUT_LENGTH);
      const setup = getSetupForm().fields;
      expect(byName(setup, "adminPassword").maxlength).toBe(MAX_INPUT_LENGTH);
    });
  });

  describe("required flags across the settings/auth factories", () => {
    // Each factory's fields are all required; a `required: true -> false` mutant
    // on any of them flips one of these to false.
    const cases: [string, readonly Field[]][] = [
      ["login", getLoginForm().fields],
      ["setup", getSetupForm().fields],
      ["stripe key", getStripeKeyFields()],
      ["square token", squareAccessTokenFields()],
      ["square webhook", getSquareWebhookFields()],
      ["sumup", sumupFields()],
      ["invite user", getInviteUserForm().fields],
    ];
    for (const [label, fields] of cases) {
      it(`every ${label} field is required`, () => {
        expect(fields.length).toBeGreaterThan(0);
        for (const field of fields) {
          expect(field.required).toBe(true);
        }
      });
    }

    it("the login username field uses 1-250 length bounds", () => {
      const username = byName(getLoginForm().fields, "username");
      expect(username.minlength).toBe(1);
      expect(username.maxlength).toBe(MAX_INPUT_LENGTH);
    });

    it("the setup username field carries the client-side username constraints", () => {
      const username = byName(getSetupForm().fields, "adminUsername");
      expect(username.minlength).toBe(1);
      expect(username.maxlength).toBe(MAX_INPUT_LENGTH);
      expect(username.pattern).toBe("[a-zA-Z0-9][a-zA-Z0-9_\\-]*");
      expect(username.title).toBe(
        "Letters, numbers, hyphens, and underscores only. Start with a letter or number.",
      );
    });

    it("the setup username pattern refuses exactly what validateUsername refuses", () => {
      const username = byName(getSetupForm().fields, "adminUsername");
      const browser = new RegExp(`^(?:${username.pattern})$`, "v");
      // Length stays with the minlength/maxlength attributes, so the samples
      // keep inside 1-250 characters.
      for (const value of [
        "a",
        "ab",
        "Ab-9_z",
        "a-_b",
        "a".repeat(250),
        "",
        "user name",
        "ab!",
        "_ab",
        "-ab",
      ]) {
        expect(browser.test(value)).toBe(validateUsername(value) === null);
      }
    });

    it("the invite-user role is a required select", () => {
      const role = byName(getInviteUserForm().fields, "adminLevel");
      expect(role.type).toBe("select");
      expect(role.required).toBe(true);
    });

    it("the invite-user role leads with a blank option, so no role is preselected", () => {
      // Regression: the options derive from AdminLevelSchema, which lists owner
      // first. Without a blank leading option, an unchanged required select
      // would silently submit owner — a privilege escalation. The blank must
      // lead, owner must still be selectable, and every schema role is offered.
      const role = byName(getInviteUserForm().fields, "adminLevel");
      const values = (role.options ?? []).map((o) => o.value);
      expect(values[0]).toBe("");
      expect(values).toEqual(["", ...AdminLevelSchema.options]);
    });

    it("rejects an invite that leaves the role blank", () => {
      // The blank default plus required means an unchanged form fails closed
      // instead of granting the first schema role (owner).
      expectInvalid("Role is required")(getInviteUserForm().fields, {
        admin_level: "",
        username: "neweditor",
      });
    });
  });
});
