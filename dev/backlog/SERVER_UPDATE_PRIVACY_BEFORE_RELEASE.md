# Before releasing the one-click server update

**Blocks the next release from `main`.** Only Nathan can do steps 1 and 2. Follows
[the update plan](../implemented/ABOUT_TAB_AND_SERVER_UPDATE_PLAN.md).

**Update and restart** in the `ctrlyoke server` dashboard runs `npm install`, which sends npm more than the version
check that Privacy Policy 1.10 describes.

1. Adopt the next Privacy Policy version through `legal/README.md`. Its new sentence was reviewed with 1.10 and is in
   the business Drive folder for 1.10.
2. Work through the after-approval checklist for 1.10 in the same folder, which the update check needs.
3. Add a row for the install to the table under "Other network requests" in `docs/guide/privacy.md`, matching the
   adopted wording. By default npm sends its own version, the Node.js version, the operating system, and the processor
   type with each request, besides the package names and the IP address.

Then delete this file.
