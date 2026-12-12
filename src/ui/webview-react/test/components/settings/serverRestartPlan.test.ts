import { describe, expect, it } from "vitest";
import {
  describePendingRestart,
  isLoopbackAddress,
  resolveServerRestartOutcome,
  type PendingRestartInput,
} from "@components/settings/serverRestartPlan";
import { SERVER_RESTART_OUTCOMES } from "@root/types/DashboardConstants";
import type { RunningServerSettings } from "@root/types/WebviewMessageTypes";

const RUNNING: RunningServerSettings = {
  port: 4747,
  fallbackPorts: [4748],
  bindAddress: "0.0.0.0",
  tls: { enabled: false, certPath: "", keyPath: "" },
};

function input(
  saved: Partial<RunningServerSettings>,
  rest: Partial<PendingRestartInput> = {}
): PendingRestartInput {
  return {
    running: RUNNING,
    saved: { ...RUNNING, ...saved },
    certificateGeneratedSinceStart: false,
    tokenRegenerated: false,
    isBrowser: true,
    clientIsLocal: false,
    ...rest,
  };
}

describe("describePendingRestart", () => {
  it("lists nothing when the saved settings are the running ones", () => {
    expect(describePendingRestart(input({}))).toEqual([]);
  });

  it("warns a browser that a new port changes its address, and the panel not at all", () => {
    const [browser] = describePendingRestart(input({ port: 4800 }));
    expect(browser.label).toBe("Port");
    expect(browser.warning?.text).toContain("port 4800");
    expect(browser.warning?.lockout).toBe(false);
    const [panel] = describePendingRestart(
      input({ port: 4800 }, { isBrowser: false })
    );
    expect(panel.warning).toBeUndefined();
  });

  it("calls a loopback bind a lockout only for a browser on another device", () => {
    const remote = describePendingRestart(input({ bindAddress: "127.0.0.1" }));
    expect(remote[0].warning?.lockout).toBe(true);
    const local = describePendingRestart(
      input({ bindAddress: "127.0.0.1" }, { clientIsLocal: true })
    );
    expect(local[0]).toEqual({ label: "Bind address" });
  });

  it("names HTTPS, a new certificate, fallback ports, and the token", () => {
    expect(
      describePendingRestart(
        input(
          {
            fallbackPorts: [],
            tls: { enabled: true, certPath: "/c", keyPath: "/k" },
          },
          { tokenRegenerated: true }
        )
      ).map((change) => change.label)
    ).toEqual(["Fallback ports", "HTTPS", "Access token"]);
    const tlsRunning = {
      ...RUNNING,
      tls: { enabled: true, certPath: "/c", keyPath: "/k" },
    };
    expect(
      describePendingRestart({
        ...input({}),
        running: tlsRunning,
        saved: tlsRunning,
        certificateGeneratedSinceStart: true,
      }).map((change) => change.label)
    ).toEqual(["Certificate"]);
  });
});

describe("resolveServerRestartOutcome", () => {
  const here = { href: "https://192.168.1.5:4747/?token=abc#x" };
  const restart = {
    port: 4747,
    https: true,
    loopbackOnly: false,
    tokenChanged: false,
  };

  it("reconnects when the address is unchanged", () => {
    expect(resolveServerRestartOutcome(restart, here, false)).toEqual({
      kind: SERVER_RESTART_OUTCOMES.RECONNECT,
    });
  });

  it("offers the new address, keeping the token, when the port or scheme changes", () => {
    expect(
      resolveServerRestartOutcome(
        { ...restart, port: 4800, https: false },
        here,
        false
      )
    ).toEqual({
      kind: SERVER_RESTART_OUTCOMES.MOVED,
      url: "http://192.168.1.5:4800/?token=abc",
    });
  });

  it("reports a lockout and a new token before any address", () => {
    expect(
      resolveServerRestartOutcome(
        { ...restart, loopbackOnly: true, tokenChanged: true },
        here,
        false
      ).kind
    ).toBe(SERVER_RESTART_OUTCOMES.LOCKED_OUT);
    expect(
      resolveServerRestartOutcome(
        { ...restart, loopbackOnly: true, tokenChanged: true },
        here,
        true
      ).kind
    ).toBe(SERVER_RESTART_OUTCOMES.NEW_TOKEN);
  });
});

describe("isLoopbackAddress", () => {
  it("matches the loopback forms only", () => {
    for (const address of ["127.0.0.1", "127.1.2.3", "localhost", "::1"])
      expect(isLoopbackAddress(address)).toBe(true);
    for (const address of ["0.0.0.0", "192.168.1.5", "::"])
      expect(isLoopbackAddress(address)).toBe(false);
  });
});
