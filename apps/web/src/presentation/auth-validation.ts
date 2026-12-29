import { isUuidV7 } from "../contracts/identifiers";

/** Mirrors US-118's email and password limits; the API remains authoritative. */
export function credentialErrors(
  email: string,
  password: string,
): { email?: string; password?: string } {
  const normalized = email.trim().toLowerCase();
  const domain = normalized.slice(normalized.indexOf("@") + 1);
  const validDomain = domain
    .split(".")
    .every((label) => /^[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?$/.test(label));
  const errors: { email?: string; password?: string } = {};
  if (
    email.length > 254 ||
    !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(normalized) ||
    !validDomain
  ) {
    errors.email = "Enter a valid email address (maximum 254 characters).";
  }
  if (password.length < 12 || password.length > 200)
    errors.password = "Use a password between 12 and 200 characters.";
  return errors;
}

type QueryRule =
  /** Existing behaviour for `/` and the project page: query and fragment are preserved. */
  | "preserve"
  /** Only the named parameters survive, each validated; the fragment is dropped. */
  | { readonly [name: string]: (value: string) => boolean }
  /** Path only: query and fragment are dropped. */
  | "none";

const UUID_V7_SEGMENT =
  "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}";

/**
 * Explicit grammar of internal workspace routes that may receive a user after authentication.
 * Anything not listed (auth pages, route handlers, `/welcome`, every `/demo` route, unknown
 * paths) is rejected. Demo routes are never live return targets.
 */
const RETURN_ROUTES: readonly { readonly path: RegExp; readonly query: QueryRule }[] = [
  { path: /^\/$/, query: "preserve" },
  { path: new RegExp(`^/projects/${UUID_V7_SEGMENT}/?$`), query: "preserve" },
  {
    path: new RegExp(`^/projects/${UUID_V7_SEGMENT}/editor/?$`),
    query: { media: isUuidV7, timeline: isUuidV7 },
  },
  { path: /^\/projects\/new\/?$/, query: "none" },
  {
    path: new RegExp(`^/projects/${UUID_V7_SEGMENT}/(?:fonts|media|runs|renders|settings)/?$`),
    query: "none",
  },
  {
    path: new RegExp(`^/projects/${UUID_V7_SEGMENT}/(?:media|runs)/${UUID_V7_SEGMENT}/?$`),
    query: "none",
  },
  { path: /^\/(?:assets|fonts|components|brand-kits|account)\/?$/, query: "none" },
];

/** Only internal workspace destinations from the route grammar can be used after authentication. */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value || value.length > 2048 || !value.startsWith("/") || value.startsWith("//")) return "/";
  try {
    const decoded = decodeURIComponent(value);
    if (
      /[\s\\]/.test(value) ||
      decoded.includes("\\") ||
      [...decoded].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
    )
      return "/";
    const url = new URL(value, "https://internal.invalid");
    if (url.origin !== "https://internal.invalid") return "/";
    const route = RETURN_ROUTES.find((candidate) => candidate.path.test(url.pathname));
    if (!route) return "/";
    if (route.query === "preserve") return `${url.pathname}${url.search}${url.hash}`;
    if (route.query === "none") return url.pathname;
    const kept = new URLSearchParams();
    for (const [name, validate] of Object.entries(route.query)) {
      const values = url.searchParams.getAll(name);
      if (values.length === 0) continue;
      if (values.length > 1 || !validate(values[0]!)) return "/";
      kept.set(name, values[0]!);
    }
    const search = kept.toString();
    return search ? `${url.pathname}?${search}` : url.pathname;
  } catch {
    return "/";
  }
}
