import { NextResponse, type NextRequest } from "next/server";
import { isLanguage, languageFromCookie } from "./contracts/locale";

const pageHeaders = { "Cache-Control": "private, no-store" };

function hasLocalePrefix(segment: string): boolean {
  try {
    return isLanguage(decodeURIComponent(segment));
  } catch {
    return false;
  }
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
    return NextResponse.redirect(url, { headers: pageHeaders });
  }

  const locale = languageFromCookie(request.headers.get("cookie") ?? "");
  url.pathname = `/${locale}${url.pathname === "/" ? "" : url.pathname}`;
  return NextResponse.rewrite(url, { headers: pageHeaders });
}

export const config = {
  matcher: [
    "/:locale(en|ar)/:rest*",
    "/((?!api(?:/|$)|auth(?:/|$)|health(?:/|$)|ready(?:/|$)|_next/|favicon\\.ico$|demo/projects/[^/]+/renders/sample/|[^?]*\\.[^/]+$).*)",
  ],
};
