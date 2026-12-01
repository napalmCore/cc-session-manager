import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const FILE_NAME = "sign-in.json";
/** A sign-in lasts this long from the last sign-in link that was used (FR-48). */
export const SIGN_IN_MS = 30 * 24 * 60 * 60 * 1000;

const HEX_64 = /^[0-9a-f]{64}$/;

const recordSchema = z
  .object({
    version: z.literal(1),
    secret: z.string().regex(HEX_64),
    pageKey: z.string().regex(HEX_64),
    // When the last sign-in link was used, or when the record was made.
    renewedAt: z.number().int().nonnegative(),
  })
  .strict();
export type SignInRecord = z.infer<typeof recordSchema>;

/**
 * The cookie secret and page key the dashboard signs in with (FR-48). The file store keeps them
 * across restarts, so an installed app stays signed in; the memory store is per run, as before.
 */
export interface SignInStore {
  current: () => SignInRecord;
  /** When the current sign-in stops working. */
  expiresAt: () => number;
  /** A sign-in link was used: the sign-in lasts another full period. */
  renew: () => void;
  /** Sign out everywhere: every cookie and page key stops working. */
  rotate: () => void;
}

const fresh = (now: number): SignInRecord => ({
  version: 1,
  secret: randomBytes(32).toString("hex"),
  pageKey: randomBytes(32).toString("hex"),
  renewedAt: now,
});

export function signInPath(directory: string): string {
  return join(directory, FILE_NAME);
}

/** The saved sign-in, or null if there's none, it can't be read, or it's expired. */
export function readSignIn(
  directory: string,
  now: number,
): SignInRecord | null {
  try {
    const parsed = recordSchema.safeParse(
      JSON.parse(readFileSync(signInPath(directory), "utf8")),
    );
    if (!parsed.success) return null;
    const age = now - parsed.data.renewedAt;
    // A clock that went back more than a minute can't be trusted to time the sign-in.
    if (age >= SIGN_IN_MS || age < -60_000) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

/** Written to a private temporary file and renamed, so a half-written file is never read. */
function writeSignIn(directory: string, record: SignInRecord): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const target = signInPath(directory);
  const temporary = `${target}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(record), {
      flag: "wx",
      mode: 0o600,
    });
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** --reset-sign-in: the next start makes a new secret and page key. */
export function resetSignIn(directory: string): void {
  rmSync(signInPath(directory), { force: true });
}

export function memorySignIn(now: () => number = Date.now): SignInStore {
  let record = fresh(now());
  return {
    current: () => record,
    expiresAt: () => record.renewedAt + SIGN_IN_MS,
    renew() {
      record = { ...record, renewedAt: now() };
    },
    rotate() {
      record = fresh(now());
    },
  };
}

/**
 * Keeps the sign-in in the data folder. If it can't be written, it still works for this run,
 * and onWriteError says why, so the dashboard never fails to start over it.
 */
export function fileSignIn(
  directory: string,
  onWriteError: (message: string) => void,
  now: () => number = Date.now,
): SignInStore {
  let record = readSignIn(directory, now());
  const save = (next: SignInRecord) => {
    record = next;
    try {
      writeSignIn(directory, next);
    } catch {
      onWriteError(
        `Couldn't save the sign-in in ${directory}, so it will end when the tool stops.`,
      );
    }
  };
  if (record === null) save(fresh(now()));
  const live = () => {
    // A sign-in that ran out while the tool was running is replaced, so its cookie stops working.
    if (record === null || now() - record.renewedAt >= SIGN_IN_MS) {
      save(fresh(now()));
    }
    return record as SignInRecord;
  };
  return {
    current: live,
    expiresAt: () => live().renewedAt + SIGN_IN_MS,
    renew() {
      save({ ...live(), renewedAt: now() });
    },
    rotate() {
      save(fresh(now()));
    },
  };
}
