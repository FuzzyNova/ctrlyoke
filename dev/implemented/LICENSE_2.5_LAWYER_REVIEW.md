# ctrlyoke Commercial License v2.5 approval memo

**Prepared for outside counsel on behalf of Fuzzy Nova LLC · December 12, 2026**

[Complete v2.5 draft](LICENSE_2.5_DRAFT.md) ·
[Current v2.4 terms](https://ctrlyoke.dev/terms/2.4/) ·
[Previous approval memo](../implemented/LICENSE_2.4_LAWYER_REVIEW.md) ·
[Headless server product plan](../backlog/HEADLESS_SERVER_FIRST_RUN_PLAN.md)

Counsel review round 1 on 12-12-2026 added answers. Fuzzy Nova's round 2 changes, listed in [Changes since round 1](#changes-since-round-1), respond to those answers.

Approved by counsel 12-12-2026

**Adopted December 12, 2026** as root `LICENSE.md` v2.5, archived at `legal/archive/eula/2.5.md`,
together with the plain-language summary changes below. v2.4 stays at its permanent URL. The
open items in the [adoption checklist](#adoption-checklist-for-fuzzy-nova) (test-mode checkouts,
the activation page and its verification, trial verification, and CLI and Pro documentation) are
release and product work, not further legal review.

**Requested decision.** Please approve the attached v2.5 text, companion summary, and rollout below. A single approval reply is sufficient if all three are acceptable. The answers to Q2 and Q3 are reflected in the draft. Fuzzy Nova resolved Q1 by keeping the trial per installation; see round 2 change R1.

## What is changing

The v0.9.0, v0.10.0, and v0.11.0 release tags carry v2.4. The existing CLI server has no way to start the promised remote dashboard trial. An operator can activate Pro by running the licensing command over SSH, but opening the dashboard from a laptop through an SSH port forward requires Pro or an active trial. The planned release gives the CLI its own trial and, when the server cannot verify remote dashboard entitlement, offers a token-protected licensing page instead of the full dashboard.

| Change                                          | Proposed treatment                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| C1 · License Activation Page (§§1, 2(e), 16(e)) | The page is a Free Tier capability and falls outside Remote Dashboard Access, including through a port forward or tunnel. It can show license status, accept a key or signed license file, manage machines activated under the license, and link to purchasing and activation help. Workflow and workspace access remain subject to the existing entitlement rules.                                                            |
| C2 · HTTPS (§§1, 2(d)–(e))                      | HTTPS and self-signed certificate generation are Pro features when used for Remote Dashboard Access, and are included in its trial. Both can be used for licensing on the activation page or for dashboard access on the Host Machine.                                                                                                                                                                                         |
| C3 · Trial (§§2(d), 4(c))                       | The first use of Remote Dashboard Access on an installation starts that installation's single 14-day trial, as in v2.4. For the trial, the VS Code extension and the companion CLI on a Host Machine are separate installations; another copy of either on the same Host Machine is not. Generating certificates while the trial is unused does not start it. Reinstalling or changing users or profiles cannot renew a trial. |

## Recommended answers

**Q1. Does the per-machine rule require fresh assent from v2.4 users?** Treat C3 as potentially narrower. Section 2(d) of v2.4 speaks in terms of installations, while §4(c) limits duplicate trials by installation, user, or machine. Apply the new rule to copies governed by v2.5. Preserve the governing terms for earlier copies under §16(e), carry forward the original expiration of any validly started trial, and count that trial toward the Host Machine’s allowance under v2.5. If Fuzzy Nova needs to apply C3 to a copy otherwise governed by v2.4, obtain an affirmative election of v2.5 after conspicuous notice of the change.

**Q2. Does an automatic update constitute assent, and can a user open the page before adopting v2.5?** An update may deliver a new copy under §16(e). Whether the user accepted v2.5 for that copy is a separate question under §0. Provide conspicuous version-specific notice and access to the text through the update and first-use surfaces. Use an affirmative acceptance control and record the version and acceptance if Fuzzy Nova intends to rely on assent to apply C3. Section 2(e) independently authorizes use of the page, including its necessary setup and TLS, in any copy Fuzzy Nova ships with the page, even if earlier terms otherwise govern that copy. Publish that permission with the release. A user can then activate without an election or an acceptance record for the page itself. These decisions use notice and assent principles from Texas employment and persuasive online-contract cases. [Hathaway v. General Mills](https://law.justia.com/cases/texas/supreme-court/1986/c-4481-0.html), [Douglas v. U.S. District Court](https://cdn.ca9.uscourts.gov/datastore/opinions/2007/07/18/0675424.pdf), [Berman v. Freedom Financial Network](https://cdn.ca9.uscourts.gov/datastore/opinions/2022/04/05/20-16900.pdf).

**Q3. Can a user subject to §3(b) activate before holding Pro?** Yes, under the proposed §2(e). It authorizes the setup and licensing actions needed to purchase, activate, or manage Pro, through the page, CLI, or in-product licensing controls. Section 3(b) still requires a Pro License for their ordinary use, and §2(d) expressly makes the trial subject to §3. Importing a signed license file is a licensing action. Use of the resulting Pro capabilities requires a valid license.

## Changes since round 1

Fuzzy Nova made these changes after counsel's round 1. Please confirm them in the final approval.

**R1. The trial stays per installation (§§2(d), 4(c)); resolves Q1.** Counsel advised that a per-Host-Machine trial is potentially narrower than v2.4 and could be applied to an auto-updated copy only after affirmative acceptance. Preventing a second 14-day trial on one machine does not justify building and recording that acceptance. §2(d) therefore keeps v2.4's "each new installation" and §4(c) limits trials per installation. Counsel's other round 1 changes stay: the anti-reset language, the carry-forward of trials started under earlier versions, and "subject to Section 3". Two additions make the unit match the software:

> For an Evaluation Trial, the VS Code extension and the companion CLI on a Host Machine are separate installations, and reinstalling, updating, or running another copy of either on the same Host Machine does not create a new installation.

The software records the extension's trial in VS Code's extension storage and the CLI's trial in the ctrlyoke home folder, which every copy of the CLI on the machine reads by default. Read with v2.4's §4(c) ("the same installation, user, or machine"), we read this as a clarification in the user's favor and not a narrowing: under v2.4 the extension and the CLI on one machine arguably could not both have trials. **Question:** please confirm that defining installation this way needs no fresh assent from v2.4 users.

**R2. When the activation page appears (§1).** The round 1 text showed the page whenever the software "cannot verify an active Evaluation Trial". An unused trial is not active, so a first-time remote visitor would have seen the page instead of the dashboard, and the trial could never start. The page now appears only when "no valid, unrevoked Pro License authorizes Remote Dashboard Access for that installation and that installation's Evaluation Trial has ended or cannot be verified".

**R3. Certificates before the trial starts (§2(d)).** The server generates its HTTPS certificate when it starts, before any remote use, so that server startup leaves an unused trial intact, as counsel's checklist asks. Because round 1 made certificate generation for Remote Dashboard Access a trial capability, generating it before the trial began would have been Pro use without an active trial under §4(c). Added:

> While an installation's Evaluation Trial is unused, You may generate and install certificates for Remote Dashboard Access without starting it.

**R4. §2(c) wording.** Round 1 read "Access Pro Tier capabilities subject to Section 2(d), if You hold a valid… Pro License", which made a paid license depend on the trial section. It now reads "if You hold a valid, unrevoked Pro License …, or during an Evaluation Trial as stated in Section 2(d)".

**Product changes from counsel's checklist.** No license change. The activation page will not accept a license key or license file over plain HTTP. Over HTTP it shows license status and directs the user to the `ctrlyoke license activate` command, which runs in a terminal on the machine. The documentation states the trial unit and that a separate ctrlyoke home folder or container doesn't create a new installation.

## Companion plain-language summary

Update `landing/src/legal/license-summary.md` as follows.

- In **Pro features**, use “HTTPS certificates for opening the dashboard from another device” in place of “HTTPS certificates for remote connections.”
- **Free trial.** Eligible users get a 14-day trial of opening the dashboard from another device, including HTTPS certificates: one for the VS Code extension and one for the CLI on each computer or cloud development host. The trial starts the first time you use the dashboard from another device. Setting up certificates beforehand doesn't start it. Reinstalling, switching profiles, or running another copy doesn't give you a new trial. No payment or account is needed.
- **Activate from another device.** When the server offers an activation page in place of the dashboard, you can check your license status, activate or import a license, manage activated machines, or find purchase and activation help. You can use the page over HTTPS, including if your organization requires Pro and you are setting it up.

## Adoption checklist for Fuzzy Nova

- Set the effective date at adoption. Install the approved text as `LICENSE.md`, retain v2.4 at its permanent URL, update the summary and its `licenseVersion`, and run `npm run legal:archive`, `npm run check:legal`, and the landing build.
- Confirm existing Pro and Enterprise orders keep their recorded terms. Verify new test-mode checkouts show the v2.5 link and record `eula@2.5`. Order counts are unnecessary for this rollout because it preserves existing terms.
- Ship the activation page only with a release carrying v2.5 and publish the independent permission in the release notice. Verify version-specific notice, the token requirement, and that the page and its endpoints expose only licensing functions before valid entitlement. Route credential submissions over HTTPS or direct the user to a secure licensing route.
- Verify that the extension and the CLI each keep their own trial, that a trial started under v2.4 keeps its original expiration, and that the start trigger requires actual use of the remote dashboard. Local access, server startup with certificate generation, and activation-page access should leave an unused trial intact. Explain in the product documentation that the CLI's trial is kept in the ctrlyoke home folder, and that a separate home folder or container does not create a new installation for the trial.
- Verify that the activation page refuses license keys and license files over plain HTTP and directs the user to `ctrlyoke license activate`.
- Update the CLI and Pro documentation and the changelog for the release. Move these review artifacts to `dev/implemented/` and record the adoption date after approval.
