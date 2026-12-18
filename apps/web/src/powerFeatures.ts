import { getClientSettings, useClientSettings } from "./hooks/useSettings";

export function usePowerFeatures(): boolean {
  return useClientSettings((settings) => settings.showPowerFeatures);
}

export function arePowerFeaturesEnabled(): boolean {
  return getClientSettings().showPowerFeatures;
}
