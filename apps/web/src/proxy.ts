import { NextResponse, type NextRequest } from "next/server";
import { pageSecurityHeaders } from "./composition/content-security-policy";
import { knownDocumentPage, LOCALIZED_NOT_FOUND_PATH } from "./composition/page-routing";
import { isLanguage, languageFromCookie } from "./contracts/locale";

const pageHeaders = () => ({ "Cache-Control": "private, no-store", ...pageSecurityHeaders() });

function hasLocalePrefix(segment: string): boolean {
  try {
    return isLanguage(decodeURIComponent(segment));
  } catch {
    return false;
  }
}

function isDocumentRequest(request: NextRequest): boolean {
  return (
    (request.method === "GET" || request.method === "HEAD") &&
    !request.headers.has("rsc") &&
    !request.headers.has("next-router-prefetch") &&
    !request.headers.has("next-router-segment-prefetch")
  );
}

export function proxy(request: NextRequest): NextResponse {
  // With skipProxyUrlNormalize this is the same origin used by the standalone router.
  // NextURL normalizes a 127.0.0.1 bind to localhost, turning a rewrite into a second request.
  const url = new URL(request.url);
  const segments = url.pathname.slice(1).split("/");
  const first = segments[0] ?? "";
  if (hasLocalePrefix(first)) {
    // Preserve escaping in the rest of the path. Assign pathname separately so user input
    // cannot turn a relative path into a different origin.
    url.pathname = `/${segments.slice(1).join("/")}`;
    return NextResponse.redirect(url, { headers: pageHeaders() });
  }

  const locale = languageFromCookie(request.headers.get("cookie") ?? "");
  if (isDocumentRequest(request) && !knownDocumentPage(url)) {
    url.pathname = `/${locale}${LOCALIZED_NOT_FOUND_PATH}`;
    return NextResponse.rewrite(url, { status: 404, headers: pageHeaders() });
  }
  // Only the proxy's document rewrite may reach the prerendered 404 view. An App Router
  // navigation directly to /404 follows the existing catch-all like any other missing path.
  const pathname = url.pathname === LOCALIZED_NOT_FOUND_PATH ? "/_missing" : url.pathname;
  url.pathname = `/${locale}${pathname === "/" ? "" : pathname}`;
  return NextResponse.rewrite(url, { headers: pageHeaders() });
}

export const config = {
  matcher: [
    "/:locale(en|ar)/:rest*",
    "/((?!api(?:/|$)|auth(?:/|$)|health(?:/|$)|ready(?:/|$)|_next/|favicon\\.ico$|demo/projects/[^/]+/renders/sample/|demo/components/fonts/).*)",
  ],
};
