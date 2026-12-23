import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  AccountEmailConflict,
  createUuidV7,
  DomainError,
  normalizeEmail,
  RefreshSession,
  type RefreshSessionRepository,
  User,
  userId,
  uuidV7,
  type UserId,
  type UserRepository,
} from "@editagent/domain";
import { type Clock } from "./clock.js";
import { LoginRateLimit } from "./login-rate-limit.js";
import { type PasswordHasher } from "./password-hasher.js";
import { type AccessGrant, type SessionTokens } from "./session-tokens.js";

const ACCESS_TTL_MS = 15n * 60n * 1000n;
const REFRESH_TTL_MS = 14n * 24n * 60n * 60n * 1000n;
/**
 * How long one sign-out may wait for locks in total, however many sessions its tokens
 * name. It is what ending one session may take, two waits of 5 seconds, and leaves the
 * web proxy (15 seconds) time for the rest of the request.
 */
const SIGN_OUT_WAIT_MS = 10_000;
const LOCK_AFTER = 5;
const LOCK_FOR_MS = 15n * 60n * 1000n;
const MIN_PASSWORD = 12;
const MAX_PASSWORD = 200;

export const ACCESS_TTL_SECONDS = Number(ACCESS_TTL_MS / 1000n);
export const REFRESH_TTL_SECONDS = Number(REFRESH_TTL_MS / 1000n);

export class EmailAlreadyRegisteredError extends Error {
  constructor() {
    super("An account with that email already exists.");
    this.name = "EmailAlreadyRegisteredError";
  }
}

export class InvalidCredentialsError extends Error {
  constructor() {
    super("Email or password is incorrect.");
    this.name = "InvalidCredentialsError";
  }
}

export class InvalidRegistrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidRegistrationError";
  }
}

export class AuthRateLimitedError extends Error {
  constructor() {
    super("Too many sign-in attempts. Try again later.");
    this.name = "AuthRateLimitedError";
  }
}

export interface AuthenticatedSession {
  readonly userId: UserId;
  readonly email: string;
  readonly accessToken: string;
  readonly accessExpiresAt: bigint;
  readonly refreshToken: string;
  readonly refreshExpiresAt: bigint;
  readonly csrfToken: string;
}

export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly sessions: RefreshSessionRepository,
    private readonly passwords: PasswordHasher,
    private readonly tokens: SessionTokens,
    private readonly clock: Clock,
    private readonly rateLimit: LoginRateLimit,
    private readonly newId: () => string = () => createUuidV7(Date.now(), randomBytes(10)),
  ) {}

  async execute(email: string, password: string, clientKey: string): Promise<AuthenticatedSession> {
    this.guardRate(credentialRateKey("register", clientKey, email));
    if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
      throw new InvalidCredentialsError();
    }
    let normalized: string;
    try {
      normalized = normalizeEmail(email);
    } catch (error) {
      if (error instanceof DomainError) {
        throw new InvalidRegistrationError("Email is not valid.");
      }
      throw error;
    }
    if ((await this.users.findByEmail(normalized)) !== null) {
      throw new EmailAlreadyRegisteredError();
    }
    const now = this.clock.now();
    const user = User.create(
      userId(this.newId()),
      normalized,
      await this.passwords.hash(password),
      now,
    );
    try {
      await this.users.save(user);
    } catch (error) {
      if (error instanceof AccountEmailConflict) {
        throw new EmailAlreadyRegisteredError();
      }
      throw error;
    }
    return openSession(this.sessions, this.tokens, user, now, null);
  }

  private guardRate(clientKey: string): void {
    if (!this.rateLimit.allow(clientKey, Number(this.clock.now()))) {
      throw new AuthRateLimitedError();
    }
  }
}

/** Scope before looking up users, so known and unknown accounts have identical limits. */
function credentialRateKey(
  operation: "login" | "register",
  networkKey: string,
  email: string,
): string {
  let credential: string;
  try {
    credential = `sha256:${createHash("sha256").update(normalizeEmail(email)).digest("hex")}`;
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    // Invalid spellings share one bounded bucket; no raw input or account lookup is needed.
    credential = "malformed-email";
  }
  return `${operation}:${networkKey}:${credential}`;
}

export class LoginUser {
  constructor(
    private readonly users: UserRepository,
    private readonly sessions: RefreshSessionRepository,
    private readonly passwords: PasswordHasher,
    private readonly tokens: SessionTokens,
    private readonly clock: Clock,
    private readonly rateLimit: LoginRateLimit,
  ) {}

  async execute(email: string, password: string, clientKey: string): Promise<AuthenticatedSession> {
    if (
      !this.rateLimit.allow(credentialRateKey("login", clientKey, email), Number(this.clock.now()))
    ) {
      throw new AuthRateLimitedError();
    }
    let normalized: string;
    try {
      normalized = normalizeEmail(email);
    } catch {
      throw new InvalidCredentialsError();
    }
    const user = await this.users.findByEmail(normalized);
    const now = this.clock.now();
    if (user === null) {
      await this.passwords.burn(password);
      throw new InvalidCredentialsError();
    }
    if (user.isLocked(now)) {
      await this.passwords.verify(user.passwordHash, password);
      throw new InvalidCredentialsError();
    }
    const matches = await this.passwords.verify(user.passwordHash, password);
    if (!matches) {
      await this.users.recordFailedAttempt(user.id, now, LOCK_AFTER, LOCK_FOR_MS);
      throw new InvalidCredentialsError();
    }
    const cleared = await this.users.clearFailedAttempts(user.id, now);
    if (cleared !== "cleared") {
      throw new InvalidCredentialsError();
    }
    return openSession(this.sessions, this.tokens, user, now, null);
  }
}

export class RefreshAccess {
  constructor(
    private readonly sessions: RefreshSessionRepository,
    private readonly tokens: SessionTokens,
    private readonly clock: Clock,
  ) {}

  /**
   * Once `rotate` returns, the presented token is spent. A failure after that would
   * leave the client only the old token, and presenting it again is reuse, which ends
   * every session of the account. So nothing after `rotate` may wait or use the store.
   */
  async execute(refreshToken: string): Promise<AuthenticatedSession> {
    const now = this.clock.now();
    const parsed = parseRefreshToken(refreshToken);
    requireSessionId(parsed.id);
    const secret = randomBytes(32).toString("base64url");
    let accessToken = "";
    let accessExpiresAt = now;
    const rotation = await this.sessions.rotate(
      parsed.id,
      now,
      (current) => {
        if (current === null || !secretMatches(current.secretHash, parsed.secret)) {
          return { action: "reject" };
        }
        if (!current.isActive(now)) {
          return { action: "reuse" };
        }
        return {
          action: "replace",
          replacement: RefreshSession.issue(
            createUuidV7(Number(now), randomBytes(10)),
            current.userId,
            hashSecret(secret),
            now,
            now + REFRESH_TTL_MS,
            current.id,
          ),
        };
      },
      async (replacement) => {
        const access = await this.tokens.issueAccess(replacement.userId, replacement.id, now);
        accessToken = access.token;
        accessExpiresAt = access.expiresAt;
      },
    );
    if (rotation.outcome !== "consumed") {
      throw new InvalidCredentialsError();
    }
    return {
      userId: rotation.userId,
      email: rotation.email,
      accessToken,
      accessExpiresAt,
      refreshToken: `${rotation.replacement.id}.${secret}`,
      refreshExpiresAt: rotation.replacement.expiresAt,
      csrfToken: randomBytes(32).toString("base64url"),
    };
  }
}

export type LiveSessions = Pick<RefreshSessionRepository, "isSessionLive" | "writeWhileLive">;

/**
 * Accepts an access token only while the session it was issued for is live, so
 * sign-out ends it before the JWT expires. A failed session lookup throws; the
 * caller must not treat that as either signed in or signed out.
 */
export class VerifyAccess {
  constructor(
    private readonly tokens: SessionTokens,
    private readonly sessions: LiveSessions,
    private readonly now: () => bigint,
  ) {}

  async execute(token: string): Promise<AccessGrant | null> {
    const now = this.now();
    const grant = await this.tokens.verifyAccess(token, now);
    if (grant === null) {
      return null;
    }
    return (await this.sessions.isSessionLive(grant.sessionId, grant.userId, now)) ? grant : null;
  }

  /** Writes only if the token is accepted, and never after its sign-out has completed. */
  async write(token: string, write: () => void): Promise<boolean> {
    const now = this.now();
    const grant = await this.tokens.verifyAccess(token, now);
    return (
      grant !== null &&
      (await this.sessions.writeWhileLive(grant.sessionId, grant.userId, now, write))
    );
  }
}

export class LogoutUser {
  constructor(
    private readonly sessions: RefreshSessionRepository,
    private readonly clock: Clock,
  ) {}

  /**
   * Ends the session of the verified access token and of the refresh token.
   * They are normally the same session. Either one alone is enough to end it.
   *
   * Two different sessions end one after the other and share one time limit. If it
   * runs out, this throws and the first session may already have ended. Repeating the
   * sign-out is safe and ends the rest.
   */
  async execute(refreshToken: string | undefined, access?: AccessGrant): Promise<void> {
    const started = performance.now();
    const remainingMs = () => SIGN_OUT_WAIT_MS - (performance.now() - started);
    if (access !== undefined) {
      await this.sessions.endOwnedSession(
        access.sessionId,
        access.userId,
        this.clock.now(),
        remainingMs,
      );
    }
    if (refreshToken === undefined || refreshToken.length === 0) {
      return;
    }
    let parsed: { id: string; secret: string };
    try {
      parsed = parseRefreshToken(refreshToken);
    } catch {
      return;
    }
    requireSessionId(parsed.id);
    await this.sessions.endSession(
      parsed.id,
      this.clock.now(),
      hashSecret(parsed.secret),
      remainingMs,
    );
  }
}

async function openSession(
  sessions: RefreshSessionRepository,
  tokens: SessionTokens,
  user: User,
  now: bigint,
  rotatedFromId: string | null,
): Promise<AuthenticatedSession> {
  const secret = randomBytes(32).toString("base64url");
  const session = RefreshSession.issue(
    createUuidV7(Number(now), randomBytes(10)),
    user.id,
    hashSecret(secret),
    now,
    now + REFRESH_TTL_MS,
    rotatedFromId,
  );
  await sessions.save(session);
  const access = await tokens.issueAccess(user.id, session.id, now);
  return {
    userId: user.id,
    email: user.email,
    accessToken: access.token,
    accessExpiresAt: access.expiresAt,
    refreshToken: `${session.id}.${secret}`,
    refreshExpiresAt: session.expiresAt,
    csrfToken: randomBytes(32).toString("base64url"),
  };
}

function requireSessionId(id: string): void {
  try {
    uuidV7(id);
  } catch (error) {
    if (error instanceof DomainError) {
      throw new InvalidCredentialsError();
    }
    throw error;
  }
}

function parseRefreshToken(token: string): { id: string; secret: string } {
  const split = token.indexOf(".");
  if (split <= 0 || split === token.length - 1) {
    throw new InvalidCredentialsError();
  }
  return { id: token.slice(0, split), secret: token.slice(split + 1) };
}

function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

function secretMatches(storedHash: string, secret: string): boolean {
  const actual = Buffer.from(hashSecret(secret));
  const expected = Buffer.from(storedHash);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
