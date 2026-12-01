import type { SessionView } from "./protocol.js";

/**
 * What a session is called (FR-3, 0033): a title from its transcript, which is one the user set
 * or else Claude Code's generated one, then the name Claude Code lists. Undefined when it has
 * neither, so each place can say "unnamed" in its own words.
 */
export function sessionName(
  session: Pick<SessionView, "title" | "name">,
): string | undefined {
  if (session.title !== undefined && session.title !== "") return session.title;
  if (session.name !== undefined && session.name !== "") return session.name;
  return undefined;
}
