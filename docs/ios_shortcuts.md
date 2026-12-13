# iPhone logging

## Can a Shortcut read Screen Time directly?

**No.** Apple exposes no Screen Time numbers to Shortcuts, and no API that can send them anywhere.
The only official API (DeviceActivity / Family Controls) needs a paid developer account and a special
entitlement, and it renders reports in a sandbox that cannot export the numbers. So on iPhone someone
has to *look* at Settings → Screen Time: either they type the number, or they screenshot it and
Claude reads it.

Shortcuts still make this much smoother than a Google Form: one tap, no browser, no sign-in, and an
automation can remind people every morning. Below are two Shortcuts that post straight to the
backend's web app. Pick one, or share both.

| | Form (built) | Shortcut A: screenshot | Shortcut B: type it in |
|---|---|---|---|
| User effort | screenshot + open form + upload | screenshot + 1 tap | 1 tap + type 2 numbers |
| Wrong-screen protection | Claude rejects week view or wrong screen | same | none (typos possible) |
| Needs Anthropic key | yes | yes | no |
| Identity | Google account email ↔ name | name typed once into the Shortcut | same |

> ⚠️ I built these from the Shortcuts action reference without an iPhone, so they are **untested on a
> device**. The backend endpoints they call are tested (`backend/tests/`). If an action name differs
> slightly on your iOS version, search for the closest one.

Replace `WEB_APP_URL` and `TOKEN` below with your deployment's values (see README).

---

## Shortcut A — "Log Screen Time" (screenshot, Claude reads it)

The user opens **Settings → Screen Time → See All App & Website Activity → Day**, picks **yesterday**,
takes a screenshot, then runs the Shortcut (from the share sheet, a widget, or Back Tap).

Actions:

1. **Text**: `Ana` (the player's name). Rename the variable to `Player`.
2. **Get Latest Screenshots**: Count `1`.
3. **Base64 Encode** the *Screenshots*: Line Breaks `None`.
4. **Adjust Date**: Subtract `1` day from *Current Date*.
5. **Format Date**: *Adjusted Date*, Date Format `Custom`, `yyyy-MM-dd`. (Used only if the screenshot
   shows no date; the date printed on the screen wins.)
6. **Get Contents of URL**:
   - URL: `WEB_APP_URL`
   - Method: `POST`
   - Request Body: `JSON`
     - `action` (Text): `ios_screenshot`
     - `token` (Text): `TOKEN`
     - `player` (Text): *Player*
     - `date` (Text): *Formatted Date*
     - `media_type` (Text): `image/png`
     - `image_base64` (Text): *Base64 Encoded*
7. **Get Dictionary from Input** (the result of step 6).
8. **If** *Dictionary* → `ok` **is** `1` (true):
   - **Show Notification**: `Logged ` *minutes* ` min for ` *date* ` ✅`
   - **Otherwise**: **Show Alert**: `Not logged: ` *reason* *error*
9. **End If**.

Optional: add **Delete Photos** with the *Screenshots* after a successful upload.

The reply is `{ok, player, date, minutes, total_text, reason}`. Rejections (week view, not a Screen
Time screen, unreadable) come back with `ok: false` and a `reason`, and land in the **IosLog** sheet.

## Shortcut B — "Type Screen Time" (no AI)

1. **Text** `Ana` → variable `Player`.
2. **Ask for Input**: Number, prompt `Hours yesterday (Settings → Screen Time)`. → `Hours`
3. **Ask for Input**: Number, prompt `Minutes`. → `Minutes`
4. **Calculate**: *Hours* × `60` → **Calculate**: *Result* + *Minutes* → `Total`
5. **Adjust Date** −1 day → **Format Date** `yyyy-MM-dd` → `Day`
6. **Get Contents of URL**: POST, JSON body
   - `action`: `upsert`
   - `token`: `TOKEN`
   - `rows` (Array) → one item of type Dictionary:
     `date`: *Day*, `player`: *Player*, `minutes`: *Total*, `source`: `ios-manual`, `device`: `ios`
7. **Show Notification**: *Contents of URL*.

## Daily reminder (both)

Shortcuts → **Automation** → **+** → **Time of Day** 10:00, Daily → **Run Immediately** → action
**Run Shortcut** (Shortcut B), or **Show Notification** "Screenshot yesterday's Screen Time and run
Log Screen Time" (Shortcut A).

## Tips for friends

- Use the **Day** tab, not Week: the Week tab shows a *daily average*, which gets rejected.
- **Yesterday** is best because it's complete. Submitting the same day again overwrites it.
- iPhone screenshots are PNG. A photo of the screen taken with another phone works too, but less reliably.
