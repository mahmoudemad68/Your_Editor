import { randomBytes } from "node:crypto";
import {
  createUuidV7,
  RefreshSession,
  type RefreshSessionRepository,
  type UserId,
} from "@editagent/domain";
import { type IssuedAccessToken, type SessionTokens } from "../application/session-tokens.js";

const DAY_MS = 24n * 60n * 60n * 1000n;

/**
 * Signs in without a password for tests and local proofs: stores a refresh
 * session and issues an access token for it. Nobody holds the refresh secret.
 * The account must already exist when the repository enforces it.
 */
export async function issueSessionAccess(
  tokens: SessionTokens,
  sessions: Pick<RefreshSessionRepository, "save">,
  actor: UserId,
  now: bigint,
): Promise<IssuedAccessToken & { readonly sessionId: string }> {
  const session = RefreshSession.issue(
    createUuidV7(Number(now), randomBytes(10)),
    actor,
    randomBytes(32).toString("hex"),
    now,
    now + DAY_MS,
  );
  await sessions.save(session);
  return { ...(await tokens.issueAccess(actor, session.id, now)), sessionId: session.id };
}
