import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  DESKTOP_TARGETS,
  desktopCompileArgs,
  releaseOutputs,
  resolveDesktopTarget,
  wrapPngAsIco,
} from "#scripts/desktop/artifacts.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { walkSourceFiles } from "#test-utils/walk-src.ts";

const desktopWorkflowPath = ".github/workflows/publish-desktop.yml";
const releaseWorkflowPath = ".github/workflows/release.yml";
const pinPath = "nix/desktop-deno.json";

const githubExpr = (expression: string): string =>
  ["$", "{{ ", expression, " }}"].join("");

const writeExecutable = async (path: string, source: string): Promise<void> => {
  await Deno.writeTextFile(path, source);
  await Deno.chmod(path, 0o755);
};

const runSetupScript = async (
  binDir: string,
  extraEnv: Record<string, string> = {},
): Promise<{ code: number; stderr: string }> => {
  const output = await new Deno.Command("bash", {
    args: ["scripts/ci/setup-desktop-deno.sh"],
    env: {
      PATH: `${binDir}:${Deno.env.get("PATH") ?? ""}`,
      ...extraEnv,
    },
    stderr: "piped",
    stdout: "piped",
  }).output();
  return {
    code: output.code,
    stderr: new TextDecoder().decode(output.stderr),
  };
};

describe("desktop artifact layout", () => {
  it("validates supported target triples and rejects unknown ones", () => {
    for (const target of Object.keys(DESKTOP_TARGETS)) {
      expect(resolveDesktopTarget(target)).toBe(target);
    }
    expect(() => resolveDesktopTarget("aarch64-pc-windows-msvc")).toThrow(
      'Unsupported desktop target "aarch64-pc-windows-msvc"',
    );
  });

  it("stages product-named packages and emits platform-tagged release names", () => {
    expect(
      releaseOutputs("x86_64-unknown-linux-gnu", "dist/desktop", "out"),
    ).toEqual({
      archiveFile: "out/tickets-linux-x64.tar.gz",
      bundleDir: "dist/desktop/tickets",
      packageFile: "out/tickets-linux-x64.AppImage",
      stagedPackageFile: "dist/desktop/Tickets.AppImage",
    });
    expect(
      releaseOutputs("aarch64-apple-darwin", "dist/desktop", "out"),
    ).toEqual({
      archiveFile: null,
      bundleDir: "dist/desktop/tickets",
      packageFile: "out/tickets-darwin-arm64.dmg",
      stagedPackageFile: "dist/desktop/Tickets.dmg",
    });
    expect(
      releaseOutputs("x86_64-pc-windows-msvc", "dist/desktop", "out"),
    ).toEqual({
      archiveFile: "out/tickets-windows-x64.zip",
      bundleDir: "dist/desktop/tickets",
      packageFile: "out/tickets-windows-x64.msi",
      stagedPackageFile: "dist/desktop/Tickets.msi",
    });
  });

  it("builds compile flags with an optional cross-compilation target", () => {
    const nativeArgs = desktopCompileArgs({
      iconPath: "dist/desktop/icons/tickets.png",
      outputPath: "dist/desktop/tickets",
    });
    expect(nativeArgs).toContain("--frozen");
    expect(nativeArgs).toContain("--exclude-unused-npm");
    expect(nativeArgs).not.toContain("--target");

    const crossArgs = desktopCompileArgs({
      cachedOnly: true,
      iconPath: "dist/desktop/icons/tickets.ico",
      outputPath: "dist/desktop/Tickets.msi",
      target: "x86_64-pc-windows-msvc",
    });
    expect(crossArgs).toContain("--cached-only");
    expect(crossArgs).toContain("--target");
    expect(crossArgs).toContain("x86_64-pc-windows-msvc");
  });

  it("wraps a 256x256 PNG payload inside a valid 22-byte ICO container", () => {
    const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]);
    const ico = wrapPngAsIco(payload);

    expect(Array.from(ico.slice(0, 22))).toEqual([
      0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 32, 0, 5, 0, 0, 0, 22, 0, 0, 0,
    ]);
    expect(Array.from(ico.slice(22))).toEqual(Array.from(payload));
  });
});

describe("desktop release workflow and pins", () => {
  it("pins a version and SHA-256 checksum for every supported desktop target", async () => {
    const pin = JSON.parse(await Deno.readTextFile(pinPath));
    expect(pin.version).toMatch(/^2\.\d+\.\d+$/);
    expect(Object.keys(pin.targets).toSorted()).toEqual(
      Object.keys(DESKTOP_TARGETS).toSorted(),
    );
    for (const hash of Object.values(pin.targets)) {
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    }
    for (const [target, hash] of Object.entries(pin.depsHashes)) {
      expect(Object.keys(DESKTOP_TARGETS)).toContain(target);
      expect(hash).toMatch(/^sha256-[A-Za-z0-9+/]{43}=$/);
    }
  });

  it("pins flake.nix nixpkgs to the same revision as devenv.yaml", async () => {
    const flake = await Deno.readTextFile("flake.nix");
    const devenvYaml = await Deno.readTextFile("devenv.yaml");
    const devenvRev =
      /nixpkgs:\n\s+url: (github:NixOS\/nixpkgs\/[0-9a-f]{40})/.exec(
        devenvYaml,
      )?.[1];
    expect(flake).toContain(`nixpkgs.url = "${devenvRev}";`);
  });

  it("calls publish-desktop only from Create Release after the release succeeds", async () => {
    const release = await Deno.readTextFile(releaseWorkflowPath);
    expectIncludesAll(release, [
      [
        "  publish-desktop:",
        "    needs: release",
        "    permissions:",
        "      contents: write",
        "    uses: $/.github/workflows/publish-desktop.yml",
        "    with:",
        `      release_tag: ${githubExpr("needs.release.outputs.tag")}`,
      ].join("\n"),
    ]);
    const callers = walkSourceFiles(".github/workflows", [
      ".yml",
      ".yaml",
    ]).filter((path) =>
      Deno.readTextFileSync(path).includes(`uses: $/${desktopWorkflowPath}`),
    );
    expect(callers).toEqual([releaseWorkflowPath]);
  });

  it("supports ad-hoc artifact builds and restricts release upload to main workflow calls", async () => {
    const workflow = await Deno.readTextFile(desktopWorkflowPath);
    const dispatchBlock = workflow.match(
      /workflow_dispatch:\n([\s\S]*?)(?=^\S)/m,
    )?.[1];
    expect(dispatchBlock).toContain("platform:");
    expect(dispatchBlock).not.toContain("release_tag");
    expectIncludesAll(workflow, [
      "workflow_call:",
      "workflow_dispatch:",
      `group: publish-desktop-${githubExpr("inputs.release_tag || format('{0}-{1}', github.ref, inputs.platform || 'all')")}`,
      `cancel-in-progress: ${githubExpr("inputs.release_tag == ''")}`,
      "if: github.repository == 'chobbledotcom/tickets' && (inputs.release_tag == '' || github.ref == 'refs/heads/main')",
      "if: github.repository == 'chobbledotcom/tickets' && github.ref == 'refs/heads/main' && inputs.release_tag != ''",
      `name: ${githubExpr('fromJSON(inputs.platform != \'\' && inputs.platform != \'all\' && format(\'["{0}"]\', inputs.platform) || \'["linux-x64","linux-arm64","darwin-arm64","darwin-x64","windows-x64"]\')')}`,
      `runs-on: ${githubExpr('fromJSON(\'{"linux-x64":"ubuntu-latest","linux-arm64":"ubuntu-24.04-arm","darwin-arm64":"macos-latest","darwin-x64":"macos-15-intel","windows-x64":"windows-latest"}\')[matrix.name]')}`,
      `ref: ${githubExpr("github.sha")}`,
      "persist-credentials: false",
      "bash scripts/ci/setup-desktop-deno.sh",
      "bash scripts/ci/deno-install.sh",
      "deno task build:desktop --release",
      `name: desktop-${githubExpr("matrix.name")}`,
      "path: dist/desktop/release/*",
      "gh release upload",
      "linux-x64",
      "linux-arm64",
      "darwin-arm64",
      "darwin-x64",
      "windows-x64",
    ]);
  });

  it("rejects unsupported platforms in setup-desktop-deno.sh", async () => {
    const temp = await Deno.makeTempDir();
    try {
      await writeExecutable(`${temp}/uname`, "#!/bin/sh\necho Plan9\n");
      const output = await runSetupScript(temp);
      expect(output.code).toBe(1);
      expect(output.stderr).toContain(
        "Unsupported desktop runner platform: Plan9-Plan9",
      );
    } finally {
      await Deno.remove(temp, { recursive: true });
    }
  });

  it("verifies backslash-path checksums and extracts via powershell.exe on Windows", async () => {
    const temp = await Deno.makeTempDir();
    try {
      const payload = new TextEncoder().encode("fake-deno-archive");
      const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-256", payload),
      ).toHex();
      const pinFile = `${temp}/pin.json`;
      await Deno.writeTextFile(
        pinFile,
        JSON.stringify({
          targets: { "x86_64-pc-windows-msvc": digest.toUpperCase() },
          version: "2.9.9",
        }),
      );
      await writeExecutable(
        `${temp}/uname`,
        '#!/bin/sh\nif [ "$1" = "-s" ]; then echo MINGW64_NT-10.0; else echo x86_64; fi\n',
      );
      await writeExecutable(
        `${temp}/curl`,
        '#!/bin/sh\nwhile [ "$1" != "--output" ]; do shift; done\nprintf "fake-deno-archive" > "$2"\n',
      );
      await writeExecutable(
        `${temp}/cygpath`,
        '#!/bin/sh\nprintf "WIN:%s\\n" "$2"\n',
      );
      await writeExecutable(
        `${temp}/powershell.exe`,
        [
          "#!/bin/sh",
          `printf "%s|%s|%s\\n" "$ARCHIVE_PATH" "$DEST_DIR" "$*" > "${temp}/ps.log"`,
          'dest="$(printf "%s" "$DEST_DIR" | cut -c5-)"',
          'printf "#!/bin/sh\\necho deno 2.9.9\\n" > "$dest/deno.exe"',
        ].join("\n"),
      );
      const output = await runSetupScript(temp, {
        DESKTOP_DENO_PIN_FILE: pinFile,
        GITHUB_ENV: `${temp}/env`,
        GITHUB_OUTPUT: `${temp}/out`,
        GITHUB_PATH: `${temp}/path`,
        HOME: temp,
        RUNNER_TEMP: `${temp}/a\\b`,
      });
      expect(output).toEqual({ code: 0, stderr: "" });
      const psLog = await Deno.readTextFile(`${temp}/ps.log`);
      expect(psLog).toContain("WIN:");
      expect(psLog).toContain("Expand-Archive");
      expect(await Deno.readTextFile(`${temp}/out`)).toContain(
        "target=x86_64-pc-windows-msvc\n",
      );
    } finally {
      await Deno.remove(temp, { recursive: true });
    }
  });
});
