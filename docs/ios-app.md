# Gunk on iPhone

The app is an XcodeGen project in `ios/`, not a new web client: a WKWebView, edge to edge, on
**one** Gunk server's dashboard (`<origin>/_/`). The first run offers **Use gunk.work** or an
HTTPS address of your own server; every launch after goes straight into it. Other servers are
an advanced option, in the **Addresses** sheet: long-press the app icon → Change Address (a
Home Screen quick action), or Change Address on the screen a failed load shows. There, tap a
saved address to switch (it becomes the one opened at launch), add one, or swipe to remove
it; removing doesn't sign you out of it (the cookie stays in the app's website data).
Addresses are saved on Connect, not verified as Gunk servers: only enter one you trust.

The app stores origins only (`https://host[:port]/`, in `UserDefaults` via `@AppStorage`): no
links, capabilities, tokens or passwords. A pasted dashboard address (`https://host/_/`) is
taken as its origin. You sign in inside the page, as in a browser; the session cookie lives in
WKWebView's own persistent website data, not Safari's. No custom headers, TLS exceptions,
native secrets or JavaScript bridge.

`ios/` is not a bun workspace package, and the Linux checks don't build it: they don't compile
Swift or exercise WebKit.

## Native boundary

Main-frame navigation within the server's origin (HTTPS, host and port) stays in the web view:
the dashboard, `/_/items/:id`, settings, `/_/open/<id>` relaunch pages, and `/c/…` and
`/s/…` artifact pages. Swipe from the edge to go back. Every other main-frame navigation is
cancelled; if the user tapped it (a link, or a new window, which WebKit only opens on a tap with
automatic popups off) and it's `http(s)`, iOS opens it: Safari, or a universal-link app.
Anything a page does by itself (a script's `location`, a redirect, a form) and every other
scheme (`tel:`, `itms-apps:`, another app's) is refused, with a short alert. The one exception
is GitHub sign-in, below.

**Errors.** An HTTP error replaces the page with the native failure screen (Retry, Change
Address) only when the app itself doesn't come up: the first load of `/_/` (and its redirects)
in that web view. After that, the server's own error pages show in place, with a way back: a GitHub sign-in that
failed (the callback's redirect to the login page with `?error=`), a removed app under `/c/`, an
expired `/_/open/<id>` relaunch page, a link no longer shared under `/s/`. A load that fails to
connect (offline, say) still shows the failure screen, as does the web view's process ending.

**New windows.** The dashboard opens some pages in a new tab: an app (Open, Open app, a new
canvas from a template), a file, and **Log in again** when the session expired with edits
unsaved. A new window from a dashboard document (a main frame of the server's own origin, under
`/_/`) to the server opens in a **sheet**: a second web view WebKit makes from the first one's
configuration, so it shares its cookies, rules and host mark. Done (or `window.close()`) closes
it, the page beneath as it was. Unlike the page, the sheet keeps to the safe area: what it shows
may be an artifact, which needn't pad for the home indicator. Its **Open in Browser** button
hands iOS the address the dashboard opened, before any redirect, which is where an app can be
added to the Home Screen: for the Add to Home Screen panel's private Open app, that's the
`/_/open/<id>` relaunch page, which the browser opens under its own session, not the
capability it redirects to in the sheet. (Opened as a blank window that the dashboard then
pointed at a capability, it's the sheet's current address; the button is disabled until there is
an `http(s)` one.) One sheet at a time: a new window
from the sheet loads in the sheet, and the Change Address quick action closes the sheet before
Addresses opens.

**Artifacts** are untrusted: every response under `/c/` and `/s/` carries the CSP sandbox (PLAN
D4, §4.3), so their documents have an opaque origin, and the dashboard frames them with the same
sandbox. They get nothing native: no bridge, no sheet. In a frame they navigate only themselves
(no `allow-top-navigation`); their new windows (`allow-popups`) and, on a page of their own,
their link taps go to iOS if `http(s)` and tapped; nothing automatic. The sheet is decided by the
frame that asked, not the URL: an artifact's frame has an opaque security origin and isn't under
`/_/`, so `window.open('/_/…')` from an artifact goes to Safari, not into the signed-in app.
As the page or the sheet's page, an artifact (a document with an opaque security origin, or
under `/c/` or `/s/`) can't navigate into `/_/` either: not directly, and not by a redirect
(the response is checked too); back and forward still can. Its `alert`, `confirm` and
`prompt` show as native alerts titled "This page says" (an opaque origin has no host; the
dashboard's say its host), so it can't pass its words off as the app's; each answers exactly
once, and one that can't be shown answers as dismissed.

## GitHub sign-in

The session cookie must land in the web view's own store, so `ASWebAuthenticationSession`
(which has its own) won't do: the OAuth round trip (`packages/server/src/oauth.ts`) runs in the
web view's main frame. It's the only time a main frame leaves the server, and only like this:

1. The provider comes from the server, never from a URL: the app reads
   `githubAuthorizeUrl` from `GET /api/auth/providers` (GitHub's authorize endpoint on
   `GITHUB_BASE_URL`: github.com, or an Enterprise Server) when the page loads. Without one
   (no GitHub sign-in, an `http:` base, or the server unreachable) a sign-in is refused, with an
   alert, and the app asks again for the next try.
2. **Continue with GitHub** on a dashboard document (a main frame of the server's own origin
   under `/_/`: the login page, invite, settings) goes to `/api/auth/github`. Only then is a
   sign-in armed, for that web view. Nothing else arms it: not an artifact, not GitHub.
3. The first stop off the server must be that authorize endpoint: its origin, port included,
   and path. From then on that origin, and only it, loads in place: GitHub's sign-in,
   two-factor and authorize pages. Responses from it pass whatever their status: they're
   GitHub's pages, with a way back. A response is checked by origin alone, since WebKit may
   show one (GitHub's sign-in page, say) without asking about the redirects before it.
4. Any return to the server (the callback, or swiping back) ends it, and so does a load that
   fails or is cancelled while no GitHub page is showing. GitHub redirects to
   `/api/auth/github/callback`, which sets the cookie and redirects into the dashboard.

Anything off that host during sign-in is handled as everywhere: a tapped link goes to iOS
(which leaves the sign-in), the rest is refused. So sign in on GitHub with a password and
two-factor. Passkeys and security keys can't work for github.com in another app's web view;
"Continue with Google/Apple" on GitHub's page, or an enterprise's SAML or OIDC hop to its
identity provider, would leave GitHub's host and is cut off. The owner password and email
sign-in don't leave the server.

## Safe areas, keyboard, status bar

The page runs under the status bar and home indicator: `viewport-fit=cover`, and the body pads
itself with `env(safe-area-inset-*)` (`styles.css`, "Installed app (PWA)"). The scroll view adds
no insets of its own (`contentInsetAdjustmentBehavior = .never`), so nothing is inset twice, and
the iOS 26 top edge effect (a blur and darkening of its own under the status bar) is hidden.

An installed web app gets `(display-mode: standalone)` rules that keep the item page and login
to the screen less the insets. WKWebView never matches that, so the app marks the dashboard's
documents itself: a document-start `WKUserScript` (main frames only) sets
`<html data-host="ios">` when the document is the server's own origin under `/_/`, not an
artifact's (opaque origin) or GitHub's. `styles.css` applies the standalone rules under that too,
and two more: the dashboard's sticky bar reaches up behind the status bar (the feed doesn't
scroll there), and the editor's format bar, which `FormatTools.tsx` already puts on the
document's bottom inside the body's padding, adds no home-indicator padding of its own.
`tests/browser/ios-host.spec.ts` checks that CSS in Chromium with emulated insets (59 pt top,
34 pt bottom, 393×852), setting the mark itself. It checks no native code: the script, the
navigation rules, the sheet and the keyboard are on the device checklist below.

The editor's format bar follows the visual viewport above the keyboard (`FormatTools.tsx`), as
in Safari; the web view ignores the keyboard's safe area too, and dismisses it interactively.

The status bar's text is light or dark by the page's ground: WKWebView's `themeColor`, from
`index.html`'s `theme-color` metas for light and dark (`#ffffff`, `#171717`, the `--bg` of
`styles.css`). The web UI has no scheme of its own (it follows the system's), so nothing has to
keep the meta in sync. A UIKit scene hosts the SwiftUI views for that: SwiftUI's own colour
scheme would also change the page's `prefers-color-scheme`.

## Mac setup

Use a current App Store Connect–accepted Xcode (26 or newer), select its Command Line Tools in
Xcode Settings → Locations, and sign in under Accounts with an Apple Developer Program team that
can sign and upload. Install the iOS platform and a simulator runtime. From a Mac checkout of
this branch:

```sh
brew install xcodegen
cd ios
cp -n Signing.example.xcconfig Signing.xcconfig
open -e Signing.xcconfig
```

Fill in these two lines, with no quotes:

- `DEVELOPMENT_TEAM =` the ten-character **Team ID** from developer.apple.com → Account →
  Membership details (not your Apple ID or App Store Connect issuer ID).
- `PRODUCT_BUNDLE_IDENTIFIER =` your permanent reverse-DNS identifier. Register it as an explicit
  App ID under Certificates, Identifiers & Profiles → Identifiers → + → App IDs → App. Use exactly
  the same identifier in App Store Connect. For Simulator only, a local unique identifier and
  blank team suffice.

Save the file. Both configurations use it; it and the generated project are ignored. Run
`xcodegen generate` in `ios/` now and after changing `project.yml` or adding files. The AppIcon
asset is `packages/web/public/favicon.svg` full bleed on its `#18181b` (iOS rounds the corners),
rendered at 1024 px in Chromium and saved as RGB, with no alpha channel.

### Run before uploading

The app only takes HTTPS servers: use gunk.work, or a dev server behind `tailscale serve` or
another TLS proxy (`bun run dev` alone is plain HTTP). For GitHub sign-in the server needs
`GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` (AGENTS.md, "Users and teams").

```sh
xcrun simctl list devices available
# Set this to the UUID of an available iPhone running iOS 17 or newer.
UDID='REPLACE_WITH_SIMULATOR_UUID'
open -a Simulator --args -CurrentDeviceUDID "$UDID"
xcrun simctl bootstatus "$UDID" -b
xcodebuild -project Gunk.xcodeproj -scheme Gunk -configuration Debug \
  -destination "platform=iOS Simulator,id=$UDID" -derivedDataPath .build build
APP=.build/Build/Products/Debug-iphonesimulator/Gunk.app
xcrun simctl install "$UDID" "$APP"
xcrun simctl launch "$UDID" "$(plutil -extract CFBundleIdentifier raw "$APP/Info.plist")"
```

Debug builds are inspectable: Safari → Develop → the simulator or phone → the page.

For hardware, `open Gunk.xcodeproj`, connect and trust the iPhone, enable Developer Mode, choose
it as destination and press ⌘R. Check automatic signing shows the right team. Then, on a phone
with a home indicator, in light and dark:

- First run: Use gunk.work, and a self-hosted address; relaunch goes straight in.
- Sign in with the owner or email password, and with GitHub (password and two-factor), against
  a real server's 302s: this is the one check of the OAuth round trip in WKWebView. Swipe back
  from GitHub's page to the login page; sign in again and check it persists after a relaunch.
  In Safari → Develop, `document.documentElement.dataset.host` is `"ios"` on the dashboard
  and unset in an app and on GitHub's pages.
- The status bar's text reads; the dashboard's bar sits behind the status bar as the feed
  scrolls; the page doesn't rubber-band away from the bar.
- An item: the bar under the status bar, the document scrolls inside, nothing under the home
  indicator. Type: the keyboard comes up with the format bar right on it (no gap the height of
  the home indicator), the caret stays above both; rotate; dismiss the keyboard by dragging.
- Open an app from the dashboard and from an item: it opens in the sheet, clear of the home
  indicator; it runs; Done returns to the page as it was. From the Add to Home Screen panel's
  private Open app, Open in Browser opens the `/_/open/<id>` address, not a `/c/` one.
- With the sheet up, long-press the icon → Change Address: the sheet closes, Addresses opens.
- In an app (an artifact), tap an external link and a `target=_blank` one: Safari. A script's
  `location` change to another site, or `window.open` without a tap, does nothing. Its
  `location = "/_/"` (or `"/"`, which redirects there) is refused. Its `alert`, `confirm`
  and `prompt` show as "This page says", and `confirm`'s OK answers `true`.
- An external link in a note's preview: Safari. A `mailto:` link: refused.
- Turn on Airplane Mode and relaunch: the failure screen; Retry; Change Address.
- A removed app's `/c/` link, or a GitHub sign-in cancelled on GitHub: the server's own error
  page (or the login page saying why), not the failure screen; swipe back.
- Change Address from the icon; switch; relaunch into the chosen one.

### TestFlight

1. App Store Connect → Apps → + → New App. Select iOS, an available name, primary language, the
   explicit bundle ID above, a unique internal SKU and the appropriate user access. Create the
   record before uploading. An Account Holder, Admin or App Manager can create it.
2. For each subsequent upload increment `CURRENT_PROJECT_VERSION` in `project.yml` and
   regenerate. `MARKETING_VERSION` is the user-facing version. Choose **one** upload path:
   - Xcode: select Gunk and Any iOS Device (arm64), Product → Archive. In Organizer select the
     archive → Distribute App → App Store Connect → Upload, use automatic signing, review
     validation and upload. Don't use TestFlight Internal Only if external testing is planned.
   - CLI: from `ios/`, use the signed-in Xcode account. `ExportOptions.plist` requests automatic
     signing, App Store Connect **upload** and no build-number changes. The team comes from the
     archive. No separate IPA uploader or credentials file is needed.

```sh
mkdir -p .build
xcodebuild -project Gunk.xcodeproj -scheme Gunk -configuration Release \
  -destination 'generic/platform=iOS' -allowProvisioningUpdates \
  -archivePath "$PWD/.build/Gunk.xcarchive" archive &&
xcodebuild -exportArchive -archivePath "$PWD/.build/Gunk.xcarchive" \
  -exportOptionsPlist ExportOptions.plist -exportPath "$PWD/.build/upload" \
  -allowProvisioningUpdates
```

   Or run `ios/testflight.sh`: it archives with a time-based build number (no `project.yml`
   edit needed) and uploads with the App Store Connect API key in
   `~/.appstoreconnect/config.env` when there is one, else Xcode's account.

3. Wait for processing in App Store Connect → TestFlight. The app declares no non-exempt
   encryption (`ITSAppUsesNonExemptEncryption`), so there's no export compliance question. Add
   the build to an internal group and invite testers. Install via TestFlight. For external
   testers supply beta details, contact and working reviewer access: a test account on a test
   server (an email-and-password user from an invite), not your own.
