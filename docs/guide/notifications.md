# Notifications

ctrlyoke can tell you when a workflow or step finishes, and when a harness
raises an event you care about, such as asking for permission. Notifications
can appear as VS Code popups, as browser notifications from the
[browser dashboard](/guide/remote-dashboard), or as push notifications on your
phone.

Configure them in **Settings → Notifications**.

![The Notifications settings tab. VS Code notifications is on, Browser notifications is set to Push with "Permission: Permission not yet granted", "Push subscription: Not subscribed", an Enable push notifications button and a note that phone notifications require HTTPS. Workflow complete is All, Prompt complete is None and Waiting for input is on. Of the eight hook events only Notification is checked. Include workflow name and Include prompt name are on, and Toast notifications is All](/screenshots/notifications-tab-1344x3050.png)

## Channels

| Channel                   | Where it appears                                 | Setting                                                                                               |
| ------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| **VS Code notifications** | A popup in the VS Code window running ctrlyoke   | [`notifications.vscode.enabled`](/reference/settings#notifications-vscode-enabled) (on by default)    |
| **Browser notifications** | A system notification from the browser dashboard | [`notifications.browser.mode`](/reference/settings#notifications-browser-mode) (**Never** by default) |

VS Code popups have an **Open Dashboard** button. Popups for a failure also
have **View Output**, which opens ctrlyoke's output channel.

### Browser notifications

**Browser notifications** has three modes:

| Mode               | What happens                                                                                                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Never**          | No browser notifications.                                                                                                                                                         |
| **Connected Only** | An open browser dashboard shows a system notification. Nothing arrives once every dashboard tab is closed.                                                                        |
| **Push**           | ctrlyoke sends a Web Push notification to browsers and phones subscribed through this project's server, even when the dashboard isn't open. Needs Pro or the remote-access trial. |

To turn them on:

1. Choose a mode in **Settings → Notifications**.
2. Open the browser dashboard on the device that should receive them, go to
   the same tab, and select **Enable browser notifications** (or **Enable push
   notifications** in Push mode).
3. Allow notifications when the browser asks.

The box under the mode shows the browser's **Permission** and, in Push mode,
whether this device has a **Push subscription**. Once it is subscribed, a
**Disable push notifications** button removes the subscription. If the
permission reads "Blocked", allow notifications for the site in the browser's
own settings.

Browsers only allow notifications on a secure page: `localhost`, or HTTPS. To
receive them on a phone or another computer, turn on HTTPS in the Server tab
first; see [HTTPS](/guide/remote-dashboard#https). On iPhone and iPad,
notifications also need ctrlyoke installed on the Home Screen and opened from
there. [Use ctrlyoke on your phone](/pro/mobile-setup) walks through both.

Tapping a notification opens the dashboard. An installed app also shows a
badge count of unread notifications.

## Events

| Setting               | Options                          | Default  |
| --------------------- | -------------------------------- | -------- |
| **Workflow complete** | **All**, **Failures Only**, None | **All**  |
| **Waiting for input** | On, Off                          | **On**   |
| **Prompt complete**   | **All**, **Failures Only**, None | **None** |

**Workflow complete** fires when a run finishes, either completed or failed
with an error. A **Workflow Failed** notification includes the failing step and
the reason it stopped. Turn workflow failure notifications off with **Workflow
complete → None** (`notifications.events.workflowComplete`), or disable the
VS Code channel (`notifications.vscode.enabled`) or browser channel
(`notifications.browser.mode: Never`). A run you stop yourself doesn't notify.
**Prompt complete** fires
for each step that completes or fails. **Failures Only** keeps just the failures.

**Waiting for input** fires once each time a harness stops to ask you
something: a permission prompt or a question. Each harness signals this
through a different hook, and some of those hooks also fire when nothing is
waiting on you. ctrlyoke listens to exactly one source per harness and filters
it down to real prompts:

| Harness     | Hook ctrlyoke listens to | Notifies for                         | Ignored                      |
| ----------- | ------------------------ | ------------------------------------ | ---------------------------- |
| Copilot CLI | Notification             | Permission prompts, questions to you | Idle and other notifications |
| Claude Code | Notification             | Permission prompts, questions to you | Idle and other notifications |
| Qwen Code   | Notification             | Permission prompts                   | Idle and other notifications |
| Codex CLI   | Permission Request       | Any approval request                 | —                            |
| OpenCode    | Permission Request       | Any `ask` permission                 | —                            |
| Antigravity | Not supported            | —                                    | —                            |

Tool calls a harness approves on its own, for example under the
[permission modes](/workflows/permissions) **Allow All** and **Dangerously Allow
All**, never reach these hooks, so they don't notify. Copilot's **Permission Request** hook
is not used because it runs before Copilot checks its own rules, so it fires
on every tool call. Claude Code and Qwen Code report a permission prompt through
both **Notification** and **Permission Request**; ctrlyoke uses only
Notification so one prompt gives one alert.

The setting is on by default. Turn it off to stop these alerts. The raw
**Hook events** below remain available when you want a specific harness event,
including events that fire on every tool call. If you turn on a raw event that
**Waiting for input** also uses, a prompt still sends only one notification.

### Hook events

ctrlyoke can also notify you when the harness reports a hook event during a
step. They are all off by default.

| Event                  | Fires when                                                                |
| ---------------------- | ------------------------------------------------------------------------- |
| **Stop**               | The AI finishes responding.                                               |
| **Session Start**      | A new AI session is created.                                              |
| **Pre Tool Use**       | The AI is about to call a tool.                                           |
| **Post Tool Use**      | The AI has received a tool call's result.                                 |
| **User Prompt Submit** | A prompt is submitted to the AI.                                          |
| **Permission Request** | The AI asks for permission to do something.                               |
| **Notification**       | The harness shows a notification, including prompts that need your input. |
| **Error**              | The harness reports a session-level error.                                |

Not every harness reports every event. **Notification** comes from Copilot,
Claude Code and Qwen Code only, and **Error** from Copilot, Claude Code and
OpenCode. See the Hooks rows of the
[compatibility matrix](/harnesses/compatibility) for the full picture.

For the normalized alert across harnesses, use **Waiting for input** above.
Raw **Notification** and **Permission Request** events are useful when you
want harness-specific behavior. **Pre Tool Use** and **Post Tool Use** fire on
every tool call, so they are mostly useful for testing.

## Content

**Include workflow name** and **Include prompt name** (both on by default) add
the workflow's and step's names to the notification text. Turn them off if
notifications appear somewhere others can see them, such as a phone's lock
screen.

## Noise control

- **Toast notifications**
  ([`notifications.toastLevel`](/reference/settings#notifications-toastlevel))
  sets the minimum severity for ctrlyoke's _other_ popups: the results of
  actions, such as a failed save or a validation error. Choose **All**,
  **Warning and Error**, **Error Only** or **None**. It doesn't affect the
  completion and hook notifications above. A message this hides is still
  written to the session log in `.ctrlyoke/logs/`, as is every message
  ctrlyoke does show.
- **Only notify when ctrlyoke is not focused**
  ([`notifications.onlyWhenWindowUnfocused`](/reference/settings#notifications-onlywhenwindowunfocused))
  skips VS Code popups while the VS Code window has focus, and browser
  notifications while that dashboard tab is visible and focused. Push
  notifications are still sent to your other devices.

## Related

- [Browser dashboard](/guide/remote-dashboard)
- [Use ctrlyoke on your phone](/pro/mobile-setup)
- [Compatibility matrix](/harnesses/compatibility)
- [Settings reference: `notifications`](/reference/settings#notifications)
