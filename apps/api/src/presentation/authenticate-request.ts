import { type LiveSessions, VerifyAccess } from "../application/authentication.js";
import { type SessionTokens } from "../application/session-tokens.js";
import { bindAccess, bindAuthenticationUnavailable, bindSessionGuard } from "./actor.js";
import { ACCESS_COOKIE, readCookie } from "./auth-cookies.js";

interface HeaderRequest {
  headers?: Record<string, string | string[] | undefined>;
}

/**
 * Binds the caller only after an access token verifies and its session is live.
 * It does not accept a caller-supplied user id from a header or the body.
 * If the session cannot be looked up, routes that need an actor answer 503 and
 * public routes still work.
 */
export function authenticateRequest(
  tokens: SessionTokens,
  sessions: LiveSessions,
  now: () => bigint,
): (request: object, response: unknown, next: () => void) => void {
  const access = new VerifyAccess(tokens, sessions, now);
  return (request, _response, next) => {
    const token = presentedToken(request);
    if (token === undefined) {
      next();
      return;
    }
    void access.execute(token).then(
      (grant) => {
        if (grant !== null) {
          bindAccess(request, grant);
          bindSessionGuard(request, {
            isLive: async () => (await access.execute(token)) !== null,
            writeWhileLive: (write) => access.write(token, write),
          });
        }
        next();
      },
      (error: unknown) => {
        bindAuthenticationUnavailable(request, error);
        next();
      },
    );
  };
}

function presentedToken(request: object): string | undefined {
  const headers = (request as HeaderRequest).headers;
  const authorization = headerValue(headers?.authorization);
  if (authorization?.startsWith("Bearer ")) {
    return authorization.slice("Bearer ".length).trim();
  }
  try {
    return readCookie(headerValue(headers?.cookie), ACCESS_COOKIE);
  } catch {
    // A cookie that is not valid percent-encoding is no credential.
    return undefined;
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
