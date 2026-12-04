import { assert, assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { generateMutants } from "#scripts/mutation/generate.ts";

/** Every `?? → ||` mutant a source produces, in source order. Markup needs the
 * `.tsx` name to be read as markup rather than as a comparison. */
const nullishMutants = (source: string, name = "/tmp/example.ts") =>
  generateMutants(source, name, true).filter(
    (m) => m.operator === "??" && m.newOperator === "||",
  );

/** The anchors of every `?? → ||` mutant in a piece of markup. */
const markupAnchors = (source: string): string[] =>
  nullishMutants(source, "/tmp/example.tsx").map((m) => m.anchor);

/** The anchor of the one `?? → ||` mutant in a source. */
const nullishAnchor = (source: string): string => {
  const found = nullishMutants(source);
  if (found.length !== 1) {
    throw new Error(`Expected one nullish mutant, found ${found.length}`);
  }
  return found[0]!.anchor;
};

/** Every statement-removal anchor a source produces, in source order. */
const removalAnchors = (source: string): string[] =>
  generateMutants(source, "/tmp/example.ts", true)
    .filter((m) => m.newOperator === "(removed)")
    .map((m) => m.anchor);

/** The name half of an anchor — what it sits inside, without the fingerprint
 * of the expression itself. */
const nameOf = (anchor: string): string => anchor.split("~")[0]!;

describe("naming what a mutant sits inside", () => {
  test("names the function a mutant sits in", () => {
    expect(nameOf(nullishAnchor("const read = (x) => x ?? 1;\n"))).toBe("read");
  });

  test("names a plain function declaration", () => {
    expect(nameOf(nullishAnchor("function read(x) { return x ?? 1; }\n"))).toBe(
      "read",
    );
  });

  test("joins nested names outermost first", () => {
    expect(
      nameOf(
        nullishAnchor(
          "const outer = () => { const inner = (x) => x ?? 1; };\n",
        ),
      ),
    ).toBe("outer.inner");
  });

  test("names a class method by its class and its own name", () => {
    expect(
      nameOf(nullishAnchor("class Reader { read(x) { return x ?? 1; } }\n")),
    ).toBe("Reader.read");
  });

  test("names a method whose name is written as a string", () => {
    expect(
      nameOf(
        nullishAnchor('class Reader { "read-it"(x) { return x ?? 1; } }\n'),
      ),
    ).toBe("Reader.read-it");
  });

  /** An empty name is still a name. Dropping it would put the member back in
   * with everything unnamed, to be told apart by order alone. */
  test("keeps a member whose written name is empty", () => {
    expect(
      nameOf(nullishAnchor('class Reader { ""(x) { return x ?? 1; } }\n')),
    ).toBe("Reader.");
  });

  test("tells an empty-named member from its unnamed surroundings", () => {
    const anchors = nullishMutants(
      'const o = { "": (x) => x ?? 1, read: (y) => y ?? 1 };\n',
    ).map((m) => m.anchor);

    expect(anchors.map(nameOf)).toEqual(["o.", "o.read"]);
    expect(anchors.filter((a) => a.includes("@"))).toEqual([]);
  });

  test("names the object property a mutant sits in", () => {
    expect(nameOf(nullishAnchor("const o = { read: (x) => x ?? 1 };\n"))).toBe(
      "o.read",
    );
  });

  test("names an object member written as a number", () => {
    expect(nameOf(nullishAnchor("const o = { 7: (x) => x ?? 1 };\n"))).toBe(
      "o.7",
    );
  });

  /** A named function expression carries its name where nothing else does —
   * inside an array, or as a call argument. */
  test("names a function expression by its own name", () => {
    expect(
      nameOf(
        nullishAnchor("const xs = [function read(x) { return x ?? 1 }];\n"),
      ),
    ).toBe("xs.read");
  });

  test("names an enum member, not just its enum", () => {
    expect(nameOf(nullishAnchor("enum E { A = 1 ?? 1 }\n"))).toBe("E.A");
  });

  /** A class may hold `#read` and `read` at once, and their bare names are the
   * same, so the mark that tells them apart belongs in the name. */
  test("keeps the mark that makes a private member private", () => {
    expect(
      nameOf(nullishAnchor("class R { #read(x) { return x ?? 1; } }\n")),
    ).toBe("R.%23read");
  });

  test("names a member whose key is written as an expression", () => {
    expect(
      nameOf(nullishAnchor("const o = { [Kind.Text]: (x) => x ?? 1 };\n")),
    ).toBe("o.Kind%2eText");
  });

  test("says whether a member reads or writes", () => {
    expect(
      nameOf(nullishAnchor('class R { get v() { return x ?? "a"; } }\n')),
    ).toBe("R.%3cget%3e.v");
  });

  /** A callback handed straight to a property or a prop is never declared, so
   * the target or the prop name is the only name it has. */
  test("names the target a callback is assigned to", () => {
    expect(
      nameOf(
        nullishAnchor("const install = (h) => { h.text = (x) => x ?? 1; };\n"),
      ),
    ).toBe("install.h%2etext");
  });

  test("names the prop a callback is passed as", () => {
    expect(
      markupAnchors(
        "const Page = () => <Widget text={(x) => x ?? 1} />;\n",
      ).map(nameOf),
    ).toEqual(["Page.text"]);
  });

  test("names the parameter a default belongs to", () => {
    expect(
      nameOf(nullishAnchor('const f = (first = x ?? "a") => first;\n')),
    ).toBe("f.first");
  });

  test("says which side of a class a static member sits on", () => {
    expect(
      nameOf(nullishAnchor("class R { static read(x) { return x ?? 1; } }\n")),
    ).toBe("R.%3cstatic%3e.read");
  });

  test("says nothing extra for an instance member", () => {
    expect(
      nameOf(nullishAnchor("class R { read(x) { return x ?? 1; } }\n")),
    ).toBe("R.read");
  });

  test("names the switch case a mutant sits in", () => {
    expect(
      nameOf(
        nullishAnchor(
          'const read = (i) => { switch (i.kind) { case "text": return i.value ?? "a"; } };\n',
        ),
      ),
    ).toBe("read.text");
  });

  /** A label can be written as an expression rather than a plain word, and it
   * picks out its arm just the same. */
  test("names a switch case labelled by an enum member", () => {
    expect(
      nameOf(
        nullishAnchor(
          'const read = (i) => { switch (i.kind) { case Kind.Text: return i.value ?? "a"; } };\n',
        ),
      ),
    ).toBe("read.Kind%2eText");
  });

  /** A `default:` writes no label of its own, so it lends no name and the
   * enclosing one stands. */
  test("names the enclosing thing for a default case", () => {
    expect(
      nameOf(
        nullishAnchor(
          'const read = (i) => { switch (i.kind) { default: return i.value ?? "a"; } };\n',
        ),
      ),
    ).toBe("read");
  });

  test("anchors code inside no declaration on the file itself", () => {
    expect(nameOf(nullishAnchor("export default globalThis.x ?? 1;\n"))).toBe(
      "%3cfile%3e",
    );
  });

  /** An anchor goes into a registry line, where a space would end it early and
   * a `#` would start its reason. */
  test("encodes a name holding a space", () => {
    expect(
      nameOf(nullishAnchor('class R { "read it"(x) { return x ?? 1; } }\n')),
    ).toBe("R.read%20it");
  });

  test("encodes a name holding a comment mark", () => {
    expect(
      nameOf(nullishAnchor('class R { "a#b"(x) { return x ?? 1; } }\n')),
    ).toBe("R.a%23b");
  });
});

describe("keeping an anchor still while code around it moves", () => {
  test("survives unrelated lines added above", () => {
    const before = "const read = (x) => x ?? 1;\n";
    const after = `// a new comment\nimport "./elsewhere.ts";\nconst other = () => 1;\n${before}`;

    expect(nullishAnchor(after)).toBe(nullishAnchor(before));
  });

  test("survives the enclosing function growing above it", () => {
    const before = "const read = (x) => {\n  return x ?? 1;\n};\n";
    const after =
      "const read = (x) => {\n  const noted = String(x);\n  return x ?? 1;\n};\n";

    expect(nullishAnchor(after)).toBe(nullishAnchor(before));
  });

  /**
   * The case an ordinal alone could not survive: another mutant of the same
   * kind appearing *earlier* in the same function. Numbering would shift every
   * anchor below it, quietly pointing each recorded entry at its neighbour.
   */
  test("survives a same-kind mutant inserted above it", () => {
    const before = "const read = (a, b) => [a ?? 1, b ?? 1];\n";
    const after = "const read = (a, b, c) => [c ?? 9, a ?? 1, b ?? 1];\n";

    const kept = nullishMutants(after).map((m) => m.anchor);

    for (const anchor of nullishMutants(before).map((m) => m.anchor)) {
      assertArrayIncludes(kept, [anchor]);
    }
  });

  test("moves when the expression it names is edited", () => {
    const before = "const read = (x) => x ?? 1;\n";
    const after = "const read = (x) => x ?? 2;\n";
    expect(nullishAnchor(after)).not.toBe(nullishAnchor(before));
  });

  /**
   * A removed statement fills its own statement, so it is fingerprinted as
   * itself. Fingerprinting the block it shares would move every entry in that
   * block whenever any one line beside them was edited.
   */
  test("survives a statement being added beside a removed one", () => {
    const before = "const f = () => {\n  foo(1);\n  bar();\n};\n";
    const after = "const f = () => {\n  foo(1);\n  bar();\n  baz();\n};\n";

    assertArrayIncludes(removalAnchors(after), [removalAnchors(before)[0]!]);
  });

  test("moves when the function it sits in is renamed", () => {
    const before = "const read = (x) => x ?? 1;\n";
    const after = "const fetchIt = (x) => x ?? 1;\n";

    expect(nullishAnchor(after)).not.toBe(nullishAnchor(before));
  });
});

describe("telling apart mutants that share a name", () => {
  /** Two callbacks can hold the same words and mean different things — one
   * taking a string, its neighbour a number — so naming the property they sit
   * under is what keeps their anchors apart. */
  test("tells apart identical callbacks under different property names", () => {
    const anchors = nullishMutants(
      'const o = { first: (x) => x ?? "a", second: (x) => x ?? "a" };\n',
    ).map((m) => m.anchor);

    expect(anchors.map(nameOf)).toEqual(["o.first", "o.second"]);
    expect(anchors.filter((a) => a.includes("@"))).toEqual([]);
  });

  test("tells apart identical function expressions by their names", () => {
    const anchors = nullishMutants(
      'const xs = [function first(x) { return x ?? "a" }, function second(x) { return x ?? "a" }];\n',
    ).map((m) => m.anchor);

    expect(anchors.map(nameOf)).toEqual(["xs.first", "xs.second"]);
    expect(anchors.filter((a) => a.includes("@"))).toEqual([]);
  });

  /** The arms of a discriminated-union switch often read alike while each one
   * narrows the value to a different type, so what is equivalent in one arm
   * need not be in its neighbour. The label is the only thing telling them
   * apart, and it must, because an ordinal moves when a case is inserted. */
  test("tells apart identical switch arms by their case labels", () => {
    const anchors = nullishMutants(
      'const read = (i) => { switch (i.kind) { case "text": return i.value ?? "a"; case "count": return i.value ?? "a"; } };\n',
    ).map((m) => m.anchor);

    expect(anchors.map(nameOf)).toEqual(["read.text", "read.count"]);
    expect(anchors.filter((a) => a.includes("@"))).toEqual([]);
  });

  test("tells apart identical switch arms labelled by enum members", () => {
    const anchors = nullishMutants(
      'const read = (i) => { switch (i.kind) { case Kind.Text: return i.value ?? "a"; case Kind.Count: return i.value ?? "a"; } };\n',
    ).map((m) => m.anchor);

    expect(anchors.map(nameOf)).toEqual([
      "read.Kind%2eText",
      "read.Kind%2eCount",
    ]);
    expect(anchors.filter((a) => a.includes("@"))).toEqual([]);
  });

  test("tells apart a private and a public member sharing a bare name", () => {
    const anchors = nullishMutants(
      'class R { #read(x) { return x ?? "a"; } read(x) { return x ?? "a"; } }\n',
    ).map((m) => m.anchor);

    expect(anchors.map(nameOf)).toEqual(["R.%23read", "R.read"]);
    expect(anchors.filter((a) => a.includes("@"))).toEqual([]);
  });

  test("tells apart identical callbacks under keys written as expressions", () => {
    const anchors = nullishMutants(
      'const o = { [Kind.Text]: (x) => x ?? "a", [Kind.Count]: (x) => x ?? "a" };\n',
    ).map((m) => m.anchor);

    expect(anchors.map(nameOf)).toEqual(["o.Kind%2eText", "o.Kind%2eCount"]);
    expect(anchors.filter((a) => a.includes("@"))).toEqual([]);
  });

  /** A fingerprint covers the mutated expression, not the whole body, so
   * `x ?? ""` in a getter and `x ?? ""` in its setter are the same text even
   * though one returns it and the other assigns it. */
  test("tells apart a getter and a setter sharing a key", () => {
    const anchors = nullishMutants(
      'class R { get v() { return x ?? "a"; } set v(x) { this.y = x ?? "a"; } }\n',
    ).map((m) => m.anchor);

    expect(anchors.map(nameOf)).toEqual([
      "R.%3cget%3e.v",
      // The setter's assignment lends its target too, which is why the two
      // names differ by more than the marker.
      "R.%3cset%3e.v.this%2ey",
    ]);
    expect(anchors.filter((a) => a.includes("@"))).toEqual([]);
  });

  /** A callback handed to a property or a prop is never declared, so without
   * the target or the prop name there is nothing but order to tell two of them
   * apart — and each can take a different type. */
  test("tells apart identical callbacks assigned to different targets", () => {
    const anchors = nullishMutants(
      'const install = (h) => { h.text = (x) => x ?? "a"; h.count = (x) => x ?? "a"; };\n',
    ).map((m) => m.anchor);

    expect(anchors.map(nameOf)).toEqual([
      "install.h%2etext",
      "install.h%2ecount",
    ]);
    expect(anchors.filter((a) => a.includes("@"))).toEqual([]);
  });

  test("tells apart identical callbacks passed as different props", () => {
    const anchors = markupAnchors(
      'const Page = () => <Widget text={(x) => x ?? "a"} count={(x) => x ?? "a"} />;\n',
    );

    expect(anchors.map(nameOf)).toEqual(["Page.text", "Page.count"]);
    expect(anchors.filter((a) => a.includes("@"))).toEqual([]);
  });

  test("tells apart two parameters defaulting to the same words", () => {
    const anchors = nullishMutants(
      'const f = (first = x ?? "a", second = x ?? "a") => [first, second];\n',
    ).map((m) => m.anchor);

    expect(anchors.map(nameOf)).toEqual(["f.first", "f.second"]);
    expect(anchors.filter((a) => a.includes("@"))).toEqual([]);
  });

  /** One class can hold a static member and an instance member under the same
   * key, each taking a different type, so what is equivalent on one side need
   * not be on the other. Which side they sit on must tell them apart, because
   * an ordinal moves when the class elements are reordered. */
  test("tells apart a static and an instance member sharing a key", () => {
    const anchors = nullishMutants(
      'class R { static read(x) { return x ?? "a"; } read(x) { return x ?? "a"; } }\n',
    ).map((m) => m.anchor);

    expect(anchors.map(nameOf)).toEqual(["R.%3cstatic%3e.read", "R.read"]);
    expect(anchors.filter((a) => a.includes("@"))).toEqual([]);
  });

  test("tells apart two statements removed from one block", () => {
    const removals = removalAnchors(
      "const f = () => {\n  foo(1);\n  foo(2);\n};\n",
    );

    expect(new Set(removals).size).toBe(removals.length);
  });

  test("gives different expressions different anchors", () => {
    const anchors = nullishMutants(
      "const read = (a, b) => [a ?? 1, b ?? 1];\n",
    ).map((m) => m.anchor);

    expect(new Set(anchors).size).toBe(2);
  });

  /** Character-identical expressions under one name are indistinguishable, so
   * they fall back to source order. */
  test("numbers expressions that are character-identical", () => {
    const anchors = nullishMutants(
      "const read = (a) => [a ?? 1, a ?? 1];\n",
    ).map((m) => m.anchor);

    expect(anchors.map((a) => a.slice(a.lastIndexOf("@")))).toEqual([
      "@1",
      "@2",
    ]);
  });

  test("leaves a lone mutant unnumbered", () => {
    assert(!nullishAnchor("const read = (x) => x ?? 1;\n").includes("@"));
  });

  /**
   * A file that is one statement: removing it covers the whole file, so no node
   * strictly contains the mutant. The fingerprint falls back to the statement
   * itself — never to a piece of it, which would leave `foo(1);` and `foo(2);`
   * sharing one anchor.
   */
  test("anchors a mutant that spans the whole file on that statement", () => {
    const [one] = removalAnchors("foo(1);");
    const [two] = removalAnchors("foo(2);");

    expect(one).toMatch(/^%3cfile%3e~/);
    expect(two).not.toBe(one);
  });
});
