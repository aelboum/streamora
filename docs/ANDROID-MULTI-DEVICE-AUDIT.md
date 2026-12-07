# Android multi-device support: audit and proposed changes

Date: 2026-12-06. Branch: `feat/android-multi-device` (from `main` `61518bc`, release 0.3.10).
Source: the owner's brief "Additional Requirement — Multi-Device Android Support", section 9: "First audit the existing Android implementation and identify the changes required."
**Status:** audit only. Nothing is implemented; the decisions in §5 need the owner's approval first.

## 1. What the Android app is today

| Question in the brief | Answer |
|---|---|
| Android WebView? | **Yes.** `MainActivity.java` (174 lines) shows a transparent WebView with the same web app as the Samsung build (`file:///android_asset`). |
| Media3? | **Yes.** `PlayerBridge.java` (450 lines) runs one ExoPlayer (`media3-exoplayer`, `-hls`, `-ui`) under the WebView. The web app drives it through `src/player/android-engine.ts`. |
| Native Android components? | Only the shell: the activity, the player view, key forwarding and lifecycle. There are no native screens. |
| Shared JavaScript code? | **Yes, all of it.** Accounts, Xtream/M3U, Live TV, films, series, search, My List, favourites, sorting, next episode, categories, themes and both Home layouts are the same code as on Tizen. `PlatformBridge.java` (245 lines) gives that code files, memory figures, the device type and exit. |

Other facts:
- **One APK for TV and phone.** The manifest has both `LAUNCHER` and `LEANBACK_LAUNCHER`; leanback and touchscreen are both optional. `minSdk 21`, `targetSdk 34`.
- **Landscape only:** `screenOrientation="sensorLandscape"`.
- **Device type is known but not used for layout.** `PlatformBridge.deviceType()` returns `tv` (UiModeManager television mode) or `phone`. It only appears in the diagnostics text.
- **The phone gets the TV screen shrunk.**
  - The page is laid out 1920×1080 (`index.html` viewport) and scaled to the screen (`pageScale()` in `android-platform.ts`).
  - A tap is turned into "move focus there and press OK", and a swipe into arrow keys.
  - That is exactly what the brief rules out: "Do not simply shrink the television interface to fit a phone screen."
- **Keys:** `MainActivity` forwards all keys to the web app (`window.__eliteKey`), and Back is handled by the app. D-pad, OK and Back therefore already work as on Tizen.
- **Lifecycle:** `onPause` / `onResume` tell the app whether it is visible (`__eliteVisible`).
- **Updates:** "Update now" works on Android for `app.js` and `app.css` only (§4).

**Other platforms in the brief:**
- Samsung Tizen works.
- Philips Android TV is covered by the Android TV build.
- **LG webOS and Titan OS do not exist in the code:** the relay lists them as `null`. This work will not touch them, and nothing here claims they work.

## 2. What already meets the brief

- **TV experience on Android TV / Google TV:** landscape, large text and posters, D-pad focus, OK / Back, the on-screen TV keyboard, windowed catalogue lists and Media3 playback. It is the Tizen design, as the brief asks. Both Home layouts and all themes already work there.
- **Shared business logic:** there is one implementation, so no duplication has to be removed.
- **Catalogue loading:** lists are windowed and cached (the VOD pages, the live cache and the memory floor), and both device types would reuse it.

## 3. Gaps against the brief

| Requirement | Gap |
|---|---|
| §1 First-launch device choice | None exists. Nothing is stored and nothing can be changed in Settings. |
| §1 Phone connected to a TV | Detection uses UiModeManager. A phone casting to a TV stays in phone mode (correct), but "TV" should also require leanback or no touchscreen, to avoid tablets in a dock. |
| §3 Phone layout (portrait + landscape) | None. The page is a fixed 1920×1080 TV page, and the activity is locked to landscape. |
| §3 Touch-first navigation | Touch is mapped onto TV focus. There is no scrolling by finger, no tab bar and no touch-sized controls. |
| §3 Native keyboard | Text fields use the app's own on-screen TV keyboard (`keyboard-overlay.ts`). Phones should use the Android keyboard. |
| §3 Player controls | TV player bar; there are no tap controls such as tap-to-show, seek bar dragging or double-tap seek. |
| §3 Rotation / safe areas | Rotation is blocked by the manifest. Notches and system bars are ignored because the page is scaled. |
| §6 Background / foreground on phone | Visibility events exist. Playback on `onPause` needs checking on a phone (the switch-app case). |
| §8 Testing | Android has unit tests only. No physical Android test is recorded. |

## 4. Constraints found

- **Java changes need a new APK.** Orientation, better device detection and the native keyboard are in `MainActivity` / `PlatformBridge`. "Update now" carries only `app.js` and `app.css`, so phones and TV boxes must install the new APK, signed with the owner's production key.
- **Tizen 3 must not change.** The Samsung build may only grow by code it never runs; everything phone-specific has to be isolated (§5, D3).
- **Size of the work.** There are 45 screen files and 21 style sheets, all written for a 1920×1080 focus-driven page. A real phone layout means a phone version of the presentation of most screens (not of their logic).

## 5. Decisions needed before implementation

| # | Decision | Recommendation |
|---|---|---|
| D1 | How to build the phone experience | **In the same web app**, with a phone presentation layer: the same services, phone-specific screen layouts and touch input. Native Android screens would duplicate all presentation and much logic, which the brief rules out. |
| D2 | Page size on phones | **Phone mode uses the real screen width** (`width=device-width`) instead of the scaled 1920×1080 page. TV mode keeps the 1920×1080 page unchanged. Switching mode reloads the page once. |
| D3 | Isolation from Tizen | Phone styles live in a separate `phone.css` scoped under `html.ss-device-phone`, and phone screen code is only built into the Android bundle (the build already supports `__SS_PLATFORM__`). The Samsung `app.js` / `app.css` do not change. |
| D4 | Device choice | The first-launch screen exists on Android only (Tizen is always a TV). It recommends **TV** when UiModeManager says television **or** leanback is present with no touchscreen, and **Phone** otherwise. The choice is stored next to the theme, can be changed in Settings → Theme & appearance ("Device layout"), and is never asked again. |
| D5 | Orientation | `PlatformBridge` gets `setOrientation(tv|phone)`: TV stays landscape; phone rotates freely (`fullSensor`, respecting the system rotation lock). The manifest default stays `sensorLandscape`, so a TV never rotates. |
| D6 | Keyboard on phones | Phone mode uses real `<input>` fields with the Android keyboard. TV mode keeps the TV keyboard. |
| D7 | EliteStream Home M3U on phones | Keep the TV design for TV. On phones, a **mobile adaptation**: the hero becomes a compact top card (poster, title, Play / My List), rows scroll sideways by swipe, and the rail becomes a bottom tab bar. The original Home also gets a phone layout. |
| D8 | Order of work | Phases, each tested before the next: **P1** foundation (device choice, Settings row, viewport, orientation, phone styles, bottom tab bar, native keyboard); **P2** core phone screens (both Homes, Live TV list, film/series grids, Details, Search, player controls, Settings, playlists and accounts); **P3** the remaining screens (TV guide, recordings, category manager, phone pairing, dialogs and sheets). Android TV is checked in every phase. |
| D9 | Physical testing | The owner names the Android TV / Google TV device and the phone to test on. Emulators are used during development but do not count as verification. |
| D10 | How phone screens plug in (decided 2026-12-06, before P2) | **Phone versions of the screens**, in the Android bundle only. They reuse the same services and data code, scroll by finger and load lists in windows (never the whole catalogue). Each one takes over the same screen name when the layout is Smartphone, so existing flows keep working. The data-building code in the TV screens moves into shared modules first, with tests proving the TV screens are unchanged. (Rejected: phone styles over the TV screens, which keeps remote-style stepping.) |
| D11 | Home on phones (decided 2026-12-06) | **One phone Home** whatever Home layout is chosen: compact top card (poster, title, Play / My List), rows that scroll sideways, the bottom tab bar, the colours of the chosen theme. This replaces the "two phone Homes" part of D7. |

## 6. Progress

**P1** (foundation) is done and committed (`ee87005`).

**P2** (core phone screens), in progress. Done so far, checked only in a desktop browser with a phone-sized window (not on a phone):

- **Phone Home** (`screens/phone/phone-home-screen.ts`). Its data code moved unchanged from the M3U Home to `screens/home-data.ts`.
- **Phone Add / Edit playlist** (`screens/phone/phone-playlist-form.ts`). Real text fields with the Android keyboard, so paste works. The save code moved unchanged from the TV form to `screens/playlist-form-save.ts`. Credentials are never shown again when editing.
- **Phone Settings** (`screens/phone/phone-settings-screen.ts`). The rows moved unchanged from the TV Settings to `screens/settings-data.ts`.
- **Phone Live TV** (`screens/phone/phone-live-screen.ts`). It has a search field, the groups as chips that scroll sideways, and a windowed channel list: only the rows in view are in the page, even with thousands of channels. A tap plays the channel in the same list, and the star toggles a favourite. The groups and lists moved unchanged from the TV screen to `screens/live-data.ts`. The Live TV tab stays visible on this screen.
- **Phone Movies / Series** (`screens/phone/phone-vod-screen.ts`). It has a search field, the groups as chips, and a poster grid that fits the width: 3 columns in portrait, more in landscape. The grid is windowed, and titles are read page by page from the stored list, as on the TV. A tap opens the details. The first open downloads the list, and "Update list" downloads it again. Sort orders stay TV-only for now. The groups moved unchanged from the TV screen to `screens/vod-data.ts`.
- **Phone movie / series details** (`screens/phone/phone-details-screen.ts`). One scrolling page: poster, title and facts, Play or Resume / Play from start, My List, the description and credits. A series adds its seasons as chips and the season's episodes as rows; a tap plays. Long seasons appear in steps of 50 ("Show more"). What the player receives (resume position, subtitles search data, the series for the next-episode prompt) moved unchanged from the TV details screen to `screens/vod-details-data.ts`, so both screens send the same.
- **Screens without a phone version yet** (playlist details, account list, import, confirm dialogs) are built from the shared TV parts. On a phone, those parts get phone sizes, and dialogs open as a sheet at the bottom. Dialog buttons stay in one row, because a tap reaches them with left / right steps.

Tests are in `tests/unit/phone-screens.test.mjs` (and the phone Live TV and Movies tests in `tests/unit/live-ui.test.mjs` and `tests/unit/vod-ui.test.mjs`). They cover the shared save code, the phone Home helpers, the phone screens appearing in the Smartphone layout only, and the TV screens staying the same on Android TV and Samsung.

- **Player touch controls** (`screens/phone/phone-player-controls.ts`, owner's choice: a touch layer, not separate phone players). The live and movie / episode players keep all playback logic and offer a small interface (`screens/player-touch.ts`); in the Smartphone layout a control layer lies over the picture. Tap the picture to show or hide it (it hides after 4 s while playing). Movies and episodes: −10 s / play-pause / +10 s, a seek bar to drag (the jump happens on release), a double tap on the left or right third skips 10 s, and buttons for audio & subtitles and episodes. Live: previous / next channel, play-pause and the channel list. The ← arrow is the remote's Back, and a tap beside an open sheet or channel list closes it. The player and its TV-sized parts (status, subtitles, the audio & subtitles sheet, channel list, next-episode prompt) are scaled to the phone screen. Channel-list and sheet rows became tap targets. Samsung and the TV layout keep the TV bar (tests check this).

- **Search** (`screens/phone/phone-search-screen.ts`). The search logic moved unchanged from the TV screen into `screens/search-engine.ts` (live search over the stored lists, recent searches, requests understood locally or by "Ask AI", the Wikidata and cast lookups); the TV search screen now draws over it, and its existing tests pass unchanged. The phone search has a real text field for the Android keyboard: results update after a short typing pause, the keyboard's search key searches at once. Channels are rows (a tap plays, with the found channels to zap through), shown 20 at a time with "Show more"; movies, series and request results are poster strips (a tap opens Details). With nothing typed, the recent searches are chips. "Ask AI" is a button beside the field when AI is set up.
- Test fix: the TV guide test in `live-ui.test.mjs` read the player's full-screen position once, right after the load; in some full-file runs it failed and, skipping its cleanup, left the test file hanging. It now waits for the full-screen position (and prints every position if it never comes).

- **Accounts** (`screens/phone/phone-accounts-screen.ts`): takes over the 'playlists' screen; phone Settings → Accounts opens it (the TV Settings row still opens the active account's details). Every account is a card (name, type, server, last load, "Active"), with Use this playlist, Edit (the phone form) and Details (the existing details page: refresh, remove, EPG time). Below the list, Add M3U URL and Xtream Codes login open the phone form, so a second account can be added with one already there.

P2 is complete in code.

### P3 progress

Owner's decisions (2026-12-07): the phone TV guide is a channel schedule (a list per channel), not a narrow grid; phone pairing (the QR code to type a login or key on another phone) is hidden in the Smartphone layout, where the phone types into its own fields.

- **TV guide** (`screens/phone/phone-guide-screen.ts`): the guide's data logic moved unchanged into `screens/guide-data.ts` (programmes with the short-EPG fallback, reminder / recording / recorded marks, catch-up, what a programme tap does); the TV grid uses it and its tests pass unchanged. The phone Live TV has a Guide button (calendar icon) beside the search field: it opens the shown list from its first channel. One channel at a time, from 2 hours back to 24 hours ahead, under day headings; the programme on now is marked with its progress and brought into view. ‹ › and a window of 21 channel chips change the channel (never the whole list). A tap on the programme on now watches the channel (zapping over the same list); on another programme: its recording, catch-up, or the details with Remind me / Record / AI info / Search. No video plays behind the phone guide.
- Fix (TV and Android TV, also Samsung): a late redraw of the Live TV info panel could restart the small preview after the guide had opened, taking the video from the guide and shrinking it to the preview box (seen as an intermittent test failure). The Live TV screen no longer starts its preview while another screen is on top.

- **Phone pairing hidden**: in the Smartphone layout AI settings no longer offer "API key with phone (QR)" (the key is typed on the phone itself); the phone playlist form already had no QR panel. The TV layout and Samsung keep pairing.
- **Recordings**: not applicable to Android. Recording to a USB drive is Samsung only (the recorder needs the platform's record drive, which the Android platform does not provide), so there is no Recordings screen to adapt.
- **Manage categories** (`screens/phone/phone-category-sheet.ts`): the last chip on the phone Live TV and Movies / Series opens a full-screen sheet. A tap on a category hides or shows it; ▲ ▼ move it; Hide all / Show all and Restore defaults (asks first, Cancel first) on top. Every change is saved at once with the same category preferences as the TV manager, so a choice made on the phone also applies in the TV layout. Rows are added in steps of 60. Android Back and the top bar arrow close the sheet; the chips then follow the new order (the shown category stays if still listed, else All).

- **Account details** (`screens/phone/phone-account-details.ts`): takes over 'playlist-details' in the Smartphone layout (from the accounts list, Home's profile / refresh, and after adding an account). The page logic moved unchanged into `screens/playlist-details-data.ts` (the facts, never a credential; Update now with the HTTP warning first; guide time; Remove, asking first); the TV page uses it and its tests pass unchanged. The phone shows the facts as label / value rows and the actions as buttons: Update now, Edit, Use this playlist (not on the active account), Guide time, Remove.
- **Audio & subtitles sheet**: on the phone the sheet (`track-sheet.ts`, new `setTap`) is a bottom sheet with phone-sized rows, and a tap on a row does exactly what OK does on the remote (the player runs the same path), so every row works as on the TV, including the folding parts, Sync and online subtitles. Set only when the phone touch controls are on; Samsung and the TV layout are unchanged.
- **PIN pad**: in the Smartphone layout the PIN dialog (`pin-dialog.ts`, new `touch` dependency) takes real taps on the keys (digits, ⌫, ✓) and its buttons, with round keys sized for a finger. PINs are still never logged. Samsung and the TV layout are unchanged.

P3 is complete in code. Next: tests on the Redmi phone and the Philips Android TV.

Known gaps found while building P2:

- On a phone, Settings → Accounts opens the active playlist. It offers "All accounts" (with Add) only when there are several playlists, so adding a second playlist has no phone path yet. This will be fixed together with the phone playlist / account screens.

## 7. Not in scope

LG webOS and Titan OS ports, new provider features, native (non-WebView) Android screens, and any change to the Samsung Tizen behaviour.
