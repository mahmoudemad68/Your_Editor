# HTTP request bodies

These rules apply to every `apps/api` route. The implementation is
`apps/api/src/presentation/request-body.ts`.

## Limit

A parsed request body may be at most **102,400 bytes (100 KiB)**, inclusive:
`MAX_REQUEST_BODY_BYTES`. The API sets this value itself. It does not depend on a
framework default, and it is not configurable per environment. The limit applies to:

- `application/json` and `application/x-www-form-urlencoded` bodies. A body of any
  other type is not read, so the route sees no input.
- The size after `gzip`, `deflate`, `br` or `zstd` decompression.

Authentication and the cookie CSRF check run before the body is read. A cookie
mutation without its CSRF token gets 403 whatever the body size. The limit is
checked before routing, so an oversized body gets 413 before 401 or 404.

Media bytes are not subject to this limit. Direct and multipart uploads send only a
small JSON declaration to the API; the browser PUTs the bytes to object storage
with a presigned URL.

## Errors

| Status | Cause                                                                             | `message`                                     |
| ------ | --------------------------------------------------------------------------------- | --------------------------------------------- |
| 400    | Malformed JSON, corrupt compressed data, wrong content length, or aborted request | `The request body could not be read.`         |
| 413    | The body exceeds the limit, or a form body has more than 1,000 parameters         | `The request body is too large.`              |
| 415    | Unsupported `Content-Encoding` or charset                                         | `The request body encoding is not supported.` |

The response is the API's ordinary client-error JSON:

```json
{ "statusCode": 413, "error": "Payload Too Large", "message": "The request body is too large." }
```

Messages are fixed text. They never quote the body, the headers or the parser's own
error. These are client errors, so they are not logged as `request.failed` and do not
use the `application/problem+json` document reserved for unhandled failures.

OpenAPI lists the 413 on every operation that documents a request body.
