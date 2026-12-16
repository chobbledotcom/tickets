import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  blankedViews,
  callArguments,
  commentSpans,
  lexicalSpans,
  shapeOf,
  skipString,
} from "#scripts/typescript-lex.ts";
import { interpolated, template } from "./samples.ts";

describe("shape scanner review regressions", () => {
  it("skips a line comment before a for-await header", () => {
    const source = template(
      interpolated(
        " (rows) => { for await // note\n(const row of rows) /}/.test(row); finish(); } ",
      ),
    );

    expect(shapeOf(source)).toEqual([
      "STR",
      "(",
      "ID",
      ")",
      "=>",
      "{",
      "for",
      "await",
      "(",
      "const",
      "ID",
      "of",
      "ID",
      ")",
      "RE",
      ".",
      "ID",
      "(",
      "ID",
      ")",
      ";",
      "ID",
      "(",
      ")",
      ";",
      "}",
    ]);
  });

  it("still divides an awaited value after a line comment", () => {
    expect(shapeOf("await // note\n(total) / 2")).toEqual([
      "await",
      "(",
      "ID",
      ")",
      "/",
      "NUM",
    ]);
  });

  it("ignores a backtick in a line comment instead of opening a template", () => {
    const source = "one(); // `\nif (ready) {\n  two();\n}";
    const spans = [...lexicalSpans(source)];
    const backtickAt = source.indexOf("`");
    expect(backtickAt).toBeGreaterThan(0);
    expect(spans.some((span) => span.start === backtickAt)).toBe(false);
    const comment = spans.find((span) => span.kind === "comment");
    expect(source.slice(comment?.start, comment?.end)).toBe("// `");
  });

  it("keeps a regex class inside a template interpolation", () => {
    const value = template(interpolated("/[/*]/.test(value)"));
    const shallow = `const found = ${value};\nafter();`;
    const deep = `    const found = ${value};\n    after();`;

    expect(shapeOf(shallow)).toEqual(shapeOf(deep));
  });

  it("keeps the whitespace inside a template literal", () => {
    const templateSpanOf = (source: string): string => {
      const span = [...lexicalSpans(source)].find(
        (entry) => entry.kind === "string",
      );
      return source.slice(span?.start, span?.end);
    };
    expect(templateSpanOf("return `a\n b`")).toBe("`a\n b`");
    expect(templateSpanOf("return `a\nb`")).toBe("`a\nb`");
  });

  it("ends a template after JSX closing tags", () => {
    const templateSource = template(
      "x",
      interpolated("<div><span /></div>"),
      "y",
    );
    const source = `const text = ${templateSource}; tracked(1);`;
    const [templateSpan] = [...lexicalSpans(source)];

    expect(source.slice(templateSpan?.start, templateSpan?.end)).toBe(
      templateSource,
    );
  });

  it("keeps a pattern after a comparison operator", () => {
    expect(shapeOf("value < /name>/.test(text)")).toEqual([
      "ID",
      "<",
      "RE",
      ".",
      "ID",
      "(",
      "ID",
      ")",
    ]);
    expect(shapeOf("value</name>/.test(text)")).toEqual([
      "ID",
      "<",
      "RE",
      ".",
      "ID",
      "(",
      "ID",
      ")",
    ]);
  });

  it("reads division after valid identifier forms", () => {
    expect(shapeOf("row.type / 2")).toEqual(["ID", ".", "ID", "/", "NUM"]);
    expect(shapeOf("café / 2")).toEqual(["ID", "/", "NUM"]);
    expect(shapeOf("runner.for(value) / 2")).toEqual([
      "ID",
      ".",
      "ID",
      "(",
      "ID",
      ")",
      "/",
      "NUM",
    ]);
    for (const word of ["async", "from", "type"]) {
      const withNote = `const half = ${word} / 2; // note`;
      expect(shapeOf(`const ${word} = 4; ${word} / 2`)).toEqual([
        "const",
        word,
        "=",
        "NUM",
        ";",
        word,
        "/",
        "NUM",
      ]);
      expect([...commentSpans(withNote)]).toEqual([
        {
          end: withNote.length,
          kind: "comment",
          start: withNote.indexOf("//"),
        },
      ]);
    }
    const astral = "const half = 𝒳 / 2; // note";
    expect(shapeOf("𝒳 / 2")).toEqual(["ID", "/", "NUM"]);
    expect([...commentSpans(astral)]).toEqual([
      { end: astral.length, kind: "comment", start: astral.indexOf("//") },
    ]);
  });

  it("leaves a JSX apostrophe, opens one after a keyword, wide or not", () => {
    const jsx = "<p>It's ready</p>";
    expect(skipString(jsx, jsx.indexOf("'"))).toBe(jsx.indexOf("'"));

    const wide = "𝒳's";
    expect(skipString(wide, wide.indexOf("'"))).toBe(wide.indexOf("'"));

    const tight = "return'x'";
    expect(skipString(tight, tight.indexOf("'"))).toBe(tight.length);
  });

  it("only marks a call closed when terminated by a closing parenthesis", () => {
    const parseCall = (source: string) => {
      const { blank, code } = blankedViews(source);
      return callArguments(code, blank, source.indexOf("redirect(") + 8);
    };

    expect(parseCall('redirect("/a", "Saved")')).toEqual({
      args: [
        { start: 9, text: '"/a"' },
        { start: 15, text: '"Saved"' },
      ],
      closed: true,
    });
    expect(parseCall('if (x) { redirect("/a", "Bad message" }')).toEqual({
      args: [
        { start: 18, text: '"/a"' },
        { start: 24, text: '"Bad message"' },
      ],
      closed: false,
    });
    expect(parseCall('const xs = [redirect("/a", "Bad message"];')).toEqual({
      args: [
        { start: 21, text: '"/a"' },
        { start: 27, text: '"Bad message"' },
      ],
      closed: false,
    });
    expect(parseCall('redirect("/a", "Never closed"')).toEqual({
      args: [
        { start: 9, text: '"/a"' },
        { start: 15, text: '"Never closed"' },
      ],
      closed: false,
    });
  });
});
