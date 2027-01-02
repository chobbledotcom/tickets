/**
 * The record surface law: a record takes its route ids from its record area,
 * and its JSON audiences from the page routes the surface declares.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { attributeRecord } from "#features/attributes/record.ts";
import { externalSourceRecord } from "#features/external-sources/record.ts";
import { groupRecord } from "#features/groups/record.ts";
import { holidayRecord } from "#features/holidays/record.ts";
import { imageRecord } from "#features/images/record.ts";
import { questionRecord } from "#features/questions/record.ts";
import { sitePageRecord } from "#features/site-pages/record.ts";
import { statusRecord } from "#features/statuses/record.ts";
import type { AdminApiResource } from "#shared/admin-api/resources.ts";
import { adminDestination } from "#shared/admin-surface/index.ts";
import { listingRecord } from "#shared/records/listings.ts";
import {
  jsonAudienceFor,
  type RecordSurface,
  recordPageIds,
  recordSurfaceOf,
} from "#shared/rest/record-contract.ts";
import type { AdminLevel } from "#types";

type DeclaredRecord = RecordSurface & { api?: AdminApiResource };

const OWNER: readonly AdminLevel[] = ["owner"];
const ALL_ROLES: readonly AdminLevel[] = ["owner", "manager", "editor"];
const OWNER_MANAGER: readonly AdminLevel[] = ["owner", "manager"];
const OWNER_EDITOR: readonly AdminLevel[] = ["owner", "editor"];

/** Each JSON record with the read and delete audiences its pages declare. */
const API_RECORD_AUDIENCES: readonly [
  string,
  DeclaredRecord,
  readonly AdminLevel[],
  readonly AdminLevel[],
][] = [
  ["attribute", attributeRecord, OWNER, OWNER],
  ["externalSource", externalSourceRecord, OWNER, OWNER],
  ["group", groupRecord, ALL_ROLES, OWNER_MANAGER],
  ["holiday", holidayRecord, OWNER, OWNER],
  ["image", imageRecord, ALL_ROLES, ALL_ROLES],
  ["listing", listingRecord, ALL_ROLES, OWNER_MANAGER],
  ["question", questionRecord, OWNER, OWNER],
  ["sitePage", sitePageRecord, OWNER_EDITOR, OWNER_EDITOR],
  ["status", statusRecord, OWNER, OWNER],
];

describe("the record surface law", () => {
  it("every JSON record derives its audiences from its page routes", () => {
    const audiences = API_RECORD_AUDIENCES.map(([name, record]) => {
      if (!record.api) throw new Error(`${record.list} declares no JSON entry`);
      return [
        name,
        jsonAudienceFor(record.list),
        jsonAudienceFor(record.deleteDestination),
      ];
    });

    expect(audiences).toEqual(
      API_RECORD_AUDIENCES.map(([name, , read, remove]) => [
        name,
        read,
        remove,
      ]),
    );
  });

  it("a record in a record area takes its route ids from the area", () => {
    expect(recordSurfaceOf("settingsStatuses")).toEqual({
      deleteDestination: "statusDelete",
      detail: "status",
      list: "statuses",
    });
    expect(recordPageIds(statusRecord)).toEqual({
      deleteDestination: "statusDelete",
      destination: "status",
    });
  });

  it("a record outside a record area names its own routes and has no record page", () => {
    const named = { deleteDestination: "imageDelete", list: "images" } as const;
    expect(recordSurfaceOf(named)).toBe(named);
    expect(() => recordPageIds(imageRecord)).toThrow(
      "The record for images declares no record page",
    );
  });

  it("every record names a page route the surface declares", () => {
    for (const [, record] of API_RECORD_AUDIENCES) {
      expect(adminDestination(record.list).pattern).toContain("/admin/");
    }
  });
});
