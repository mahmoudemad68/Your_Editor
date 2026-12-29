import { InMemoryUploadSessionRepository } from "./application/in-memory-upload-sessions.js";
import { GetCurrentUser } from "./application/current-user.js";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  LoginUser,
  LogoutUser,
  RefreshAccess,
  RegisterUser,
} from "./application/authentication.js";
import {
  InMemoryRefreshSessionRepository,
  InMemoryUserRepository,
} from "./application/in-memory-identity.js";
import { InMemoryMediaAssetRepository } from "./application/in-memory-media-repository.js";
import { InMemoryProjectRepository } from "./application/in-memory-project-repository.js";
import { ProjectCreativeMemory } from "./application/creative-memory.js";
import { FontRegistry } from "./application/fonts.js";
import { InMemoryFontRepository } from "./application/in-memory-fonts.js";
import { LoginRateLimit } from "./application/login-rate-limit.js";
import { MemoryObjectStorage } from "./application/memory-object-storage.js";
import { createOpenApiDocument } from "./create-api-application.js";
import { Argon2idHasher } from "./infrastructure/argon2id-hasher.js";
import {
  bundledFonts,
  NodeFontIdGenerator,
  ThreadFontInspector,
} from "./infrastructure/font-inspector.js";
import { JwtSessionTokens } from "./infrastructure/jwt-session-tokens.js";
import { NodeMediaAssetIdGenerator } from "./infrastructure/node-media-asset-id-generator.js";
import { NodeProjectIdGenerator } from "./infrastructure/node-project-id-generator.js";
import { SystemClock } from "./infrastructure/system-clock.js";

/** Document generation only. The API process reads AUTH_JWT_SECRET instead. */
const DOCUMENT_SIGNING_KEY = "openapi-document-signing-key-32chars";

async function main(): Promise<void> {
  const clock = new SystemClock();
  const passwords = new Argon2idHasher();
  const tokens = new JwtSessionTokens(DOCUMENT_SIGNING_KEY);
  const users = new InMemoryUserRepository();
  const sessions = new InMemoryRefreshSessionRepository(users);
  const rateLimit = new LoginRateLimit(30, 60_000);
  const projects = new InMemoryProjectRepository();
  const objects = new MemoryObjectStorage();
  const document = await createOpenApiDocument({
    fonts: new FontRegistry(
      projects,
      new InMemoryFontRepository(),
      objects,
      new ThreadFontInspector(),
      bundledFonts,
      new NodeFontIdGenerator(),
      clock,
      900,
    ),
    creativeMemory: new ProjectCreativeMemory(projects, {
      async find() {
        throw new Error("Document generation only.");
      },
      async save() {
        throw new Error("Document generation only.");
      },
    }),
    agentRuns: {
      async start() {
        throw new Error("Document generation only.");
      },
      async list() {
        throw new Error("Document generation only.");
      },
      async get() {
        throw new Error("Document generation only.");
      },
      async cancel() {
        throw new Error("Document generation only.");
      },
      async audit() {
        throw new Error("Document generation only.");
      },
      async export() {
        throw new Error("Document generation only.");
      },
      async events() {
        throw new Error("Document generation only.");
      },
    },
    timelineCaptions: new (await import("./application/timeline-captions.js")).TimelineCaptions({
      async execute() {
        throw new Error("Document generation only.");
      },
      async undo() {
        throw new Error("Document generation only.");
      },
      async history() {
        throw new Error("Document generation only.");
      },
      async undoTarget() {
        throw new Error("Document generation only.");
      },
      async source() {
        throw new Error("Document generation only.");
      },
    }),
    timelineSilence: {
      async propose() {
        throw new Error("Document generation only.");
      },
      async apply() {
        throw new Error("Document generation only.");
      },
      async undo() {
        throw new Error("Document generation only.");
      },
      async history() {
        throw new Error("Document generation only.");
      },
    },
    timelineVersions: {
      async list() {
        throw new Error("Document generation only.");
      },
      async read() {
        throw new Error("Document generation only.");
      },
      async diff() {
        throw new Error("Document generation only.");
      },
      async move() {
        throw new Error("Document generation only.");
      },
    },
    editor: {
      async create() {
        throw new Error("Document generation only.");
      },
      async read() {
        throw new Error("Document generation only.");
      },
      async edit() {
        throw new Error("Document generation only.");
      },
    },
    timelineExports: {
      async start() {
        throw new Error("Document generation only.");
      },
      async read() {
        throw new Error("Document generation only.");
      },
      async cancel() {
        throw new Error("Document generation only.");
      },
      async download() {
        throw new Error("Document generation only.");
      },
    },
    analysis: {
      async read() {
        return null;
      },
    },
    inspectionJobs: {
      async latest() {
        return null;
      },
      async latestDerivation() {
        return null;
      },
      async retry() {
        throw new Error("Document generation only.");
      },
      async retryDerivation() {
        throw new Error("Document generation only.");
      },
    },
    jobEvents: {
      async subscribe() {
        throw new Error("Document generation only.");
      },
      async close() {},
    },
    projects,
    clock,
    ids: new NodeProjectIdGenerator(),
    media: new InMemoryMediaAssetRepository(),
    objects,
    mediaIds: new NodeMediaAssetIdGenerator(),
    uploadSessions: new InMemoryUploadSessionRepository(),
    presignTtlSeconds: 900,
    auth: {
      currentUser: new GetCurrentUser(users),
      register: new RegisterUser(users, sessions, passwords, tokens, clock, rateLimit),
      login: new LoginUser(users, sessions, passwords, tokens, clock, rateLimit),
      refresh: new RefreshAccess(sessions, tokens, clock),
      logout: new LogoutUser(sessions, clock),
      tokens,
      sessions,
      now: () => clock.now(),
      cookieSecure: false,
      trustedOrigins: [],
      trustedProxies: [],
    },
  });
  const target = path.resolve(__dirname, "openapi.json");
  await writeFile(target, `${JSON.stringify(document, null, 2)}\n`, "utf8");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
