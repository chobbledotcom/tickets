import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  Fragment,
  jsx,
  jsxs,
  Raw,
  SafeHtml,
  VOID_ELEMENTS,
} from "#jsx/jsx-runtime.ts";

// The HTML void elements, as a fixed spec list independent of the production
// table. Driving the render tests from this (rather than from VOID_ELEMENTS
// itself) means dropping a tag from VOID_ELEMENTS makes jsx() render it with a
// closing tag and these tests FAIL — instead of silently no longer testing it.
const EXPECTED_VOID_ELEMENTS = [
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
] as const;

describe("jsx-runtime", () => {
  describe("jsx", () => {
    it("renders element with text child", () => {
      const result = jsx("div", { children: "hello" });
      expect(result.toString()).toBe("<div>hello</div>");
    });

    it("renders element with number child", () => {
      const result = jsx("span", { children: 42 });
      expect(result.toString()).toBe("<span>42</span>");
    });

    it("renders element with boolean true child as empty", () => {
      const result = jsx("div", { children: true });
      expect(result.toString()).toBe("<div></div>");
    });

    it("renders element with boolean false child as empty", () => {
      const result = jsx("div", { children: false });
      expect(result.toString()).toBe("<div></div>");
    });

    it("renders element with null child as empty", () => {
      const result = jsx("div", { children: null });
      expect(result.toString()).toBe("<div></div>");
    });

    it("renders element with undefined child as empty", () => {
      const result = jsx("div", { children: undefined });
      expect(result.toString()).toBe("<div></div>");
    });

    for (const tag of EXPECTED_VOID_ELEMENTS) {
      it(`renders <${tag}> self-closing without a closing tag`, () => {
        const result = jsx(tag, null);
        expect(result.toString()).toBe(`<${tag}>`);
      });
    }

    it("VOID_ELEMENTS table matches the HTML void-element spec exactly", () => {
      // Pin the production table to the spec list: adding or removing a tag
      // here (or there) is a deliberate change that must update both.
      expect(Object.keys(VOID_ELEMENTS).sort()).toEqual(
        [...EXPECTED_VOID_ELEMENTS].sort(),
      );
    });

    it("renders void element with attributes", () => {
      const result = jsx("input", { name: "foo", type: "text" });
      expect(result.toString()).toBe('<input name="foo" type="text">');
    });

    it("renders a non-void element with an explicit closing tag", () => {
      const result = jsx("div", null);
      expect(result.toString()).toBe("<div></div>");
    });

    it("renders boolean attribute as name only when true", () => {
      const result = jsx("input", { required: true });
      expect(result.toString()).toBe("<input required>");
    });

    it("omits boolean attribute when false", () => {
      const result = jsx("input", { required: false });
      expect(result.toString()).toBe("<input>");
    });

    it("omits attribute when value is null", () => {
      const result = jsx("input", { name: null });
      expect(result.toString()).toBe("<input>");
    });

    it("omits attribute when value is undefined", () => {
      const result = jsx("input", { name: undefined });
      expect(result.toString()).toBe("<input>");
    });

    it("escapes text children", () => {
      const result = jsx("div", { children: "<script>alert(1)</script>" });
      assertStringIncludes(result.toString(), "&lt;script&gt;");
    });

    it("escapes attribute values", () => {
      const result = jsx("div", { title: 'say "hello"' });
      assertStringIncludes(result.toString(), 'title="say &quot;hello&quot;"');
    });

    it("renders component that returns SafeHtml", () => {
      const Component = () => new SafeHtml("<p>test</p>");
      const result = jsx(Component, null);
      expect(result.toString()).toBe("<p>test</p>");
    });

    it("renders component that returns string", () => {
      const Component = () => "<p>test</p>";
      const result = jsx(Component, null);
      expect(result).toBeInstanceOf(SafeHtml);
      expect(result.toString()).toBe("<p>test</p>");
    });

    it("passes props to component", () => {
      const Component = (props: Record<string, unknown>) =>
        `Hello ${props.name}`;
      const result = jsx(Component, { name: "World" });
      expect(result.toString()).toBe("Hello World");
    });

    it("renders nested SafeHtml children without escaping", () => {
      const inner = new SafeHtml("<b>bold</b>");
      const result = jsx("div", { children: inner });
      expect(result.toString()).toBe("<div><b>bold</b></div>");
    });

    it("renders array of children", () => {
      const result = jsx("div", { children: ["a", "b", "c"] });
      expect(result.toString()).toBe("<div>abc</div>");
    });
  });

  describe("Fragment", () => {
    it("renders children without wrapper", () => {
      const result = Fragment({ children: "hello" });
      expect(result).toBeInstanceOf(SafeHtml);
      expect(result.toString()).toBe("hello");
    });

    it("renders array children without wrapper", () => {
      const result = Fragment({ children: ["a", "b", "c"] });
      expect(result).toBeInstanceOf(SafeHtml);
      expect(result.toString()).toBe("abc");
    });

    it("escapes text in fragment without double-escaping when nested", () => {
      const direct = Fragment({ children: "<script>" });
      expect(direct).toBeInstanceOf(SafeHtml);
      expect(direct.toString()).toBe("&lt;script&gt;");
      expect(jsx("div", { children: direct }).toString()).toBe(
        "<div>&lt;script&gt;</div>",
      );

      const viaJsx = jsx(Fragment, { children: "<script>" });
      expect(viaJsx).toBeInstanceOf(SafeHtml);
      expect(jsx("div", { children: viaJsx }).toString()).toBe(
        "<div>&lt;script&gt;</div>",
      );
    });

    it("renders mixed SafeHtml and text children through jsxs without double-escaping", () => {
      const children = [new SafeHtml("<b>ok</b>"), "<x>"];
      const viaJsxs = jsxs(Fragment, { children });
      expect(viaJsxs).toBeInstanceOf(SafeHtml);
      expect(jsx("div", { children: viaJsxs }).toString()).toBe(
        "<div><b>ok</b>&lt;x&gt;</div>",
      );
      expect(jsx("div", { children: Fragment({ children }) }).toString()).toBe(
        "<div><b>ok</b>&lt;x&gt;</div>",
      );
    });

    it("renders empty SafeHtml for null props through jsx", () => {
      const result = jsx(Fragment, null);
      expect(result).toBeInstanceOf(SafeHtml);
      expect(result.toString()).toBe("");
    });

    it("passes through single SafeHtml child without re-wrapping", () => {
      const inner = new SafeHtml("<b>bold</b>");
      const result = jsx(Fragment, { children: inner });
      expect(result).toBe(inner);
      expect(result.toString()).toBe("<b>bold</b>");
    });
  });

  describe("Raw", () => {
    it("returns unescaped HTML", () => {
      const result = Raw({ html: "<b>bold</b>" });
      expect(result.toString()).toBe("<b>bold</b>");
    });
  });

  describe("SafeHtml", () => {
    it("toString returns html content", () => {
      const safe = new SafeHtml("<p>test</p>");
      expect(safe.toString()).toBe("<p>test</p>");
      expect(String(safe)).toBe("<p>test</p>");
    });
  });
});
