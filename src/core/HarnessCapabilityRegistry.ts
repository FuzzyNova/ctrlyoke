import { isRecord } from "../utils/JsonTypeGuards";
import {
  CAPABILITY_DOMAINS,
  CAPABILITY_FIDELITIES,
  CAPABILITY_MECHANISMS,
  HARNESS_IDS,
  HOOK_EVENT_ORDER,
  HEADLESS_CONTROL_CAPABILITY_KEYS,
  MCP_CAPABILITY_KEYS,
  PERMISSION_CAPABILITY_KEYS,
  PROMPT_INPUT_CAPABILITY_KEYS,
  SANDBOX_CAPABILITY_KEYS,
  REASONING_CAPABILITY_KEYS,
  type HarnessId,
} from "../types/DashboardConstants";
import type {
  CapabilityDeclaration,
  CapabilityDomain,
  EffectiveCapabilityState,
  HarnessCapabilityFacts,
  HarnessCapabilityRegistrySnapshot,
  HarnessCapabilityDescriptor,
  InstalledHarnessCapabilities,
} from "../types/CompatibilityTypes";
import { IntegrationFactory } from "./IntegrationFactory";
import {
  versionSatisfies,
  type HarnessVersionPolicy,
} from "../utils/HarnessVersion";
import { detectHarness } from "./harness/shared/HarnessDetection";
import type { IHarnessAdapter } from "./harness/shared/interfaces/IHarnessAdapter";

const HARNESS_CAPABILITY_SNAPSHOT_SCHEMA_VERSION = 1;

const DEFAULT_ENABLED_CAPABILITY_DOMAINS: readonly CapabilityDomain[] = [
  CAPABILITY_DOMAINS.PERMISSIONS,
  CAPABILITY_DOMAINS.SANDBOX,
  CAPABILITY_DOMAINS.REASONING,
  CAPABILITY_DOMAINS.PROMPT_INPUTS,
  CAPABILITY_DOMAINS.HEADLESS_CONTROL,
  CAPABILITY_DOMAINS.HOOKS,
  CAPABILITY_DOMAINS.MCP,
];

export interface HarnessCapabilityDocumentationFacts {
  readonly enabledDomains: readonly CapabilityDomain[];
  readonly harnesses: readonly {
    readonly harnessId: HarnessId;
    readonly displayName: string;
    readonly capabilities: HarnessCapabilityFacts;
    readonly versionPolicy: HarnessVersionPolicy;
  }[];
}

export interface HarnessCapabilitySource {
  readonly provider: Pick<IHarnessAdapter, "config" | "capabilities"> & {
    checkAvailability(): Promise<boolean>;
    getVersion?(): Promise<string | undefined>;
  };
  /** Optional hook for invalidating the session cache after a status refresh. */
  readonly onStatusChange?: (listener: () => void) => { dispose(): void };
}

export interface HarnessCapabilityRegistryOptions {
  readonly sources?: Partial<Record<HarnessId, HarnessCapabilitySource>>;
  readonly sourceFactory?: (harnessId: HarnessId) => HarnessCapabilitySource;
  readonly enabledDomains?: readonly CapabilityDomain[];
}

const HARNESS_ID_LIST = Object.values(HARNESS_IDS) as HarnessId[];

/**
 * Backend assembly for harness capability declarations.
 *
 * This class deliberately knows how to assemble and verify declarations, but
 * never what a harness can do. Those facts are owned by each tool mapper.
 */
export class HarnessCapabilityRegistry {
  private readonly sources = new Map<HarnessId, HarnessCapabilitySource>();
  private readonly installedCache = new Map<
    HarnessId,
    Promise<InstalledHarnessCapabilities>
  >();
  private readonly statusSubscriptions: Array<{ dispose(): void }> = [];
  private readonly enabledDomains: readonly CapabilityDomain[];

  constructor(options: HarnessCapabilityRegistryOptions = {}) {
    this.enabledDomains = options.enabledDomains ?? [
      ...DEFAULT_ENABLED_CAPABILITY_DOMAINS,
    ];
    this.validateEnabledDomains();

    for (const harnessId of HARNESS_ID_LIST) {
      const source =
        options.sources?.[harnessId] ??
        options.sourceFactory?.(harnessId) ??
        HarnessCapabilityRegistry.createDefaultSource(harnessId);
      this.sources.set(harnessId, source);
      this.statusSubscriptions.push(
        ...(source.onStatusChange
          ? [source.onStatusChange(() => this.invalidate(harnessId))]
          : [])
      );
    }

    this.validateCompleteness();
  }

  /** Validate the enabled rollout boundary and every enabled harness domain. */
  validateCompleteness(): void {
    this.validateEnabledDomains();

    for (const harnessId of HARNESS_ID_LIST) {
      const source = this.sources.get(harnessId);
      if (!source) {
        throw new Error(`Missing capability source for harness ${harnessId}`);
      }
      if (source.provider.config.harnessId !== harnessId) {
        throw new Error(
          `Capability source ${source.provider.config.harnessId} is mapped to ${harnessId}`
        );
      }

      HarnessCapabilityRegistry.validateDescriptor(
        harnessId,
        source.provider.capabilities,
        this.enabledDomains
      );
    }
  }

  /** Return the cached installed state, detecting the harness at most once. */
  async getInstalledCapabilities(
    harnessId: HarnessId
  ): Promise<InstalledHarnessCapabilities> {
    const cached = this.installedCache.get(harnessId);
    if (cached) {
      return cached;
    }

    const source = this.requireSource(harnessId);
    const detection = this.detectInstalledCapabilities(source);
    this.installedCache.set(harnessId, detection);
    return detection;
  }

  /** Build a serializable snapshot for the currently enabled domains. */
  async getSnapshot(): Promise<HarnessCapabilityRegistrySnapshot> {
    const entries = await Promise.all(
      HARNESS_ID_LIST.map(
        async (harnessId) =>
          [harnessId, await this.getInstalledCapabilities(harnessId)] as const
      )
    );

    return {
      schemaVersion: HARNESS_CAPABILITY_SNAPSHOT_SCHEMA_VERSION,
      enabledDomains: [...this.enabledDomains],
      harnesses: Object.fromEntries(entries) as Record<
        HarnessId,
        InstalledHarnessCapabilities
      >,
    };
  }

  /**
   * Return the adapter-owned declarations used by customer documentation.
   * This intentionally performs no availability or version probes.
   */
  static getDocumentationFacts(): HarnessCapabilityDocumentationFacts {
    return {
      enabledDomains: DEFAULT_ENABLED_CAPABILITY_DOMAINS,
      harnesses: HARNESS_ID_LIST.map((harnessId) => {
        const provider = IntegrationFactory.createCapabilityProvider(harnessId);
        return {
          harnessId,
          displayName: provider.config.displayName,
          capabilities: provider.capabilities,
          versionPolicy: provider.config.versionPolicy,
        };
      }),
    };
  }

  /** Re-run availability/version detection for one harness or the full set. */
  async refresh(harnessId?: HarnessId): Promise<void> {
    this.invalidate(harnessId);
    if (harnessId) {
      await this.getInstalledCapabilities(harnessId);
      return;
    }
    await Promise.all(
      HARNESS_ID_LIST.map((id) => this.getInstalledCapabilities(id))
    );
  }

  /** Invalidate cached installed availability and version information. */
  invalidate(harnessId?: HarnessId): void {
    if (harnessId) {
      this.installedCache.delete(harnessId);
      return;
    }
    this.installedCache.clear();
  }

  dispose(): void {
    for (const subscription of this.statusSubscriptions) {
      subscription.dispose();
    }
    this.statusSubscriptions.length = 0;
    this.installedCache.clear();
  }

  private async detectInstalledCapabilities(
    source: HarnessCapabilitySource
  ): Promise<InstalledHarnessCapabilities> {
    const detection = await detectHarness(source.provider);
    const available = detection.available;
    const version = detection.rawVersion;
    const facts = source.provider.capabilities;
    const descriptor = {
      harnessId: source.provider.config.harnessId,
      ...facts,
    };

    return {
      available,
      ...(version ? { version } : {}),
      ...(detection.version ? { versionAssessment: detection.version } : {}),
      descriptor,
      effective: this.resolveEnabledDomains(descriptor, version),
    };
  }

  private resolveEnabledDomains(
    descriptor: HarnessCapabilityDescriptor,
    installedVersion: string | undefined
  ): InstalledHarnessCapabilities["effective"] {
    const effective: Record<string, unknown> = {};
    for (const domain of this.enabledDomains) {
      const domainDescriptor = descriptor[domain];
      if (!domainDescriptor) {
        continue;
      }
      effective[domain] = this.resolveCapabilityValue(
        domainDescriptor,
        installedVersion
      );
    }
    return effective as InstalledHarnessCapabilities["effective"];
  }

  private resolveCapabilityValue(
    value: CapabilityDeclaration | object,
    installedVersion: string | undefined
  ): EffectiveCapabilityState | Record<string, unknown> {
    if (isCapabilityDeclaration(value)) {
      return this.resolveDeclaration(value, installedVersion);
    }
    const resolved: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (child !== undefined) {
        resolved[key] = this.resolveCapabilityValue(child, installedVersion);
      }
    }
    return resolved;
  }

  private resolveDeclaration(
    declaration: CapabilityDeclaration,
    installedVersion: string | undefined
  ): EffectiveCapabilityState {
    const verified = Boolean(
      installedVersion &&
      declaration.verification?.verifiedVersions.some((range) =>
        versionSatisfies(installedVersion, range)
      )
    );

    return {
      fidelity: declaration.fidelity,
      mechanism: declaration.mechanism,
      verification: verified ? "verified" : "unknown",
    };
  }

  private validateEnabledDomains(): void {
    HarnessCapabilityRegistry.validateEnabledDomainList(this.enabledDomains);
  }

  private static validateEnabledDomainList(
    enabledDomains: readonly CapabilityDomain[]
  ): void {
    const knownDomains = Object.values(
      CAPABILITY_DOMAINS
    ) as CapabilityDomain[];
    if (new Set(enabledDomains).size !== enabledDomains.length) {
      throw new Error("Harness capability domains must be unique");
    }
    for (const domain of enabledDomains) {
      if (!knownDomains.includes(domain)) {
        throw new Error(`Unknown capability domain ${String(domain)}`);
      }
    }
  }

  private static validateDescriptor(
    harnessId: HarnessId,
    facts: HarnessCapabilityFacts | HarnessCapabilityDescriptor,
    enabledDomains: readonly CapabilityDomain[]
  ): void {
    for (const domain of enabledDomains) {
      const descriptor = facts[domain];
      if (!descriptor) {
        throw new Error(`Missing capability domain ${harnessId}.${domain}`);
      }
      for (const leaf of requiredLeavesForDomain(domain)) {
        if (
          !isRecord(descriptor) ||
          !Object.prototype.hasOwnProperty.call(descriptor, leaf)
        ) {
          throw new Error(`Missing capability ${harnessId}.${domain}.${leaf}`);
        }
      }
      for (const [path, value] of findCapabilityLeaves(descriptor)) {
        if (!isCapabilityDeclaration(value)) {
          throw new Error(
            `Invalid capability declaration ${harnessId}.${domain}.${path}`
          );
        }
        HarnessCapabilityRegistry.validateDeclaration(
          harnessId,
          `${domain}.${path}`,
          value
        );
      }
    }
  }

  private static validateDeclaration(
    harnessId: HarnessId,
    capability: string,
    declaration: CapabilityDeclaration
  ): void {
    if (
      declaration.fidelity === CAPABILITY_FIDELITIES.UNSUPPORTED &&
      declaration.mechanism !== CAPABILITY_MECHANISMS.NONE
    ) {
      throw new Error(
        `Unsupported capability ${harnessId}.${capability} must use mechanism none`
      );
    }
    if (
      declaration.fidelity !== CAPABILITY_FIDELITIES.UNSUPPORTED &&
      declaration.mechanism === CAPABILITY_MECHANISMS.NONE
    ) {
      throw new Error(
        `Supported capability ${harnessId}.${capability} cannot use mechanism none`
      );
    }
    if (
      declaration.fidelity !== CAPABILITY_FIDELITIES.UNSUPPORTED &&
      (!declaration.verification ||
        declaration.verification.verifiedVersions.length === 0 ||
        !declaration.verification.reference)
    ) {
      throw new Error(
        `Supported capability ${harnessId}.${capability} must include verification evidence`
      );
    }
  }

  private requireSource(harnessId: HarnessId): HarnessCapabilitySource {
    const source = this.sources.get(harnessId);
    if (!source) {
      throw new Error(`Missing capability source for harness ${harnessId}`);
    }
    return source;
  }

  private static createDefaultSource(
    harnessId: HarnessId
  ): HarnessCapabilitySource {
    return { provider: IntegrationFactory.createCapabilityProvider(harnessId) };
  }
}

function isCapabilityDeclaration(
  value: unknown
): value is CapabilityDeclaration {
  return (
    typeof value === "object" &&
    value !== null &&
    "fidelity" in value &&
    "mechanism" in value
  );
}

function requiredLeavesForDomain(domain: CapabilityDomain): readonly string[] {
  switch (domain) {
    case CAPABILITY_DOMAINS.PERMISSIONS:
      return Object.values(PERMISSION_CAPABILITY_KEYS);
    case CAPABILITY_DOMAINS.PROMPT_INPUTS:
      return [PROMPT_INPUT_CAPABILITY_KEYS.IMAGES];
    case CAPABILITY_DOMAINS.HEADLESS_CONTROL:
      return [HEADLESS_CONTROL_CAPABILITY_KEYS.STEERING];
    case CAPABILITY_DOMAINS.MCP:
      return [MCP_CAPABILITY_KEYS.PER_SERVER_TOOL_FILTERING];
    case CAPABILITY_DOMAINS.SANDBOX:
      return [SANDBOX_CAPABILITY_KEYS.TERMINAL];
    case CAPABILITY_DOMAINS.REASONING:
      return [REASONING_CAPABILITY_KEYS.EFFORT];
    case CAPABILITY_DOMAINS.HOOKS:
      return HOOK_EVENT_ORDER;
  }
}

function findCapabilityLeaves(
  value: object,
  prefix = ""
): Array<[string, unknown]> {
  const declarations: Array<[string, unknown]> = [];
  const entries = Object.entries(value);
  if (entries.length === 0) {
    return prefix ? [[prefix, value]] : declarations;
  }
  for (const [key, child] of entries) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isCapabilityDeclaration(child)) {
      declarations.push([path, child]);
    } else if (isRecord(child)) {
      declarations.push(...findCapabilityLeaves(child, path));
    } else {
      declarations.push([path, child]);
    }
  }
  return declarations;
}
