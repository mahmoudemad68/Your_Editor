import { NextResponse } from "next/server";
import {
  bffErrorCode,
  defaultProjectErrorCode,
  projectErrorMessage,
} from "../contracts/proxy-errors";
import type { ApiResult } from "../project-contract";

/** Browser and shared caches must not store Project envelopes, including 401. */
export const PROJECT_API_CACHE_CONTROL = "private, no-store";

export function projectApiResponse(body: ApiResult<unknown>): NextResponse {
  const response = NextResponse.json(body.ok ? body : approvedFailure(body));
  response.headers.set("Cache-Control", PROJECT_API_CACHE_CONTROL);
  return response;
}

function approvedFailure(body: Extract<ApiResult<unknown>, { ok: false }>) {
  const code = bffErrorCode(body.message) ?? defaultProjectErrorCode;
  return { ok: false, status: body.status, code, message: projectErrorMessage(code) ?? code };
}
