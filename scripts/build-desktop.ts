/**
 * Build the Tickets desktop app with the pinned Deno desktop binary.
 *
 * Without flags, builds the runnable bundle folder at `dist/desktop/tickets`.
 * With `--release`, emits the host platform's release package (AppImage, dmg,
 * or msi) and portable archive (tar.gz on Linux, zip on Windows) under
 * `dist/desktop/release` (or `--out-dir <path>`).
 */

import { parseArgs } from "@std/cli/parse-args";
import { basename, dirname } from "@std/path";
import sharp from "sharp";
import { runStaticAssetBuild } from "./build-static-assets.ts";
import { removeTreeIfPresent } from "./cleanup.ts";
import {
  DESKTOP_TARGETS,
  type DesktopArchiveKind,
  type DesktopIconFormat,
  desktopCompileArgs,
  releaseOutputs,
  resolveDesktopTarget,
  wrapPngAsIco,
} from "./desktop/artifacts.ts";

const STAGE_DIR = "dist/desktop";
const DEFAULT_RELEASE_DIR = "dist/desktop/release";
const ICON_DIR = "dist/desktop/icons";
const ICON_SIZE = 512;
const ICO_SIZE = 256;
const GLYPH_SIZE = 320;
const GLYPH_OFFSET = (ICON_SIZE - GLYPH_SIZE) / 2;

const ICON_TILE_SVG = new TextEncoder().encode(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${ICON_SIZE}" height="${ICON_SIZE}" viewBox="0 0 ${ICON_SIZE} ${ICON_SIZE}"><rect width="${ICON_SIZE}" height="${ICON_SIZE}" rx="104" fill="#ffffff"/></svg>`,
);

const runChecked = async (
  command: string,
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<void> => {
  const result = await new Deno.Command(command, {
    args,
    env: { ...Deno.env.toObject(), ...extraEnv },
    stderr: "inherit",
    stdout: "inherit",
  }).output();
  if (!result.success) {
    throw new Error(`${command} failed with exit code ${result.code}`);
  }
};

const buildDesktopIcon = async (format: DesktopIconFormat): Promise<string> => {
  await Deno.mkdir(ICON_DIR, { recursive: true });
  const rawSvg = await Deno.readTextFile("src/ui/static/favicon.svg");
  const tintedSvg = new TextEncoder().encode(
    rawSvg.replaceAll("currentColor", "#111827"),
  );
  const glyphPng = await sharp(tintedSvg)
    .resize(GLYPH_SIZE, GLYPH_SIZE)
    .png()
    .toBuffer();
  const iconPng = await sharp(ICON_TILE_SVG)
    .composite([{ input: glyphPng, left: GLYPH_OFFSET, top: GLYPH_OFFSET }])
    .png()
    .toBuffer();
  const pngPath = `${ICON_DIR}/tickets.png`;
  await Deno.writeFile(pngPath, iconPng);
  if (format === "png") return pngPath;
  const icoPng = await sharp(iconPng)
    .resize(ICO_SIZE, ICO_SIZE)
    .png()
    .toBuffer();
  const icoPath = `${ICON_DIR}/tickets.ico`;
  await Deno.writeFile(icoPath, wrapPngAsIco(icoPng));
  return icoPath;
};

const archiveBundle = async (
  bundleDir: string,
  archiveFile: string,
  kind: Exclude<DesktopArchiveKind, "none">,
): Promise<void> => {
  await removeTreeIfPresent(archiveFile);
  const parentDir = dirname(bundleDir);
  const folderName = basename(bundleDir);
  if (kind === "zip") {
    await runChecked("C:\\Windows\\System32\\tar.exe", [
      "-a",
      "-cf",
      archiveFile,
      "-C",
      parentDir,
      folderName,
    ]);
    return;
  }
  await runChecked("tar", ["-czf", archiveFile, "-C", parentDir, folderName]);
};

const desktopBinary = (): { command: string; env: Record<string, string> } => {
  const desktopDir = Deno.env.get("DENO_DESKTOP_DIR");
  return {
    command: Deno.env.get("DENO_DESKTOP_BIN") ?? "deno-desktop",
    env: desktopDir ? { DENO_DIR: desktopDir } : {},
  };
};

const compileDesktop = async (
  outputPath: string,
  iconPath: string,
  crossTarget: ReturnType<typeof resolveDesktopTarget> | undefined,
): Promise<void> => {
  await removeTreeIfPresent(outputPath);
  const { command, env } = desktopBinary();
  await runChecked(
    command,
    desktopCompileArgs({
      cachedOnly: Deno.env.get("DENO_DESKTOP_OFFLINE") === "1",
      iconPath,
      outputPath,
      ...(crossTarget ? { target: crossTarget } : {}),
    }),
    env,
  );
};

const main = async (): Promise<void> => {
  const flags = parseArgs(Deno.args, {
    boolean: ["release"],
    string: ["out-dir", "target"],
  });
  const target = resolveDesktopTarget(flags.target ?? Deno.build.target);
  const crossTarget = target === Deno.build.target ? undefined : target;
  const spec = DESKTOP_TARGETS[target];

  const staticAssets = await runStaticAssetBuild(false);
  await staticAssets.dispose();
  const iconPath = await buildDesktopIcon(spec.iconFormat);

  if (!flags.release) {
    await compileDesktop(`${STAGE_DIR}/tickets`, iconPath, crossTarget);
    return;
  }

  const outDir = flags["out-dir"] ?? DEFAULT_RELEASE_DIR;
  await removeTreeIfPresent(outDir);
  await Deno.mkdir(outDir, { recursive: true });
  const outputs = releaseOutputs(target, STAGE_DIR, outDir);
  // Build under the product name so the embedded app bundle and desktop entry
  // show "Tickets", then rename only the uploadable file with its platform tag.
  await removeTreeIfPresent(`${STAGE_DIR}/Tickets`);
  await compileDesktop(outputs.stagedPackageFile, iconPath, crossTarget);
  await Deno.rename(outputs.stagedPackageFile, outputs.packageFile);
  if (outputs.archiveFile && spec.archiveKind !== "none") {
    await compileDesktop(outputs.bundleDir, iconPath, crossTarget);
    await archiveBundle(
      outputs.bundleDir,
      outputs.archiveFile,
      spec.archiveKind,
    );
  }
};

if (import.meta.main) await main();
