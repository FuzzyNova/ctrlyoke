import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Modal } from "@components/shared/Modal";
import { UpdateCheckQuestion } from "@components/shared/UpdateCheckQuestion";
import { useInboundMessageRouter } from "@messaging/inboundMessageRouter";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import {
  HOSTED_TRANSPORT_STATE_EVENT,
  HOSTED_TRANSPORT_STATES,
  MESSAGE_TYPES,
} from "@root/types/DashboardConstants";
import { UPDATE_AUTOMATIC_SETTINGS } from "@root/types/UpdateCheckTypes";
import {
  receiveStatus,
  resetUpdateCheckStore,
} from "../../fixtures/updateCheck";

const TITLE = "Check for updates automatically?";

const postMessage = vi.fn();

const answers = () =>
  postMessage.mock.calls
    .map(([message]) => message)
    .filter(
      (message) => message.type === MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT
    );

const question = () => screen.queryByRole("dialog", { name: TITLE });

function mount() {
  renderHook(() => useInboundMessageRouter());
  return render(<UpdateCheckQuestion />);
}

describe("UpdateCheckQuestion", () => {
  beforeEach(() => {
    postMessage.mockReset();
    window.vscodeApi = {
      postMessage,
      getState: () => undefined,
      setState: () => undefined,
    };
    resetUpdateCheckStore();
    useUiStore.setState({
      startupReady: true,
      workspaceFolderRequired: false,
      workspaceInitRequired: false,
      showLayoutPreference: false,
    });
    useSettingsStore.setState({
      serverRestart: null,
      globalSettingsReadOnly: false,
    });
  });

  it("shows nothing until the host sends a status", () => {
    mount();
    expect(question()).toBeNull();
  });

  it("shows nothing when the status does not say to ask", () => {
    mount();
    receiveStatus({ askConsent: false });
    expect(question()).toBeNull();
  });

  it("uses exactly the approved wording", () => {
    mount();
    receiveStatus();

    const dialog = question()!;
    expect(dialog.querySelector("h2")!.textContent).toBe(TITLE);
    expect(dialog.querySelector("p")!.textContent).toBe(
      "ctrlyoke can contact the npm registry about once a day to see whether a new version is available. npm, Inc. (United States) receives this machine's IP address and the request for the ctrlyoke package. Fuzzy Nova LLC, the maker of ctrlyoke, receives nothing. You can change this at any time in Settings → About."
    );
    expect(
      screen.getByRole("link", { name: "Privacy Policy" })
    ).toHaveAttribute("href", "https://ctrlyoke.dev/privacy/");
    const yes = screen.getByRole("button", {
      name: "Yes, check automatically",
    });
    const no = screen.getByRole("button", { name: "No" });
    // Yes comes first, and neither is styled or focused above the other.
    expect(yes.compareDocumentPosition(no)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(yes.className).toBe(no.className);
    expect(document.activeElement).toBe(dialog);
  });

  it.each([
    ["Yes, check automatically", true],
    ["No", false],
  ])("saves %s and closes", (name, enabled) => {
    mount();
    receiveStatus();

    fireEvent.click(screen.getByRole("button", { name }));

    expect(answers()).toEqual([
      { type: MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT, enabled },
    ]);
    expect(question()).toBeNull();
  });

  it.each<[string, () => void]>([
    [
      "the close button",
      () =>
        fireEvent.click(screen.getByRole("button", { name: "Close modal" })),
    ],
    ["Escape", () => fireEvent.keyDown(document, { key: "Escape" })],
    [
      "a click outside",
      () =>
        fireEvent.click(
          screen.getByRole("button", { name: "Close modal backdrop" })
        ),
    ],
  ])("saves nothing and stays closed after %s", (_name, close) => {
    mount();
    receiveStatus();

    act(close);
    expect(question()).toBeNull();

    receiveStatus({ checking: true });
    expect(question()).toBeNull();
    expect(answers()).toEqual([]);
  });

  it("closes when another browser answers", () => {
    mount();
    receiveStatus();

    receiveStatus({
      askConsent: false,
      automaticSetting: UPDATE_AUTOMATIC_SETTINGS.OFF,
    });

    expect(question()).toBeNull();
    expect(answers()).toEqual([]);
  });

  it("waits for startup to finish", () => {
    useUiStore.setState({ startupReady: false });
    mount();
    receiveStatus();
    expect(question()).toBeNull();

    act(() => useUiStore.setState({ startupReady: true }));
    expect(question()).not.toBeNull();
  });

  it("stays out of the way of another dialog", async () => {
    renderHook(() => useInboundMessageRouter());
    const view = (otherOpen: boolean) => (
      <>
        <Modal isOpen={otherOpen} onClose={() => {}} title="Approve?">
          body
        </Modal>
        <UpdateCheckQuestion />
      </>
    );
    const { rerender } = render(view(true));
    receiveStatus();
    expect(question()).toBeNull();

    await act(async () => rerender(view(false)));
    expect(question()).not.toBeNull();

    await act(async () => rerender(view(true)));
    expect(question()).toBeNull();
  });

  it("hides while a browser has no connection", () => {
    mount();
    receiveStatus();
    const setTransport = (state?: typeof window.__ctrlyokeTransportState) =>
      act(() => {
        window.__ctrlyokeTransportState = state;
        window.dispatchEvent(new Event(HOSTED_TRANSPORT_STATE_EVENT));
      });

    setTransport(HOSTED_TRANSPORT_STATES.FAILED);
    expect(question()).toBeNull();

    setTransport(undefined);
    expect(question()).not.toBeNull();
  });
});
