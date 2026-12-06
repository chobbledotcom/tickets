import { expect } from "@std/expect";
import { afterEach, describe, it as test } from "@std/testing/bdd";
import { lazyRef } from "#fp";
import {
  type BddFunctions,
  createTestNameFilter,
  parseNameFilter,
} from "#test-utils/test-name-filter.ts";

/** Read the current `Deno.test` registration hook (replaced by the filter
 *  under test). Indirection keeps these synthetic registrations distinct from
 *  real `Deno.test` cases in this file. */
const registerDenoTest = (): typeof Deno.test => Deno.test;

/** A context that records every step it entered, running the step's body.
 * It carries the members of Deno's TestContext the fake runners read, so
 * the fake suites register without a cast. */
const fakeContext = (entered: string[]): Deno.TestContext => {
  // Deno's step takes three argument shapes; one union parameter answers
  // all of them, so the fake context is a TestContext without a cast.
  const step = async (
    stepOrName:
      | string
      | Deno.TestStepDefinition
      | ((t: Deno.TestContext) => void | Promise<void>),
    maybeFn?: (t: Deno.TestContext) => void | Promise<void>,
  ): Promise<boolean> => {
    const name = typeof stepOrName === "string" ? stepOrName : stepOrName.name;
    const body =
      typeof stepOrName === "string"
        ? maybeFn
        : typeof stepOrName === "function"
          ? stepOrName
          : stepOrName.fn;
    entered.push(name);
    await body?.(fakeContext(entered));
    return true;
  };
  return { name: "fake context", origin: "fake", step };
};

/** The piece of std's bdd contract the filter leans on: a describe body runs
 * synchronously, a top-level suite registers one definition after its body,
 * a nested suite becomes a step of its parent, and a top-level hook creates
 * the hidden "global" suite that later top-level its join. */
const fakeBdd = (): BddFunctions => {
  const runSteps =
    (steps: Deno.TestStepDefinition[]) =>
    async (t: Deno.TestContext): Promise<void> => {
      // A suite runner reads the context it was handed before it steps; the
      // read drives the filtered context's property forwarding.
      void t.name;
      for (const step of steps) await t.step(step);
    };
  // std's describe takes several argument shapes; the fake reads the two
  // the tests write: a named suite with a body, or a bare body for an
  // anonymous suite.
  const suiteNameAndBody = (
    args: Parameters<BddFunctions["describe"]>,
  ): { body: () => void; name: string } => {
    const [first, second] = args;
    const body =
      typeof first === "function"
        ? first
        : typeof second === "function"
          ? second
          : undefined;
    if (body === undefined) {
      throw new Error("the fake describe registers a body");
    }
    return { body, name: typeof first === "string" ? first : "" };
  };
  const registerSuite = (
    ...args: Parameters<BddFunctions["describe"]>
  ): void => {
    const { body, name: suiteName } = suiteNameAndBody(args);
    const suite: Deno.TestStepDefinition[] = [];
    const parent = current;
    // While the body runs, nested registrations become steps of this suite;
    // afterwards the previous suite takes the registrations back.
    const runBody = (): void => {
      current = suite;
      try {
        body();
      } finally {
        current = parent;
      }
    };
    if (parent === undefined) {
      runBody();
      registerDenoTest()({ fn: runSteps(suite), name: suiteName });
    } else {
      parent.push({ fn: runSteps(suite), name: suiteName });
      runBody();
    }
  };
  let current: Deno.TestStepDefinition[] | undefined;
  const globalSteps: Deno.TestStepDefinition[] = [];
  const bdd = {
    afterAll: (() => {}) as BddFunctions["afterAll"],
    afterEach: (() => {}) as BddFunctions["afterEach"],
    beforeAll: ((fn: () => void) => {
      if (current === undefined) {
        // A top-level hook creates std's hidden suite; its registration is
        // what the filter must hold back, and the hook runs in the body.
        registerDenoTest()({
          fn: (t: Deno.TestContext): Promise<void> => {
            fn();
            return runSteps(globalSteps)(t);
          },
          name: "global",
        });
        current = globalSteps;
      }
    }) as BddFunctions["beforeAll"],
    beforeEach: ((fn: () => void) => {
      bdd.beforeAll(fn);
    }) as BddFunctions["beforeEach"],
    describe: registerSuite as BddFunctions["describe"],
    it: ((name: string, fn: () => void) => {
      if (current === undefined) registerDenoTest()({ fn, name });
      else current.push({ fn, name });
    }) as BddFunctions["it"],
    test: ((name: string, fn: () => void) => {
      bdd.it(name, fn);
    }) as BddFunctions["test"],
  };
  return bdd;
};

const [getRestoreTest, setRestoreTest] = lazyRef<(() => void) | undefined>(
  () => undefined,
);

/** Deno's types mark `test` read-only, but the runtime property is writable;
 * this named const is how a test patches and later restores registration. */
const setDenoTest = (value: typeof Deno.test): void => {
  const writableTest = Deno as { test: typeof Deno.test };
  writableTest.test = value;
};

afterEach(() => {
  getRestoreTest()?.();
  setRestoreTest(undefined);
});

/** Installs the filter under a spec with fake bdd functions and hands back
 * the pruned wrappers and every `Deno.test` call that got through, as the
 * arguments the patch saw (std registers object definitions; plain tests may
 * register `(name, fn)`). */
const installFilter = (
  spec: string,
): { filtered: BddFunctions; captured: RegistrationArgs[] } => {
  const captured: RegistrationArgs[] = [];
  const realTest = ((...args: Parameters<typeof Deno.test>) => {
    captured.push(args);
  }) as typeof Deno.test;
  const originalTest = Deno.test;
  setRestoreTest(() => setDenoTest(originalTest));
  return {
    captured,
    filtered: createTestNameFilter(spec, fakeBdd(), realTest),
  };
};

type RegistrationArgs = readonly unknown[];

const registeredName = (args: RegistrationArgs): string =>
  typeof args[0] === "string" ? args[0] : (args[0] as { name: string }).name;

const registeredFn = (
  args: RegistrationArgs,
): ((t: Deno.TestContext) => unknown) =>
  (args[0] as { fn?: (t: Deno.TestContext) => unknown }).fn!;

const names = (captured: readonly RegistrationArgs[]): string[] =>
  captured.map(registeredName);

describe("parsing a --filter value", () => {
  test("matches a substring", () => {
    expect(parseNameFilter("formats date")("it formats date and time")).toBe(
      true,
    );
    expect(parseNameFilter("formats date")("renders date")).toBe(false);
  });

  test("matches a /regular expression/", () => {
    const matches = parseNameFilter("/^leaf (one|two)$/");
    expect(matches("leaf one")).toBe(true);
    expect(matches("a leaf one")).toBe(false);
  });

  test("treats an unterminated /pattern as a substring", () => {
    expect(parseNameFilter("/leaf")("a /leaf name")).toBe(true);
    expect(parseNameFilter("/leaf")("leaf name")).toBe(false);
  });
});

describe("an unset filter spec", () => {
  test("passes the bdd functions straight through", () => {
    const bdd = fakeBdd();
    const originalTest = Deno.test;
    setRestoreTest(() => setDenoTest(originalTest));
    const filtered = createTestNameFilter(undefined, bdd, originalTest);

    expect(filtered.describe).toBe(bdd.describe);
    expect(filtered.it).toBe(bdd.it);
    expect(filtered.test).toBe(bdd.test);
    expect(filtered.beforeAll).toBe(bdd.beforeAll);
    expect(Deno.test).toBe(originalTest);
  });
});

describe("a leaf-name filter", () => {
  /** Registers a group whose leaves record their names when they run. */
  const recordingGroup = (
    filtered: BddFunctions,
    run: string[],
    name: string,
    leafNames: readonly string[],
  ): void => {
    filtered.describe(name, () => {
      for (const leaf of leafNames) {
        filtered.it(leaf, () => {
          run.push(leaf);
        });
      }
    });
  };

  /** Runs the first registered definition and asserts what ran. */
  const expectCapturedRun = async (
    captured: readonly RegistrationArgs[],
    expectedNames: readonly string[],
    run: string[],
    expectedRun: readonly string[],
  ): Promise<void> => {
    expect(names(captured)).toEqual([...expectedNames]);
    await registeredFn(captured[0]!)(fakeContext([]));
    expect(run).toEqual([...expectedRun]);
  };

  test("registers a suite that keeps only its matching leaf", async () => {
    const run: string[] = [];
    const { filtered, captured } = installFilter("leaf alpha");
    recordingGroup(filtered, run, "outer group", ["leaf alpha", "leaf beta"]);

    await expectCapturedRun(captured, ["outer group"], run, ["leaf alpha"]);
  });

  test("runs a matched describe whole and drops sibling suites", async () => {
    const run: string[] = [];
    const { filtered, captured } = installFilter("outer group");
    recordingGroup(filtered, run, "outer group", ["leaf alpha", "leaf beta"]);
    recordingGroup(filtered, run, "other group", ["leaf gamma"]);

    await expectCapturedRun(captured, ["outer group"], run, [
      "leaf alpha",
      "leaf beta",
    ]);
  });

  test("matches a leaf through a /regular expression/", async () => {
    const run: string[] = [];
    const { filtered, captured } = installFilter("/leaf (alpha|gamma)/");
    recordingGroup(filtered, run, "outer group", [
      "leaf alpha",
      "leaf beta",
      "leaf gamma",
    ]);

    await expectCapturedRun(captured, ["outer group"], run, [
      "leaf alpha",
      "leaf gamma",
    ]);
  });

  test("never registers a suite whose subtree matched nothing", () => {
    const run: string[] = [];
    const { filtered, captured } = installFilter("leaf alpha");
    recordingGroup(filtered, run, "outer group", ["leaf alpha"]);
    recordingGroup(filtered, run, "other group", ["leaf gamma"]);

    expect(names(captured)).toEqual(["outer group"]);
  });

  test("skips an empty nested suite without entering it", async () => {
    const { filtered, captured } = installFilter("leaf alpha");
    filtered.describe("outer group", () => {
      filtered.describe("inner group", () => {
        filtered.it("leaf alpha", () => {});
      });
      filtered.describe("empty middle", () => {
        filtered.describe("empty inner", () => {
          filtered.it("leaf gamma", () => {});
        });
      });
    });

    const entered: string[] = [];
    await registeredFn(captured[0]!)(fakeContext(entered));
    expect(entered).toEqual(["inner group", "leaf alpha"]);
  });

  test("runs a nested matched group inside an unmatched suite", async () => {
    const run: string[] = [];
    const { filtered, captured } = installFilter("inner group");
    filtered.describe("outer group", () => {
      recordingGroup(filtered, run, "inner group", ["leaf alpha", "leaf beta"]);
      filtered.it("leaf gamma", () => {
        run.push("leaf gamma");
      });
    });

    await expectCapturedRun(captured, ["outer group"], run, [
      "leaf alpha",
      "leaf beta",
    ]);
  });

  test("runs a matched suite's own nested groups whole", async () => {
    const run: string[] = [];
    const { filtered, captured } = installFilter("inner group");
    filtered.describe("outer group", () => {
      filtered.describe("inner group", () => {
        filtered.describe("deepest group", () => {
          filtered.it("leaf alpha", () => {
            run.push("leaf alpha");
          });
        });
      });
    });

    await expectCapturedRun(captured, ["outer group"], run, ["leaf alpha"]);
  });

  test("keeps an anonymous suite when a leaf below it matches", () => {
    const { filtered, captured } = installFilter("leaf alpha");
    filtered.describe(() => {
      filtered.it("leaf alpha", () => {});
    });

    expect(captured).toHaveLength(1);
  });

  test("drops plain and ignored Deno.test declarations that do not match", () => {
    const { captured } = installFilter("kept");
    registerDenoTest()("kept plain", () => {});
    registerDenoTest()("dropped plain", () => {});
    registerDenoTest()({ fn: () => {}, ignore: true, name: "kept ignored" });
    registerDenoTest()({
      fn: () => {},
      ignore: true,
      name: "dropped ignored",
    });

    expect(names(captured)).toEqual(["kept plain", "kept ignored"]);
  });

  test("drops a nameless plain test and a nameless it", () => {
    const { captured, filtered } = installFilter("kept");
    registerDenoTest()(() => {});
    filtered.it(() => {});

    expect(captured).toEqual([]);
  });

  test("holds a top-level hook's hidden suite until a leaf needs it", async () => {
    const run: string[] = [];
    const { filtered, captured } = installFilter("standalone alpha");
    filtered.beforeAll(() => {
      run.push("global hook");
    });
    filtered.it("standalone alpha", () => {
      run.push("standalone alpha");
    });
    filtered.it("standalone beta", () => {
      run.push("standalone beta");
    });

    // After a top-level hook, the file's its join the hidden suite, so one
    // definition carries them and only the matching leaf stays a step.
    await expectCapturedRun(captured, ["global"], run, [
      "global hook",
      "standalone alpha",
    ]);
  });

  test("never registers the hidden suite when nothing below it is kept", () => {
    const { filtered, captured } = installFilter("no such leaf");
    filtered.beforeAll(() => {});
    filtered.it("standalone alpha", () => {});

    expect(captured).toEqual([]);
  });

  test("runs a kept nested group through the hidden suite", async () => {
    const run: string[] = [];
    const { filtered, captured } = installFilter("inner leaf");
    filtered.beforeAll(() => {
      run.push("global hook");
    });
    filtered.it("standalone alpha", () => {
      run.push("alpha");
    });
    filtered.describe("hooked group", () => {
      filtered.it("inner leaf", () => {
        run.push("inner leaf");
      });
      filtered.it("other leaf", () => {
        run.push("other leaf");
      });
    });

    await expectCapturedRun(captured, ["global"], run, [
      "global hook",
      "inner leaf",
    ]);
  });
});
