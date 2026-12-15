import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { mockMultipartRequest } from "#test-utils/request.ts";

describe("mockMultipartRequest", () => {
  it("sets the session cookie when it gets one", () => {
    const request = mockMultipartRequest("/upload", {}, "session=abc");

    expect(request.headers.get("cookie")).toBe("session=abc");
  });

  it("omits the session cookie when it gets none", async () => {
    const request = mockMultipartRequest("/upload", { title: "Poster" });

    expect(request.headers.get("cookie")).toBeNull();
    expect((await request.formData()).get("title")).toBe("Poster");
  });
});
