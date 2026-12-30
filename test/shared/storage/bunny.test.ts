import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { lazyRef } from "#fp";
import {
  deleteFile,
  downloadRaw,
  listFiles,
  listFilesWithMeta,
  runWithStorageConfig,
  uploadRaw,
} from "#shared/storage/index.ts";
import {
  runWithSubrequestBudget,
  withSubrequestAllowance,
} from "#shared/subrequest-budget.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { tempDir } from "#test-utils/files.ts";
import { withBunnyStorageStub } from "#test-utils/mocks.ts";
import { STORAGE_TEST_ENV } from "./fixtures.ts";

const noExternalRequests = {
  database: 50,
  external: 0,
  total: 50,
};

const streamedResponse = (chunks: Uint8Array[]): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
  );

const expectBlockedOperation = async (
  label: string,
  action: () => Promise<unknown>,
): Promise<void> => {
  await expect(
    runWithSubrequestBudget(() =>
      withSubrequestAllowance(noExternalRequests, action),
    ),
  ).rejects.toThrow(`Blocked external operation: ${label}`);
};

describeWithEnv("Bunny storage", STORAGE_TEST_ENV, () => {
  it("rejects incomplete Bunny credentials before loading the SDK", async () => {
    await runWithStorageConfig(
      { localPath: "", zoneKey: "key", zoneName: "" },
      async () => {
        await expect(
          uploadRaw(new Uint8Array([1]), "file.bin"),
        ).rejects.toThrow("Storage is not configured");
      },
    );
  });

  it("uploadRaw sends exact bytes and content type", async () => {
    const requests: Request[] = [];
    await withBunnyStorageStub(
      async (url, init) => {
        requests.push(new Request(url, init));
        return Response.json({ HttpCode: 201 }, { status: 201 });
      },
      async () => {
        const raw = new Uint8Array([1, 2, 3, 4]);
        expect(await uploadRaw(raw, "raw-upload.bin")).toBe("raw-upload.bin");
        expect(requests).toHaveLength(1);
        const request = requests[0]!;
        expect(request.method).toBe("PUT");
        assertStringIncludes(request.url, "/raw-upload.bin");
        expect(request.headers.get("content-type")).toBe(
          "application/octet-stream",
        );
        expect(new Uint8Array(await request.arrayBuffer())).toEqual(raw);
      },
    );
  });

  it("downloadRaw joins every response chunk", async () => {
    await withBunnyStorageStub(
      () =>
        streamedResponse([new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])]),
      async () => {
        expect(await downloadRaw("chunked.bin")).toEqual(
          new Uint8Array([1, 2, 3, 4, 5]),
        );
      },
    );
  });

  // A response can arrive in any number of chunks, and a spread call hits the
  // engine limit near 130,000 arguments. 200,000 one-byte chunks exceed it
  // while staying small in bytes.
  it("downloadRaw joins a response of many small chunks", async () => {
    const chunkCount = 200_000;
    const chunks = Array.from(
      { length: chunkCount },
      (_, index) => new Uint8Array([index & 0xff]),
    );
    await withBunnyStorageStub(
      () => streamedResponse(chunks),
      async () => {
        expect(await downloadRaw("many-chunks.bin")).toEqual(
          Uint8Array.from({ length: chunkCount }, (_, index) => index & 0xff),
        );
      },
    );
  });

  it("downloadRaw returns null for a missing file", async () => {
    await withBunnyStorageStub(
      () => new Response("File not found", { status: 404 }),
      async () => expect(await downloadRaw("missing.bin")).toBeNull(),
    );
  });

  it("downloadRaw surfaces non-missing failures", async () => {
    await withBunnyStorageStub(
      () => new Response("Server Error", { status: 500 }),
      async () => await expect(downloadRaw("broken.bin")).rejects.toThrow(),
    );
  });

  it("listFiles filters and sorts Bunny results", async () => {
    await withBunnyStorageStub(
      () =>
        Response.json([
          { ObjectName: "backup-2025.zip" },
          { ObjectName: "backup-2024.zip" },
          { ObjectName: "other-file.txt" },
        ]),
      async () => {
        expect(await listFiles("backup-")).toEqual([
          "backup-2024.zip",
          "backup-2025.zip",
        ]);
      },
    );
  });

  it("listFiles requests and returns a subfolder path", async () => {
    const listed = { url: "" };
    await withBunnyStorageStub(
      (url) => {
        listed.url = url;
        return Response.json([{ ObjectName: "backup-2024.zip" }]);
      },
      async () => {
        expect(await listFiles("acme/")).toEqual(["acme/backup-2024.zip"]);
        assertStringIncludes(listed.url, "/testzone/acme/");
      },
    );
  });

  it("a missing Bunny folder is empty", async () => {
    await withBunnyStorageStub(
      () => new Response("Not Found", { status: 404 }),
      async () => expect(await listFiles("newsite/")).toEqual([]),
    );
  });

  it("a non-404 listing failure names the status", async () => {
    await withBunnyStorageStub(
      () => new Response("Server Error", { status: 500 }),
      async () =>
        await expect(listFiles("acme/")).rejects.toThrow(
          "Storage listing for acme/ failed: HTTP 500",
        ),
    );
  });

  it("a 200 listing body of the wrong shape is named as invalid", async () => {
    await withBunnyStorageStub(
      () => Response.json({ HttpCode: 200, Message: "Unexpected" }),
      async () =>
        await expect(listFiles("")).rejects.toThrow(
          "Storage listing for the zone root returned an invalid response",
        ),
    );
  });

  it("a 200 listing body that is not JSON is named as invalid JSON", async () => {
    await withBunnyStorageStub(
      () => new Response("<html>gone</html>", { status: 200 }),
      async () =>
        await expect(listFiles("")).rejects.toThrow(
          "Storage listing for the zone root returned invalid JSON",
        ),
    );
  });

  it("an unauthorized listing surfaces as an error, not garbage", async () => {
    // Bunny answers a bad access key with a JSON error object; before the
    // status check this fed the object into the file filter and threw a
    // meaningless TypeError.
    await withBunnyStorageStub(
      () =>
        Response.json(
          { HttpCode: 401, Message: "Unauthorized" },
          { status: 401 },
        ),
      async () =>
        await expect(listFiles("")).rejects.toThrow(
          "Storage listing for the zone root failed: HTTP 401",
        ),
    );
  });

  it("directory and nameless entries are excluded", async () => {
    await withBunnyStorageStub(
      () =>
        Response.json([
          { IsDirectory: true, ObjectName: "tickets" },
          {},
          { IsDirectory: false, ObjectName: "restore-pending-x.zip" },
        ]),
      async () => {
        expect(await listFiles("")).toEqual(["restore-pending-x.zip"]);
      },
    );
  });

  it("listFilesWithMeta reads and defaults file sizes", async () => {
    await withBunnyStorageStub(
      () =>
        Response.json([
          { Length: 1024, ObjectName: "backup-2024.zip" },
          { ObjectName: "backup-2025.zip" },
          { Length: 5, ObjectName: "other-file.txt" },
        ]),
      async () => {
        expect(await listFilesWithMeta("backup-")).toEqual([
          { name: "backup-2024.zip", size: 1024 },
          { name: "backup-2025.zip", size: 0 },
        ]);
      },
    );
  });
  it("upload identifies its blocked subrequest", async () => {
    await withBunnyStorageStub(
      () => Response.json({ HttpCode: 201 }),
      () =>
        expectBlockedOperation("storage upload", () =>
          uploadRaw(new Uint8Array([1]), "file.bin"),
        ),
    );
  });

  it("download identifies its blocked subrequest", async () => {
    await withBunnyStorageStub(
      () => new Response(new Uint8Array([1])),
      () =>
        expectBlockedOperation("storage download", () =>
          downloadRaw("file.bin"),
        ),
    );
  });

  it("delete identifies its blocked subrequest", async () => {
    await withBunnyStorageStub(
      () => Response.json({ HttpCode: 200 }),
      () =>
        expectBlockedOperation("storage delete", () => deleteFile("file.bin")),
    );
  });

  it("prefers Bunny storage over LOCAL_STORAGE_PATH for every file operation", async () => {
    using tmpDir = tempDir();
    await Deno.mkdir(`${tmpDir.path}/acme`, { recursive: true });
    await Deno.writeFile(
      `${tmpDir.path}/acme/local-only.zip`,
      new Uint8Array(),
    );
    await Deno.writeFile(
      `${tmpDir.path}/acme/file.bin`,
      new Uint8Array([7, 7]),
    );
    using _env = withEnv({ LOCAL_STORAGE_PATH: tmpDir.path });

    // Confirm the competing local folder is live before Bunny credentials apply.
    expect(await listFilesWithMeta("acme/")).toEqual([
      { name: "acme/file.bin", size: 2 },
      { name: "acme/local-only.zip", size: 0 },
    ]);

    const [getCalls, setCalls] = lazyRef<readonly string[]>(() => []);
    const [getUploaded, setUploaded] = lazyRef<Uint8Array | null>(() => null);
    await withBunnyStorageStub(
      async (url, init) => {
        const request = new Request(url, init);
        setCalls([...getCalls(), `${request.method} ${request.url}`]);
        if (request.method === "PUT") {
          setUploaded(new Uint8Array(await request.arrayBuffer()));
          return Response.json({ HttpCode: 201 }, { status: 201 });
        }
        if (request.method === "DELETE") {
          return Response.json({ HttpCode: 200 }, { status: 200 });
        }
        return request.url.endsWith("/")
          ? Response.json([{ Length: 12, ObjectName: "backup-2025.zip" }])
          : new Response(new Uint8Array([9, 8]));
      },
      async () => {
        expect(await listFilesWithMeta("acme/")).toEqual([
          { name: "acme/backup-2025.zip", size: 12 },
        ]);
        expect(await uploadRaw(new Uint8Array([1, 2]), "acme/new.bin")).toBe(
          "acme/new.bin",
        );
        expect(await downloadRaw("acme/file.bin")).toEqual(
          new Uint8Array([9, 8]),
        );
        await deleteFile("acme/file.bin");
      },
    );
    expect(getCalls()).toEqual([
      "GET https://storage.bunnycdn.com/testzone/acme/",
      "PUT https://storage.bunnycdn.com/testzone//acme/new.bin",
      "GET https://storage.bunnycdn.com/testzone//acme/file.bin",
      "DELETE https://storage.bunnycdn.com/testzone//acme/file.bin",
    ]);
    expect(getUploaded()).toEqual(new Uint8Array([1, 2]));
    const localEntries = (
      await Array.fromAsync(Deno.readDir(`${tmpDir.path}/acme`))
    )
      .map((entry) => entry.name)
      .toSorted();
    expect(localEntries).toEqual(["file.bin", "local-only.zip"]);
    expect(await Deno.readFile(`${tmpDir.path}/acme/file.bin`)).toEqual(
      new Uint8Array([7, 7]),
    );
  });

  it("listing identifies its blocked subrequest", async () => {
    await withBunnyStorageStub(
      () => Response.json([]),
      () =>
        expectBlockedOperation("storage directory listing", () =>
          listFiles("backup-"),
        ),
    );
  });
});
