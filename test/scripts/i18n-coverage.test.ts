import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  EXTRA_SCAN_FILES,
  flashLiterals,
  isTsModule,
  leftoverLiterals,
  T_CALL,
  TEMPLATES_DIR,
} from "#scripts/check-i18n/rules.ts";
import { keyReferences, unreferencedKeys } from "#scripts/check-i18n/unused.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";
import { walkSourceFiles } from "#test-utils/walk-src.ts";

/**
 * Codebase-level i18n coverage, verified in three directions:
 *   forward  — every t("key") reference in the source resolves to a real
 *              locale key (no typos / dangling references);
 *   backward — no user-facing string is left hard-coded in a scanned source
 *              file (everything goes through t());
 *   unused   — every locale key has a reference in the source.
 *              scripts/check-i18n/unused.ts holds the rule and says what
 *              counts as a reference.
 *
 * The per-string detection lives in scripts/check-i18n/rules.ts, which the
 * grader's i18n_catalog check shares. This file owns the tree-wide scans:
 * the forward key resolution, the reviewed prose that
 * must stay catalog-backed, and the backward scan.
 *
 * The backward scan covers JSX templates (.tsx) AND the .ts modules that hold
 * field/copy definitions (e.g. fields/*.ts, email/defaults.ts) plus the shared
 * form framework — places where hard-coded labels used to slip through because
 * the scan only looked at .tsx text/attributes.
 */

const messages = await allEnglishMessages();

const SRC_DIR = "src";

/** The files the backward scan covers: every .ts/.tsx under templates plus the
 * explicit extra copy-bearing modules. */
const scanTargets = (): string[] => [
  ...walkSourceFiles(TEMPLATES_DIR, [".ts", ".tsx"]),
  ...EXTRA_SCAN_FILES,
];

const missingMessageReferences = (file: string): string[] => {
  const missing: string[] = [];
  const src = Deno.readTextFileSync(file);
  for (const match of src.matchAll(T_CALL)) {
    const key = match[2]!;
    if (key.includes("${") || key.includes("{")) continue;
    if (!(key in messages)) missing.push(`${file}: t("${key}")`);
  }
  return missing;
};

describe("i18n coverage", () => {
  test('forward: every t("key") in the source resolves to a locale key', () => {
    const missing = walkSourceFiles(SRC_DIR, [".ts", ".tsx"]).flatMap(
      missingMessageReferences,
    );
    expect(missing).toEqual([]);
  });

  test("reviewed template prose stays catalog-backed", () => {
    const missing: string[] = [];
    const REQUIRED_TEMPLATE_KEYS = new Map<string, readonly string[]>([
      [
        "src/ui/templates/setup.tsx",
        [
          "setup.agreement.controller_text",
          "setup.agreement.processor_text",
          "setup.agreement.encrypted_text",
          "setup.agreement.responsibilities_text",
          "setup.agreement.breach_text",
          "setup.agreement.deletion_text",
          "setup.agreement.password_warning",
        ],
      ],
      ["src/ui/templates/admin/guide.tsx", ["guide.search_hint"]],
    ]);
    for (const [file, requiredKeys] of REQUIRED_TEMPLATE_KEYS) {
      const referencedKeys = new Set(
        Array.from(
          Deno.readTextFileSync(file).matchAll(T_CALL),
          (match) => match[2],
        ),
      );
      for (const key of requiredKeys) {
        if (!referencedKeys.has(key)) missing.push(`${file}: t("${key}")`);
      }
    }
    expect(missing).toEqual([]);
  });

  test("backward: no hard-coded user-facing strings in scanned files", () => {
    const offenders: string[] = [];
    for (const file of scanTargets()) {
      const hits = leftoverLiterals(
        Deno.readTextFileSync(file),
        isTsModule(file),
      );
      if (hits.length > 0) {
        offenders.push(
          `${file}: ${hits.length} hard-coded — wire with t(): ${hits
            .slice(0, 3)
            .join("; ")}`,
        );
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("unused locale keys", () => {
  test("every locale key has a reference in the source", () => {
    // A key that only a test names has no reader, so the scan leaves test/
    // out.
    const sources = [
      ...walkSourceFiles(SRC_DIR, [".ts", ".tsx"]),
      ...walkSourceFiles("cli", [".ts"]),
    ].filter((file) => !file.startsWith("src/locales/"));
    const references = keyReferences(
      sources.map((file) => Deno.readTextFileSync(file)),
    );
    // Fix: delete the key from src/locales/en, or add the code that reads it.
    expect(unreferencedKeys(Object.keys(messages), references)).toEqual([]);
  });
});

describe("flash messages", () => {
  test("backward: no hard-coded flash messages under src/features/", () => {
    const offenders = walkSourceFiles("src/features", [".ts", ".tsx"]).flatMap(
      (file) => flashLiterals(Deno.readTextFileSync(file)),
    );
    expect(offenders).toEqual([]);
  });
});
