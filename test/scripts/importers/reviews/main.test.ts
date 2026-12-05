import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { readToken } from "#scripts/importers/command.ts";
import { main } from "#scripts/importers/reviews/main.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { answer } from "#test/scripts/importers/transport-support.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";

const command = ["google", "--place-id", "ChIJ_test", "--plan"];

const taskUsage = async (task: string) => {
  const { code, stderr, stdout } = await new Deno.Command(Deno.execPath(), {
    args: ["task", task, "--plan"],
    cwd: projectRoot,
    stderr: "piped",
    stdout: "piped",
  }).output();
  return {
    code,
    stderr: new TextDecoder().decode(stderr),
    stdoutLength: stdout.byteLength,
  };
};

describe("review commands", () => {
  test("uses the CLI site configuration and sends the file token only to Apify", async () => {
    using _env = stub(Deno.env, "get", (key) =>
      key === "APIFY_TOKEN" ? "unused" : undefined,
    );
    using files = stub(Deno, "readTextFile", (path) =>
      Promise.resolve(
        String(path).endsWith(".env")
          ? "API_HOSTNAME=https://tickets.example\nAPI_KEY=tickets-key\n"
          : " apify-file-key\n",
      ),
    );
    using logs = stub(console, "log");
    using requests = stubFetch(
      answer({ "external-sources": [] }),
      answer({ external_ids_enabled: true, reviews: [] }),
      answer({ data: { id: "run" } }),
      answer({ data: { status: "SUCCEEDED" } }),
      answer({ data: { id: "dataset" } }),
      answer([]),
    );
    expect(await main([...command, "--token-file", "private-key"])).toBe(0);
    expect(files.calls[0]?.args[0]).toBe("private-key");
    expect(
      requests.calls.slice(0, 2).map(({ args }) => {
        const url = new URL(String(args[0]));
        return [url.host, url.pathname, url.searchParams.has("_")];
      }),
    ).toEqual([
      ["tickets.example", "/api/admin/external-sources", true],
      ["tickets.example", "/api/admin/reviews", true],
    ]);
    expect(
      requests.calls.map(({ args }) =>
        new Headers(args[1]?.headers).get("Authorization"),
      ),
    ).toEqual([
      "Bearer tickets-key",
      "Bearer tickets-key",
      "Bearer apify-file-key",
      "Bearer apify-file-key",
      "Bearer apify-file-key",
      "Bearer apify-file-key",
    ]);
    expect(JSON.parse(String(logs.calls[0]?.args[0]))).toMatchObject({
      plan: true,
      source: { status: "not-needed" },
      summary: { errors: 0, scraped: 0 },
    });
  });

  test("supports the APIFY_API_TOKEN environment name", async () => {
    using _env = stub(Deno.env, "get", (key) =>
      key === "APIFY_API_TOKEN" ? " alternate \n" : undefined,
    );
    expect(await readToken({ tokenFile: null })).toBe("alternate");
  });

  test("returns a usage error before reading configuration or starting a scrape", async () => {
    using errors = stub(console, "error");
    using files = stub(Deno, "readTextFile");
    expect(await main(["facebook", "--place-id", "ChIJ_test"])).toBe(2);
    expect(errors.calls[0]?.args[0]).toBe("Unknown argument: --place-id");
    expect(errors.calls[1]?.args[0]).toContain("facebook:reviews --page");
    expect(files.calls).toHaveLength(0);
  });

  test("reports missing credentials as a runtime failure without making requests", async () => {
    using _env = stub(Deno.env, "get", () => undefined);
    using errors = stub(console, "error");
    using requests = stubFetch(new Error("Unexpected request"));

    expect(await main(command)).toBe(1);
    expect(errors.calls.map(({ args }) => args)).toEqual([
      ["Set APIFY_TOKEN or APIFY_API_TOKEN, or pass --token-file."],
    ]);
    expect(requests.calls).toHaveLength(0);
  });

  test("the provider tasks exit with a usage error when their collection is missing", async () => {
    const cases = [
      ["facebook:reviews", "--page needs an HTTPS Facebook page URL."],
      ["etsy:reviews", "--shop needs an Etsy shop name or URL."],
    ] as const;
    for (const [task, message] of cases) {
      const { code, stderr, stdoutLength } = await taskUsage(task);
      expect(code).toBe(2);
      expect(stdoutLength).toBe(0);
      expect(stderr).toContain(message);
    }
  });
});
