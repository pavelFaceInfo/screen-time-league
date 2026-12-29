# Clasament Screen Time

Friends log their daily screen time into one Google Sheet; a ranking app shows who averages the least.

```
Android phone ── logger_app (Kotlin usage-events + Flutter UI) ──┐
iPhone ── Google Form (screenshot) ──► Apps Script + Claude ─────┤──► Google Sheet "Daily"
iPhone ── Shortcut (screenshot or typed) ───────────────────────┘          │
                                                                 ranking_app (Android / web) ◄┘
```

| Folder | What |
|---|---|
| `backend/Code.gs` | Google Apps Script bound to the sheet: web app API, Google Form, Claude screenshot reader |
| `backend/tests/` | Node tests that run the real `Code.gs` against in-memory Google services |
| `logger_app/` | Android logger (Flutter UI, native Kotlin for usage stats + WorkManager background sync) |
| `ranking_app/` | Ranking viewer (Flutter, Android + web) |
| `docs/ios_shortcuts.md` | iPhone Shortcuts, and why they can't read Screen Time on their own |

## What gets measured

**Android:** *screen time = time apps are in the foreground while the screen is on, home screen/launcher
excluded*, the same idea as Digital Wellbeing. It's rebuilt from the system's activity resumed/paused events
plus screen on/off events (Android 9+). The sheet also gets `screen_on_minutes` (includes the lock screen)
and `unlocks`. The app shows "unlocked" time too, which includes the home screen.
Unlock counts match Digital Wellbeing exactly; app time lands within a couple of minutes of it.

**iPhone:** the Screen Time total iOS prints, read from a screenshot or typed in.

Each row in **Daily** is one (date, player, device). Sending the same day again overwrites the row.
The ranking adds up a player's devices per day, then averages over the days that have data.

## Setup (once, ~15 min)

### 1. Sheet + backend
1. Create a Google Sheet, then open **Extensions → Apps Script**.
2. Paste `backend/Code.gs` into `Code.gs`. Under Project Settings, tick "Show appsscript.json" and paste
   `backend/appsscript.json`. Set `timeZone` to your own; days are cut at midnight in that zone for iOS.
3. Run **`setup`** and accept the permissions. The log prints the **API_TOKEN** and the form links.
4. Open the form's edit link and add a **File upload** question titled exactly
   `Screen Time screenshot` (1 file, images only). Apps Script can't create that question type.
   File upload forces respondents to sign in with Google, so their email is collected automatically.
5. **Project Settings → Script properties**: add `ANTHROPIC_API_KEY` (from console.anthropic.com).
   This is needed only for iPhone screenshots. The model is `claude-haiku-5-5`, well under a cent per screenshot.
6. **Deploy → New deployment → Web app**: Execute as **Me**, Who has access **Anyone**. Copy the
   `https://script.google.com/macros/s/…/exec` URL.
   After changing `Code.gs`, use **Manage deployments → Edit → New version**, so the URL stays the same.

### 2. Android logger
```bash
cd logger_app
flutter build apk --release \
  --dart-define=ENDPOINT=https://script.google.com/macros/s/XXX/exec --dart-define=TOKEN=YYY
# → build/app/outputs/flutter-apk/app-release.apk   (send this to friends)
```
Friends install the APK, enter their name, and grant **Usage access** when the app asks. On
Xiaomi/Huawei/Samsung, also tap **Allow** on the battery card. The app syncs on open and every ~3 h in
the background, and it backfills up to 7 days.
**Widget:** long-press the home screen → Widgets → Screen Time Logger → *Screen time today*. It refreshes about
every 30 min (Android's minimum), on ↻, and whenever the app opens or syncs. Tapping it opens the app.
Without the `--dart-define`s, the URL and token can be typed in under ⚙ Settings.

### 3. Ranking app
```bash
cd ranking_app
flutter build apk --release --dart-define=ENDPOINT=… --dart-define=TOKEN=…   # Android
flutter build web --release --dart-define=ENDPOINT=… --dart-define=TOKEN=…   # or host build/web anywhere
```
Ranges: yesterday, last 7/30 days, this/last month, all time, or custom. Ranges end **yesterday** unless
"incl. today" is on, because today is still running. ↑/↓ flips whether the least or the most screen time
ranks first. Tap a player for their daily breakdown.
**Compare** (on by default) shows how much better or worse each daily average is, in %, than in the 7 days
right before the selected range. Tap the "vs …" text to compare with the previous period of the same length or
with custom dates instead. The **%** button orders the ranking by that change instead of the average.

### 4. iPhone friends
Share the form's published link, or one of the Shortcuts in `docs/ios_shortcuts.md`.
Name handling: typing a name in the form links it to the respondent's Google email. Leaving it empty
reuses the last name, or falls back to the email. Each processed screenshot is logged in **IosLog**.
Failed API calls are retried hourly, up to 3 times.

## Tests
```bash
node --test backend/tests/                       # backend logic, offline
node backend/tests/make_fixtures.mjs             # regenerate synthetic iOS screenshots
node backend/tests/live_extraction.mjs           # real Claude calls (API key or `ant auth login`)
cd logger_app/android && ./gradlew :app:testDebugUnitTest    # screen-time state machine
cd ranking_app && flutter test                   # ranking maths
node backend/tests/dev_server.mjs                # fake backend on :8787 (token "dev") with demo data
```
**Real iPhone screenshots:** drop them into `backend/tests/fixtures/real/`, add an `expected.json`
(same format as `fixtures/synthetic/expected.json`), and run `live_extraction.mjs`. The synthetic
screenshots only imitate iOS, so test with a few real ones from friends before relying on it.

## Security notes
The web app is public, but every call needs the token, which is baked into the APKs. That's fine for
a group of friends: anyone with the token can write rows. To revoke access, change `API_TOKEN` and
rebuild. The data is daily totals only. No app names or content leave the phone.
