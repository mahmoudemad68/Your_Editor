import { ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import { type UserId } from "@editagent/domain";
import { type AccessGrant } from "../application/session-tokens.js";

const ACTOR_USER_ID = Symbol("editagent.actorUserId");
const ACCESS_GRANT = Symbol("editagent.accessGrant");
const SESSION_CHECK = Symbol("editagent.sessionCheck");
const AUTHENTICATION_UNAVAILABLE = Symbol("editagent.authenticationUnavailable");

export function bindSessionCheck(request: object, check: () => Promise<boolean>): void {
  Object.defineProperty(request, SESSION_CHECK, { value: check });
}

/**
 * Repeats request authentication against current state: the token has not
 * expired and its session was not signed out or revoked. Streams call it before
 * they write. It is false when nothing was bound.
 */
export async function sessionStillValid(request: object): Promise<boolean> {
  const check = (request as { [SESSION_CHECK]?: () => Promise<boolean> })[SESSION_CHECK];
  return check === undefined ? false : check();
}

/**
 * Authentication boundary for Project commands.
 * Request authentication calls bindActor only after an access token verifies.
 * This module does not read a user id from the body or from a request header.
 */
export function bindActor(request: object, actorUserId: UserId): void {
  Object.defineProperty(request, ACTOR_USER_ID, { value: actorUserId });
}

export function bindAccess(request: object, grant: AccessGrant): void {
  bindActor(request, grant.userId);
  Object.defineProperty(request, ACCESS_GRANT, { value: grant });
}

/** The token verified but its session could not be looked up. */
export function bindAuthenticationUnavailable(request: object): void {
  Object.defineProperty(request, AUTHENTICATION_UNAVAILABLE, { value: true });
}

export function requireActor(request: object): UserId {
  refuseUnavailable(request);
  const actor = (request as { [ACTOR_USER_ID]?: UserId })[ACTOR_USER_ID];
  if (actor === undefined) {
    throw new UnauthorizedException("Sign in is required.");
  }
  return actor;
}

/** The verified access token's grant, if the request carried one. */
export function presentedAccess(request: object): AccessGrant | undefined {
  refuseUnavailable(request);
  return (request as { [ACCESS_GRANT]?: AccessGrant })[ACCESS_GRANT];
}

/** A 401 would tell the client it is signed out, which nobody established. */
function refuseUnavailable(request: object): void {
  if ((request as { [AUTHENTICATION_UNAVAILABLE]?: true })[AUTHENTICATION_UNAVAILABLE] === true) {
    throw new ServiceUnavailableException("Authentication is unavailable.");
  }
}
