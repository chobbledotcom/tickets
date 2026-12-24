import { join } from "node:path";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { projectRoot } from "#scripts/project-root.ts";
import { APALACHE_VERSION } from "#scripts/verify-models/runner/jobs.ts";

/**
 * scripts/ci/setup-model-tools.sh installs the model tools without devenv.
 * devenv.nix stays the source of the pins, so these tests hold the script to
 * the same Deno version and the same Apalache release and hash.
 */

const readProjectFile = (...parts: string[]): Promise<string> =>
  Deno.readTextFile(join(projectRoot, ...parts));

/** The first capture group of a pattern. A missing pin fails with its name. */
const captured = (text: string, pattern: RegExp, name: string): string => {
  const value = pattern.exec(text)?.[1];
  if (value === undefined) throw new Error(`No ${name} found.`);
  return value;
};

const readScript = (name: string): Promise<string> =>
  readProjectFile("scripts", "ci", name);

const scriptPin = (script: string, name: string): string =>
  captured(script, new RegExp(`^${name}="([^"]+)"$`, "m"), name);

describe("model tools script", () => {
  it("installs the Deno version that devenv.nix pins", async () => {
    const denoScript = await readScript("setup-deno.sh");
    const modelScript = await readScript("setup-model-tools.sh");
    const nix = await readProjectFile("devenv.nix");

    expect(modelScript).toContain('bash "$script_dir/setup-deno.sh"');
    expect(scriptPin(denoScript, "DENO_VERSION")).toBe(
      captured(nix, /denoVersion = "([^"]+)";/, "denoVersion"),
    );
  });

  it("installs the Apalache release that devenv.nix pins", async () => {
    const script = await readScript("setup-model-tools.sh");
    const nix = await readProjectFile("devenv.nix");

    expect({
      hash: scriptPin(script, "APALACHE_SHA256"),
      version: scriptPin(script, "APALACHE_VERSION"),
    }).toEqual({
      hash: captured(
        nix,
        /apalacheArchive = pkgs\.fetchurl \{[^}]*sha256 = "([0-9a-f]{64})";/,
        "Apalache hash",
      ),
      version: captured(
        nix,
        /download\/v([0-9.]+)\/apalache-[0-9.]+\.tgz/,
        "Apalache version",
      ),
    });
  });

  it("exports the Apalache version that devenv.nix pins", async () => {
    const nix = await readProjectFile("devenv.nix");

    expect(APALACHE_VERSION).toBe(
      captured(
        nix,
        /download\/v([0-9.]+)\/apalache-[0-9.]+\.tgz/,
        "Apalache version",
      ),
    );
  });

  it("installs the Biome version that biome.json pins", async () => {
    const script = await readScript("setup-biome.sh");
    const biomeConfig = await readProjectFile("biome.json");

    expect(scriptPin(script, "BIOME_VERSION")).toBe(
      captured(
        biomeConfig,
        /biomejs\.dev\/schemas\/([0-9.]+)\/schema\.json/,
        "Biome version",
      ),
    );
  });
});
