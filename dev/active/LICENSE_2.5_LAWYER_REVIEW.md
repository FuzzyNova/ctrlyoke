# ctrlyoke Commercial License v2.5 approval memo

**Prepared for outside counsel on behalf of Fuzzy Nova LLC · December 12, 2026**

[Open the complete v2.5 license draft](LICENSE_2.5_DRAFT.md) ·
[Previous memo (v2.4)](../implemented/LICENSE_2.4_LAWYER_REVIEW.md) ·
[Product plan](../backlog/HEADLESS_SERVER_FIRST_RUN_PLAN.md) ·
[Current terms (v2.4)](https://ctrlyoke.dev/terms/2.4/)

**Requested.** Approval of the three changes below (C1–C3), the companion summary text,
and the versioning recommendation. Questions Q1–Q3 need an answer before adoption.

**Facts.**

- v2.4 was adopted on November 22, 2026. It has shipped in the v0.9.0 (November 22), v0.10.0
  (November 24) and v0.11.0 (December 11) releases of the VSIX and npm package, so users hold
  copies under v2.4.
- [Fuzzy Nova to confirm before sending: the number of Pro and Enterprise orders accepted
  under v2.4.]
- The software has not yet implemented the License Activation Page that C1 describes. It
  will ship only in a release that carries v2.5.

## Background: the product problem

A user installs ctrlyoke on a headless Linux server, which has no screen or browser, and
runs `ctrlyoke server` bound to its LAN address so they can open the dashboard from their
laptop. Without Pro, the server falls back to listening on the server itself only, where no
browser can reach it. Two defects follow:

1. **The trial is unreachable from the CLI.** §2(d) promises each new installation a 14-day
   trial of Remote Dashboard Access. The CLI has no place to record a trial, so it treats
   every user as having no trial. A software fix (a trial record on disk) cures this without
   any license change.
2. **There is no compliant way to activate from the laptop.** The user's natural next
   step is to open the dashboard and enter a license key. On a headless machine the only way
   to reach the dashboard is SSH port forwarding. §1 names that expressly as Remote Dashboard
   Access, a Pro Tier capability, so §4(c) forbids it without Pro or an active trial. A
   compliant route exists (the `ctrlyoke license activate` command over SSH, which is free
   use under §1's Remote Session bullet), but users don't expect it.

Fuzzy Nova wants the server, once the trial has ended, to still listen at the requested
address and show another device a page that does only one thing: activate a license. C1
makes that page lawful to use. C2 and C3 tidy the HTTPS and trial terms the same feature
depends on.

## Changes

### C1. A License Activation Page outside Remote Dashboard Access (§1)

**Issue.** Under v2.4, a browser on another device that loads anything the server serves is
"loading or interacting with the Hosted Dashboard". That is Remote Dashboard Access, a Pro
Tier capability. A user whose trial has ended and who opens the activation page the
software itself shows them would breach §4(c). Under §15(b) as amended in v2.4 the breach
would be curable (it is not knowing), but the software should not invite a breach at all.
The licensor could argue implied permission, but an express carve-out is clearer.

**Change.** Define the page, exclude it from the Hosted Dashboard (so it falls outside
Remote Dashboard Access as well), and list it in the Free Tier.

**v2.4 wording (§1, Hosted Dashboard, last sentence)**

> It does not include the dashboard panel displayed inside Visual Studio Code itself.

**Proposed v2.5 wording**

> It does not include the dashboard panel displayed inside Visual Studio Code itself or the
> License Activation Page.
>
> **"License Activation Page"** means the page the Software's built-in web server presents,
> in place of the Hosted Dashboard, to a browser or other client on a device other than the
> Host Machine when Remote Dashboard Access is not available for that installation. The
> License Activation Page is limited to showing license status, entering a Pro License key or
> importing a signed license file, viewing and deactivating the machines activated under that
> Pro License, and links to purchase a Pro License or to learn about it. It does not display,
> or permit interaction with, Your workflows, runs, files, terminals, or other Your Content.

**Added bullet under the Remote Session definition**, after the existing Remote Dashboard
Access bullet:

> - **License Activation Page:** Loading or interacting with the License Activation Page
>   from another device, by any of the means above, does not constitute Remote Dashboard
>   Access.

**Pro Tier definition, Free Tier list (end of the definition).** "…the companion CLI and
MCP server binaries, the dashboard and Hosted Dashboard when viewed on the Host Machine,
including on the Host Machine during a Remote Session, **and the License Activation Page,
including HTTPS and self-signed certificate generation used to serve it.**"

Notes on the drafting:

1. **The definition limits the page by function and lists what it never shows.** The
   carve-out must not grow into free remote access by re-labeling. Tying it to "in place of
   the Hosted Dashboard … when Remote Dashboard Access is not available" means the page
   exists only as a gate. The negative sentence on Your Content matches the product
   constraint: the server keeps the page on a separate connection that receives no workflow
   data.
2. **"By any of the means above"** makes the carve-out cover the page however it is
   reached, including the SSH port forwarding and tunnels that the preceding bullet lists as
   Remote Dashboard Access. A user who reaches the activation page through `ssh -L` is in
   the same position as one who reaches it on the LAN.
3. **No obligation to provide it.** "The page the Software … presents" describes the page
   without promising it. §9 already says Licensor has no obligation to keep any feature.
4. **§4(c) is unchanged.** Using the page to reach any other part of the dashboard would
   circumvent the license verification mechanism, which §4(c)'s first clause already
   prohibits, and a deliberate circumvention is a knowing breach under §15(b)(i). We
   considered adding an express sentence and recommend against it as redundant.

### C2. HTTPS is Pro only for Remote Dashboard Access (§1, Pro Tier)

**Issue.** v2.4 lists "HTTPS and self-signed certificate generation for remote connections"
as Pro. Requests to the License Activation Page are remote connections, so serving the page
over HTTPS would be Pro use. Without HTTPS, the page sends the user's license key in
cleartext across their network. Encrypting it protects the user and Fuzzy Nova's keys. It
is not the Pro convenience feature.

**v2.4 wording**

> Pro Tier capabilities currently include Remote Dashboard Access, HTTPS and self-signed
> certificate generation for remote connections, …

**Proposed v2.5 wording**

> Pro Tier capabilities currently include Remote Dashboard Access, HTTPS and self-signed
> certificate generation for Remote Dashboard Access, …

Together with C1's Free Tier addition, HTTPS used only to serve the activation page is free.
HTTPS for the dashboard on the Host Machine itself was already free in practice, and the new
wording says so, because that use is not Remote Dashboard Access.

### C3. The trial: what it covers, and one per Host Machine (§2(d))

**Issue 1: scope.** v2.4 §2(d) grants "a … trial of Remote Dashboard Access" and says the
trial "extends only to the capabilities Licensor designates for trial". The software already
lets the trial generate HTTPS certificates, which v2.4 lists as a separate Pro capability.
The designation happens only in the product and documentation. The license text should name
it.

**Issue 2: unit.** §2(d) gives the trial to "each new installation", but §4(c) forbids
obtaining "more than one Evaluation Trial for the same installation, user, or machine". The
VS Code extension and the CLI are separate installations on one machine, so under §2(d) one
person on one laptop could claim two trials, while §4(c) forbids the second. The fixed
software will share one trial record across the extension and the CLI on a machine. The
license should say the same thing.

**v2.4 wording**

> Each new installation of the Software includes a one-time, fourteen (14) day evaluation
> trial of Remote Dashboard Access (an **Evaluation Trial**), beginning when that capability
> is first used on that installation. … An Evaluation Trial is offered at Licensor's
> discretion, extends only to the capabilities Licensor designates for trial, is limited to
> one trial per installation, and may be modified or discontinued for future installations.

**Proposed v2.5 wording**

> Each Host Machine on which the Software is installed includes a one-time, fourteen (14) day
> evaluation trial of Remote Dashboard Access, together with HTTPS and self-signed certificate
> generation for Remote Dashboard Access (an **Evaluation Trial**), beginning when Remote
> Dashboard Access is first used on that Host Machine. All installations of the Software on
> the same Host Machine, including the VS Code extension and the companion CLI, share that
> Host Machine's Evaluation Trial. … An Evaluation Trial is offered at Licensor's discretion,
> extends only to the capabilities Licensor designates for trial, is limited to one trial per
> Host Machine, and may be modified or discontinued for future installations.

Notes:

1. **Host Machine is already defined**, so the unit has clear edges. A cloud VM or cloud
   development environment is its own Host Machine and gets its own trial. A container or
   WSL installation on a laptop shares the laptop's trial. "Machine" in §4(c) now reads
   naturally as the Host Machine. We left §4(c) unchanged.
2. **"Beginning when Remote Dashboard Access is first used"** matches the software, which
   starts the clock at the first request from another device, not when the server starts.
   A server that nobody reaches does not use up the trial.
3. **Enforcement is contractual.** The software records the trial in the user's ctrlyoke
   home folder. A fresh container with a new home folder will offer a new trial, but §4(c)
   still forbids the user from claiming it. Fuzzy Nova accepts that, as it does today for a
   fresh VS Code profile.

## Questions for counsel

**Q1. Is C3 a narrowing that needs fresh assent from v2.4 users?** Read alone, v2.4 §2(d)
offers a trial per installation. Our view is that §4(c) already limited a user to one trial
per machine, so C3 resolves an internal inconsistency in the direction v2.4 already pointed,
and §2(d) already lets Licensor modify the trial "for future installations". C1 and C2
only widen what users may do. Please confirm. If you see C3 as narrowing, we would rather
keep "per installation" in §2(d) for v2.5 than complicate adoption. The software would then
keep separate extension and CLI trials, and C3 would be limited to the scope fix
(Issue 1).

**Q2. Does an auto-updated copy adopt v2.5?** VS Code updates extensions automatically. Under
§16(e) "the version in effect when You obtained Your copy governs". We assume an update is a
new copy obtained under v2.5, with §0 notice satisfied by the license link in the release
and the extension's marketplace listing, as for v2.4 (see the
[v2.4 memo](../implemented/LICENSE_2.4_LAWYER_REVIEW.md) on _Douglas_). Because C1 and C2 only
widen rights, does anything turn on whether a v2.4 user has adopted v2.5 before using the
activation page? We believe not, since the page only ships in releases that carry v2.5.

**Q3. Users at organizations over the §3(b) threshold.** §3(b) requires those users to hold a
Pro License for any use, including Free Tier use. Using the activation page to activate the
very license §3(b) requires is technically use before a license is in place, as installing
the extension and opening its License tab already is. We see no need to address this. Please
tell us if you disagree.

## Versioning recommendation

Publish as v2.5 and keep v2.4 at its permanent URL, following §16(e) and the practice
approved for v2.4. Adopt v2.5 before, or in the same release as, the software that presents
the License Activation Page, so the page never ships under a license that makes using it a
breach. A v2.4 user may elect v2.5 under §16(e). Because C1 and C2 only widen rights, there
is no need to record the election.

## Companion changes to the plain-language summary

Changes to `landing/src/legal/license-summary.md`, shown above the license on `/terms/`:

- In the **Pro features** bullet, replace "HTTPS certificates for remote connections" with
  "HTTPS certificates for opening the dashboard from another device".
- Replace the **Free trial** bullet with: “**Free trial.** Each computer that runs ctrlyoke
  gets one 14-day trial of opening the dashboard from another device, including HTTPS
  certificates for it. The trial starts the first time another device opens the dashboard,
  and the VS Code extension and the CLI on the same computer share it. No payment or account
  is needed.”
- After the **Free trial** bullet, add: “**Activating from another device is free.** When
  remote access isn't available, ctrlyoke's server shows other devices a page that only lets
  you check your license, activate or import one, manage the machines it's activated on, or
  buy one. Using that page, over HTTPS too, doesn't count as remote dashboard access.”

## Adoption checklist (Fuzzy Nova)

- Copy the approved text into `LICENSE.md` and set the effective date (the draft has a
  placeholder).
- Update the plain-language summary above and set its `licenseVersion` to `2.5`.
- `npm run legal:archive`, `npm run check:legal`, landing build.
- `CHANGELOG.md` **Changed** entry; `git mv` this memo and the draft to `dev/implemented/`
  and note the adoption date here.
- Confirm that test-mode Pro and Enterprise checkouts record `eula@2.5` and link to the
  versioned text.
- Make sure the release that ships the License Activation Page carries v2.5, and that the
  page shows only what the C1 definition allows (see the
  [product plan](../backlog/HEADLESS_SERVER_FIRST_RUN_PLAN.md)).
- Update `docs/cli/server.md`, `docs/pro/remote-access.md` and `docs/pro/index.md` for the
  per-computer trial and the activation page in that same release.
