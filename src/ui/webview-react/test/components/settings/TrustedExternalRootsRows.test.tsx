import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TrustedExternalRootsRows } from "@components/settings/defaults/TrustedExternalRootsRows";
import { SETTING_SCOPES, MESSAGE_TYPES } from "@/types/messages";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import type { DefaultTrustedExternalRoots } from "@root/types/DashboardConstants";
import type {
  FullGlobalSettings,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";

// The vscode mock is set up in test/setup.ts (window.vscodeApi).
const postMessageSpy = vi.fn();

beforeEach(() => {
  (
    window.vscodeApi as unknown as { postMessage: ReturnType<typeof vi.fn> }
  ).postMessage = postMessageSpy;
  postMessageSpy.mockClear();
});

function createSettings(
  overrides?: Partial<typeof CTRLYOKE_SETTINGS_DEFAULTS.permissions>
): FullGlobalSettings {
  return {
    settings: {
      ...CTRLYOKE_SETTINGS_DEFAULTS,
      permissions: {
        ...CTRLYOKE_SETTINGS_DEFAULTS.permissions,
        ...overrides,
      },
    },
    sources: {},
    isMultiRoot: false,
  };
}

describe("TrustedExternalRootsRows", () => {
  it("renders user-scope roots without decision status controls", () => {
    render(
      <TrustedExternalRootsRows
        settings={createSettings({
          trustedExternalRoots: ["/home/user/logs", "/var/log/my-tool"],
        })}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={() => {}}
        onReset={() => {}}
      />
    );

    expect(screen.getByText("/home/user/logs")).toBeInTheDocument();
    expect(screen.getByText("/var/log/my-tool")).toBeInTheDocument();
    expect(screen.queryByText("Approved")).not.toBeInTheDocument();
    expect(screen.queryByText("Pending")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Allow /i })
    ).not.toBeInTheDocument();
  });

  it("adds a trimmed manual path through the shared editor", async () => {
    const onUpdate = vi.fn();
    const user = userEvent.setup();
    render(
      <TrustedExternalRootsRows
        settings={createSettings()}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={onUpdate}
        onReset={() => {}}
      />
    );

    await user.type(
      screen.getByRole("textbox", { name: /External directory path/i }),
      "  /home/user/logs  "
    );
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(onUpdate).toHaveBeenCalledWith("permissions.trustedExternalRoots", [
      "/home/user/logs",
    ]);
  });

  it("shows workspace decisions and posts decision changes without editing the request list", async () => {
    const user = userEvent.setup();
    render(
      <TrustedExternalRootsRows
        settings={{
          ...createSettings({ trustedExternalRoots: ["/shared/logs"] }),
          externalFileRootsByScope: {
            user: [],
            workspace: [{ path: "/shared/logs", decision: "deny" }],
          },
        }}
        activeScope={SETTING_SCOPES.WORKSPACE}
        onUpdate={() => {}}
        onReset={() => {}}
      />
    );

    expect(screen.getByText("Denied")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Allow /shared/logs" })
    );

    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.UPDATE_EXTERNAL_ROOT_DECISION,
      scope: SETTING_SCOPES.WORKSPACE,
      path: "/shared/logs",
      decision: "allow",
    });
  });

  it("posts BROWSE_AND_ADD_EXTERNAL_ROOT with the active scope when 'Add folder…' is clicked", async () => {
    const user = userEvent.setup();
    render(
      <TrustedExternalRootsRows
        settings={createSettings()}
        activeScope={SETTING_SCOPES.WORKSPACE}
        onUpdate={() => {}}
        onReset={() => {}}
      />
    );

    await user.click(screen.getByRole("button", { name: /Add folder/i }));

    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.BROWSE_AND_ADD_EXTERNAL_ROOT,
      scope: SETTING_SCOPES.WORKSPACE,
    });
  });

  it("reflects the offerTrustForUntrustedFileLinks setting and calls onUpdate on toggle", async () => {
    const onUpdate = vi.fn();
    const user = userEvent.setup();
    render(
      <TrustedExternalRootsRows
        settings={createSettings()}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={onUpdate}
        onReset={() => {}}
      />
    );

    const checkbox = screen.getByRole("checkbox", {
      name: /Offer trust for untrusted file links/i,
    }) as HTMLInputElement;
    expect(checkbox.checked).toBe(
      CTRLYOKE_SETTINGS_DEFAULTS.ui.offerTrustForUntrustedFileLinks
    );

    await user.click(checkbox);

    expect(onUpdate).toHaveBeenCalledWith(
      "ui.offerTrustForUntrustedFileLinks",
      !CTRLYOKE_SETTINGS_DEFAULTS.ui.offerTrustForUntrustedFileLinks
    );
  });
});

describe("Folders agents get by default", () => {
  const PATH = "defaults.trustedExternalRoots";
  const TRUSTED = {
    user: ["/trusted/user"],
    workspace: [
      { path: "/trusted/workspace", decision: "allow" as const },
      { path: "/trusted/pending" },
    ],
  };

  function renderRow(
    value: string[] | "all" | null | undefined,
    activeScope: SettingWriteScope = SETTING_SCOPES.USER
  ) {
    const onUpdate = vi.fn();
    const onReset = vi.fn();
    const settings = createSettings();
    render(
      <TrustedExternalRootsRows
        settings={{
          ...settings,
          settings: {
            ...settings.settings,
            defaults: {
              ...settings.settings.defaults,
              // Unset is absent from a real payload's layers.
              trustedExternalRoots: value as DefaultTrustedExternalRoots,
            },
          },
          sources: value === undefined ? {} : { [PATH]: activeScope },
          externalFileRootsByScope: TRUSTED,
        }}
        activeScope={activeScope}
        onUpdate={onUpdate}
        onReset={onReset}
      />
    );
    return { onUpdate, onReset, user: userEvent.setup() };
  }

  const select = () =>
    screen.getByRole("button", {
      name: /property defaults\.trustedExternalRoots$/,
    });
  // An option, not the trigger (named "<value>, property …").
  const option = (name: RegExp) =>
    screen
      .getAllByRole("button", { name })
      .find(
        (element) => !/property/.test(element.getAttribute("aria-label") ?? "")
      )!;
  const customList = () =>
    within(
      screen.getByRole("group", { name: "Folders agents get by default" })
    );

  it.each([
    ["unset", undefined, "All folders I trust"],
    ["all", "all" as const, "All folders I trust"],
    ["null", null, "None"],
    ["a list", ["/agents/only"], "Custom"],
  ])("shows %s", (_name, value, label) => {
    renderRow(value);

    expect(select()).toHaveTextContent(label);
  });

  describe.each([SETTING_SCOPES.USER, SETTING_SCOPES.WORKSPACE])(
    "at %s scope",
    (scope) => {
      it.each([
        [["/agents/only"], /^All folders I trust/, "all"],
        ["all" as const, /^None/, null],
      ])("writes the choice over %j", async (value, choice, written) => {
        const { onUpdate, user } = renderRow(value, scope);

        await user.click(select());
        await user.click(option(choice));

        expect(onUpdate).toHaveBeenCalledWith(PATH, written);
      });

      it("starts Custom from the folders agents get now", async () => {
        const { onUpdate, user } = renderRow("all", scope);

        await user.click(select());
        await user.click(option(/^Custom/));

        expect(onUpdate).toHaveBeenCalledWith(
          PATH,
          scope === SETTING_SCOPES.USER
            ? ["/trusted/user"]
            : ["/trusted/user", "/trusted/workspace"]
        );
      });

      it("adds, removes, and browses the custom list", async () => {
        const { onUpdate, user } = renderRow(["/agents/only"], scope);

        await user.type(
          customList().getByRole("textbox", {
            name: "External directory path",
          }),
          "/agents/more"
        );
        await user.click(customList().getByRole("button", { name: "Add" }));
        expect(onUpdate).toHaveBeenLastCalledWith(PATH, [
          "/agents/only",
          "/agents/more",
        ]);

        await user.click(
          customList().getByRole("button", { name: "Delete /agents/only" })
        );
        expect(onUpdate).toHaveBeenLastCalledWith(PATH, []);

        await user.click(
          customList().getByRole("button", { name: /Add folder/ })
        );
        expect(postMessageSpy).toHaveBeenCalledWith({
          type: MESSAGE_TYPES.BROWSE_AND_ADD_EXTERNAL_ROOT,
          scope,
          target: PATH,
        });
      });
    }
  );

  describe.each([SETTING_SCOPES.USER, SETTING_SCOPES.WORKSPACE])(
    "with a malformed value at %s scope",
    (scope) => {
      const renderMalformed = () =>
        renderRow("none" as unknown as "all", scope);

      it("shows None, which is what agents get", () => {
        renderMalformed();

        expect(select()).toHaveTextContent("None");
      });

      it.each([
        [/^All folders I trust/, "all"],
        [/^None/, null],
        [/^Custom/, []],
      ])("writes the value of %s", async (choice, written) => {
        const { onUpdate, user } = renderMalformed();

        await user.click(select());
        await user.click(option(choice));

        expect(onUpdate).toHaveBeenCalledWith(PATH, written);
      });
    }
  );

  it("resets a value the active scope sets", async () => {
    const { onReset, user } = renderRow(null);

    await user.click(
      screen.getByRole("button", {
        name: "Reset Folders agents get by default",
      })
    );

    expect(onReset).toHaveBeenCalledWith(PATH);
  });
});
