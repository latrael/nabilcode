import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as GmailApi from "./GmailApi.ts";

const SECRET = "1//refresh-SECRET";
const ACCESS = "ya29.ACCESS-SECRET";

it.effect("keeps tokens out of requests' URLs and out of every error", () =>
  Effect.gen(function* () {
    const urls: Array<string> = [];
    // Google echoes what it was sent; the error must not carry it on.
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        urls.push(request.url);
        return HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ error: "invalid_grant", echoed: [SECRET, ACCESS] }), {
            status: request.url.includes("oauth2") ? 400 : 401,
            headers: { "content-type": "application/json" },
          }),
        );
      }),
    );
    const api = yield* GmailApi.GmailApi.pipe(
      Effect.provide(
        GmailApi.layer.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client))),
      ),
    );
    const errors = [
      yield* api.refresh({ clientId: "id", clientSecret: SECRET }, SECRET).pipe(Effect.flip),
      yield* api.profile(ACCESS).pipe(Effect.flip),
      yield* api.sendDraft(ACCESS, "draft").pipe(Effect.flip),
    ];
    for (const error of errors) {
      assert.isTrue(error.rejected);
      const shown = `${error.message} ${JSON.stringify(error)} ${String(error)}`;
      assert.notInclude(shown, SECRET);
      assert.notInclude(shown, ACCESS);
    }
    for (const url of urls) {
      assert.notInclude(url, SECRET);
      assert.notInclude(url, ACCESS);
    }
  }),
);
