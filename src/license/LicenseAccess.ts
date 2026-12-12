import type { LicenseService } from "./LicenseService";
import type { LicenseAccessState } from "../types/WebviewMessageTypes";

/** The license-service reads behind {@link readLicenseAccessState}. */
export type LicenseAccessReader = Pick<
  LicenseService,
  | "getEntitlement"
  | "isPro"
  | "canUseRemoteAccess"
  | "getRemoteAccessTrialEndsAt"
>;

/**
 * The Pro and trial state a dashboard client or the license activation page
 * shows. Reading it never starts the remote-access trial.
 */
export async function readLicenseAccessState(
  licenseService: LicenseAccessReader
): Promise<LicenseAccessState> {
  const entitlement = await licenseService.getEntitlement();
  return {
    isPro: await licenseService.isPro(),
    hasRemoteAccess: await licenseService.canUseRemoteAccess(),
    trialEndsAt: await licenseService.getRemoteAccessTrialEndsAt(),
    source: entitlement.source ?? null,
    expiresAt: entitlement.expiresAt,
    isEnterprise: entitlement.isEnterprise ?? false,
  };
}
