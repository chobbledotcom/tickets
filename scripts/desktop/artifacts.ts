// effects: pure
import * as v from "valibot";
import { guardFor } from "#shared/validation/guard.ts";

const DESKTOP_TARGET_VALUES = [
  "aarch64-apple-darwin",
  "aarch64-unknown-linux-gnu",
  "x86_64-apple-darwin",
  "x86_64-pc-windows-msvc",
  "x86_64-unknown-linux-gnu",
] as const;

export type DesktopTarget = (typeof DESKTOP_TARGET_VALUES)[number];

export type DesktopArchiveKind = "none" | "tar.gz" | "zip";
export type DesktopIconFormat = "ico" | "png";

export interface DesktopTargetSpec {
  archiveKind: DesktopArchiveKind;
  iconFormat: DesktopIconFormat;
  label: string;
  packageExtension: "AppImage" | "dmg" | "msi";
}

export interface DesktopReleaseOutputs {
  archiveFile: string | null;
  bundleDir: string;
  packageFile: string;
  stagedPackageFile: string;
}

export interface DesktopCompileOptions {
  cachedOnly?: boolean;
  iconPath: string;
  outputPath: string;
  target?: DesktopTarget;
}

/* jscpd:ignore-start -- static desktop target table, not code */
export const DESKTOP_TARGETS: Record<DesktopTarget, DesktopTargetSpec> = {
  "aarch64-apple-darwin": {
    archiveKind: "none",
    iconFormat: "png",
    label: "darwin-arm64",
    packageExtension: "dmg",
  },
  "aarch64-unknown-linux-gnu": {
    archiveKind: "tar.gz",
    iconFormat: "png",
    label: "linux-arm64",
    packageExtension: "AppImage",
  },
  "x86_64-apple-darwin": {
    archiveKind: "none",
    iconFormat: "png",
    label: "darwin-x64",
    packageExtension: "dmg",
  },
  "x86_64-pc-windows-msvc": {
    archiveKind: "zip",
    iconFormat: "ico",
    label: "windows-x64",
    packageExtension: "msi",
  },
  "x86_64-unknown-linux-gnu": {
    archiveKind: "tar.gz",
    iconFormat: "png",
    label: "linux-x64",
    packageExtension: "AppImage",
  },
};
/* jscpd:ignore-end */

const isDesktopTarget = guardFor(v.picklist(DESKTOP_TARGET_VALUES));

/** Validate a target triple against the supported desktop release targets. */
export const resolveDesktopTarget = (raw: string): DesktopTarget => {
  if (!isDesktopTarget(raw)) {
    const supported = Object.keys(DESKTOP_TARGETS).join(", ");
    throw new Error(
      `Unsupported desktop target "${raw}". Expected one of: ${supported}`,
    );
  }
  return raw;
};

/** Compute staged and final output paths for one platform's release build. */
export const releaseOutputs = (
  target: DesktopTarget,
  stageDir: string,
  outDir: string,
): DesktopReleaseOutputs => {
  const spec = DESKTOP_TARGETS[target];
  return {
    archiveFile:
      spec.archiveKind === "none"
        ? null
        : `${outDir}/tickets-${spec.label}.${spec.archiveKind}`,
    bundleDir: `${stageDir}/tickets`,
    packageFile: `${outDir}/tickets-${spec.label}.${spec.packageExtension}`,
    stagedPackageFile: `${stageDir}/Tickets.${spec.packageExtension}`,
  };
};

/** Build the `deno desktop` flags shared by local and release builds. */
export const desktopCompileArgs = (
  options: DesktopCompileOptions,
): string[] => [
  "desktop",
  "--no-check",
  "--frozen",
  ...(options.cachedOnly ? ["--cached-only"] : []),
  "--exclude-unused-npm",
  "--allow-env",
  "--allow-net",
  "--allow-read",
  "--allow-write",
  "--allow-sys",
  "--allow-ffi",
  "--include",
  "src/ui/static",
  "--icon",
  options.iconPath,
  ...(options.target ? ["--target", options.target] : []),
  "--output",
  options.outputPath,
  "src/desktop.ts",
];

const uint32Le = (value: number): readonly [number, number, number, number] => [
  value & 0xff,
  (value >>> 8) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 24) & 0xff,
];

const ICO_HEADER_BYTES = 22;

/** Wrap a 256x256 PNG payload inside a single-image Windows ICO container. */
export const wrapPngAsIco = (pngBytes: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array([
    0,
    0,
    1,
    0,
    1,
    0,
    0,
    0,
    0,
    0,
    1,
    0,
    32,
    0,
    ...uint32Le(pngBytes.byteLength),
    ...uint32Le(ICO_HEADER_BYTES),
    ...pngBytes,
  ]);
