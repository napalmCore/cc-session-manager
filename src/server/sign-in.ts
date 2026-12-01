import { randomBytes } from "node:crypto";

/**
 * The cookie secret and page key the dashboard signs in with. Both are random for each run and
 * never saved, so nothing taken from a browser while the tool is stopped works later (0034).
 */
export interface SignIn {
  secret: string;
  pageKey: string;
}

export interface SignInStore {
  current: () => SignIn;
  /** Sign out everywhere (FR-48): every cookie and page key from this run stops working. */
  rotate: () => void;
}

const fresh = (): SignIn => ({
  secret: randomBytes(32).toString("hex"),
  pageKey: randomBytes(32).toString("hex"),
});

export function createSignIn(): SignInStore {
  let record = fresh();
  return {
    current: () => record,
    rotate() {
      record = fresh();
    },
  };
}
