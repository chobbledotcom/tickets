import { assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { bodySchemaFor, parseCommand } from "#cli/commands.ts";
import { describeEntries } from "#cli/describe.ts";
import { DeleteBodySchema } from "#shared/admin-api-delete.ts";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
} from "#shared/admin-api-resources.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import {
  fieldsBody,
  gadgetEntry,
  parseOrUsage,
  testTable,
} from "#test-utils/cli-table.ts";

const writeCommand = (args: string[]) =>
  parseCommand(testTable, args) as Extract<
    ReturnType<typeof parseCommand>,
    { kind: "write" }
  >;

/** The describe shape of one child whose three writes carry only the shared
 *  required text and the delete confirmation. */
const textChildDoc = (idParam: string, path: string) => ({
  idParam,
  path,
  verbs: {
    create: fieldsBody(["text", "string", true]),
    delete: fieldsBody(["confirm_identifier", "string", true]),
    update: fieldsBody(["text", "string", true]),
  },
});

describe("CLI describe", () => {
  it("answers one JSON-shaped document with every resource, verb, child, and route", () => {
    const doc = describeEntries(Object.entries(ADMIN_API_RESOURCES));
    expect(Object.keys(doc.resources).sort()).toEqual([
      "attendee-statuses",
      "attendees",
      "attributes",
      "categories",
      "external-sources",
      "groups",
      "holidays",
      "images",
      "item-links",
      "listings",
      "questions",
      "redirects",
      "reviews",
      "service-costs",
      "service-events",
      "settings",
      "site-pages",
      "stock-holds",
      "stock-items",
      "stock-locations",
      "stock-pools",
      "warehouse",
    ]);
    // The attendee resource describes create and update verbs from its wire schemas.
    expect(doc.resources.attendees!.label).toBe("Customer");
    expect(Object.keys(doc.resources.attendees!.verbs)).toEqual([
      "create",
      "update",
    ]);
    expect(doc.resources.attendees!.verbs.create?.body?.kind).toBe("fields");
    expect(doc.resources.attendees!.verbs.update?.body?.kind).toBe("fields");
    expect(doc.resources["service-costs"]!.verbs.update).toEqual(
      fieldsBody(
        ["amount", "number", true],
        ["event_id", "number", true],
        ["revision", "number", true],
      ),
    );
    const attributes = doc.resources.attributes!;
    expect(attributes.label).toBe("Attribute");
    expect(attributes.verbs.create).toEqual({
      body: {
        fields: [
          { name: "name", required: true, type: "string" },
          { name: "scope", required: false, type: "unknown" },
        ],
        kind: "fields",
      },
    });
    expect(attributes.verbs.delete).toEqual({
      body: {
        fields: [
          { name: "confirm_identifier", required: true, type: "string" },
        ],
        kind: "fields",
      },
    });
    expect(attributes.children.options).toEqual(
      textChildDoc("optionId", "options"),
    );
    expect(doc.resources.questions!.label).toBe("Question");
    expect(doc.resources.questions!.verbs.create).toEqual({
      // The walker answers "unknown" for a picklist rather than guess.
      body: {
        fields: [
          { name: "answer_level", required: false, type: "unknown" },
          { name: "assign_all", required: false, type: "boolean" },
          { name: "display_type", required: true, type: "unknown" },
          { name: "text", required: true, type: "string" },
        ],
        kind: "fields",
      },
    });
    expect(doc.resources.questions!.verbs.delete).toEqual({
      body: {
        fields: [
          { name: "confirm_identifier", required: true, type: "string" },
        ],
        kind: "fields",
      },
    });
    expect(doc.resources.questions!.children.answers).toEqual(
      textChildDoc("answerId", "answers"),
    );
    const confirmation = ["confirm_impact", "string", false] as const;
    const kitOptions = [
      ["packed_inside_parent", "boolean", false],
      ["quantity_required", "number", false],
      ["required_in_kit", "boolean", false],
      confirmation,
    ] as const;
    expect(doc.resources["stock-items"]!.children.accessories!.verbs).toEqual({
      create: fieldsBody(["accessory_item_id", "number", true], ...kitOptions),
      delete: fieldsBody(["confirm_identifier", "string", true], confirmation),
      update: fieldsBody(...kitOptions),
    });
    expect(doc.resources.listings!.customRoutes).toEqual({
      attendees: { method: "GET", subpath: ":listingId/attendees" },
      deactivate: { method: "POST", subpath: ":listingId/deactivate" },
      reactivate: { method: "POST", subpath: ":listingId/reactivate" },
    });
    expect(doc.resources.attendees!.idParam).toBe("attendeeId");
    expect("idParam" in doc.resources["item-links"]!).toBe(false);
    expect("idParam" in doc.resources.settings!).toBe(false);
  });

  it("derives requiredness from the schema the table declares", () => {
    const doc = describeEntries(Object.entries(ADMIN_API_RESOURCES));
    expect(doc.resources.holidays!.verbs.update).toEqual(
      fieldsBody(
        ["name", "string", false],
        ["start_date", "string", false],
        ["end_date", "string", false],
      ),
    );
    // The server defaults a silent site-page create to empty text and a
    // visible page, so describe names only the name and the slug required.
    expect(doc.resources["site-pages"]!.verbs.create).toEqual(
      fieldsBody(
        ["name", "string", true],
        ["meta_title", "string", false],
        ["meta_description", "string", false],
        ["hidden", "boolean", false],
        ["content", "string", false],
        ["slug", "string", true],
      ),
    );
  });

  it("answers the resources of the table it is handed", () => {
    const doc = describeEntries(Object.entries(testTable));
    assertArrayIncludes(Object.keys(doc.resources), ["gadgets"]);
    const parts = doc.resources.gadgets!.children.parts!;
    expect(parts).toMatchObject({ idParam: "partId", path: "parts" });
    expect(Object.keys(parts.verbs)).toEqual(["create", "delete", "update"]);
    expect(parts.verbs.create).toEqual(fieldsBody(["label", "string", true]));
    expect(doc.resources.gadgets!.customRoutes.recalibrate).toEqual({
      method: "POST",
      subpath: ":gadgetId/recalibrate",
    });
  });

  it("reads array, nullable, and unnamed field shapes off a schema", () => {
    const shapes: AdminApiResource = {
      createBodySchema: v.object({
        days: v.array(v.string()),
        flag: v.boolean(),
        meta: v.object({ tone: v.string() }),
        note: v.nullable(v.string()),
        rows: v.array(v.object({ sku: v.string() })),
        when: v.literal("now"),
      }),
      label: "Shape",
      listSchema: v.looseObject({ shapes: v.array(v.unknown()) }),
      path: "shapes",
      singleSchema: v.looseObject({ shape: v.unknown() }),
    };
    const doc = describeEntries([["shapes", shapes]]);
    expect(doc.resources.shapes!.verbs.create).toEqual({
      body: {
        fields: [
          {
            items: { type: "string" },
            name: "days",
            required: true,
            type: "array",
          },
          { name: "flag", required: true, type: "boolean" },
          {
            fields: [{ name: "tone", required: true, type: "string" }],
            name: "meta",
            required: true,
            type: "object",
          },
          { name: "note", required: true, type: "string" },
          {
            items: { type: "object" },
            name: "rows",
            required: true,
            type: "array",
          },
          { name: "when", required: true, type: "unknown" },
        ],
        kind: "fields",
      },
    });
  });

  it("refuses a body schema the walker cannot read as fields", () => {
    const broken: AdminApiResource = {
      createBodySchema: v.string(),
      label: "Broken",
      listSchema: v.looseObject({ broken: v.array(v.unknown()) }),
      path: "broken",
      singleSchema: v.looseObject({ broken: v.unknown() }),
    };
    expect(() => describeEntries([["broken", broken]])).toThrow(
      "a body schema in the admin api table must be an object schema",
    );
  });
});

describe("CLI parser", () => {
  it("parses the read verbs over a resource", () => {
    expect(parseCommand(testTable, ["list", "gadgets"])).toEqual({
      entry: gadgetEntry,
      kind: "list",
      resource: "gadgets",
    });
    expect(parseCommand(testTable, ["get", "gadgets", "5"])).toEqual({
      entry: gadgetEntry,
      id: 5,
      kind: "read",
      resource: "gadgets",
    });
  });

  it("the attendee resource serves only create and update", () => {
    const attendeesTable = { attendees: ADMIN_API_RESOURCES.attendees };
    const served: [string, string[]][] = [
      ["create", ["create", "attendees", "{}"]],
      ["update", ["update", "attendees", "1", "{}"]],
    ];
    for (const [verb, args] of served) {
      expect(parseCommand(attendeesTable, args)).toMatchObject({
        kind: "write",
        resource: "attendees",
        verb,
      });
    }
    for (const [verb, message] of [
      ["list", "The 'list' command is not available for 'attendees'."],
      ["get", "The 'get' command is not available for 'attendees'."],
      ["delete", "The 'delete' command is not available for 'attendees'."],
    ] as const) {
      const args =
        verb === "list"
          ? [verb, "attendees"]
          : verb === "get"
            ? [verb, "attendees", "1"]
            : [verb, "attendees", "1", "{}"];
      expect(() => parseCommand(attendeesTable, args)).toThrow(message);
    }
  });

  it("parses root and child writes with their bodies", () => {
    expect(writeCommand(["create", "gadgets", '{"name":"N"}'])).toEqual({
      body: '{"name":"N"}',
      child: undefined,
      entry: gadgetEntry,
      kind: "write",
      parentId: 0,
      resource: "gadgets",
      verb: "create",
    });
    expect(
      writeCommand(["update", "gadgets", "3/parts/9", '{"label":"L"}']),
    ).toEqual({
      body: '{"label":"L"}',
      child: { def: gadgetEntry.children!.parts, id: 9, key: "parts" },
      entry: gadgetEntry,
      kind: "write",
      parentId: 3,
      resource: "gadgets",
      verb: "update",
    });
    expect(writeCommand(["delete", "gadgets", "3/parts/9"])).toEqual({
      body: undefined,
      child: { def: gadgetEntry.children!.parts, id: 9, key: "parts" },
      entry: gadgetEntry,
      kind: "write",
      parentId: 3,
      resource: "gadgets",
      verb: "delete",
    });
  });

  it("keeps a body argument that carries a slash", () => {
    expect(writeCommand(["create", "gadgets", '{"a/b":1}'])).toEqual({
      body: '{"a/b":1}',
      child: undefined,
      entry: gadgetEntry,
      kind: "write",
      parentId: 0,
      resource: "gadgets",
      verb: "create",
    });
  });

  it("answers exit 2 with the valid choices for an unknown command", () => {
    const answer = parseOrUsage(["publish", "gadgets"]);
    expect(answer.code).toBe(2);
    assertStringIncludes(answer.message, "Unknown command 'publish'");
  });

  it("answers exit 2 with the valid resources for an unknown resource", () => {
    const answer = parseOrUsage(["list", "orders"]);
    expect(answer.code).toBe(2);
    expectIncludesAll(answer.message, ["The valid resources are:", "gadgets"]);
  });

  it("answers exit 2 with the valid children for an unknown child", () => {
    const answer = parseOrUsage(["update", "gadgets", "3/widgets/9", "{}"]);
    expect(answer.code).toBe(2);
    assertStringIncludes(answer.message, "has no child 'widgets'");
  });

  it("answers exit 2 for a non-whole-number id", () => {
    const answer = parseOrUsage(["get", "gadgets", "abc"]);
    expect(answer.code).toBe(2);
    expect(answer.message).toBe(
      "The gadget id must be a whole number, got 'abc'.",
    );
  });

  it("answers exit 2 when a create or update misses its body", () => {
    const create = parseOrUsage(["create", "gadgets"]);
    expect(create.code).toBe(2);
    expect(create.message).toBe(
      "The 'create' command needs a JSON body argument, or '-' to read it from stdin.",
    );
    expect(parseOrUsage(["update", "gadgets", "5"]).code).toBe(2);
  });

  it("answers exit 2 for an id argument that fits no address shape", () => {
    const trailing = parseOrUsage(["update", "gadgets", "3/parts/9/12", "{}"]);
    expect(trailing.code).toBe(2);
    assertStringIncludes(trailing.message, "does not fit");

    const emptyChild = parseOrUsage(["update", "gadgets", "3/", "{}"]);
    expect(emptyChild.code).toBe(2);
  });

  it("answers exit 2 for extra arguments on the read and write verbs", () => {
    expect(parseOrUsage(["list", "gadgets", "extra"]).code).toBe(2);
    expect(parseOrUsage(["create", "gadgets", "{}", "extra"]).code).toBe(2);
    expect(parseOrUsage(["update", "gadgets", "5", "{}", "x"]).code).toBe(2);
  });

  it("answers exit 2 for an unknown resource on a custom route", () => {
    const answer = parseOrUsage(["recalibrate", "orders", "5"]);
    expect(answer.code).toBe(2);
    assertStringIncludes(answer.message, "The valid resources are:");
  });

  it("answers exit 2 when the resource is missing entirely", () => {
    expect(parseOrUsage(["list"]).code).toBe(2);
    expect(parseOrUsage(["get"]).code).toBe(2);
    expect(parseOrUsage(["create"]).code).toBe(2);
    expect(parseOrUsage(["delete", "orders", "5"]).code).toBe(2);
  });

  it("answers exit 2 when a get misses its id", () => {
    const answer = parseOrUsage(["get", "gadgets"]);
    expect(answer.code).toBe(2);
    expect(answer.message).toBe("The 'get' command needs the gadget id.");
  });

  it("answers exit 2 when an update misses its id", () => {
    const answer = parseOrUsage(["update", "gadgets"]);
    expect(answer.code).toBe(2);
    expect(answer.message).toBe("The 'update' command needs the gadget id.");
  });

  it("names the empty route list of a resource without custom routes", () => {
    const answer = parseOrUsage(["recalibrate", "groups", "5"]);
    expect(answer.code).toBe(2);
    expect(answer.message).toBe(
      "The command 'recalibrate' is not a route of 'groups'. The routes of 'groups' are: none.",
    );
  });

  it("names the empty child list of a childless resource", () => {
    const answer = parseOrUsage(["update", "groups", "5/widgets", "{}"]);
    expect(answer.code).toBe(2);
    expect(answer.message).toBe(
      "The resource 'groups' has no child 'widgets'. Its children are: none.",
    );
  });

  it("answers exit 2 when a describe names a second argument", () => {
    expect(parseOrUsage(["describe", "gadgets", "extra"]).code).toBe(2);
  });

  it("parses a bare describe over the whole table and a named one", () => {
    const all: unknown = parseCommand(testTable, ["describe"]);
    expect(all).toEqual({
      kind: "describe",
      resources: Object.entries(testTable),
    });
    const one: unknown = parseCommand(testTable, ["describe", "gadgets"]);
    expect(one).toEqual({
      kind: "describe",
      resources: [["gadgets", gadgetEntry]],
    });
    expect(parseOrUsage(["describe", "orders"]).code).toBe(2);
  });

  it("answers exit 2 when a custom route misses the resource or the id", () => {
    const bare = parseOrUsage(["deactivate"]);
    expect(bare.code).toBe(2);
    assertStringIncludes(bare.message, "needs the resource");

    const noId = parseOrUsage(["deactivate", "listings"]);
    expect(noId.code).toBe(2);

    const extra = parseOrUsage(["deactivate", "listings", "5", "6"]);
    expect(extra.code).toBe(2);
  });

  it("parses a delete with its confirmation body", () => {
    expect(
      writeCommand(["delete", "gadgets", "5", '{"confirm_identifier":"N"}']),
    ).toEqual({
      body: '{"confirm_identifier":"N"}',
      child: undefined,
      entry: gadgetEntry,
      kind: "write",
      parentId: 5,
      resource: "gadgets",
      verb: "delete",
    });
  });

  it("refuses a child id on a create", () => {
    const answer = parseOrUsage(["create", "gadgets", "3/parts/9", "{}"]);
    expect(answer.code).toBe(2);
    assertStringIncludes(answer.message, "does not fit");
  });
});

describe("CLI body schemas", () => {
  it("take the schema the table declares for the verb", () => {
    expect(
      bodySchemaFor(gadgetEntry, writeCommand(["create", "gadgets", "{}"])),
    ).toBe(gadgetEntry.createBodySchema);
    expect(
      bodySchemaFor(
        gadgetEntry,
        writeCommand(["create", "gadgets", "3/parts", "{}"]),
      ),
    ).toBe(gadgetEntry.children!.parts!.createBodySchema);
    expect(
      bodySchemaFor(gadgetEntry, writeCommand(["delete", "gadgets", "5"])),
    ).toBe(DeleteBodySchema);
    expect(
      bodySchemaFor(
        ADMIN_API_RESOURCES.listings,
        writeCommand(["update", "listings", "5", "{}"]),
      ),
    ).toBe(ADMIN_API_RESOURCES.listings.updateBodySchema);
  });
});
