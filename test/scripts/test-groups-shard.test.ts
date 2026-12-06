import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  parseShard,
  RUN_ALONE_MARKER,
  selectShard,
  writeTestGroups,
} from "#scripts/test-groups.ts";
import { withTempDir } from "#test-utils/files.ts";

describe("test-groups sharding", () => {
  test("parseShard accepts valid 1-based specifiers and rejects invalid ones", () => {
    expect(parseShard("1/4")).toEqual({ index: 1, total: 4 });
    expect(parseShard("4/4")).toEqual({ index: 4, total: 4 });
    expect(() => parseShard("abc")).toThrow("Invalid --shard value");
    expect(() => parseShard("0/4")).toThrow("index must sit between 1");
    expect(() => parseShard("5/4")).toThrow("index must sit between 1");
    expect(() => parseShard("1/0")).toThrow("index must sit between 1");
  });

  test("selectShard partitions items cleanly across shards", () => {
    const items = ["a", "b", "c", "d", "e"];
    const shard1 = selectShard(items, { index: 1, total: 2 });
    const shard2 = selectShard(items, { index: 2, total: 2 });
    expect(shard1).toEqual(["a", "c", "e"]);
    expect(shard2).toEqual(["b", "d"]);
  });

  test("writeTestGroups partitions grouped and solo files across shards without loss", async () => {
    await withTempDir(
      async (root) => {
        await Deno.mkdir(`${root}/test`, { recursive: true });
        for (const name of ["a", "b", "c", "d"]) {
          await Deno.writeTextFile(
            `${root}/test/${name}.test.ts`,
            `describe("${name}", () => {});\n`,
          );
        }
        for (const name of ["solo1", "solo2"]) {
          await Deno.writeTextFile(
            `${root}/test/${name}.test.ts`,
            `// ${RUN_ALONE_MARKER}\ndescribe("${name}", () => {});\n`,
          );
        }

        const first = await writeTestGroups(root, 2, { index: 1, total: 2 });
        const firstFiles = [...first.testFiles];
        await first.cleanup();

        const second = await writeTestGroups(root, 2, { index: 2, total: 2 });
        const secondFiles = [...second.testFiles];
        await second.cleanup();

        expect([...firstFiles, ...secondFiles].toSorted()).toEqual(
          ["a", "b", "c", "d", "solo1", "solo2"].map(
            (name) => `${root}/test/${name}.test.ts`,
          ),
        );
        expect(firstFiles.filter((file) => secondFiles.includes(file))).toEqual(
          [],
        );
      },
      { prefix: "tickets-test-groups-shard-" },
    );
  });
});
