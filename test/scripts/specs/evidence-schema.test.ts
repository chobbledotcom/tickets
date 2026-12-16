import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  EVIDENCE_REPOSITORY,
  EvidenceManifestSchema,
  evidenceTagExpression,
  parseEvidenceDeclarations,
} from "#scripts/specs/evidence/schema.ts";
import { validateSpecSources } from "#scripts/specs/profile.ts";
import { requireValue } from "#shared/required-value.ts";
import { registry, source } from "#test/scripts/specs/profile-fixture.ts";

const catalog = validateSpecSources([source()], registry);

const declaration = {
  caseId: "payment.place-available",
  element: "#payment-result",
  id: "payment-result",
  path: "/admin/payments/42",
  presentation: "canonical",
  profiles: ["mobile"],
} as const;

describe("Cucumber evidence schema", () => {
  it("validates declarations and selects their cases once", () => {
    const declarations = parseEvidenceDeclarations([declaration], catalog);

    expect(declarations).toEqual([declaration]);
    expect(evidenceTagExpression(declarations)).toBe(
      "@case:payment.place-available",
    );
  });

  it("sorts and deduplicates declared case selection", () => {
    const declarations = parseEvidenceDeclarations(
      [
        { ...declaration, id: "second-view", presentation: "editorial" },
        declaration,
      ],
      catalog,
    );

    expect(evidenceTagExpression(declarations)).toBe(
      "@case:payment.place-available",
    );
  });

  it("accepts the desktop profile a guide video uses", () => {
    const desktop = { ...declaration, profiles: ["desktop"] };
    expect(parseEvidenceDeclarations([desktop], catalog)).toEqual([desktop]);
  });

  it("rejects invalid or duplicate capture declarations", () => {
    const invalid = [
      [[{ ...declaration, id: "Not Stable" }], "capture id"],
      [[{ ...declaration, id: " payment-result " }], "capture id"],
      [[{ ...declaration, path: "admin/payments" }], "path"],
      [
        [{ ...declaration, path: "/admin/payments/{paymentId}" }],
        "whole address",
      ],
      [[{ ...declaration, profiles: [] }], "profile"],
      [[{ ...declaration, profiles: ["tablet"] }], "tablet"],
      [[{ ...declaration, profiles: ["mobile", "mobile"] }], "unique"],
      [[{ ...declaration, presentation: "sales" }], "canonical"],
      [
        [declaration, { ...declaration, caseId: "payment.other" }],
        "Duplicate evidence capture id payment-result",
      ],
      [
        [
          { ...declaration, caseId: "payment.unknown", id: "first-view" },
          declaration,
          declaration,
        ],
        "Unknown @case:payment.unknown in evidence",
      ],
      [[{ ...declaration, caseId: "payment.unknown" }], "Unknown @case"],
    ] as const;

    for (const [input, message] of invalid) {
      expect(() => parseEvidenceDeclarations(input, catalog)).toThrow(message);
    }
  });

  it("accepts only the versioned public manifest contract", () => {
    const manifest = {
      app: {
        commit: "a".repeat(40),
        repository: EVIDENCE_REPOSITORY,
      },
      captures: [
        {
          assets: [
            {
              height: 200,
              mediaType: "image/png",
              path: "assets/payment-result--mobile.png",
              profile: "mobile",
              sha256: "b".repeat(64),
              viewport: {
                deviceScaleFactor: 2,
                height: 844,
                width: 390,
              },
              width: 300,
            },
          ],
          case: { id: "payment.place-available", name: "Payment succeeds" },
          id: "payment-result",
          presentation: "canonical",
          rule: {
            description: "A payment is accepted.",
            id: "payments.rule",
            name: "A payment succeeds",
          },
          steps: [{ keyword: "Given", text: "a payment is ready" }],
          story: {
            description: "Customers can pay.",
            id: "payments.story",
            name: "Customer payment",
            uri: "specs/payments/customer-payment.feature",
          },
        },
      ],
      schemaVersion: 2,
    };

    expect(v.parse(EvidenceManifestSchema, manifest)).toEqual(manifest);
    expect(
      v.safeParse(EvidenceManifestSchema, {
        ...manifest,
        schemaVersion: 3,
      }).success,
    ).toBe(false);
    const manifestCapture = requireValue(
      manifest.captures[0],
      "Manifest capture is missing",
    );
    const manifestAsset = requireValue(
      manifestCapture.assets[0],
      "Manifest asset is missing",
    );
    const desktopManifest = {
      ...manifest,
      captures: [
        {
          ...manifestCapture,
          assets: [
            {
              ...manifestAsset,
              path: "assets/payment-result--desktop.png",
              profile: "desktop",
              viewport: { deviceScaleFactor: 1, height: 720, width: 1280 },
            },
          ],
        },
      ],
    };
    expect(v.parse(EvidenceManifestSchema, desktopManifest)).toEqual(
      desktopManifest,
    );
    expect(
      v.safeParse(EvidenceManifestSchema, {
        ...manifest,
        app: { ...manifest.app, commit: "short" },
      }).success,
    ).toBe(false);
    // A story says where it was authored, so anything quoting it can link to
    // the Feature without guessing the path.
    const storyCapture = requireValue(
      manifest.captures[0],
      "Manifest capture is missing",
    );
    for (const uri of [
      undefined,
      "payments/customer-payment.feature",
      "specs/x.md",
      "specs/../secrets.feature",
    ]) {
      expect(
        v.safeParse(EvidenceManifestSchema, {
          ...manifest,
          captures: [
            { ...storyCapture, story: { ...storyCapture.story, uri } },
          ],
        }).success,
        String(uri),
      ).toBe(false);
    }
    // A valid filename is not required to be ASCII.
    expect(
      v.safeParse(EvidenceManifestSchema, {
        ...manifest,
        captures: [
          {
            ...storyCapture,
            story: {
              ...storyCapture.story,
              uri: "specs/payments/capacité aux portes.feature",
            },
          },
        ],
      }).success,
    ).toBe(true);

    const capture = requireValue(
      manifest.captures[0],
      "Manifest capture is missing",
    );
    const asset = requireValue(capture.assets[0], "Manifest asset is missing");
    const invalidCaptures = [
      [],
      [capture, { ...capture }],
      [{ ...capture, assets: [] }],
      [
        {
          ...capture,
          assets: [
            asset,
            { ...asset, path: "assets/payment-result-other.png" },
          ],
        },
      ],
      [{ ...capture, steps: [] }],
      [{ ...capture, steps: [{ keyword: "*", text: "anything happens" }] }],
      [{ ...capture, case: { ...capture.case, name: " " } }],
      [{ ...capture, rule: { ...capture.rule, description: "" } }],
      [
        capture,
        {
          ...capture,
          assets: [{ ...asset }],
          id: "other-capture",
        },
      ],
    ];
    for (const captures of invalidCaptures) {
      expect(
        v.safeParse(EvidenceManifestSchema, { ...manifest, captures }).success,
      ).toBe(false);
    }
  });
});
