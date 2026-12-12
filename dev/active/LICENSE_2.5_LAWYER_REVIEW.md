# ctrlyoke Commercial License v2.5 approval memo

**Prepared for outside counsel on behalf of Fuzzy Nova LLC · December 12, 2026**

[Complete v2.5 draft](LICENSE_2.5_DRAFT.md) ·
[Current v2.4 terms](https://ctrlyoke.dev/terms/2.4/) ·
[Previous approval memo](../implemented/LICENSE_2.4_LAWYER_REVIEW.md) ·
[Headless server product plan](../backlog/HEADLESS_SERVER_FIRST_RUN_PLAN.md)

Counsel review round 1 on 12-13-2026 added answers. Make any final changes before sending it back for final approval.

**Requested decision.** Please approve the attached v2.5 text, companion summary, and rollout below. A single approval reply is sufficient if all three are acceptable. The proposed answers to Q1–Q3 are reflected in the draft.

## What is changing

The v0.9.0, v0.10.0, and v0.11.0 release tags carry v2.4. The existing CLI server has no way to start the promised remote dashboard trial. An operator can activate Pro by running the licensing command over SSH, but opening the dashboard from a laptop through an SSH port forward requires Pro or an active trial. The planned release gives the extension and CLI a shared trial and, when the server cannot verify remote dashboard entitlement, offers a token-protected licensing page instead of the full dashboard.

| Change                                          | Proposed treatment                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1 · License Activation Page (§§1, 2(e), 16(e)) | The page is a Free Tier capability and falls outside Remote Dashboard Access, including through a port forward or tunnel. It can show license status, accept a key or signed license file, manage machines activated under the license, and link to purchasing and activation help. Workflow and workspace access remain subject to the existing entitlement rules.                                      |
| C2 · HTTPS (§§1, 2(d)–(e))                      | HTTPS and self-signed certificate generation are Pro features when used for Remote Dashboard Access, and are included in its trial. Both can be used for licensing on the activation page or for dashboard access on the Host Machine.                                                                                                                                                                   |
| C3 · Trial (§§2(d), 4(c))                       | The first use of Remote Dashboard Access starts a single 14-day trial shared by all installations on that Host Machine. A qualifying cloud instance or cloud development environment is its own Host Machine. Local VMs, containers, and subsystems share the physical machine’s trial. A user may evaluate on a distinct Host Machine. Reinstalling or changing users or profiles cannot renew a trial. |

## Recommended answers

**Q1. Does the per-machine rule require fresh assent from v2.4 users?** Treat C3 as potentially narrower. Section 2(d) of v2.4 speaks in terms of installations, while §4(c) limits duplicate trials by installation, user, or machine. Apply the new rule to copies governed by v2.5. Preserve the governing terms for earlier copies under §16(e), carry forward the original expiration of any validly started trial, and count that trial toward the Host Machine’s allowance under v2.5. If Fuzzy Nova needs to apply C3 to a copy otherwise governed by v2.4, obtain an affirmative election of v2.5 after conspicuous notice of the change.

**Q2. Does an automatic update constitute assent, and can a user open the page before adopting v2.5?** An update may deliver a new copy under §16(e). Whether the user accepted v2.5 for that copy is a separate question under §0. Provide conspicuous version-specific notice and access to the text through the update and first-use surfaces. Use an affirmative acceptance control and record the version and acceptance if Fuzzy Nova intends to rely on assent to apply C3. Section 2(e) independently authorizes use of the page, including its necessary setup and TLS, in any copy Fuzzy Nova ships with the page, even if earlier terms otherwise govern that copy. Publish that permission with the release. A user can then activate without an election or an acceptance record for the page itself. These decisions use notice and assent principles from Texas employment and persuasive online-contract cases. [Hathaway v. General Mills](https://law.justia.com/cases/texas/supreme-court/1986/c-4481-0.html), [Douglas v. U.S. District Court](https://cdn.ca9.uscourts.gov/datastore/opinions/2007/07/18/0675424.pdf), [Berman v. Freedom Financial Network](https://cdn.ca9.uscourts.gov/datastore/opinions/2022/04/05/20-16900.pdf).

**Q3. Can a user subject to §3(b) activate before holding Pro?** Yes, under the proposed §2(e). It authorizes the setup and licensing actions needed to purchase, activate, or manage Pro, through the page, CLI, or in-product licensing controls. Section 3(b) still requires a Pro License for their ordinary use, and §2(d) expressly makes the trial subject to §3. Importing a signed license file is a licensing action. Use of the resulting Pro capabilities requires a valid license.

## Companion plain-language summary

Update `landing/src/legal/license-summary.md` as follows.

- In **Pro features**, use “HTTPS certificates for opening the dashboard from another device” in place of “HTTPS certificates for remote connections.”
- **Free trial.** Eligible users get one 14-day trial per computer or cloud development host for opening the dashboard from another device, including HTTPS certificates. The trial starts the first time you use the dashboard from another device. The VS Code extension and CLI on the same host share it. No payment or account is needed.
- **Activate from another device.** When the server offers an activation page in place of the dashboard, you can check your license status, activate or import a license, manage activated machines, or find purchase and activation help. You can use the page over HTTPS, including if your organization requires Pro and you are setting it up.

## Adoption checklist for Fuzzy Nova

- Set the effective date at adoption. Install the approved text as `LICENSE.md`, retain v2.4 at its permanent URL, update the summary and its `licenseVersion`, and run `npm run legal:archive`, `npm run check:legal`, and the landing build.
- Confirm existing Pro and Enterprise orders keep their recorded terms. Verify new test-mode checkouts show the v2.5 link and record `eula@2.5`. Order counts are unnecessary for this rollout because it preserves existing terms.
- Ship the activation page only with a release carrying v2.5 and publish the independent permission in the release notice. Verify version-specific notice, the token requirement, and that the page and its endpoints expose only licensing functions before valid entitlement. Route credential submissions over HTTPS or direct the user to a secure licensing route.
- Verify a shared trial across extension and CLI, including migration of existing trial starts without shortening a valid trial, and verify the start trigger requires actual use of the remote dashboard. Local access, server startup, and activation-page access should leave an unused trial intact. Explain in the product documentation how local state is shared and where isolated user homes or containers can prevent automatic sharing. The contractual trial limit is per Host Machine.
- Update the CLI and Pro documentation and the changelog for the release. Move these review artifacts to `dev/implemented/` and record the adoption date after approval.
