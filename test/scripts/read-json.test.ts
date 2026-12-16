import { join } from "node:path";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  nullableOr,
  nullishField,
  parseJsonSchemaOrNull,
  readJsonOrNull,
  readJsonOrThrow,
  writeJsonFile,
} from "#scripts/read-json.ts";
import { withTempDir } from "#test-utils/files.ts";

const NoteSchema = v.object({ note: v.string() });

/** Write `text` to a file in `folder` and read it back through the schema. */
const readBack = (folder: string, text: string) => {
  const path = join(folder, "note.json");
  Deno.writeTextFileSync(path, text);
  return readJsonOrNull(path, NoteSchema);
};

describe("reading a JSON file that may not be there", () => {
  it("gives back what the file holds", async () => {
    await withTempDir(async (folder) => {
      expect(await readBack(folder, '{ "note": "hello" }')).toEqual({
        note: "hello",
      });
    });
  });

  it("answers nothing for a file that is not there", async () => {
    await withTempDir(async (folder) => {
      expect(
        await readJsonOrNull(join(folder, "missing.json"), NoteSchema),
      ).toBe(null);
    });
  });

  it("answers nothing for text that was left half written", async () => {
    await withTempDir(async (folder) => {
      expect(await readBack(folder, '{ "note": "hel')).toBeNull();
    });
  });

  it("answers nothing for whole text of the wrong shape", async () => {
    await withTempDir(async (folder) => {
      expect(await readBack(folder, '{ "other": 1 }')).toBeNull();
    });
  });

  it("gives up when the file cannot be read at all", async () => {
    await withTempDir(async (folder) => {
      // A folder where a file was expected: not "nothing here", but a disk we
      // cannot make sense of.
      await expect(readJsonOrNull(folder, NoteSchema)).rejects.toThrow();
    });
  });
});

describe("reading a JSON file the caller requires", () => {
  it("gives back what the file holds", async () => {
    await withTempDir(async (folder) => {
      const path = join(folder, "note.json");
      Deno.writeTextFileSync(path, '{ "note": "hello" }');
      expect(await readJsonOrThrow(path, NoteSchema)).toEqual({
        note: "hello",
      });
    });
  });

  it("fails loudly, naming the path, for a file that is not there", async () => {
    await withTempDir(async (folder) => {
      const path = join(folder, "missing.json");
      await expect(readJsonOrThrow(path, NoteSchema)).rejects.toThrow(path);
    });
  });

  it("fails loudly for text of the wrong shape", async () => {
    await withTempDir(async (folder) => {
      const path = join(folder, "note.json");
      Deno.writeTextFileSync(path, '{ "other": 1 }');
      await expect(readJsonOrThrow(path, NoteSchema)).rejects.toThrow();
    });
  });
});

describe("writing a JSON file a person reviews", () => {
  it("writes indented, newline-terminated JSON that reads back the same", async () => {
    await withTempDir(async (folder) => {
      const path = join(folder, "counts.json");
      await writeJsonFile(path, { "a.md": 1 });
      const text = Deno.readTextFileSync(path);
      expect(text).toBe('{\n  "a.md": 1\n}\n');
      expect(JSON.parse(text)).toEqual({ "a.md": 1 });
    });
  });

  it("refuses a value that does not serialize, naming the path", async () => {
    await withTempDir(async (folder) => {
      const path = join(folder, "broken.json");
      await expect(writeJsonFile(path, undefined)).rejects.toThrow(path);
      // The refused write left nothing behind.
      expect(() => Deno.readTextFileSync(path)).toThrow();
    });
  });
});

describe("a schema that accepts JSON null", () => {
  it("refuses a file holding null, rather than reading it as missing", async () => {
    await withTempDir(async (folder) => {
      const path = join(folder, "null.json");
      Deno.writeTextFileSync(path, "null");
      const reads = readJsonOrNull(path, v.null());
      await expect(reads).rejects.toThrow(path);
    });
  });

  it("refuses the same read through readJsonOrThrow", async () => {
    await withTempDir(async (folder) => {
      const path = join(folder, "null.json");
      Deno.writeTextFileSync(path, "null");
      await expect(readJsonOrThrow(path, v.null())).rejects.toThrow("nothing");
    });
  });

  it("answers nothing for half-written text, before the schema sees it", async () => {
    await withTempDir(async (folder) => {
      const path = join(folder, "null.json");
      Deno.writeTextFileSync(path, '{ "note": "hel');
      await expect(readJsonOrNull(path, v.null())).resolves.toBeNull();
    });
  });

  it("returns null from parseJsonSchemaOrNull on torn JSON even for defaulting schemas", () => {
    const nullableWithDefault = v.nullable(v.string(), "fallback");
    const fallbackSchema = v.fallback(v.string(), "fallback");

    expect(parseJsonSchemaOrNull(NoteSchema, '{ "note": "hello" }')).toEqual({
      note: "hello",
    });
    expect(parseJsonSchemaOrNull(NoteSchema, '{ "other": 1 }')).toBe(null);
    expect(parseJsonSchemaOrNull(nullableWithDefault, "null")).toBe("fallback");
    expect(parseJsonSchemaOrNull(nullableWithDefault, '{ "note": "hel')).toBe(
      null,
    );
    expect(parseJsonSchemaOrNull(fallbackSchema, '{ "note": "hel')).toBe(null);
  });

  it("normalizes null external fields with nullishField and nullableOr", () => {
    const schema = v.object({
      items: nullableOr(v.array(v.string()), []),
      label: nullishField(v.string()),
    });
    expect(v.parse(schema, { items: null, label: null })).toEqual({
      items: [],
      label: undefined,
    });
    expect(v.parse(schema, { items: ["a"], label: "ok" })).toEqual({
      items: ["a"],
      label: "ok",
    });
    expect(v.parse(schema, { items: [] })).toEqual({
      items: [],
      label: undefined,
    });
  });
});
