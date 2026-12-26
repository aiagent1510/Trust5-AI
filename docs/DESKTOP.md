# Desktop control (this PC)

Trust5 can use this computer outside the browser tab: look at the screen,
click, scroll, type, press keys, open apps or folders, and switch windows.
The desktop part is adapted from [Opensky](https://github.com/saadkamal/opensky)
(MIT). See `THIRD_PARTY_NOTICES.md` and `service/desktop/LICENSE-OPENSKY.txt`.

## Switch it on

1. Open Settings → Extras → Desktop control.
2. Tick **Enable desktop control**.
3. Press **Check helper** to see if this computer is ready.
4. Keep **Enable vision** on (Settings → Agent → Behavior) if the agent
   should see screenshots.

The feature runs through the local Trust5 helper on the same PC. The
extension alone cannot take screenshots or move the mouse.

## Which model it uses

Desktop control uses the same model as the rest of Trust5: the active
provider and model, the Vision profile once a screenshot is in the chat, or
the Coding profile when one is set. Local models (Ollama, LM Studio, the
Free-LLM Router) and abliterated vision models work the same way, as long as
the model can see images and call tools. Text-only models can still use the
action tools, but not `desktop_screenshot`.

## Agent tools

| Tool | What it does |
| --- | --- |
| `desktop_list_windows` | List visible windows with app name and active flag. |
| `desktop_screenshot` | Screenshot of the main screen, sent to the model as an image. |
| `desktop_click` | Click or double-click at x, y (left, right or middle). |
| `desktop_scroll` | Scroll up, down, left or right, 1 to 10 steps. |
| `desktop_type` | Type text (at most 2000 characters), optional Enter. |
| `desktop_key` | Press a key or chord such as `ctrl+c`, `enter`, `page down`. |
| `desktop_open` | Open an allowlisted app or folder, or an http(s) address. |
| `desktop_focus` | Bring a window to the front by part of its title. |

`desktop_screenshot` returns the image for the model and the image width and
height. Click and scroll coordinates in that image are scaled to screen
pixels by the helper connection, so the model can use image coordinates
directly.

## Approval

Every acting desktop tool asks first with a card ("Allow desktop action?"):
**Allow once**, **Allow desktop for this task**, or **Decline**. Auto mode
allows without asking. Typed text never appears on the card, in notes or in
logs; the card shows only how many characters will be typed.

Unattended runs (Remote chat and scheduled tasks) do not act on the
desktop without you: Remote chat declines, and a scheduled task parks the
question in **Needs you — approvals**. Approving it lets only that exact
action run once on the re-run.

## Fast commands: `/pc`

Type a built-in command in the side panel to act on the PC with no model
call:

- `/pc scroll down`, `/pc scroll up 5`
- `/pc open notepad`, `/pc open calculator`, `/pc open downloads`
- `/pc open https://example.com`
- `/pc press ctrl+c`, `/pc press enter`
- `/pc type hello`

The Add menu has **Desktop command (this PC)**, which puts `/pc ` in the box.
If desktop control is off, the panel shows a note with an **Open Settings**
button.

## Which system tools are used

| System | Tools |
| --- | --- |
| Windows | Windows PowerShell with Windows Forms/Drawing and user32 (no install needed). |
| Linux | `xdotool` (actions, focus), `wmctrl` (window list), one of `scrot`, `gnome-screenshot` or ImageMagick `import` (screenshots). |
| macOS | `screencapture` (screenshot), `osascript` (keys, typing, focus), `cliclick` (clicks and scrolling). |

## Helper routes

All routes need the helper bearer token, like the other helper routes.

- `GET /desktop/status` — platform, display and whether it is supported.
- `GET /desktop/windows` — `{ ok, windows: [{ id, title, app, active }] }`.
- `POST /desktop/capture` — `{ maxWidth }` → `{ ok, image (data URL), mime, width, height, screenWidth, screenHeight }`.
- `POST /desktop/action` — `{ action }` → `{ ok, action, note }` or `{ ok:false, error }`.
- `POST /desktop/command` — `{ text }` → runs a built-in command with no model.

Actions are checked in `service/desktop/opensky.mjs` before any OS call:
whole-number coordinates, known buttons and directions, key chords from a
fixed list, and apps/folders from a small allowlist.

## Safety limits

- Only allowlisted apps and folders can be opened, plus http(s) URLs
  without a user name or password.
- Typed text is capped at 2000 characters and control characters are
  refused.
- The helper never runs a shell with user text. On Windows the action goes
  as one base64 JSON value in an environment variable; on Linux and macOS
  the text is passed as separate arguments.
- Screenshots are compressed (JPEG on Windows) to at most 2560 pixels wide,
  default 1280.

## Tests

`tests/desktop.test.js` covers the command parser, action checks, the driver
with fake OS runners for Windows, Linux and macOS, the desktop tools with a
fake helper, the helper routes with a fake desktop driver, tool gating, and
the agent approval flow. Real desktop input and screen capture were not run
on a Windows machine in this build environment.
