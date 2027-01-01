# `ctrlyoke server`

`ctrlyoke server` opens the ctrlyoke dashboard for a workspace in a browser,
without requiring VS Code. The server process must stay running while you use
the dashboard. It starts on the loopback address by default, so only the same
computer can connect until you explicitly choose a network bind address.

Workspace settings may configure the server independently per project. When a
settings file requests automatic startup, a non-loopback bind address, or TLS
certificate/key paths, ctrlyoke asks for approval in a terminal before
applying those file values. Without an interactive terminal it warns and
starts with safe values; run `ctrlyoke trust-workspace-settings` to review
them. Settings saved in the dashboard's **Settings → Server** are trusted
automatically, including certificate paths from **Generate self-signed
certificate**. Pending server settings do not affect `ctrlyoke run`.

To try it without installing anything, run this in your project folder:

```sh
npx ctrlyoke server --open
```

Or [install the CLI](/guide/installation#install-standalone-server) and start
it from the same folder:

```sh
ctrlyoke server
```

The launch banner prints the local URL, a terminal QR code, and a clickable
OSC 8 link in terminals that support it. The URL includes an access token.
When the server listens on all interfaces and `server.publicHostname` is set,
the banner also prints a `Public:` link and the QR code uses it; see
[Connect from anywhere](/pro/remote-access#public-hostname).
Use `--open` to open that URL in your default desktop browser:

```sh
ctrlyoke server --open
```

Server flags such as `--port`, `--bind`, `--https`, and `--theme` choose
starting values for this server process; a flag you leave out takes the
settings-file value. The Settings drawer shows a flag's value on both scope
tabs with a **command line** source badge until you change that setting in
Settings. From then on the saved setting applies for the rest of the process,
including after a [restart](#change-settings-from-the-browser). The next time
you start the server with that flag, the flag applies again. `--verbose` stays
in force for the whole process.

Keep the tokenized URL private. Requests without the token are rejected. The
server token persists so a saved bookmark or scanned QR code remains usable
after restart. Each workspace has its own token, stored in the system credential
store (or the [secret file](#headless-hosts-and-containers) on a machine without
one) and shared with the VS Code extension's server for the same workspace, so
the link stays the same whichever one serves it. `--regenerate-token` rotates
only this workspace's token. For scripted use, `CTRLYOKE_SERVER_TOKEN` supplies
the token without putting it in visible process arguments; while it is set the
persisted token is not used.

## Change settings from the browser

Every server setting is on the browser dashboard's **Settings → Server** tab,
so a machine with no VS Code doesn't need its settings file edited by hand.
Most of them, such as the port, bind address, and HTTPS, take effect when the
server restarts. The tab lists the changes waiting for a restart, and
**Restart server** applies them without stopping the `ctrlyoke server`
process. Workflows keep running, and the terminal prints the new link and QR
code. The browser dashboard has no **Stop server** button; stop the server
with Ctrl+C in its terminal.

A restart that changes the browser's own address asks first:

- A new port, or turning HTTPS on or off, changes the link on every device.
  Bookmarks and installed apps stop working until they use the new link. After
  the restart, the page shows the new address to open.
- A **Bind address** of localhost cuts off every other device, including the
  browser that asked if it is on another device. Only a browser on the server's
  computer can then change it back.
- After **Regenerate token**, every device needs the new link from the terminal
  or from the Server tab on the server's computer. The page never receives the
  new token, since regenerating is how you cut off whoever holds the old link.

If the server can't start with the new settings, for example because the new
port is taken under `--strict-port`, it starts again with the settings it had,
and says so in the terminal and the dashboard.

## Update ctrlyoke

When an update is available, the dashboard header shows **Update available:
1.2.3**. Open it to see the **Update ctrlyoke** dialog. On a supported
installation, choose **Update and restart** to install the version and restart
the server, or choose **Update when idle** to wait until no workflow is
running. You can cancel while it waits. You can close the dialog at any time;
the update continues on the server.

**Update and restart** stops any running workflows and closes open terminals.
The server keeps the same address, access token, and process ID. Open dashboard
pages reload when the new version starts. A page where you are typing, or that
has unsaved edits, shows a **Reload** button instead.

If the new version is already installed but the server is still running the
old one, the dialog says **Restart to finish updating**. Choose **Restart now**
or, while workflows are running, **Restart when idle**. **Restart server** in
Settings still applies settings inside the current process; it does not load a
newly installed version.

If an update fails, the dialog names the failed step, shows whether the server
is still running, and displays available command output. If it provides a
repair command, run that in a terminal and then restart the server. When
installation or its version check fails, the installed version stays in
place. If the server stopped during restart, start it again after addressing
the reported problem.

One-click update is unavailable on Windows, with Node.js older than 22.15, or
when ctrlyoke cannot safely write to the npm installation. It is also
unavailable for development builds, `npx` runs, project installs, and installs
through package managers other than npm. The dialog explains the reason and
shows the command to install by hand. For a global npm install, use:

```sh
npm install -g ctrlyoke@<version>
```

If the global npm install belongs to root because it was installed with
`sudo`, install it with the same elevated permissions:

```sh
sudo npm install -g ctrlyoke@<version>
```

For an nvm install, run the command in a shell where the same Node.js version
is active. After installing, open the dashboard's update dialog and choose
**Restart now** or **Restart when idle**; if the dashboard is unavailable,
restart `ctrlyoke server` or its service yourself. To go back to an older
version, run the same install command with `ctrlyoke@<older-version>` and
restart the server.

The CLI bundled with the VS Code extension is a separate copy that VS Code
updates with the extension. If you use both, keep them on the same version. See
[Using the CLI and the extension together](/cli/#using-the-cli-and-the-extension-together).

### Run the server as a systemd service

For a global npm install owned by your regular user, create
`~/.config/systemd/user/ctrlyoke.service` with your actual paths:

```ini
[Unit]
Description=ctrlyoke server

[Service]
WorkingDirectory=%h/projects/my-project
Environment=PATH=%h/.npm-global/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/node %h/.npm-global/lib/node_modules/ctrlyoke/out/cli.js server
Restart=on-failure

[Install]
WantedBy=default.target
```

`Restart=on-failure` lets systemd recover if the process exits unexpectedly,
including if it cannot replace itself during an update. Find the Node.js path
with `which node` and the CLI package path with `npm root -g`; append
`/ctrlyoke/out/cli.js` to the latter. With nvm, run both commands in a shell
where the service's Node.js version is active, and put that version's `bin`
directory in `PATH` so systemd can find the matching `npm` and `node`.

Enable and start the user service:

```sh
systemctl --user daemon-reload
systemctl --user enable --now ctrlyoke.service
```

systemd stops a user service when you log out. To keep the server running, and
to start it when the machine boots, allow your user's services to run without a
login:

```sh
sudo loginctl enable-linger "$USER"
```

Run the service as the user who owns the npm install, not as root.

## Work from a phone and laptop

With ctrlyoke Pro remote access enabled, you can keep a workflow visible on a
phone while continuing to edit files and run harness CLIs on a laptop:

1. Start the server in the workspace on the laptop, binding to an address
   reachable over your trusted local network. For example:

   ```sh
   ctrlyoke server --bind 0.0.0.0 --https
   ```

2. Scan the QR code with the phone while it is on the same network. The QR
   contains the tokenized URL. You can also open the printed URL on the laptop.
3. Keep the terminal process running. The browser dashboard can start and
   monitor workflows while the harness CLIs and workspace files remain on the
   laptop.

Non-loopback binds are protected by the ctrlyoke Pro remote-access gate. A
LAN address does not bypass that gate. Without Pro, the first time you bind to
a network address the [remote-access trial](/pro/#try-remote-access-free) is
available: the server listens where you asked, generates the LAN certificate
for `--https`, and the 14 days start when another device first opens the
dashboard. The startup output says whether the trial is waiting to start or
how many days are left. Once remote access isn't available, the server still
listens where you asked, but other devices get only the
[license activation page](#license-activation-page), and the startup output
names the ways to activate a license. The server checks the Pro license for
remote access and may contact Keygen to refresh a cached online Pro license.
If you agree, it also checks the npm registry shortly after startup and about
once a day. Choose **Check for updates** in Settings → About to check once.
If you start an update from the dashboard, npm downloads it from its registry.
When push notifications are enabled, notifications go through browser push services. See the [privacy
guide's network request table](/guide/privacy#other-network-requests). Do not
expose the server to an untrusted network or forward its port to the public
internet.

### License activation page

Without Pro, once the remote-access trial is over (or when the server can't
read the trial's record), a browser on another device that opens the dashboard
URL gets a license activation page in place of the dashboard. The page shows
the license status, takes a license key or a license file, lists the machines
activated under the license so you can deactivate one, and links to pricing.
It never shows your workflows, files, or terminals. Using it is free and
doesn't need Pro. A browser on the computer running the server still gets the
full dashboard.

Over plain HTTP the page shows the license status but doesn't accept a license
key or license file, because the key would cross the network unencrypted. Start
the server with `--https` and reload the page, or activate from a terminal (see
[Activate a license at startup](#activate-a-license-at-startup)). Once a
license is active, the page loads the dashboard without restarting the server.

## HTTPS and certificates

Use `--https` to serve the dashboard over HTTPS. If you do not provide a
certificate and key pair, ctrlyoke can create a local certificate for the
server. A phone or other client may not trust that certificate automatically.
Install and trust the certificate on the device before connecting, following
the device's certificate-management instructions. Browsers may continue to
show a warning until the certificate is trusted. Restart the server after
changing certificate settings; connected clients will need to reconnect.

Provide an existing certificate pair with `--cert` and `--key`, or configure
the paths in `server.tls` in `.ctrlyoke/settings.json`.

ctrlyoke creates the certificate with or without Pro. Creating it doesn't start
the remote-access trial, and without Pro it encrypts the
[license activation page](#license-activation-page).

## Headless hosts and containers

The server keeps its secrets (the Pro license, the workspace token and
[managed secrets](/workflows/secrets)) in the operating system's credential
store. A Docker container or a headless Linux server usually has none: there is
no D-Bus session or keyring daemon for `secret-tool` to reach. There, ctrlyoke
stores them in `~/.ctrlyoke/secrets.json`, or `secrets.json` in the folder
`CTRLYOKE_HOME` points to, and prints a warning naming the file.

The file is **not encrypted**. Its protection is its permissions: ctrlyoke
writes it readable and writable only by your user (mode `0600`), re-applies that
mode on every write, and warns when it finds the file readable by others. This
is how `gh`, Docker, git's credential store and the harness CLIs store logins
on a machine without a keyring. Anyone who can read your home directory, and
any agent ctrlyoke runs as your user, can read it. In a container, keep
`CTRLYOKE_HOME` on a volume so the license, token and secrets survive
recreating the container.

`ctrlyoke secret` uses the same store, so a secret set from a shell in the
container is the one the server resolves.

### Activate a license at startup

On a headless machine, or on Docker's default bridge network, every browser is
a remote client. Once the remote-access trial is over, such a browser gets the
[license activation page](#license-activation-page), where you can activate a
license if the server uses HTTPS. You can also activate from a terminal: run
[`ctrlyoke license activate`](/cli/ctrlyoke#ctrlyoke-license) in a shell on the
machine (an SSH session works), or in the container, or give the server the
license key at startup:

| Variable                    | Effect                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `CTRLYOKE_LICENSE_KEY_FILE` | Path to a file that holds the license key, such as a Docker secret under `/run/secrets/`. Preferred.                                        |
| `CTRLYOKE_LICENSE_KEY`      | The license key itself. The server removes it from its environment as soon as it starts, so harnesses and scripts it launches never see it. |

On start, the server activates the key unless it is already the stored one, so
restarting with the same key reuses the existing activation and Keygen machine.
A changed key is activated in its place. If activation fails, for example with
no network at boot, the server warns and starts anyway with whatever license is
already stored. A file is preferred because every process the server launches
inherits its environment until the variable is removed; a file never enters it.

The activation stays stored, so removing the variable later does not deactivate
the license. Losing the volume loses the activation, and the next start
registers a new machine. If that reaches the license's machine limit, deactivate
the old one from the **Activated machines** list on the License tab.

## Options

| Option                  | Description                                                                                                                        |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `-d, --cwd <path>`      | Workspace root; defaults to the current directory.                                                                                 |
| `-p, --port <n>`        | Decimal integer port from 0 to 65535; defaults to `server.port` (4747).                                                            |
| `--strict-port`         | Exit if the requested port is occupied instead of trying fallback ports.                                                           |
| `--bind <addr>`         | Bind address; defaults to `127.0.0.1`. Without Pro or the remote-access trial, other devices get only the license activation page. |
| `--https`, `--no-https` | Enable or disable HTTPS, overriding `server.tls.enabled`.                                                                          |
| `--cert <path>`         | TLS certificate path, overriding `server.tls.certPath`.                                                                            |
| `--key <path>`          | TLS private key path, overriding `server.tls.keyPath`.                                                                             |
| `--theme <mode>`        | Select `auto`, `light`, or `dark`.                                                                                                 |
| `--open`                | Open the tokenized URL in the default browser.                                                                                     |
| `--regenerate-token`    | Rotate this workspace's persisted server token before starting.                                                                    |
| `--verbose`             | Write diagnostic file logging.                                                                                                     |

Options set the starting value of the matching `server.*` settings in
`.ctrlyoke/settings.json`, until you change that setting in the dashboard. See
the [settings reference](/reference/settings) for the full configuration
shape.

## Themes and browser storage

By default, each browser follows its own light or dark system preference.
Choose a server-wide default with **Browser dashboard theme** on the
dashboard's Server settings tab, which writes the `server.theme` setting. A
change applies the next time a browser loads the page, without restarting the
server. `--theme light` or `--theme dark` fixes the theme for that server run
and overrides the setting. A `?theme=light` or `?theme=dark` URL parameter can
choose a theme for one browser.

Dashboard drafts and UI state are stored by the browser, scoped to the
workspace. They survive closing and reopening a tab and can be restored when
that workspace is served again. Different workspaces on the same server
origin keep separate state. Browser storage is local to that browser; it is
not synchronized between your phone and laptop.

Read the [CLI reference](/cli/ctrlyoke#ctrlyoke-server) for the command
summary and the [Pro mobile setup guide](/pro/mobile-setup) for account
activation details.
