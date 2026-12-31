import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getImageProxyUrl } from "#shared/images/proxy-url.ts";

it("builds the route for an encrypted image", () => {
  expect(getImageProxyUrl("abc123.jpg")).toBe("/image/abc123.jpg");
});
