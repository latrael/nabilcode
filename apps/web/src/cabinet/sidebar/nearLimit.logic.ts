import type { ServerProvider } from "@t3tools/contracts";
import { liveUsageWindows } from "@t3tools/shared/usageLimits";

/** Matches the warning threshold of the thread details usage rows. */
const NEAR_LIMIT_PERCENT = 80;

export interface NearLimit {
  readonly providerName: string;
  readonly windowLabel: string;
  readonly usedPercent: number;
  readonly exhausted: boolean;
}

/** The fullest live usage window of any enabled provider at or past the threshold, else null. */
export function nearestLimit(
  providers: ReadonlyArray<ServerProvider>,
  now: number,
): NearLimit | null {
  let worst: NearLimit | null = null;
  for (const provider of providers) {
    if (!provider.enabled || !provider.installed) continue;
    for (const window of liveUsageWindows(provider, now)) {
      if (window.usedPercent < NEAR_LIMIT_PERCENT) continue;
      if (worst !== null && window.usedPercent <= worst.usedPercent) continue;
      worst = {
        providerName: provider.displayName ?? provider.driver,
        windowLabel: window.label,
        usedPercent: Math.round(window.usedPercent),
        exhausted: window.usedPercent >= 100,
      };
    }
  }
  return worst;
}
