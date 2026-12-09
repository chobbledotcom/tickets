import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { defineStoredJson } from "#shared/validation/stored-json.ts";
import { thrownError } from "#test-utils/errors.ts";

const entriesJson = defineStoredJson(
  v.array(v.strictObject({ id: v.number(), name: v.string() })),
);

describe("defineStoredJson", () => {
  it("round-trips values that match the schema", () => {
    const entries = [{ id: 1, name: "First" }];
    expect(
      entriesJson.read(entriesJson.write(entries), "test.entries"),
    ).toEqual(entries);
  });

  it("rejects malformed JSON with storage context", () => {
    expect(() => entriesJson.read("{", "test.entries row 4")).toThrow(
      "Invalid stored JSON in test.entries row 4",
    );
  });

  it("rejects non-string stored values with storage context", () => {
    expect(() => entriesJson.read(42, "test.entries row 5")).toThrow(
      "Invalid stored JSON in test.entries row 5",
    );
  });

  it("rejects the wrong top-level shape", () => {
    expect(() => entriesJson.read('{"id":1}', "test.entries")).toThrow(
      /^Invalid stored JSON in test\.entries: Stored value does not match its schema$/,
    );
  });

  it("rejects wrong element types", () => {
    expect(() =>
      entriesJson.read('[{"id":"1","name":"First"}]', "test.entries"),
    ).toThrow("Invalid stored JSON in test.entries");
  });

  it("does not attach rejected plaintext to read errors", () => {
    const secret = "private stored value";
    const error = thrownError(() =>
      entriesJson.read(
        JSON.stringify([{ id: secret, name: "First" }]),
        "test.entries",
      ),
    );
    expect(error.cause).toBe(undefined);
    assert(!error.message.includes(secret));
  });

  it("rejects extra object fields", () => {
    expect(() =>
      entriesJson.read(
        '[{"id":1,"name":"First","extra":true}]',
        "test.entries",
      ),
    ).toThrow("Invalid stored JSON in test.entries");
  });

  it("validates values before writing", () => {
    expect(() => entriesJson.write(JSON.parse('[{"id":1,"name":2}]'))).toThrow(
      /^Invalid value for stored JSON$/,
    );
  });

  it("names the storage context when a write is invalid", () => {
    expect(() =>
      entriesJson.write(JSON.parse('[{"id":1,"name":2}]'), "test.entries"),
    ).toThrow("Invalid value for stored JSON in test.entries");
  });

  it("does not attach rejected plaintext to write errors", () => {
    const error = thrownError(() =>
      entriesJson.write(JSON.parse('[{"id":1,"name":2}]')),
    );
    expect(error.cause).toBe(undefined);
  });
});
