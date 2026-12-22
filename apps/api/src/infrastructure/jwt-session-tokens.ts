import { type UserId, userId, uuidV7 } from "@editagent/domain";
import { jwtVerify, SignJWT } from "jose";
import {
  type AccessGrant,
  type IssuedAccessToken,
  type SessionTokens,
} from "../application/session-tokens.js";

const ACCESS_TTL_SECONDS = 15 * 60;

/**
 * HS256 access tokens. The signing key comes from configuration, not from source.
 * `sid` names the refresh session. A token without a valid `sid`, including one
 * issued before the claim existed, does not verify.
 */
export class JwtSessionTokens implements SessionTokens {
  private readonly key: Uint8Array;

  constructor(secret: string) {
    this.key = new TextEncoder().encode(secret);
  }

  async issueAccess(actor: UserId, sessionId: string, now: bigint): Promise<IssuedAccessToken> {
    const issuedAt = Math.floor(Number(now) / 1000);
    const expiresAtSeconds = issuedAt + ACCESS_TTL_SECONDS;
    const token = await new SignJWT({ sid: sessionId })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(actor)
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAtSeconds)
      .sign(this.key);
    return { token, expiresAt: BigInt(expiresAtSeconds) * 1000n };
  }

  async verifyAccess(token: string, now: bigint): Promise<AccessGrant | null> {
    try {
      const verified = await jwtVerify(token, this.key, {
        algorithms: ["HS256"],
        currentDate: new Date(Number(now)),
      });
      const { sub, sid } = verified.payload;
      if (sub === undefined || typeof sid !== "string") {
        return null;
      }
      return { userId: userId(sub), sessionId: uuidV7(sid) };
    } catch {
      return null;
    }
  }
}
