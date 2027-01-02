/** Direct unit tests for external-source wire schemas and external link
 *  reference parsing. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  CreateExternalLinkBodySchema,
  externalLinkReference,
  UpdateExternalLinkBodySchema,
} from "#features/external-sources/api-schema.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { paramFault } from "#shared/param-faults.ts";

describe("CreateExternalLinkBodySchema and UpdateExternalLinkBodySchema", () => {
  const validLink = {
    external_id: "  INV-42  ",
    link_id: 7,
    link_type: "listing" as const,
  };

  it("trims external_id and allows omitted or null external_id", () => {
    expect(v.parse(CreateExternalLinkBodySchema, validLink)).toEqual({
      external_id: "INV-42",
      link_id: 7,
      link_type: "listing",
    });
    expect(
      v.parse(CreateExternalLinkBodySchema, {
        exclusive_target: true,
        external_id: null,
        link_id: 1,
        link_type: "attendee",
      }),
    ).toEqual({
      exclusive_target: true,
      external_id: null,
      link_id: 1,
      link_type: "attendee",
    });
    expect(
      v.parse(UpdateExternalLinkBodySchema, {
        link_id: 3,
        link_type: "group",
      }),
    ).toEqual({
      link_id: 3,
      link_type: "group",
    });
  });

  it("refuses malformed link fields with the documented messages", () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ ...validLink, external_id: 123 }, "external_id must be a string"],
      [{ ...validLink, external_id: "   " }, "external_id is required"],
      [
        { ...validLink, external_id: "x".repeat(MAX_INPUT_LENGTH + 1) },
        `external_id must be ${MAX_INPUT_LENGTH} characters or fewer`,
      ],
      [
        { ...validLink, link_id: 0 },
        "link_id must be a whole number of 1 or more",
      ],
      [
        { ...validLink, link_id: "7" },
        "link_id must be a whole number of 1 or more",
      ],
      [
        { ...validLink, link_type: "invoice" },
        "link_type must be one of: attendee, listing, group, review",
      ],
      [
        { ...validLink, exclusive_target: "yes" },
        "exclusive_target must be true or false",
      ],
    ];
    for (const [body, message] of cases) {
      const parsed = v.safeParse(CreateExternalLinkBodySchema, body);
      expect(parsed.success).toBe(false);
      if (!parsed.success) expect(parsed.issues[0].message).toBe(message);
    }
  });

  it("accepts an external_id at the exact length limit", () => {
    const exact = "x".repeat(MAX_INPUT_LENGTH);
    expect(
      v.parse(UpdateExternalLinkBodySchema, {
        ...validLink,
        external_id: exact,
      }).external_id,
    ).toBe(exact);
  });
});

describe("externalLinkReference", () => {
  it("returns undefined when both fields are absent", () => {
    expect(externalLinkReference({})).toEqual({ ok: true, value: undefined });
  });

  it("trims and returns a valid source and external id pair", () => {
    expect(
      externalLinkReference({
        external_id: "  EXT-9  ",
        external_source_id: 4,
      }),
    ).toEqual({ ok: true, value: { externalId: "EXT-9", sourceId: 4 } });
  });

  it("refuses half-specified or invalid pairs", () => {
    const cases: [Record<string, unknown>, string][] = [
      [
        { external_id: "EXT-1" },
        "external_source_id and external_id go together",
      ],
      [
        { external_source_id: 1 },
        "external_source_id and external_id go together",
      ],
      [
        { external_id: "EXT-1", external_source_id: 0 },
        "external_source_id must be a whole number of 1 or more",
      ],
      [
        { external_id: "EXT-1", external_source_id: "1" },
        "external_source_id must be a whole number of 1 or more",
      ],
      [
        { external_id: null, external_source_id: 1 },
        "external_id must be a string",
      ],
      [
        { external_id: "   ", external_source_id: 1 },
        "external_id is required",
      ],
      [
        {
          external_id: "x".repeat(MAX_INPUT_LENGTH + 1),
          external_source_id: 1,
        },
        `external_id must be ${MAX_INPUT_LENGTH} characters or fewer`,
      ],
    ];
    for (const [body, error] of cases) {
      expect(externalLinkReference(body)).toEqual({
        error: paramFault("link", "", error),
        ok: false,
      });
    }
  });
});
