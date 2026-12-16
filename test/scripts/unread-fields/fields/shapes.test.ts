import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import ts from "typescript";
import { exportedShapes } from "#scripts/unread-fields/fields/shapes.ts";
import { scannedFixture } from "#test/scripts/unread-fields/fixture/build.ts";

/**
 * Which shapes the scan looks at, and where their fields come from.
 */
describe("what the scan counts as a shape", () => {
  const scanned = scannedFixture();
  const verdictOf = scanned.verdictOf;

  it("sees the fields of an alias that only names another type", () => {
    // `StripeRefund = StripeRefundFields` is seven of these in one real file.
    expect(verdictOf("Renamed", "reachedThroughAnAlias")).toBe("never read");
  });

  it("gives a field an intersection supplies twice one line", () => {
    const lines = scanned.all.filter((f) => f.owner === "AnsweredAgain");
    expect(lines.map((f) => f.field)).toEqual(["answeredTwice"]);
  });

  it("sees a public field of an exported class", () => {
    expect(verdictOf("Carrier", "onlyOnAClass")).toBe("never read");
  });

  it("sees a field the constructor declares as a parameter", () => {
    // `SafeHtml` writes its one field as `constructor(public html: string)`.
    expect(verdictOf("Carrier", "heldByTheConstructor")).toBe("never read");
  });

  it("does not count the constructor's own use of a parameter field", () => {
    // `super(value)` names the parameter, not the field. To count it keeps
    // every parameter property of an Error subclass alive.
    expect(verdictOf("NamedItsParameter", "onlyTheConstructorNamesIt")).toBe(
      "never read",
    );
  });

  it("counts a parameter field a destructure takes out", () => {
    // `const { field } = held` never names a member, so the guard above must
    // not read it as the constructor's own mention of its parameter.
    expect(verdictOf("NamedItsParameter", "takenOutByADestructure")).toBe(
      "read",
    );
  });

  it("reports the fields a class hands out, and no others", () => {
    // A plain constructor parameter is a local, and a member the class keeps
    // to itself is out of reach. Neither is a field of the shape.
    const lines = scanned.all.filter((field) => field.owner === "Carrier");
    expect(lines.map((field) => field.field).sort()).toEqual([
      "heldByTheConstructor",
      "keep",
      "onlyOnAClass",
      "readByThisInside",
    ]);
  });

  it("sees a method an exported class hands out", () => {
    expect(verdictOf("Answerer", "answersAQuestion")).toBe("never read");
  });

  it("sees a getter an exported class hands out", () => {
    expect(verdictOf("Answerer", "readsLikeAField")).toBe("never read");
  });

  it("reports the field of a class the module exports with no name", () => {
    // The class carries no name to look up, so the report reaches it through
    // the module's default export.
    expect(verdictOf("default", "silent")).toBe("never read");
  });

  it("counts an importer read of the anonymous class field", () => {
    // The importer reaches the same class through the name it gives the
    // default import, and the read keeps the field out of the report.
    expect(verdictOf("default", "handedOver")).toBe("read");
  });

  it("reports a static of the class the module exports with no name", () => {
    // A static belongs to the class object, so the report reaches it through
    // `typeof default`, the class side of the same default export.
    expect(verdictOf("typeof default", "carriedOnTheClass")).toBe("read");
  });

  it("reports a field the anonymous class borrows from its base", () => {
    // The extends clause is the only place the base is named, so the walk
    // meets the borrowed field through that clause alone.
    expect(verdictOf("default", "onTheBase")).toBe("read");
  });

  it("reports a static the anonymous class borrows from its base", () => {
    // Nothing reads the borrowed static, so it stays in the report under the
    // class side of the default export.
    expect(verdictOf("typeof default", "carriedToTheDefault")).toBe(
      "never read",
    );
  });

  it("counts a read of a static the anonymous class borrows", () => {
    // The read names the same member the walk found through the extends
    // clause, so it keeps the borrowed static out of the report.
    expect(verdictOf("typeof default", "passedOnTheBase")).toBe("read");
  });

  it("leaves out a method the class keeps to itself", () => {
    const lines = scanned.all.filter((field) => field.owner === "Answerer");
    expect(lines.map((field) => field.field).sort()).toEqual([
      "answersAQuestion",
      "readsLikeAField",
    ]);
  });

  it("sees a field an alias reads off a list of objects", () => {
    // `AdminFeatureDefinition = (typeof ADMIN_FEATURES)[number]` is this
    // shape, and its fields are written down as object literal members.
    expect(verdictOf("FromAList", "writtenInAList")).toBe("never read");
  });

  it("gives a field both arms of a union write down one line", () => {
    const lines = scanned.all.filter((f) => f.owner === "EitherWay");
    expect(lines.map((f) => f.field).sort()).toEqual([
      "onlyOnTheFirst",
      "onlyOnTheSecond",
      "sharedByBothArms",
    ]);
  });

  it("sees the fields of a union whose arms are named types", () => {
    // `PaymentResult = PaymentSuccess | PaymentFailure` names two types its
    // own file keeps to itself, so nothing else reports their fields.
    const lines = scanned.all.filter((f) => f.owner === "EitherNamed");
    expect(lines.map((f) => f.field).sort()).toEqual([
      "onlyWhenItWentBadly",
      "onlyWhenItWentWell",
      "sharedByTheNames",
    ]);
  });

  it("keeps a filter's fields under their exported source", () => {
    const lines = scanned.all.filter((f) => f.owner === "PickedByAFilter");
    expect(lines).toEqual([]);
  });

  it("counts a shape exported under two names once", () => {
    const lines = scanned.all.filter((f) => f.owner === "OneShape");
    expect(lines.map((f) => f.field)).toEqual(["namedTwiceOverAllTheSame"]);
  });

  it("leaves alone a shape the file does not export", () => {
    expect(scanned.all.some((f) => f.owner === "NotExported")).toBe(false);
  });

  it("finds a field an exported shape takes from a hidden base", () => {
    expect(verdictOf("Extends", "fromABaseNobodySees")).toBe("never read");
  });

  it("counts a field the shape declares again only once", () => {
    expect(
      scanned.all.filter(
        (f) => f.owner === "Extends" && f.field === "shadowed",
      ),
    ).toHaveLength(1);
  });

  it("finds a field an exported alias takes from an intersection", () => {
    expect(verdictOf("Intersects", "fromAnIntersection")).toBe("never read");
  });

  it("finds a shape exported by a list at the foot of the file", () => {
    expect(verdictOf("ListExported", "onlyInAList")).toBe("never read");
  });

  it("counts a re-exported shape once, where it is declared", () => {
    const totals = scanned.all.filter(
      (f) => f.owner === "Sum" && f.field === "total",
    );
    expect(totals.map((f) => f.file)).toEqual(["src/shapes.ts"]);
  });

  it("finds a shape declared inside a namespace", () => {
    expect(verdictOf("Wrapped.Inner", "onlyInsideNamespace")).toBe(
      "never read",
    );
  });

  it("names a shape by every namespace above it", () => {
    expect(verdictOf("Outer.Inner.Deep", "onlyInsideNestedNamespace")).toBe(
      "never read",
    );
  });

  it("tells two shapes of one name in two namespaces apart", () => {
    // One line for both would call the unread field of `Second.Item` read.
    expect(verdictOf("First.Item", "sameNameInTwoNamespaces")).toBe("read");
    expect(verdictOf("Second.Item", "sameNameInTwoNamespaces")).toBe(
      "never read",
    );
  });

  it("reports a field of an interface that nothing reads", () => {
    expect(verdictOf("Sum", "noOneReadsThis")).toBe("never read");
  });

  it("sees a field of an exported type alias", () => {
    expect(verdictOf("Report", "headline")).toBe("read");
  });

  it("sees a field of an object type nested in an exported shape", () => {
    expect(verdictOf("Report.nested", "deep")).toBe("read");
  });
});

const shapesOf = (source: string): string[] => {
  const file = "shapes.ts";
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.ESNext);
  const host: ts.CompilerHost = {
    fileExists: (name) => name === file,
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => "",
    getDefaultLibFileName: () => "lib.d.ts",
    getNewLine: () => "\n",
    getSourceFile: (name) => (name === file ? sourceFile : undefined),
    readFile: (name) => (name === file ? source : undefined),
    useCaseSensitiveFileNames: () => true,
    writeFile: () => {},
  };
  const program = ts.createProgram(
    [file],
    { noLib: true, strict: true, target: ts.ScriptTarget.ESNext },
    host,
  );
  const checker = program.getTypeChecker();
  const container = checker.getSymbolAtLocation(sourceFile);
  if (container === undefined) {
    throw new Error("The test source has no module symbol");
  }
  return exportedShapes(checker, container, file).map(({ namespaces, shape }) =>
    [...namespaces, shape.name?.text ?? "default"].join("."),
  );
};

describe("exportedShapes deduplicates shared namespaces", () => {
  it("walks merged namespace declarations once", () => {
    expect(
      shapesOf(`
export namespace Api {
  export interface First { a: number; }
}
export namespace Api {
  export interface Second { b: string; }
}
`),
    ).toEqual(["Api.First", "Api.Second"]);
  });

  it("walks a re-exported or aliased namespace once", () => {
    expect(
      shapesOf(`
export namespace Api {
  export interface Item { value: number; }
}
export { Api as PublicApi };
`),
    ).toEqual(["Api.Item"]);
    expect(
      shapesOf(`
namespace Api {
  export interface Item { value: number; }
}
export { Api, Api as PublicApi };
`),
    ).toEqual(["Api.Item"]);
  });

  it("walks a namespace reached through a diamond import once", () => {
    expect(
      shapesOf(`
namespace Shared {
  export interface Item { value: number; }
}
export namespace A {
  export import S = Shared;
}
export namespace B {
  export import S = Shared;
}
`),
    ).toEqual(["A.Shared.Item"]);
  });
});
