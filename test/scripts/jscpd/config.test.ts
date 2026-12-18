import { isAbsolute, join, relative, resolve } from "node:path";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { CPD_SCANS } from "#scripts/jscpd/scans.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { directoryNames, pathExists } from "#test-utils/files.ts";

/** The directory that holds every scan config. */
const CONFIG_DIR = "cfg";

/** What one scan config promises. The test holds this table to the names in
 * `cfg/`, so a new scan must declare itself here. */
interface ScanPromise {
  /** Tree prefix that cross-tree scans filter to via `--focus-tree`, or null
   * when jscpd enforces zero clones directly via `threshold: 0` and `exitCode: 1`. */
  focusTree: string | null;
  /** The scan skips the destructured dynamic imports that load a module on
   * first use. The scans of the tests and of their helpers read them. */
  skipsLazyImports: boolean;
  /** The scan treats names, literals and annotations as noise, so a renamed
   * copy is a clone. jscpd labels it `renamed`, and a `kind` filter would hide
   * it. */
  strict: boolean;
  /** The scan reads TypeScript, so it skips import and re-export statements. */
  typescript: boolean;
}

const LAZY_IMPORT_PATTERN =
  "(?m)^\\s*const\\s+\\{[^}]*\\}\\s*=\\s*await\\s+import\\([^)]*\\);";

const scans: Record<string, ScanPromise> = {
  "cfg/jscpd.css.json": {
    focusTree: null,
    skipsLazyImports: false,
    strict: false,
    typescript: false,
  },
  "cfg/jscpd.helpers.json": {
    focusTree: "test/test-utils",
    skipsLazyImports: false,
    strict: true,
    typescript: true,
  },
  "cfg/jscpd.json": {
    focusTree: null,
    skipsLazyImports: true,
    strict: true,
    typescript: true,
  },
  "cfg/jscpd.renamed.json": {
    focusTree: null,
    skipsLazyImports: true,
    strict: false,
    typescript: true,
  },
  "cfg/jscpd.specs.json": {
    focusTree: "test/specs/support",
    skipsLazyImports: true,
    strict: false,
    typescript: true,
  },
  "cfg/jscpd.support.json": {
    focusTree: null,
    skipsLazyImports: true,
    strict: true,
    typescript: true,
  },
  "cfg/jscpd.test.json": {
    focusTree: null,
    skipsLazyImports: false,
    strict: false,
    typescript: true,
  },
};

/** One scan's declared name and promise. */
const declaredScans = Object.entries(scans);

const readConfig = async (name: string): Promise<Record<string, unknown>> =>
  JSON.parse(await Deno.readTextFile(join(projectRoot, name)));

/** The trees a scan reads, from the config's own `path` entries. jscpd resolves
 * them from the config's directory, so `../src` means `<root>/src`. */
const readScanPaths = async (name: string): Promise<string[]> =>
  v.parse(
    v.object({ path: v.optional(v.array(v.string()), []) }),
    await readConfig(name),
  ).path;

/** The formats a scan reads. */
const readScanFormats = async (name: string): Promise<string[]> =>
  v.parse(v.object({ format: v.array(v.string()) }), await readConfig(name))
    .format;

/** The command of the `cpd` task in `deno.json`. */
const readCpdTask = async (): Promise<string> =>
  v.parse(
    v.object({ tasks: v.object({ cpd: v.string() }) }),
    await readConfig("deno.json"),
  ).tasks.cpd;

describe("the scan config directory", () => {
  it("holds no legacy counts file", async () => {
    expect(await directoryNames(projectRoot)).not.toContain("cpd-counts.json");
    expect(await directoryNames(join(projectRoot, CONFIG_DIR))).not.toContain(
      "cpd-counts.json",
    );
  });

  it("holds exactly the declared scans, so a new file joins every check", async () => {
    const names = await directoryNames(join(projectRoot, CONFIG_DIR));
    const expected = declaredScans.map(([name]) => name).sort();
    expect(names.map((name) => `${CONFIG_DIR}/${name}`)).toEqual(expected);
  });

  it("resolves every path entry from the config's directory, inside the project", async () => {
    const configDir = join(projectRoot, CONFIG_DIR);
    for (const [name] of declaredScans) {
      for (const entry of await readScanPaths(name)) {
        expect(isAbsolute(entry), `${name}: ${entry}`).toBe(false);
        const target = resolve(configDir, entry);
        const under = relative(projectRoot, target);
        expect(
          under !== "" && !under.startsWith("..") && !isAbsolute(under),
          `${name}: ${entry}`,
        ).toBe(true);
        expect(await pathExists(target), `${name}: ${entry}`).toBe(true);
      }
    }
  });
});

describe("strict jscpd scans", () => {
  it("carry the Type-2 clone options and report every clone kind", async () => {
    const strict = declaredScans.filter(([, promise]) => promise.strict);
    expect(strict.map(([name]) => name)).toContain("cfg/jscpd.json");
    for (const [name] of strict) {
      const config = await readConfig(name);
      expect(config.ignoreIdentifiers, name).toBe(true);
      expect(config.ignoreLiterals, name).toBe(true);
      expect(config.ignoreAnnotations, name).toBe(true);
      expect(Object.keys(config), name).not.toContain("kind");
    }
  });

  it("fail on any clone, either via jscpd exitCode or --focus-tree filtering", async () => {
    expect(await readCpdTask()).toBe("deno run -A scripts/cpd.ts --all");
    expect(CPD_SCANS.map((spec) => spec.config).toSorted()).toEqual(
      declaredScans.map(([name]) => name).toSorted(),
    );
    const byConfig = new Map(CPD_SCANS.map((spec) => [spec.config, spec]));
    for (const [name, { focusTree }] of declaredScans) {
      const config = await readConfig(name);
      const spec = byConfig.get(name);
      if (focusTree === null) {
        expect(config.threshold, name).toBe(0);
        expect(config.exitCode, name).toBe(1);
        expect(spec, name).toEqual({ config: name });
        continue;
      }
      expect(spec, name).toEqual({ config: name, focusTree });
      expect(Object.keys(config), name).not.toContain("exitCode");
    }
  });
});

/** The ignore list that one TypeScript scan must hold. */
const ignoreListOf = (skipsLazyImports: boolean): string[] => [
  "(?m)^import\\s[^;]*;",
  "(?m)^export\\s+(type\\s+)?(\\*|\\{[^}]*\\})(\\s+as\\s+\\w+)?\\s+from\\s[^;]*;",
  ...(skipsLazyImports ? [LAZY_IMPORT_PATTERN] : []),
];

describe("typescript jscpd scans", () => {
  it("declare the TypeScript format exactly when they read it", async () => {
    const declared = declaredScans.filter(([, promise]) => promise.typescript);
    const readsTypescript: string[] = [];
    for (const [name] of declaredScans) {
      if ((await readScanFormats(name)).includes("typescript")) {
        readsTypescript.push(name);
      }
    }
    expect(readsTypescript).toEqual(declared.map(([name]) => name));
  });

  it("share one import-statement ignore list, and the scans outside the tests skip lazy imports", async () => {
    const typescript = declaredScans.filter(
      ([, promise]) => promise.typescript,
    );
    expect(
      await Promise.all(
        typescript.map(
          async ([name]) => (await readConfig(name)).ignorePattern,
        ),
      ),
    ).toEqual(
      typescript.map(([, promise]) => ignoreListOf(promise.skipsLazyImports)),
    );
    expect(
      typescript
        .filter(([, promise]) => !promise.skipsLazyImports)
        .map(([name]) => name),
    ).toEqual(["cfg/jscpd.helpers.json", "cfg/jscpd.test.json"]);
  });
});

describe("every jscpd scan", () => {
  it("names files by absolute path, so the worst-duplication alert can shorten them", async () => {
    const absolute = await Promise.all(
      declaredScans.map(async ([name]) => (await readConfig(name)).absolute),
    );
    expect(absolute).toEqual(declaredScans.map(() => true));
  });

  it("writes its report to a unique output directory so parallel scans never collide", async () => {
    const outputs = await Promise.all(
      declaredScans.map(async ([name]) =>
        resolve(
          projectRoot,
          v.parse(v.object({ output: v.string() }), await readConfig(name))
            .output,
        ),
      ),
    );
    expect(new Set(outputs).size).toBe(outputs.length);
  });
});
