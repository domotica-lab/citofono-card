# Changelog

Each `## X.Y.Z` section becomes the notes of the GitHub release with the same
version. A release is created automatically when `VERSION` in
`dist/citofono-card.js` is bumped and pushed to `main`.

## 1.3.0

- **Intercom call** (`call:`), also in the visual editor. While the intercom rings, Talk becomes **Answer** and pulses green. Hanging up runs `hangup_action`, which ends the call on the intercom too. Closing the pop-up while talking hangs up as well. When the call ends by itself while you talk, the microphone closes and *Call ended* is shown. Optional `answer_action`.
- **No more black video when you tap Talk or Hang up.** The last picture stays on screen, sharp, until the new stream plays.
- **No more endless spinner after hanging up.** When the intercom refuses the stream because it is still busy with the last talk, the card retries after 1, 2, 4 and 8 s. Before, it waited for the 20 s watchdog, and could start over if the intercom was still busy. A closed socket is also reopened after 5 s instead of 15 s.
- After hanging up, the *Talking* message no longer stays on screen.
- New texts: `answer`, `call_ended`.
- `test/call-sim.cjs`: simulated intercom calls with real WebRTC, a fake microphone and a fake intercom.

## 1.2.2

- LIVE badge and clock can also be centred: `top_center`, `bottom_center`. With LIVE at the top centre, messages show just below it.
- **Simpler visual editor.** Buttons are a compact list (icon, name, where, what it controls); tap one to edit it. A button has just name, icon, **What it controls** (pick the entity, the card works out the action), colour, where, second tap and message; custom action and states are under *More settings*. Quick add: *Door / gate*, *Turn left*, *Turn right*, *Other*. Card options are grouped in folding sections: Look, Audio and pop-up, Second stream, Advanced, Texts.

## 1.2.1

- **LIVE badge and clock can be moved**: `live_position` and `clock_position` (`top_left`, `top_right`, `bottom_left`, `bottom_right`, `hidden`), also in the visual editor.

## 1.2.0

- **New look**, inspired by video doorbell apps: dark card, **LIVE** badge and clock on the video, spinner while connecting, round tinted buttons with their **name underneath**, a countdown ring while a button waits for the second tap, a ✓ after the action, messages as a pill over the video, optional header (`title`, `icon`).
- Buttons can sit **on the video** with `position: video_left` / `video_right` (e.g. pan arrows).
- **Pop-up audio**: the sound stops as soon as the pop-up closes (before, it went on for 5 seconds), and the microphone is closed at once. The stream stays connected, silent, for `standby` seconds (default 30), so reopening the pop-up is instant. `standby: always` keeps it connected all the time; `0` stops it at once.
- New options `labels`, `clock`, `standby`, `icon`. Colour presets (`appearance`) now tint the button instead of filling it; `background`/`color` still fill it.

## 1.1.1

- **Sound on at start**: when the browser or the Home Assistant app blocks sound at start, the card now turns it on at your first tap anywhere on the page (before, it stayed muted until you pressed the audio button). The audio button always shows the real state.
- The stream starts only when the card is on screen (e.g. when a pop-up opens) and stops 5 seconds after it is hidden, saving bandwidth.
- Tapping the video turns the sound on also when the audio button is shown.

## 1.1.0

- **Visual editor**: everything can be configured from the dashboard UI, buttons included. You can add, remove and reorder buttons and pick their entity, icon, colour, side, confirm, message and tap action. Advanced settings, go2rtc and custom texts are in collapsible sections.
- Error messages on the card no longer show internal stream URLs; details go to the browser console.
- A button just added in the editor (no entity and no action yet) is skipped instead of breaking the card.
- README: screenshots of the card (demo scene, no real camera) and of the editor.
- Full screen button moved to the bottom-right corner of the video.
- The audio on/off button is now off by default (`audio_button: true` to show it); audio starts on (`muted: false`) and a tap on the video turns it on if the browser blocked it.

## 1.0.0

First public release of **Citofono Card**, a Lovelace intercom card for Home Assistant.

### Features
- Live video through the WebRTC Camera integration (AlexxIT/WebRTC), with WebRTC → MSE → HLS → MJPEG fallback
- Signs `/api/webrtc/ws` including its query (`entity=`, `url=`, `server=`), so Home Assistant accepts the WebSocket
- 20 s watchdog that re-signs and reconnects when no frames arrive
- Main/Sub stream switch (`sub_entity` / `sub_url`), remembered per browser
- Two-way Talk over WebRTC (HTTPS), audio on/off, full screen
- Action buttons that follow entity state (active / disabled), double-tap `confirm`, `success_status`, colour presets
- Buttons over the video or below it (`controls: below`)
- English and Italian built in, every text overridable with `text:`
- Works with WebRTC Camera ≤ 3.6.x and ≥ 3.7.0

### Requirements
Home Assistant 2024.11+ and the WebRTC Camera integration.
