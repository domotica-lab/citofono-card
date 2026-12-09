# Changelog

Each `## X.Y.Z` section becomes the notes of the GitHub release with the same
version. A release is created automatically when `VERSION` in
`dist/citofono-card.js` is bumped and pushed to `main`.

## 1.0.1

- README: real screenshot of the card (demo scene, no real camera).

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
