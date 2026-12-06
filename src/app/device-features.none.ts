// Stand-in for device-features.ts in every bundle except Android (scripts/build.mjs): no device
// choice, no phone layout, no tab bar. Same signature, so bootstrap.ts compiles against either.
import type { DeviceFeatureDeps, DeviceFeatures } from './device-features.ts';

export function createDeviceFeatures(_d: DeviceFeatureDeps): DeviceFeatures | null {
  return null;
}
