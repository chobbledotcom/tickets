import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, describe, it as test } from "@std/testing/bdd";
import { spy, stub } from "@std/testing/mock";
import { getPbkdf2Iterations, hashPassword } from "#crypto/hashing.ts";
import { generateDataKey } from "#crypto/keys.ts";
import type { WrappedKey } from "#crypto/sealed.ts";
import { enableQueryLog } from "#db/query-log.ts";
import { getQueryLog } from "#db/query-log-read.ts";
import { settings } from "#db/settings.ts";
import {
  createUser,
  decryptAdminLevel,
  decryptUsername,
  getUserByUsername,
  invalidateUsersCache,
  verifyUserPassword,
} from "#db/users.ts";
import {
  resetEffectiveDomain,
  setEffectiveDomainForTest,
} from "#shared/config.ts";
import { ErrorCode } from "#shared/logger.ts";
import {
  createActivatedSuperuser,
  generateSuperuserPassword,
  getAdminEmailAddress,
  getSuperuserState,
  getSuperuserUsername,
  sendSuperuserCredentialsEmail,
} from "#shared/superuser.ts";
import { times } from "#test-utils/arrays.ts";
import { expectExcludesAll } from "#test-utils/assertions/absent.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { validEmail } from "#test-utils/email.ts";
import { type EnvScope, withEnv } from "#test-utils/env.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { withRandomBytes } from "#test-utils/random.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const ADMIN_EMAIL_ADDRESS = "admin@example.com";

const availableState = (
  email = ADMIN_EMAIL_ADDRESS,
  overrides: Record<string, unknown> = {},
) => {
  const normalized = email.toLowerCase();
  return {
    activated: false,
    available: true,
    choice: "",
    email: validEmail(normalized),
    userExists: false,
    username: normalized.split("@")[0]!,
    ...overrides,
  };
};

const expectAdminState = async (overrides: Record<string, unknown> = {}) => {
  expect(await getSuperuserState()).toEqual(
    availableState(ADMIN_EMAIL_ADDRESS, overrides),
  );
};

const useAdminEmailEnv = () => {
  let env: EnvScope | undefined;
  afterEach(() => {
    env?.dispose();
  });
  return (adminEmailAddress: string | undefined): void => {
    env?.dispose();
    env = withEnv({ ADMIN_EMAIL_ADDRESS: adminEmailAddress });
  };
};

const createOwnerUser = async (
  wrappedDataKey: WrappedKey | null,
  password: string,
): Promise<void> => {
  await createUser(
    "admin",
    password === "" ? "" : await hashPassword(password),
    wrappedDataKey,
    "owner",
  );
};

const withQueryLog = <T>(body: () => T | Promise<T>): Promise<T> =>
  withRequestContext(async () => {
    enableQueryLog();
    return await body();
  });

const expectLoggedStateRead = async (): Promise<void> => {
  await getSuperuserState();
  expect(getQueryLog().length).toBeGreaterThan(0);
};

const createActivatedAdmin = async (password: string) => {
  const dataKey = await generateDataKey();
  const user = await createActivatedSuperuser({
    dataKey,
    password,
    username: "admin",
  });
  return { dataKey, user };
};

describe("getAdminEmailAddress", () => {
  const setAdminEmail = useAdminEmailEnv();

  const EMAIL_CASES: readonly [string, string | undefined, string | null][] = [
    ["unset", undefined, null],
    ["empty string", "", null],
    ["whitespace-only", "   ", null],
    ["trimmed whitespace", "  admin@example.com  ", ADMIN_EMAIL_ADDRESS],
    ["already trimmed", ADMIN_EMAIL_ADDRESS, ADMIN_EMAIL_ADDRESS],
    ["uppercase normalized", "Admin@Example.com", ADMIN_EMAIL_ADDRESS],
    ["multiple @ signs", "a@b@c.com", null],
    ["missing local part", "@example.com", null],
    ["missing domain", "admin@", null],
    ["subdomain", "my.admin@sub.example.co.uk", "my.admin@sub.example.co.uk"],
  ];

  for (const [label, configured, expected] of EMAIL_CASES) {
    test(`handles ${label}`, () => {
      setAdminEmail(configured);
      expect(getAdminEmailAddress()).toBe(expected);
    });
  }

  test("returns null and logs error when value lacks an @ sign", () => {
    setAdminEmail("not-an-email");
    using errorStub = stub(console, "error", () => {});
    expect(getAdminEmailAddress()).toBeNull();
    expect(errorStub.calls.map((c) => String(c.args[0]))).toEqual([
      `[Error] ${ErrorCode.DATA_INVALID} detail="ADMIN_EMAIL_ADDRESS is not a valid email: not-an-email"`,
    ]);
  });
});

describe("getSuperuserUsername", () => {
  const longest = `a${"b".repeat(63)}`;
  const USERNAME_CASES: readonly [string, string, string | null][] = [
    ["lowercased local part", "MyUsername@example.com", "myusername"],
    ["already lowercase", ADMIN_EMAIL_ADDRESS, "admin"],
    ["one-character local part", "a@example.com", "a"],
    ["two-character local part", "ab@example.com", "ab"],
    ["64-character local part", `${longest}@example.com`, longest],
    ["65-character local part", `${"a".repeat(65)}@example.com`, null],
    ["251-character local part", `${"a".repeat(251)}@example.com`, null],
    ["local part with dot", "john.doe@example.com", null],
    ["local part with plus", "user+tag@example.com", null],
    ["local part with hyphens", "my-admin@example.com", "my-admin"],
    ["local part with underscores", "my_admin@example.com", "my_admin"],
    ["local part with digits", "admin123@example.com", "admin123"],
    ["local part starting with hyphen", "-admin@example.com", null],
    ["local part starting with underscore", "_admin@example.com", null],
  ];

  for (const [label, emailAddress, expected] of USERNAME_CASES) {
    test(`handles ${label}`, () => {
      expect(getSuperuserUsername(validEmail(emailAddress))).toBe(expected);
    });
  }
});

describeWithEnv("getSuperuserState", { db: true }, () => {
  const setAdminEmail = useAdminEmailEnv();

  const UNAVAILABLE_CASES: readonly [
    string,
    string | undefined,
    "missing-env" | "invalid-env" | "invalid-username",
  ][] = [
    ["ADMIN_EMAIL_ADDRESS is unset", undefined, "missing-env"],
    [
      "ADMIN_EMAIL_ADDRESS fails email validation",
      "not-an-email",
      "invalid-env",
    ],
    [
      "derived username is too long",
      `${"a".repeat(65)}@example.com`,
      "invalid-username",
    ],
    ["local part contains dots", "john.doe@example.com", "invalid-username"],
  ];

  for (const [label, email, reason] of UNAVAILABLE_CASES) {
    test(`returns unavailable (${reason}) when ${label}`, async () => {
      setAdminEmail(email);
      expect(await getSuperuserState()).toEqual({ available: false, reason });
    });
  }

  test("returns available state when user does not exist", async () => {
    setAdminEmail(ADMIN_EMAIL_ADDRESS);
    await expectAdminState();
  });

  test("calls getUserByUsername with the lowercased derived username", async () => {
    setAdminEmail("Admin@example.com");
    expect(await getSuperuserState()).toEqual(
      availableState("Admin@example.com"),
    );
  });

  test("returns userExists:true, activated:true, choice:'enabled' when activated", async () => {
    setAdminEmail(ADMIN_EMAIL_ADDRESS);
    await createOwnerUser("wrapped-key-bytes" as WrappedKey, "password123");
    settings.setForTest({ superuser_choice: "enabled" });
    await expectAdminState({
      activated: true,
      choice: "enabled",
      userExists: true,
    });
  });

  test("returns userExists:true, activated:false when wrapped_data_key is null", async () => {
    setAdminEmail(ADMIN_EMAIL_ADDRESS);
    await createOwnerUser(null, "");
    await expectAdminState({ userExists: true });
  });

  test("returns choice:'self-managed' when owner previously chose self-managed", async () => {
    setAdminEmail(ADMIN_EMAIL_ADDRESS);
    settings.setForTest({ superuser_choice: "self-managed" });
    await expectAdminState({ choice: "self-managed" });
  });

  test("returns unavailable when ADMIN_EMAIL_ADDRESS is unset even if choice persisted", async () => {
    setAdminEmail(undefined);
    settings.setForTest({ superuser_choice: "enabled" });
    expect(await getSuperuserState()).toEqual({
      available: false,
      reason: "missing-env",
    });
  });
});

describeWithEnv("getSuperuserState account lookup", { db: true }, () => {
  const setAdminEmail = useAdminEmailEnv();
  const withAdmin = <T>(body: () => T): T => {
    setAdminEmail(ADMIN_EMAIL_ADDRESS);
    return body();
  };
  const withAdminLog = (body: () => Promise<void>) =>
    withAdmin(() => withQueryLog(body));
  const hasLookup = () =>
    getQueryLog().some((q) => q.sql.includes("username_index IN"));

  test("resolves the superuser by blind index, never scanning the whole users table", () =>
    withAdminLog(async () => {
      await getSuperuserState();
      const sql = getQueryLog().map((q) => q.sql);
      expect(hasLookup()).toBe(true);
      expect(sql.some((s) => /FROM users\s+ORDER BY id ASC/.test(s))).toBe(
        false,
      );
    }));

  test("caches the account state so a repeat read issues no query", () =>
    withAdminLog(async () => {
      await expectLoggedStateRead();
      enableQueryLog();
      await getSuperuserState();
      expect(getQueryLog().length).toBe(0);
    }));

  test("keeps the cached account state warm as time passes", () =>
    withAdminLog(async () => {
      const base = Date.now();
      let offset = 0;
      using _clock = stub(Date, "now", () => base + offset);
      await expectLoggedStateRead();
      enableQueryLog();
      offset = 1_000;
      await getSuperuserState();
      expect(getQueryLog().length).toBe(0);
    }));

  test("re-queries after a user write invalidates the cache", () =>
    withAdmin(async () => {
      expect((await getSuperuserState()).available).toBe(true);
      expect(await getUserByUsername("admin")).toBeNull();
      await createOwnerUser("wrapped" as WrappedKey, "pw");
      await expectAdminState({ activated: true, userExists: true });
    }));

  test("a manual users-cache invalidation also clears the cached account state", () =>
    withAdmin(async () => {
      await getSuperuserState();
      invalidateUsersCache();
      await withQueryLog(() => expectLoggedStateRead());
    }));

  test("discards a lookup that a concurrent user write raced, never caching stale state", () =>
    withAdmin(async () => {
      const inflight = getSuperuserState();
      invalidateUsersCache();
      await inflight;
      await withQueryLog(async () => {
        await getSuperuserState();
        expect(hasLookup()).toBe(true);
      });
    }));
});

describe("generateSuperuserPassword", () => {
  const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

  test("returns default length 12, requested lengths, and boundary lengths 0 and 1", () => {
    expect(generateSuperuserPassword().length).toBe(12);
    expect(generateSuperuserPassword(20).length).toBe(20);
    expect(generateSuperuserPassword(0)).toBe("");
    const one = generateSuperuserPassword(1);
    expect(one.length).toBe(1);
    assertStringIncludes(ALPHABET, one);
  });

  test("uses only unambiguous alphanumeric characters from the expected alphabet", () => {
    for (const pw of times(100)(() => generateSuperuserPassword(20))) {
      expectExcludesAll(pw, ["0", "O", "I", "l", "1"]);
      expect(pw).toMatch(/^[A-Za-z0-9]+$/);
      for (const c of pw) assertStringIncludes(ALPHABET, c);
    }
  });

  test("accepts the highest byte below and rejects bytes at/above the unbiased threshold", () => {
    withRandomBytes([227, 0])(() => {
      expect(generateSuperuserPassword(1)).toBe(ALPHABET[ALPHABET.length - 1]);
    });
    withRandomBytes([229, 0])(() => {
      expect(generateSuperuserPassword(1)).toBe(ALPHABET[0]);
    });
  });

  test("uses Web Crypto API (crypto.getRandomValues), not Math.random", () => {
    using spyCrypto = spy(crypto, "getRandomValues");
    generateSuperuserPassword();
    expect(spyCrypto.calls.length).toBeGreaterThan(0);
  });

  const DRAWS_ALLOWED = 100;
  const stubDraws = (byteForDraw: (draw: number) => number) => {
    let draws = 0;
    return stub(
      crypto,
      "getRandomValues",
      <A extends ArrayBufferView | null>(array: A): A => {
        draws++;
        if (array instanceof Uint8Array) array.fill(byteForDraw(draws));
        return array;
      },
    );
  };

  test("uses every draw it is allowed before building the password", () => {
    using stubbed = stubDraws((n) => (n < DRAWS_ALLOWED ? 255 : 0));
    expect(generateSuperuserPassword(12).length).toBe(12);
    expect(stubbed.calls).toHaveLength(DRAWS_ALLOWED);
  });

  test("randomness that never yields a usable byte fails after its last draw", () => {
    using stubbed = stubDraws(() => 255);
    expect(() => generateSuperuserPassword(12)).toThrow(
      "Could not draw enough random characters for a password",
    );
    expect(stubbed.calls).toHaveLength(DRAWS_ALLOWED);
  });
});

describeWithEnv("createActivatedSuperuser", { db: true }, () => {
  test("creates an owner user with wrapped data key and no invite fields", async () => {
    const { user } = await createActivatedAdmin("pass1234abcd");
    expect(await decryptUsername(user)).toBe("admin");
    expect(await decryptAdminLevel(user)).toBe("owner");
    expect(user.kekVersion).toBe(2);
    expect(user.inviteCodeHash).toBeNull();
    expect(user.inviteExpiry).toBeNull();
    expect(user.inviteWrappedDataKey).toBeNull();
    expect(user.wrappedDataKey).toMatch(/^wk:1:[^:]+:[^:]+$/);
  });

  test("created user's password can be verified with the raw password", async () => {
    await createActivatedAdmin("mysecretpw");
    const fetchedUser = await getUserByUsername("admin");
    expect(fetchedUser?.kekVersion).toBe(2);
    expect(await verifyUserPassword(fetchedUser!, "mysecretpw")).toMatch(
      new RegExp(`^pbkdf2:${getPbkdf2Iterations()}:[^:]+:[^:]+$`),
    );
    expect(await verifyUserPassword(fetchedUser!, "wrong-password")).toBeNull();
  });

  test("fails when username is already taken", async () => {
    const { dataKey } = await createActivatedAdmin("pw1");
    await expect(
      createActivatedSuperuser({ dataKey, password: "pw2", username: "admin" }),
    ).rejects.toThrow();
  });
});

describe("sendSuperuserCredentialsEmail", () => {
  const EMAIL_CONFIG = {
    apiKey: "test",
    fromAddress: validEmail("from@test.com"),
    provider: "resend" as const,
  };
  const RECIPIENT = {
    email: validEmail("admin@example.com"),
    password: "a1b2c3d4e5f6",
    username: "myadmin",
  };

  const sendAndCapture = async (overrides: Partial<typeof RECIPIENT> = {}) => {
    using fetchStub = stubFetch(new Response());
    const result = await sendSuperuserCredentialsEmail(EMAIL_CONFIG, {
      ...RECIPIENT,
      ...overrides,
    });
    const [, init] = fetchStub.calls[0]!.args as [string, RequestInit];
    return {
      body: JSON.parse(init.body as string) as Record<string, unknown>,
      callCount: fetchStub.calls.length,
      result,
    };
  };

  test("calls sendEmail with structured message, credentials, intro, and security warning", async () => {
    const { result, callCount, body } = await sendAndCapture();
    expect(result).toBe(true);
    expect(callCount).toBe(1);
    expect(body.to).toEqual(["admin@example.com"]);
    expect(body.subject).toBe("Superuser account enabled");
    for (const part of [
      "myadmin",
      "a1b2c3d4e5f6",
      "A superuser account has been enabled for this ticket platform.",
      "Store this password securely",
      "decrypt attendee data",
    ]) {
      assertStringIncludes(String(body.text), part);
    }
    assertStringIncludes(String(body.html), "myadmin");
    assertStringIncludes(String(body.html), "a1b2c3d4e5f6");
  });

  test("email text body uses getEffectiveDomain and resets back to localhost", async () => {
    setEffectiveDomainForTest("example.com");
    try {
      const { body } = await sendAndCapture();
      assertStringIncludes(String(body.text), "https://example.com/admin/");
    } finally {
      resetEffectiveDomain();
    }
    const { body } = await sendAndCapture();
    assertStringIncludes(String(body.text), "https://localhost/admin/");
  });

  test("email HTML body escapes apostrophes in username and special characters in password", async () => {
    const { body: uBody } = await sendAndCapture({ username: "o'brien" });
    assertStringIncludes(String(uBody.html), "o&#39;brien");
    assert(!String(uBody.html).includes("o'brien"));

    const { body: pBody } = await sendAndCapture({ password: "abc<foo>&bar" });
    assertStringIncludes(String(pBody.html), "&lt;");
    assertStringIncludes(String(pBody.html), "&amp;");
    assert(!String(pBody.html).includes("abc<foo>"));
  });

  test("returns true for 2xx statuses and false otherwise", async () => {
    for (const status of [200, 201, 299, 300, 400, 500]) {
      using _fetch = stubFetch(new Response(null, { status }));
      expect(await sendSuperuserCredentialsEmail(EMAIL_CONFIG, RECIPIENT)).toBe(
        status < 300,
      );
    }
  });

  test("does not log the password", async () => {
    using logSpy = spy(console, "log");
    using errSpy = spy(console, "error");
    using _fetch = stubFetch(new Response());
    await sendSuperuserCredentialsEmail(EMAIL_CONFIG, RECIPIENT);
    const allArgs = [...logSpy.calls, ...errSpy.calls].flatMap((c) => c.args);
    expect(allArgs.some((a) => String(a).includes("a1b2c3d4e5f6"))).toBe(false);
  });
});
