import * as Effect from "effect/Effect";
import * as UsageAwareness from "../../../usage/UsageAwareness.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { UsageToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(UsageToolkit, {
  t3_usage_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const usage = yield* UsageAwareness.UsageAwareness;
      return { providers: yield* usage.instances };
    }),
  ),
});
