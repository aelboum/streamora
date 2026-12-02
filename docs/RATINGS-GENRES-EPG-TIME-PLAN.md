# Plan: age ratings everywhere, genre icons, Kijkwijzer content symbols, TV guide time correction

Date: 2026-12-02. Status: **A, B and D built; C was measured and then dropped.** The text below is the plan as it was proposed; the full font and `fontTools` turned out not to be needed. Owner request: "waarom staat kijkwijzer niet overal? kan je ook de logo voor action, thriller……etc toevoegen. en de tvgids moet rekening houden met landen +1 uur enzo… zomertijd/wintertijd", followed by "alles" (A, B, C and D).

## What exists (audit 2026-12-02)

- **Age badge** (`src/components/age-badge.ts`):
  - A text badge in the app's own style (AL, 6, 9, 12, 14, 16, 18), coloured by age group. It is deliberately not the official Kijkwijzer pictogram, which is protected NICAM artwork.
  - Shown only in Live TV, the TV guide, the programme overlay and the live player banner.
  - Source: the first `<rating><value>` of an XMLTV programme (`xmltv-parser.ts`). Many EPG sources leave it out, so the badge is often missing.
- **Movies and series:**
  - `MediaDetails` has `genre` (free text such as "Action, Thriller") and `rating` (a score, not an age).
  - The Xtream `age` / `mpaa_rating` fields are not read.
  - The genre is shown as plain text in the details screen.
- **EPG times:**
  - `parseXmltvTime` honours the offset in each XMLTV time (`+0100`, `Z`) and converts to UTC.
  - Times without an offset use `config.epg.defaultOffsetMin` (0), one global value.
  - Display uses the TV's local time (`Date#getHours`), so the TV's own time zone and summer/winter time apply.
  - There is no per-playlist correction. A provider that writes Dutch local times as `+0000` (common with Xtream `xmltv.php`), or a fixed `+0100` all year, shows a guide that is 1–2 hours off, and the user cannot fix it.
- **Icons:** a Material Symbols Rounded *subset* font (6 KB, Apache 2.0). New glyphs need the full font and a subsetting tool. Neither is on this PC: the full font is not in the repo and `fontTools` is not installed.

## A. Age rating for movies and series

- **Read:** Xtream `get_vod_info` `info.age` / `info.mpaa_rating` (and the same in `get_series_info`), as one optional `MediaDetails.age` string. Values such as "12+", "16", "PG-13" and "R" are normalised for display by `ageText` / `ageGroup`, which already handle "12+".
- **Show:** the same badge in the details screen meta line (next to year, genre, duration).
- **Not done:** a badge on every poster in the grid. The age is only known after the per-title info request, which the grid does not make, and requesting it for every card would cost hundreds of requests.
- **Nothing invented:** no badge when the provider leaves the field empty. A later option could fill gaps from TMDB through the relay; that is not part of this plan.

## B. Genre icons

- **Mapping:** the genre text is split on `,` and `/` and mapped in five languages to about 18 genres:
  - Action, Adventure, Animation, Comedy, Crime, Documentary, Drama, Family, Fantasy, History, Horror, Music, Mystery, Romance, Science fiction, Thriller, War, Western.
  - Unknown words stay text only.
- **Show:** a small chip with icon and name in the details screen (instead of the plain genre text). At most 3 per title.
- **Icon source, decision G1 (owner):**
  1. **Recommended: Material Symbols glyphs**, the same family and licence as the app's current icons. Needs a one-time download of the official Material Symbols Rounded font from Google Fonts and `pip install fonttools`, both on this PC only, to regenerate the subset. The subset grows by an estimated 5–10 KB.
  2. Own simple SVG icons drawn in code. No download, but a less polished look.
- Not the Kijkwijzer pictograms (protected artwork, see C).

## C. Kijkwijzer content symbols: measure first

The content symbols are violence, fear, sex, discrimination, drugs/alcohol and coarse language.

- **Measurement (TV, dev build; the app is slow during the run, and the release is reinstalled right after):**
  - how many programmes in the user's EPG have a `<rating>`;
  - which `system` values occur (Kijkwijzer, NICAM, other);
  - how many have more than one rating or an `<icon>`, and which content descriptors appear;
  - for movies, how many of a sample of `get_vod_info` answers carry `age` / `mpaa_rating`.

  Only counts are logged, no titles or URLs.
- **Decision after the measurement:** if content descriptors are present often enough, they are shown as **own** icons (from the same Material Symbols set, for example fist = violence, ghost = fear), labelled with words. They are never shown as the official NICAM pictograms.

## D. TV guide time correction per playlist

In Settings › Account (per playlist), the row **"Gidstijden"** offers three modes:

| Mode | Behaviour |
|---|---|
| **Automatic** (default, today's behaviour) | The offset in each XMLTV time is used. |
| **Local time of the TV** | The offset in the EPG is ignored; times are read as the TV's local time (`new Date(y, m, d, h, mi)`). Summer and winter time are then right automatically, also on the change-over night. |
| **Shift** | Automatic plus −3 h to +3 h in 30-minute steps, for providers that are off in other ways. |

How it works:
- **Applied when the EPG is parsed**, so the guide, the "now" line, catch-up windows, reminders and AI info all use the same corrected times.
- **Cache:** changing the setting rebuilds the cached EPG for that playlist (one reload).
- **Help text:** "Loopt de gids 1 of 2 uur voor of achter? Kies Lokale tijd van de TV."

## Tests

- **A:** parsing `age` / `mpaa_rating`, the badge in the details screen, and no badge when empty.
- **B:** genre text in 5 languages mapped to icons, unknown words, at most 3, and no duplicates.
- **C:** none in the app (measurement only).
- **D:**
  - `parseXmltvTime` in all three modes;
  - a winter and a summer date;
  - the change-over night (last Sunday of March and of October);
  - the guide using corrected times;
  - the setting kept per playlist;
  - the EPG reloaded after a change.
- **Regression:** existing guide and EPG tests unchanged in Automatic mode.

## Order and approvals

1. **D** first: it is the most visible problem and has no external dependency.
2. **A**.
3. **C** measurement on the TV. Needs "meet" and the dev build.
4. **B** after decision G1. Option 1 needs approval for the font download and `fonttools`.
5. Then the C display, if the measurement shows enough data.

Each step: `npm run build:all`, all checks, install only after "install", commit only after "commit".

## Decisions for the owner

- **G1:** genre icons from Material Symbols (download the full font and `fonttools`, PC only), or own SVG icons.
- **D default:** Automatic for all playlists (today's behaviour), or Local time of the TV.
- **Go:** approve the order above, or change it.
