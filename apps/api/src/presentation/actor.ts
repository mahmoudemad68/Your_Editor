import { ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import { type UserId } from "@editagent/domain";
import { DatabaseUnavailable } from "../application/database-unavailable.js";
import { type AccessGrant } from "../application/session-tokens.js";

const ACTOR_USER_ID = Symbol("editagent.actorUserId");
const ACCESS_GRANT = Symbol("editagent.accessGrant");
const SESSION_GUARD = Symbol("editagent.sessionGuard");
const AUTHENTICATION_UNAVAILABLE = Symbol("editagent.authenticationUnavailable");

/** Repeats request authentication against current state, for responses that stay open. */
export interface SessionGuard {
  isLive(): Promise<boolean>;
  writeWhileLive(write: () => void): Promise<boolean>;
}

export function bindSessionGuard(request: object, guard: SessionGuard): void {
  Object.defineProperty(request, SESSION_GUARD, { value: guard });
}

function sessionGuard(request: object): SessionGuard | undefined {
  return (request as { [SESSION_GUARD]?: SessionGuard })[SESSION_GUARD];
}

/**
 * True while the token has not expired and its session was not signed out or
 * revoked. It is false when nothing was bound. A session that cannot be looked
 * up is 503, as for any other request. The answer can be out of date once it
 * arrives, so protected bytes go through writeWhileSignedIn instead.
 */
export async function sessionStillValid(request: object): Promise<boolean> {
  try {
    return (await sessionGuard(request)?.isLive()) ?? false;
  } catch (error) {
    throw authenticationUnavailable(error);
  }
}

/**
 * Calls `write` only while the caller is signed in. Once a sign-out has reported
 * success, on any API instance, `write` is not called.
 */
export async function writeWhileSignedIn(request: object, write: () => void): Promise<boolean> {
  return (await sessionGuard(request)?.writeWhileLive(write)) ?? false;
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

/** The token verified but its session could not be looked up, because of `cause`. */
export function bindAuthenticationUnavailable(request: object, cause: unknown): void {
  Object.defineProperty(request, AUTHENTICATION_UNAVAILABLE, {
    value: authenticationUnavailable(cause),
  });
}

export function requireActor(request: object): UserId {
  refuseUnavailable(request);
  const actor = (request as { [ACTOR_USER_ID]?: UserId })[ACTOR_USER_ID];
  if (actor === undefined) {
    throw new UnauthorizedException("Sign in is required.");
  }
  return actor;
}

/** The caller, if there is one. For telemetry: a route that needs a caller uses requireActor. */
export function boundActor(request: object): UserId | undefined {
  return (request as { [ACTOR_USER_ID]?: UserId })[ACTOR_USER_ID];
}

/** The verified access token's grant, if the request carried one. */
export function presentedAccess(request: object): AccessGrant | undefined {
  refuseUnavailable(request);
  return (request as { [ACCESS_GRANT]?: AccessGrant })[ACCESS_GRANT];
}

/** A 401 would tell the client it is signed out, which nobody established. */
function refuseUnavailable(request: object): void {
  const failure = (request as { [AUTHENTICATION_UNAVAILABLE]?: Error })[AUTHENTICATION_UNAVAILABLE];
  if (failure !== undefined) {
    throw failure;
  }
}

/** Both are 503. An outage stays recognizable, so it is logged as one. */
function authenticationUnavailable(cause: unknown): Error {
  return cause instanceof DatabaseUnavailable
    ? cause
    : new ServiceUnavailableException("Authentication is unavailable.");
}
