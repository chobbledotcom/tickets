/**
 * The registry checks, each named the way its `check:` deno task names it:
 * the registry file it keeps, and the words its report and its merge-base
 * guard use. A count in a registry only falls.
 */

/** What one registry check keeps and says. */
export interface RegistryEntry {
  /** The registry file, from the repository root. */
  file: string;
  /** Where a reader finds the rule. */
  guide: string;
  /** What one finding of the check is called. */
  noun: string;
  /** The fix for an entry that rose above the merge base. */
  risenFix: string;
  /** What the check says when it finds nothing. */
  success: string;
  /** The fix for new entries that the branch does not pay for. */
  unfundedFix: string;
  /** What one count counts, e.g. `lines`. */
  unit: string;
}

/* jscpd:ignore-start -- static data, not code */
export const REGISTRIES = {
  "comment-ste": {
    file: "scripts/check-comments/ste-baseline.json",
    guide: '"Simplified Technical English" in AGENTS.md',
    noun: "comment-language",
    risenFix: "fix the comments that the branch added",
    success:
      "Every comment holds no comment-language finding above its recorded counts.",
    unfundedFix: "fix the comments, or free the same count in other files",
    unit: "findings",
  },
  "double-casts": {
    file: "scripts/check-double-casts/baseline.json",
    guide: '"Offensive Programming" in AGENTS.md',
    noun: "double-cast",
    risenFix: "remove the casts that the branch added",
    success:
      "No file casts through `unknown` beyond the count its baseline entry holds.",
    unfundedFix:
      "narrow or parse the value, or free the same count in other files",
    unit: "double casts",
  },
  "file-lengths": {
    file: "scripts/check-file-lengths/over-limit.json",
    guide: '"Keep code and test files under ~400 lines" in AGENTS.md',
    noun: "file-length",
    risenFix: "split the file",
    success:
      "Every source file sits at or under the limit its list holds it to.",
    unfundedFix: "split the file, or free the same count in other files",
    unit: "lines",
  },
  "single-assignment": {
    file: "scripts/check-single-assignment/counts.json",
    guide: '"Assign once, mutate nothing" in AGENTS.md',
    noun: "single-assignment",
    risenFix: "convert the sites that the branch added",
    success:
      "No source tree holds more unmarked mutation sites than its recorded count.",
    unfundedFix: "convert the sites",
    unit: "unmarked sites",
  },
  ste: {
    file: "scripts/check-ste/baseline.json",
    guide: 'the "Simplified Technical English" section of AGENTS.md',
    noun: "technical-english",
    risenFix: "fix the prose that the branch added",
    success:
      "Every policy document passes the simplified-technical-english checks.",
    unfundedFix: "fix the prose, or free the same count in other documents",
    unit: "findings",
  },
  "test-internals": {
    file: "scripts/check-test-internals/registry.json",
    guide: '"Keep tests on the public surface" in AGENTS.md',
    noun: "test-internals",
    risenFix: "remove the imports that the branch added",
    success: "No test file imports more src internals than its recorded count.",
    unfundedFix:
      "drive the app through the driver, or free the same count in other files",
    unit: "counted imports",
  },
} satisfies Record<string, RegistryEntry>;
/* jscpd:ignore-end */

/** The name of one registry check. */
export type RegistryName = keyof typeof REGISTRIES;

/** The command that records a fallen count in the registry of `name`. */
export const updateCommand = (name: RegistryName): string =>
  `deno task check:${name} --update`;
