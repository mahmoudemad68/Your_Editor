import {
  BadRequestException,
  HttpException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import { ExpressAdapter } from "@nestjs/platform-express";
import { type OpenAPIObject } from "@nestjs/swagger";

/**
 * 100 KiB, inclusive, measured after decompression. Every route takes a small
 * JSON command; media bytes go straight to object storage and never cross this API.
 */
export const MAX_REQUEST_BODY_BYTES = 100 * 1024;

/**
 * Express with an explicit body limit and fixed body-parser failure messages.
 * Nest calls both hooks, so the parsers keep their place after authentication and CSRF.
 */
export class ApiExpressAdapter extends ExpressAdapter {
  override registerParserMiddleware(_prefix?: string, rawBody = false): void {
    this.useBodyParser("json", rawBody, { limit: MAX_REQUEST_BODY_BYTES });
    this.useBodyParser("urlencoded", rawBody, { limit: MAX_REQUEST_BODY_BYTES, extended: true });
  }

  override mapException(error: unknown): unknown {
    return requestBodyException(error) ?? super.mapException(error);
  }
}

/**
 * Parser messages quote the caller's bytes and headers, so none of them is returned.
 * Null means the failure did not come from reading a request body.
 */
export function requestBodyException(error: unknown): HttpException | null {
  // The router reports an undecodable path parameter as a 400 URIError.
  if (!(error instanceof Error) || error instanceof HttpException || error instanceof URIError) {
    return null;
  }
  switch ((error as { statusCode?: unknown }).statusCode) {
    case 400:
      return new BadRequestException("The request body could not be read.");
    case 413:
      return new PayloadTooLargeException("The request body is too large.");
    case 415:
      return new UnsupportedMediaTypeException("The request body encoding is not supported.");
    default:
      return null;
  }
}

/** Records the shared 413 on every operation that documents a request body. */
export function documentRequestBodyLimit(document: OpenAPIObject): OpenAPIObject {
  for (const { post, put, patch, delete: remove } of Object.values(document.paths)) {
    for (const operation of [post, put, patch, remove]) {
      if (operation?.requestBody !== undefined) {
        operation.responses["413"] = {
          description: `The request body exceeds ${MAX_REQUEST_BODY_BYTES} bytes.`,
        };
      }
    }
  }
  return document;
}
