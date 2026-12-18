import type { KeybindingCommand } from "@t3tools/contracts";

export const POWER_FEATURE_SETTINGS_PATHS: ReadonlySet<string> = new Set([
  "/settings/team",
  "/settings/autonomy",
  "/settings/gmail",
  "/settings/telegram",
  "/settings/scheduled-tasks",
  "/settings/snap-shot",
]);

const POWER_FEATURE_APP_PATHS: ReadonlySet<string> = new Set([
  "/dashboard",
  "/pull-requests",
  "/usage",
]);

const POWER_FEATURE_KEYBINDING_COMMANDS: ReadonlySet<KeybindingCommand> = new Set([
  "pullRequest.copyNumber",
  "usage.open",
  "usage.cost",
  "usage.tokens",
  "usage.limits",
  "usage.period.day",
  "usage.period.week",
  "usage.period.month",
  "usage.period.quarter",
]);

export function isPowerFeaturePath(pathname: string): boolean {
  return (
    POWER_FEATURE_SETTINGS_PATHS.has(pathname) ||
    POWER_FEATURE_APP_PATHS.has(pathname) ||
    pathname.startsWith("/settings/snap-shot/")
  );
}

export function isPowerFeatureCommand(command: KeybindingCommand): boolean {
  return POWER_FEATURE_KEYBINDING_COMMANDS.has(command);
}
