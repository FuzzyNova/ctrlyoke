import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AboutSection } from "@components/settings/AboutSection";
import { writeClipboardText } from "@utils/clipboard";
import { useInboundMessageRouter } from "@messaging/inboundMessageRouter";
import { useAboutStore } from "@store/aboutStore";
import { useSettingsStore, type HarnessStatus } from "@store/settingsStore";
import {
  CLI_DISTRIBUTIONS,
  HARNESS_DISPLAY_ORDER,
  HARNESS_IDS,
  HARNESS_STATUS_STRINGS,
  HARNESS_VERSION_STATUSES,
  MESSAGE_TYPES,
  getHarnessDisplayName,
  type HarnessId,
  type HarnessVersionStatus,
} from "@root/types/DashboardConstants";

vi.mock("@utils/clipboard", () => ({ writeClipboardText: vi.fn() }));

const postMessage = vi.fn();

const info = {
  version: "1.2.3",
  distribution: CLI_DISTRIBUTIONS.NPM,
  nodeVersion: "v22.14.0",
  packageRoot: "/opt/node/lib/node_modules/ctrlyoke",
  harnesses: HARNESS_DISPLAY_ORDER.map((harnessId) => ({
    harnessId,
    minimumVersion: "2.0.0",
    testedWithVersion: "2.5.0",
  })),
};

function detected(
  status: HarnessVersionStatus,
  installedVersion?: string
): HarnessStatus {
  return {
    available: true,
    status: HARNESS_STATUS_STRINGS.AVAILABLE,
    version: {
      status,
      ...(installedVersion ? { installedVersion } : {}),
      minimumVersion: "2.0.0",
      testedWithVersion: "2.5.0",
      updateCommand: "update-it",
    },
  };
}

const notInstalled: HarnessStatus = {
  available: false,
  status: HARNESS_STATUS_STRINGS.UNAVAILABLE,
};

function setStatuses(statuses: Partial<Record<HarnessId, HarnessStatus>>) {
  useSettingsStore.setState({
    harnessStatus: {
      ...(Object.fromEntries(
        HARNESS_DISPLAY_ORDER.map((id) => [id, notInstalled])
      ) as Record<HarnessId, HarnessStatus>),
      ...statuses,
    },
  });
}

const row = (harnessId: HarnessId) =>
  screen.getByRole("listitem", { name: getHarnessDisplayName(harnessId) });

const installedCell = (harnessId: HarnessId) =>
  within(row(harnessId)).getByText("Installed").nextElementSibling;

const aboutRequests = () =>
  postMessage.mock.calls.filter(
    ([message]) => message.type === MESSAGE_TYPES.REQUEST_ABOUT_INFO
  ).length;

describe("AboutSection", () => {
  beforeEach(() => {
    postMessage.mockReset();
    vi.mocked(writeClipboardText).mockReset().mockResolvedValue(undefined);
    window.vscodeApi = {
      postMessage,
      getState: () => undefined,
      setState: () => undefined,
    };
    useAboutStore.setState({ info: null, isOpen: false });
    setStatuses({});
  });

  it("requests the facts and shows loading until the reply arrives", () => {
    renderHook(() => useInboundMessageRouter());
    render(<AboutSection />);

    expect(aboutRequests()).toBe(1);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Loading version details…"
    );

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: MESSAGE_TYPES.ABOUT_INFO_UPDATED, ...info },
        })
      );
    });

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("1.2.3")).toBeInTheDocument();
    expect(screen.getByText("npm package")).toBeInTheDocument();
    expect(screen.getByText("v22.14.0")).toBeInTheDocument();
    expect(screen.getByText(info.packageRoot)).toBeInTheDocument();
  });

  it("asks again after a reconnect, but only while the tab is open", () => {
    renderHook(() => useInboundMessageRouter());
    const startupComplete = () =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: { type: MESSAGE_TYPES.STARTUP_COMPLETE },
          })
        );
      });
    const view = render(<AboutSection />);

    startupComplete();
    expect(aboutRequests()).toBe(2);

    view.unmount();
    startupComplete();
    expect(aboutRequests()).toBe(2);
  });

  it("lists every harness in display order with its version policy", () => {
    useAboutStore.setState({ info });
    render(<AboutSection />);

    const rows = screen.getAllByRole("listitem");
    expect(rows.map((item) => item.getAttribute("aria-label"))).toEqual(
      HARNESS_DISPLAY_ORDER.map(getHarnessDisplayName)
    );
    for (const item of rows) {
      expect(
        within(item).getByText("Minimum").nextElementSibling
      ).toHaveTextContent("2.0.0");
      expect(
        within(item).getByText("Tested with").nextElementSibling
      ).toHaveTextContent("2.5.0");
    }
  });

  it.each<[string, HarnessStatus, string]>([
    [
      "checking",
      { available: false, status: HARNESS_STATUS_STRINGS.CHECKING },
      "Checking…",
    ],
    [
      "supported",
      detected(HARNESS_VERSION_STATUSES.SUPPORTED, "2.1.0"),
      "2.1.0",
    ],
    [
      "newer than tested with",
      detected(HARNESS_VERSION_STATUSES.SUPPORTED, "9.0.0"),
      "9.0.0",
    ],
    [
      "version unknown",
      detected(HARNESS_VERSION_STATUSES.UNKNOWN),
      "Version unknown",
    ],
    ["not installed", notInstalled, "Not installed"],
  ])("shows the %s state without a warning", (_name, status, label) => {
    useAboutStore.setState({ info });
    setStatuses({ [HARNESS_IDS.CLAUDE_CLI]: status });
    render(<AboutSection />);

    expect(installedCell(HARNESS_IDS.CLAUDE_CLI)).toHaveTextContent(label);
    expect(row(HARNESS_IDS.CLAUDE_CLI)).not.toHaveTextContent(
      /minimum supported|newer|Update with/
    );
  });

  it("warns when the installed version is below the minimum", () => {
    useAboutStore.setState({ info });
    setStatuses({
      [HARNESS_IDS.CLAUDE_CLI]: detected(
        HARNESS_VERSION_STATUSES.BELOW_MINIMUM,
        "1.0.0"
      ),
    });
    render(<AboutSection />);

    expect(installedCell(HARNESS_IDS.CLAUDE_CLI)).toHaveTextContent("1.0.0");
    expect(row(HARNESS_IDS.CLAUDE_CLI)).toHaveTextContent(
      `${getHarnessDisplayName(HARNESS_IDS.CLAUDE_CLI)} 1.0.0 is older than the minimum supported version 2.0.0 and may not work correctly. Update with: update-it`
    );
  });

  it("copies the facts and harness versions as plain text", async () => {
    useAboutStore.setState({ info });
    setStatuses({
      [HARNESS_IDS.ANTIGRAVITY_CLI]: {
        available: false,
        status: HARNESS_STATUS_STRINGS.CHECKING,
      },
      [HARNESS_IDS.CLAUDE_CLI]: detected(
        HARNESS_VERSION_STATUSES.SUPPORTED,
        "2.1.0"
      ),
      [HARNESS_IDS.CODEX_CLI]: detected(HARNESS_VERSION_STATUSES.UNKNOWN),
    });
    render(<AboutSection />);

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Copy version details" })
      );
    });

    const policy = "(minimum 2.0.0, tested with 2.5.0)";
    expect(writeClipboardText).toHaveBeenCalledWith(
      [
        "ctrlyoke",
        "Version: 1.2.3",
        "Installed as: npm package",
        "Node.js: v22.14.0",
        "Package path: /opt/node/lib/node_modules/ctrlyoke",
        "",
        "Harnesses",
        `Antigravity CLI: Checking… ${policy}`,
        `Claude Code: 2.1.0 ${policy}`,
        `Codex: Version unknown ${policy}`,
        `Copilot CLI: Not installed ${policy}`,
        `OpenCode: Not installed ${policy}`,
        `Qwen Code: Not installed ${policy}`,
      ].join("\n")
    );
  });
});
