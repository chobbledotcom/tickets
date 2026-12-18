import { filter, map, sort, unique } from "#fp";
import { inProjectFolders, relativeToProject } from "#scripts/path.ts";
import { isSpecFeature } from "#scripts/specs/paths.ts";

export interface SourceTestTarget {
  directTestFiles: string[];
  sourceFile: string;
}

export interface MutationTestMap {
  integrationTestFiles: string[];
  specTestFiles: string[];
  targets: SourceTestTarget[];
}

const isTestFile = (path: string): boolean => /\.test\.tsx?$/.test(path);

/** The black-box tree: tests that know the app only through the driver. */
const isBlackboxFolder = inProjectFolders(["test/blackbox"]);

/** A black-box test file. The folder also holds the driver and its seeding
 * helpers, which are not tests. */
const isBlackboxTest = (path: string): boolean =>
  isBlackboxFolder(path) && isTestFile(path);

/** An acceptance test that can stand in for a mirrored direct test. */
const isAcceptanceTest = (path: string): boolean =>
  isBlackboxTest(path) || isSpecFeature(path);

const isIntegrationTest = (path: string): boolean =>
  isBlackboxFolder(path) ||
  isSpecFeature(path) ||
  inProjectFolders(["test/e2e", "test/integration"])(path);
const isMigrationSource = inProjectFolders(["src/shared/db/migrations"]);
const isMigrationRestoreFolder = inProjectFolders([
  "test/integration/db/migration-restore",
]);
const isMigrationRestoreTest = (path: string): boolean =>
  isMigrationRestoreFolder(path) && isTestFile(path);

/** Where a source's tests live: `src/a/b.ts` mirrors to `test/a/b`, and a file
 *  in any other top-level folder (`scripts/`, `cli/`) mirrors to the same path
 *  under `test/`, so the repo's own tooling can be mutation-tested too. */
const testPrefix = (sourceFile: string): string => {
  const withoutExtension = relativeToProject(sourceFile).replace(
    /\.(?:ts|tsx)$/,
    "",
  );
  return withoutExtension.startsWith("src/")
    ? withoutExtension.replace(/^src\//, "test/")
    : `test/${withoutExtension}`;
};

const ownsTest = (prefix: string, testFile: string): boolean => {
  const base = relativeToProject(testFile).replace(/\.test\.(?:ts|tsx)$/, "");
  return base === prefix || base.startsWith(`${prefix}/`);
};

/** Select every direct test for the changed sources, plus broad integration
 * tests changed on this branch. Changed database migrations select the
 * migration-restore suite, which exercises the full chain and restore contract.
 *
 * Selection is by the mirror path alone: a source whose test sits elsewhere is
 * reported as missing its direct suite (see `requireDirectMutationTests`) so
 * the test gets moved, rather than quietly running whatever reaches the source
 * through a shared helper. Every black-box test and every Cucumber Feature is
 * selected too: black-box tests run in the integration stage and Features run
 * in the later spec stage, so they only run for a mutant that earlier stages
 * miss. */
export const selectMutationTests = (
  sourceFiles: string[],
  allTestFiles: string[],
  changedTestFiles: string[],
): string[] => {
  const prefixes = map(testPrefix)(sourceFiles);
  const direct = filter(
    (testFile: string) =>
      !isIntegrationTest(testFile) &&
      prefixes.some((prefix) => ownsTest(prefix, testFile)),
  )(allTestFiles);
  const changedIntegration = filter(isIntegrationTest)(changedTestFiles);
  const acceptance = filter(isAcceptanceTest)(allTestFiles);
  const migrationRestore = sourceFiles.some(isMigrationSource)
    ? filter(isMigrationRestoreTest)(allTestFiles)
    : [];
  return unique([
    ...direct,
    ...changedIntegration,
    ...acceptance,
    ...migrationRestore,
  ]);
};

interface OwnedTest {
  owner: string | null;
  testFile: string;
}

const chooseTestFiles =
  (keep: (test: OwnedTest) => boolean) =>
  (tests: OwnedTest[]): string[] =>
    map(({ testFile }: OwnedTest) => testFile)(filter(keep)(tests));

/** The mirror prefix that owns `testFile`, or null when no prefix does. The
 *  longest (most specific) match wins. */
const mirrorOwnerOrNull = (
  prefixes: string[],
  testFile: string,
): string | null =>
  sort((a: string, b: string) => b.length - a.length)(
    filter((prefix: string) => ownsTest(prefix, testFile))(prefixes),
  )[0] ?? null;

const ownedTest =
  (prefixes: string[]) =>
  (testFile: string): OwnedTest => ({
    owner: isIntegrationTest(testFile)
      ? null
      : mirrorOwnerOrNull(prefixes, testFile),
    testFile,
  });

/** Pair selected sources with their mirrored tests. Only explicit
 * integration/e2e/Cucumber paths may remain unmatched. Database migrations
 * treat the migration-restore suite as direct tests so their mutants run
 * against the chain and restore harness before falling back to black-box tests. */
export const buildMutationTestMap = (
  sourceFiles: string[],
  testFiles: string[],
): MutationTestMap => {
  const sources = unique(sourceFiles);
  const tests = unique(testFiles);
  const prefixes = map(testPrefix)(sources);
  const ownedTests = map(ownedTest(prefixes))(tests);
  const misplaced = chooseTestFiles(
    ({ owner, testFile }) => owner === null && !isIntegrationTest(testFile),
  )(ownedTests);
  if (misplaced.length > 0) {
    throw new Error(
      "Mutation tests must mirror a selected source, be Cucumber Features under specs/, " +
        `or live under test/blackbox/, test/integration/, or test/e2e/:\n${map(relativeToProject)(misplaced).join("\n")}`,
    );
  }
  const hasMigrationSource = sources.some(isMigrationSource);
  const migrationRestoreTests = hasMigrationSource
    ? filter(isMigrationRestoreTest)(tests)
    : [];
  return {
    integrationTestFiles: chooseTestFiles(
      ({ testFile }) =>
        isIntegrationTest(testFile) &&
        !isSpecFeature(testFile) &&
        !(hasMigrationSource && isMigrationRestoreTest(testFile)),
    )(ownedTests),
    specTestFiles: chooseTestFiles(({ testFile }) => isSpecFeature(testFile))(
      ownedTests,
    ),
    targets: map((sourceFile: string) => ({
      directTestFiles: unique([
        ...chooseTestFiles(({ owner }) => owner === testPrefix(sourceFile))(
          ownedTests,
        ),
        ...(isMigrationSource(sourceFile) ? migrationRestoreTests : []),
      ]),
      sourceFile,
    }))(sources),
  };
};

/** The acceptance tests (black-box tests and Cucumber Features) of a test map. */
export const acceptanceTestsOf = (map: MutationTestMap): string[] => [
  ...filter(isBlackboxTest)(map.integrationTestFiles),
  ...map.specTestFiles,
];

/** A source with mutants needs a mirror test, or acceptance tests (black-box
 * tests or Cucumber Features). A source that only acceptance tests cover must
 * have every mutant killed by them: the run fails on a survivor, as it does for
 * any other source. */
export const requireDirectMutationTests = (
  sourceFile: string,
  mutantCount: number,
  directTestFiles: string[],
  acceptanceTestFiles: string[],
): void => {
  if (
    mutantCount === 0 ||
    directTestFiles.length > 0 ||
    acceptanceTestFiles.length > 0
  ) {
    return;
  }
  throw new Error(
    `No direct test mirrors ${relativeToProject(sourceFile)}. ` +
      "Move its test to the matching path under test/, or cover it in test/blackbox/ or specs/.",
  );
};

/** Pair the sweep's sources with the direct tests that mirror them. Only
 * tests a source mirrors may enter, so an unrelated test file cannot fail
 * the strict map before the sweep starts. */
export const directTestMapFor = (
  sourceFiles: string[],
  allTestFiles: string[],
): Map<string, string[]> =>
  new Map(
    buildMutationTestMap(
      sourceFiles,
      selectMutationTests(sourceFiles, allTestFiles, []),
    ).targets.map((target) => [target.sourceFile, target.directTestFiles]),
  );
