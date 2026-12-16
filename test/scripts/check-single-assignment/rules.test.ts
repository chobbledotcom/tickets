import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  analyzeFile,
  MUTATIONS,
  type MutationKind,
  type Site,
} from "#scripts/check-single-assignment/rules.ts";

/** The kinds one source text flags, in source order. */
const kindsOf = (source: string, file = "a.ts"): MutationKind[] =>
  analyzeFile(file, source).sites.map(({ kind }) => kind);

/* jscpd:ignore-start -- static data, not code */
const FLAGGED: readonly (readonly [MutationKind, string])[] = [
  ["let-declaration", "let a = 1;"],
  ["let-declaration", "for (let i of xs) {}"],
  ["compound-assignment", "a += 1;"],
  ["compound-assignment", "a ??= b;"],
  ["compound-assignment", "o.n -= 1;"],
  ["update-expression", "a++;"],
  ["update-expression", "--a;"],
  ["array-mutator", "xs.push(1);"],
  ["array-mutator", "xs?.push(1);"],
  ["array-mutator", "xs.unshift(1);"],
  ["array-mutator", "xs.splice(0, 1);"],
  ["array-mutator", "xs.pop();"],
  ["array-mutator", "xs.shift();"],
  ["array-mutator", "xs.fill(0);"],
  ["array-mutator", "xs.copyWithin(0, 1);"],
  ["in-place-sort", "xs.sort();"],
  ["in-place-sort", "xs.reverse();"],
  ["collection-mutator", "m.set(1, 2);"],
  ["collection-mutator", "getMap().set(1, 2);"],
  [
    "collection-mutator",
    "class C { #m = new Map(); run(): void { this.#m.set(1, 2); } }",
  ],
  ["collection-mutator", "s.add(1);"],
  ["collection-mutator", "m.delete(1);"],
  ["collection-mutator", "m.clear();"],
  ["property-assignment", "o.x = 1;"],
  ["property-assignment", "o[k] = 1;"],
  ["property-assignment", "this.x = 1;"],
  ["property-assignment", "box.value = 1;"],
  ["delete-operator", "delete o.x;"],
  ["delete-operator", "delete o.hidden;"],
];

const PASSED: readonly (readonly [string, string])[] = [
  ["a const declaration", "const a = 1;"],
  ["a for-of over a const", "for (const x of xs) {}"],
  ["a copy sort", "const b = xs.toSorted();"],
  ["a copy reverse", "const b = xs.toReversed();"],
  ["a pure array method", "const b = xs.map((x) => x);"],
  ["a class field", "class C { f = 1; }"],
  ["a computed method name", 'xs["push"](1);'],
  ["a plain call named like a method", "push(1);"],
  ["a binary expression", "const b = a + 1;"],
  ["a method read without a call", "const f = xs.push;"],
  ["a method name in a string", 'const s = "xs.push(1)";'],
  ["a method name in a comment", "// xs.push(1)\nconst a = 1;"],
  [
    "a private method call",
    "class C { #push(): void {} run(): void { this.#push(); } }",
  ],
  ["a unary expression that is not delete", "const t = typeof x;"],
  ["a Web Headers mutation", 'response.headers.set("x-test", "1");'],
  ["a URLSearchParams mutation", 'url.searchParams.set("a", "1");'],
  ["a DOM classList mutation", 'element.classList.add("open");'],
  ["a FormData mutation", 'formData.set("name", "Ada");'],
  ["a CacheStorage mutation", 'caches.delete("v1");'],
  ["a DOM textContent write", 'element.textContent = "Ready";'],
  ["a DOM hidden write", "element.hidden = true;"],
  ["a DOM dataset write", 'element.dataset.state = "ready";'],
  ["a DOM dataset delete", "delete element.dataset.uploading;"],
  ["a DOM style write", 'element.style.opacity = "0";'],
];

/** One source text and every kind it flags, in source order. */
interface Listed {
  file: string;
  kinds: MutationKind[];
  name: string;
  source: string;
}

const LISTED: readonly Listed[] = [
  {
    file: "a.ts",
    kinds: ["let-declaration"],
    name: "does not count a plain assignment to a let name twice",
    source: "let a = 1;\na = 2;\n",
  },
  {
    file: "a.ts",
    kinds: ["let-declaration", "update-expression"],
    name: "flags a for loop header as a declaration and an update",
    source: "for (let i = 0; i < 3; i++) {}",
  },
  {
    file: "view.tsx",
    kinds: ["array-mutator"],
    name: "reads tsx files",
    source: "const a = <div>{xs.push(1)}</div>;",
  },
];

const REASON = "single-assignment-ignore: shared counter by design";
const LET_AT = (line: number): Site => ({ kind: "let-declaration", line });

/** One marker case: the source, the sites left unmarked, and the marker
 * problems as [line, rule] pairs. */
interface MarkerCase {
  name: string;
  problems: [number, string][];
  sites: Site[];
  source: string;
}

const MARKER_CASES: readonly MarkerCase[] = [
  {
    name: "covers a site on the same line",
    problems: [],
    sites: [],
    source: `let n = 0; // ${REASON}\n`,
  },
  {
    name: "covers a site on the line below",
    problems: [],
    sites: [],
    source: `// ${REASON}\nlet n = 0;\n`,
  },
  {
    name: "covers every site on its line",
    problems: [],
    sites: [],
    source: `// ${REASON}\nxs.push(1), ys.push(2);\n`,
  },
  {
    name: "does not cover a site two lines below",
    problems: [[1, "unused-marker"]],
    sites: [LET_AT(3)],
    source: `// ${REASON}\n\nlet n = 0;\n`,
  },
  {
    name: "does not let a trailing marker cover the line below",
    problems: [[1, "unused-marker"]],
    sites: [LET_AT(2)],
    source: `const a = 1; // ${REASON}\nlet n = 0;\n`,
  },
  {
    name: "fails a marker with a short reason and keeps the site covered",
    problems: [[1, "marker-reason"]],
    sites: [],
    source: "// single-assignment-ignore: needed here\nlet n = 0;\n",
  },
  {
    name: "fails a marker with no reason",
    problems: [[1, "marker-reason"]],
    sites: [],
    source: "// single-assignment-ignore:\nlet n = 0;\n",
  },
  {
    name: "fails a marker that covers no site",
    problems: [[1, "unused-marker"]],
    sites: [],
    source: `// ${REASON}\nconst n = 0;\n`,
  },
  {
    name: "reports each marker problem in source order",
    problems: [
      [1, "marker-reason"],
      [1, "unused-marker"],
      [3, "unused-marker"],
    ],
    sites: [],
    source: `// single-assignment-ignore: two words\nconst a = 1;\n// ${REASON}\nconst b = 2;\n`,
  },
  {
    name: "ignores a block comment that looks like a marker",
    problems: [],
    sites: [LET_AT(2)],
    source: `/* ${REASON} */\nlet n = 0;\n`,
  },
  {
    name: "ignores marker words that are not at the start of a comment",
    problems: [],
    sites: [LET_AT(2)],
    source: `// see ${REASON}\nlet n = 0;\n`,
  },
  {
    name: "ignores marker words inside a string",
    problems: [],
    sites: [],
    source: `const s = "// ${REASON}";\n`,
  },
];
/* jscpd:ignore-end */

describe("check-single-assignment rules", () => {
  for (const [kind, source] of FLAGGED) {
    it(`flags ${kind}: ${source}`, () => {
      expect(kindsOf(source)).toEqual([kind]);
    });
  }

  for (const [name, source] of PASSED) {
    it(`passes ${name}`, () => {
      expect(kindsOf(source)).toEqual([]);
    });
  }

  for (const { file, kinds, name, source } of LISTED) {
    it(name, () => {
      expect(kindsOf(source, file)).toEqual(kinds);
    });
  }

  it("gives each site the line it starts on", () => {
    const source = "const a = 1;\n\nlet b = 2;\nxs\n  .push(3);\n";
    expect(
      analyzeFile("a.ts", source).sites.map(
        ({ kind, line }) => `${kind}@${line}`,
      ),
    ).toEqual(["let-declaration@3", "array-mutator@4"]);
  });

  it("throws on a file that does not parse", () => {
    expect(() => analyzeFile("bad.ts", "let = = ;")).toThrow("bad.ts");
  });

  it("words every kind with a problem and a fix", () => {
    for (const { fix, problem } of Object.values(MUTATIONS)) {
      expect(problem).not.toBe("");
      expect(fix).not.toBe("");
    }
  });
});

describe("check-single-assignment markers", () => {
  for (const { name, problems, sites, source } of MARKER_CASES) {
    it(name, () => {
      const analysis = analyzeFile("a.ts", source);
      expect(analysis.sites).toEqual(sites);
      expect(
        analysis.markerProblems.map(({ line, rule }) => [line, rule]),
      ).toEqual(problems);
    });
  }

  it("words the two marker problems", () => {
    const { markerProblems } = analyzeFile(
      "a.ts",
      "// single-assignment-ignore: two words\nconst a = 1;\n",
    );
    expect(markerProblems).toEqual([
      {
        fix: "write a reason of at least three words",
        line: 1,
        problem: "marker holds a reason of 2 word(s)",
        rule: "marker-reason",
      },
      {
        fix: "delete the marker",
        line: 1,
        problem: "marker covers no site",
        rule: "unused-marker",
      },
    ]);
  });
});
