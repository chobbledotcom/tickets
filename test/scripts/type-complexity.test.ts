import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { checkComplexity } from "#scripts/check-type-complexity/run.ts";
import { capturedCheckOutput } from "#test-utils/check-script.ts";
import { gitShow, holds, lsTree, stubRun } from "#test-utils/git-stub.ts";

const path = "test/helpers.ts";
const config = JSON.stringify({
  imports: {
    "@types/three": "npm:@types/three@0.180.0",
    "#local": "./test/sdk.d.ts",
    "#payments": "npm:stripe@22",
    "#scene/": "npm:three@0.180.0/",
  },
});

const scan = async (
  text: string,
  {
    base,
    baseConfig,
    file = path,
    headConfig = config,
    tracked = true,
  }: {
    base?: string;
    baseConfig?: string;
    file?: string;
    headConfig?: string;
    tracked?: boolean;
  } = {},
) => {
  const output = capturedCheckOutput();
  const read = (name: string) => {
    if (name === file) return Promise.resolve(text);
    if (name.endsWith("deno.json")) return Promise.resolve(headConfig);
    throw new Error(`Unexpected file: ${name}`);
  };
  const run = stubRun({
    "git diff --name-only --diff-filter=d -z base": {
      code: 0,
      stdout: baseConfig === undefined ? (tracked ? file : "") : "deno.json",
    },
    "git ls-files --others --exclude-standard -z": {
      code: 0,
      stdout: tracked ? "" : file,
    },
    "git merge-base HEAD origin/main": { code: 0, stdout: "base" },
    [lsTree("base", "deno.json")]: holds("deno.json"),
    [gitShow("base", "deno.json")]: { code: 0, stdout: baseConfig ?? "" },
    [lsTree("base", file)]:
      base === undefined ? { code: 0, stdout: "" } : holds(file),
    [gitShow("base", file)]: { code: 0, stdout: base ?? "" },
  });
  const code = await checkComplexity(run, output, read, (root) =>
    Promise.resolve(file.startsWith(`${root}/`) ? [file] : []),
  );
  return { code, log: output.lines.join("\n") };
};

describe("SDK boundaries", () => {
  for (const statement of [
    'import type Stripe from "stripe";',
    'export { default } from "#payments";',
    'export * from "npm:stripe@22.0.1/esm";',
    'const scene = await import("#scene/addons/renderers");',
    'type Render = import("sass").compile;',
    'import "@types/three";',
    "await import(`three`);",
    'import Stripe = require("stripe");',
  ]) {
    it(`catches a new entry point: ${statement}`, async () => {
      const result = await scan(statement, { tracked: false });
      expect(result.code).toBe(1);
      expect(result.log).toContain(`${path}:1 [sdk-import]`);
    });
  }

  it("allows more imports at the same boundary, not a different SDK", async () => {
    const base = 'import "stripe";';
    const same = `${base}\nawait import("#payments");`;
    expect((await scan(same, { base })).code).toBe(0);
    const result = await scan(`${same}\nimport "sass";`, { base });
    expect(result.log).toContain(`${path}:3 [sdk-import]`);
    expect(result.log).not.toContain(`${path}:2`);
  });

  it("does not mistake assets, application data or upstream types for SDK copies", async () => {
    const result = await scan(`
      /// <reference lib="webworker" />
      declare module "*.svg" { const url: string; export default url; }
      interface Payment { id: string; }
      const sample = '// @ts-types="./sample.d.ts"';
      // @ts-types="npm:@types/leaflet@^1.9.20"
      import * as L from "leaflet";
      import "stripe-mock";
      import "./three.ts";
    `);
    expect(result.code).toBe(0);
  });

  it("does not treat a computed import as a literal SDK name", async () => {
    const result = await scan("declare const stripe: string; import(stripe);");
    expect(result.code).toBe(0);
  });

  it("allows an upstream type alias at an established SDK entry point", async () => {
    const base = 'import "three";';
    const text = `// @ts-types="@types/three"\n${base}`;
    expect((await scan(text, { base })).code).toBe(0);
  });

  for (const declaration of [
    'declare module "npm:stripe@22" { export interface SDK {} }',
    'declare module "some-other-library" {}',
    '// @ts-types="./sass-surface.d.ts"\nimport "sass";',
    "// @deno-types = '#local'\nexport * from 'stripe';",
    '/* @ts-self-types="file:///sdk.d.ts" */',
  ]) {
    it(`refuses a substitute: ${declaration}`, async () => {
      const result = await scan(declaration, { file: "src/sdk.d.ts" });
      expect(result.log).toContain("src/sdk.d.ts:1 [sdk-types]");
      expect(result.code).toBe(1);
    });
  }

  it("does not grant another copy of an existing pipeline", async () => {
    const base =
      'import * as v from "valibot";\nexport const price = v.pipe(v.number());';
    const file = "src/shared/validation/prices.ts";
    expect((await scan(`\n${base}`, { base, file })).code).toBe(0);
    const result = await scan(base.replace("price", "stock"), { base, file });
    expect(result.code).toBe(1);
    expect(result.log).toContain(`${file}:2`);
  });

  it("fails on a broken source or import map", async () => {
    await expect(scan("import {")).rejects.toThrow("does not parse");
    await expect(scan("", { headConfig: "{}" })).rejects.toThrow(/imports/);
    await expect(scan("", { headConfig: "{invalid" })).rejects.toThrow(
      SyntaxError,
    );
  });
});

describe("type complexity ratchet", () => {
  it("counts repeated uses in one declaration and lets a warning pass", async () => {
    const base = `import type { TableName, Write } from "#db/write.ts";
      type Changes = [Write<TableName>];`;
    const repeated = base.replace("];", ", Write<TableName>];");
    const result = await scan(repeated, { base });
    expect(result.code).toBe(1);
    expect(result.log.match(/\[broad-table-type\]/g)).toEqual([
      "[broad-table-type]",
    ]);
    const warning = await scan("type Query<T> = Readonly<{ load(): T }>;");
    expect(warning.code).toBe(0);
    expect(warning.log).toContain(`Warning: ${path}:1 [generic-readonly]`);
  });

  it("detects a new SDK import when only its import map target changes", async () => {
    const source = 'import client from "#payments";';
    const baseConfig = JSON.stringify({ imports: { "#payments": "./api.ts" } });
    const result = await scan(source, { base: source, baseConfig });
    expect(result.code).toBe(1);
    expect(result.log).toContain(`${path}:1 [sdk-import]`);
  });

  it("fails the gate if Git cannot list the changed files", async () => {
    const run = stubRun({
      "git diff --name-only --diff-filter=d -z base": {
        code: 128,
        stderr: "bad revision",
        stdout: "",
      },
      "git merge-base HEAD origin/main": { code: 0, stdout: "base" },
    });
    await expect(
      checkComplexity(run, capturedCheckOutput(), Deno.readTextFile),
    ).rejects.toThrow("git diff failed: bad revision");
  });

  it("rejects a local declaration in place of the SDK in the import map", async () => {
    const headConfig = JSON.stringify({ imports: { stripe: "./stripe.d.ts" } });
    const result = await scan('import Stripe from "stripe";', { headConfig });
    expect(result.log).toContain("[sdk-types]");
  });
});
