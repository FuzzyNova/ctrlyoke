import { getErrorMessage } from "./ErrorUtils";

export const UPDATE_CHECK_REGISTRY_URL =
  "https://registry.npmjs.org/ctrlyoke/latest";
const MAX_RESPONSE_BYTES = 16 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;

export interface UpdateCheckRelease {
  version: string;
  nodeEngine: string;
}

export type UpdateCheckFetch = typeof fetch;

export class UpdateCheckClientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpdateCheckClientError";
  }
}

/** Minimal npm registry client; sends no identifying headers or query data. */
export class UpdateCheckClient {
  constructor(
    private readonly fetchFn: UpdateCheckFetch = (input, init) =>
      fetch(input, init),
    private readonly timeoutSignal: () => AbortSignal = () =>
      AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  ) {}

  async fetchLatest(signal?: AbortSignal): Promise<UpdateCheckRelease> {
    let response: Response;
    try {
      response = await this.fetchFn(UPDATE_CHECK_REGISTRY_URL, {
        headers: {},
        signal: signal
          ? AbortSignal.any([signal, this.timeoutSignal()])
          : this.timeoutSignal(),
      });
    } catch (error) {
      throw new UpdateCheckClientError(
        `Could not check npm for updates: ${getErrorMessage(error)}`
      );
    }
    if (!response.ok) {
      throw new UpdateCheckClientError(
        `The npm update check failed (HTTP ${response.status})`
      );
    }
    const declaredSize = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredSize) && declaredSize > MAX_RESPONSE_BYTES) {
      throw new UpdateCheckClientError("The npm update response is too large");
    }
    let body: unknown;
    try {
      const text = await response.text();
      if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
        throw new UpdateCheckClientError(
          "The npm update response is too large"
        );
      }
      body = JSON.parse(text) as unknown;
    } catch (error) {
      if (error instanceof UpdateCheckClientError) throw error;
      throw new UpdateCheckClientError(
        "The npm update response is not valid JSON"
      );
    }
    if (
      typeof body !== "object" ||
      body === null ||
      typeof (body as { version?: unknown }).version !== "string" ||
      !/^\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?$/.test(
        (body as { version: string }).version
      ) ||
      typeof (body as { engines?: { node?: unknown } }).engines?.node !==
        "string" ||
      !(body as { engines: { node: string } }).engines.node.trim()
    ) {
      throw new UpdateCheckClientError(
        "The npm update response is missing a valid version or engines.node"
      );
    }
    return {
      version: (body as { version: string }).version,
      nodeEngine: (body as { engines: { node: string } }).engines.node,
    };
  }
}
