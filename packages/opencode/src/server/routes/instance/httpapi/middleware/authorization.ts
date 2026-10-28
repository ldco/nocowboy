import { ServerAuth } from "@/server/auth"
import { Effect, Encoding, Layer, Option, Redacted } from "effect"
import { HttpEffect, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiError, HttpApiMiddleware } from "effect/unstable/httpapi"
import { hasPtyConnectTicketURL } from "@/server/shared/pty-ticket"
import { isPublicUIPath } from "@/server/shared/public-ui"

const AUTH_TOKEN_QUERY = "auth_token"
const UNAUTHORIZED = 401
const TOO_MANY_REQUESTS = 429
const WWW_AUTHENTICATE = 'Basic realm="Secure Area"'

// Avoid HttpApiSecurity alternatives here: Effect security middleware wraps the
// full handler, so a downstream failure can make the next auth alternative run
// and remap an authorized NotFound into Unauthorized.
export class Authorization extends HttpApiMiddleware.Service<Authorization>()(
  "@nocowboy/ExperimentalHttpApiAuthorization",
  {
    error: HttpApiError.UnauthorizedNoContent,
  },
) {}

function emptyCredential() {
  return {
    username: "",
    password: Redacted.make(""),
  }
}

function clientKey(request: HttpServerRequest.HttpServerRequest) {
  return request.remoteAddress ? Option.getOrElse(request.remoteAddress, () => "unknown") : "unknown"
}

function rateLimitedResponse(retryAfterSeconds: number) {
  return HttpServerResponse.empty({
    status: TOO_MANY_REQUESTS,
    headers: { "retry-after": String(retryAfterSeconds) },
  })
}

function rateLimitedError(retryAfterSeconds: number) {
  return Effect.gen(function* () {
    yield* HttpEffect.appendPreResponseHandler((_request, response) =>
      Effect.succeed(
        HttpServerResponse.setHeader(
          HttpServerResponse.setStatus(response, TOO_MANY_REQUESTS),
          "retry-after",
          String(retryAfterSeconds),
        ),
      ),
    )
    return yield* new HttpApiError.Unauthorized({})
  })
}

function validateCredential<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  credential: ServerAuth.DecodedCredentials,
  config: ServerAuth.Info,
  limiter: ServerAuth.AuthRateLimiter,
  key: string,
) {
  return Effect.gen(function* () {
    if (!ServerAuth.required(config)) return yield* effect
    const gate = limiter.check(key)
    if (!gate.allowed) return yield* rateLimitedError(gate.retryAfterSeconds)
    if (!ServerAuth.authorized(credential, config)) {
      const decision = limiter.recordFailure(key)
      if (!decision.allowed) return yield* rateLimitedError(decision.retryAfterSeconds)
      yield* HttpEffect.appendPreResponseHandler((_request, response) =>
        Effect.succeed(HttpServerResponse.setHeader(response, "www-authenticate", WWW_AUTHENTICATE)),
      )
      return yield* new HttpApiError.Unauthorized({})
    }
    limiter.recordSuccess(key)
    return yield* effect
  })
}

function decodeCredential(input: string) {
  return Encoding.decodeBase64String(input)
    .asEffect()
    .pipe(
      Effect.match({
        onFailure: emptyCredential,
        onSuccess: (header) => {
          const parts = header.split(":")
          if (parts.length !== 2) return emptyCredential()
          return {
            username: parts[0],
            password: Redacted.make(parts[1]),
          }
        },
      }),
    )
}

function credentialFromRequest(request: HttpServerRequest.HttpServerRequest) {
  return credentialFromURL(new URL(request.url, "http://localhost"), request)
}

function credentialFromURL(url: URL, request: HttpServerRequest.HttpServerRequest) {
  const token = url.searchParams.get(AUTH_TOKEN_QUERY)
  if (token) return decodeCredential(token)
  const match = /^Basic\s+(.+)$/i.exec(request.headers.authorization ?? "")
  if (match) return decodeCredential(match[1])
  return Effect.succeed(emptyCredential())
}

function validateRawCredential<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  credential: ServerAuth.DecodedCredentials,
  config: ServerAuth.Info,
  limiter: ServerAuth.AuthRateLimiter,
  key: string,
) {
  if (!ServerAuth.required(config)) return effect
  const gate = limiter.check(key)
  if (!gate.allowed) return Effect.succeed(rateLimitedResponse(gate.retryAfterSeconds))
  if (!ServerAuth.authorized(credential, config)) {
    const decision = limiter.recordFailure(key)
    if (!decision.allowed) return Effect.succeed(rateLimitedResponse(decision.retryAfterSeconds))
    return Effect.succeed(
      HttpServerResponse.empty({
        status: UNAUTHORIZED,
        headers: { "www-authenticate": WWW_AUTHENTICATE },
      }),
    )
  }
  limiter.recordSuccess(key)
  return effect
}

export const authorizationRouterMiddleware = HttpRouter.middleware()(
  Effect.gen(function* () {
    const config = yield* ServerAuth.Config
    if (!ServerAuth.required(config)) return (effect) => effect
    const limiter = ServerAuth.createAuthRateLimiter()

    return (effect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const url = new URL(request.url, "http://localhost")
        if (isPublicUIPath(request.method, url.pathname)) return yield* effect
        if (hasPtyConnectTicketURL(url)) return yield* effect
        const key = clientKey(request)
        return yield* credentialFromURL(url, request).pipe(
          Effect.flatMap((credential) => validateRawCredential(effect, credential, config, limiter, key)),
        )
      })
  }),
)

export const authorizationLayer = Layer.effect(
  Authorization,
  Effect.gen(function* () {
    const config = yield* ServerAuth.Config
    if (!ServerAuth.required(config)) return Authorization.of((effect) => effect)
    const limiter = ServerAuth.createAuthRateLimiter()
    return Authorization.of((effect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        return yield* credentialFromRequest(request).pipe(
          Effect.flatMap((credential) => validateCredential(effect, credential, config, limiter, clientKey(request))),
        )
      }),
    )
  }),
)
