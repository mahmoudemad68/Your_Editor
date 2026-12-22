import { type UserId } from "@editagent/domain";

export interface IssuedAccessToken {
  readonly token: string;
  readonly expiresAt: bigint;
}

/** What a verified access token names: the account and the refresh session it was issued for. */
export interface AccessGrant {
  readonly userId: UserId;
  readonly sessionId: string;
}

/** Signs and checks short-lived access tokens. The raw refresh secret is not a JWT. */
export interface SessionTokens {
  issueAccess(userId: UserId, sessionId: string, now: bigint): Promise<IssuedAccessToken>;
  /**
   * Checks signature, expiry and claims only. It does not know about sign-out;
   * request authentication goes through VerifyAccess.
   */
  verifyAccess(token: string, now: bigint): Promise<AccessGrant | null>;
}
