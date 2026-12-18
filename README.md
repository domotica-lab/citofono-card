# Citofono Card

[![Validate](https://github.com/domotica-lab/citofono-card/actions/workflows/validate.yml/badge.svg)](https://github.com/domotica-lab/citofono-card/actions/workflows/validate.yml)
[![GitHub release](https://img.shields.io/github/v/release/domotica-lab/citofono-card)](https://github.com/domotica-lab/citofono-card/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A Lovelace card that turns a camera into an **intercom**. It shows live video, lets you **talk back** through the browser microphone, switches between a **Main and a Sub stream**, and adds **door/gate/light buttons** that follow entity state and can ask for a **double-tap confirmation**.

🇮🇹 [Italiano più sotto](#italiano)

![Citofono Card: video with buttons below (demo scene)](https://raw.githubusercontent.com/domotica-lab/citofono-card/main/images/screenshot.png)

## Features

- Live video through the [WebRTC Camera](https://github.com/AlexxIT/WebRTC) integration, using its **WebRTC → MSE → HLS → MJPEG** fallback.
- **Correct request signing.** The path sent to `auth/sign_path` includes the query (`entity=`, `url=`, `server=`), so Home Assistant accepts the WebSocket.
- **20 s watchdog.** If no video frame arrives for 20 seconds (configurable), the card signs a fresh path and reconnects.
- **Main/Sub switch** (`sub_entity` or `sub_url`). Each browser remembers the choice.
- **Talk** button: two-way audio over WebRTC with the browser microphone. Requires HTTPS. The picture stays on screen while the microphone turns on and off.
- **Intercom call** (`call:`): while the intercom rings, Talk becomes **Answer**. Hanging up also ends the call on the intercom, and the microphone closes by itself when the call ends.
- **Full screen** button, and an optional audio on/off button.
- Action buttons that are **active** or **disabled** depending on entity state, with an optional **double-tap confirm** that sends exactly one action.
- English and Italian built in. Every text can be changed with `text:`.
- **Visual editor**: configure everything from the dashboard, buttons included. No YAML needed.
- One JavaScript file with no build step and no bundled dependencies.

## Requirements

- Home Assistant **2024.11** or newer.
- The **[WebRTC Camera](https://github.com/AlexxIT/WebRTC)** custom integration (AlexxIT), installed and configured. It provides the go2rtc `VideoRTC` player (MIT) that this card extends. The player is **loaded at runtime** from your Home Assistant and is **not included** in this repository. Versions up to 3.6.x (`/webrtc/video-rtc.js`) and 3.7.0 or newer (`/webrtc/webrtc-camera.js`) are both supported.
- HTTPS (or the Home Assistant mobile app) for the Talk button. Browsers allow the microphone only in a secure context.

## Installation

### Home Assistant Marketplace (HACS)

[![Open your Home Assistant instance and open this repository in the Marketplace.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=domotica-lab&repository=citofono-card&category=plugin)

1. Click the button above, or open the **Marketplace** in Home Assistant and search for **Citofono Card**. If it is not listed yet, add `https://github.com/domotica-lab/citofono-card` as a custom repository with type **Dashboard**.
2. Click **Download**.
3. Reload the browser (clear the cache on mobile apps).

### Manual

1. Download `citofono-card.js` from the [latest release](https://github.com/domotica-lab/citofono-card/releases/latest).
2. Copy it to `config/www/citofono-card.js`.
3. Go to **Settings → Dashboards → ⋮ → Resources → Add resource**:
   - URL: `/local/citofono-card.js?v=1.3.0` (change `v` on every update to refresh caches)
   - Type: **JavaScript module**
4. Reload the browser.

## Configuration

### Visual editor

Add the card from **Edit dashboard → Add card → Citofono Card**. Every option, including the buttons, can be set there. Buttons are a compact list: tap one to edit it, or add one with *Door / gate*, *Turn left*, *Turn right* or *Other*. For each button pick **What it controls** (a switch, script, button, lock…) and the card works out the action; a custom tap action is under *More settings*. Card options are in folding sections (Look, Audio and pop-up, Second stream, Advanced, Texts).

<img src="https://raw.githubusercontent.com/domotica-lab/citofono-card/main/images/editor.png" alt="Citofono Card visual editor" width="400">

### YAML

Everything in the editor can also be written in YAML. Minimal:

```yaml
type: custom:citofono-card
entity: camera.citofono
```

### Card options

| Option | Type | Default | Description |
|---|---|---|---|
| `entity` | string | — | Camera entity (`camera.*`). Required unless `url` is set. |
| `url` | string | — | go2rtc stream name or URL. Used when `entity` is not set. |
| `server` | string | — | go2rtc server URL, if it is not the one configured in WebRTC Camera. |
| `sub_entity` | string | — | Second camera entity. Shows the Main/Sub switch. |
| `sub_url` | string | — | Second go2rtc stream. Used for Sub when `sub_entity` is not set. |
| `main_label` | string | `Main` | Label of the main stream on the switch. |
| `sub_label` | string | `Sub` | Label of the sub stream on the switch. |
| `mode` | string | `webrtc,mse,hls,mjpeg` | Playback technologies, tried in this order by VideoRTC. While talking, only `webrtc` is used. |
| `media` | string | `video,audio` | Received media. The microphone is added automatically while talking. |
| `poster_entity` | string | `entity` | Camera whose snapshot is shown while the stream connects. |
| `title` | string | — | Header above the video, with an icon. No header when not set. |
| `icon` | string | `mdi:doorbell-video` | Icon of the header. |
| `aspect_ratio` | string/number | `16:9` | Video area ratio, e.g. `4:3`, `1.5`, or `auto` to fill the parent height. |
| `fit` | `cover`/`contain` | `cover` | How the video fills the area. |
| `controls` | `overlay`/`below` | `overlay` | Buttons over the bottom of the video, or in a row under it. |
| `muted` | boolean | `false` | Start with audio off. If the browser or the app blocks sound at start, it turns on at your first tap anywhere on the page. |
| `talk` | boolean | `true` | Show the Talk button. |
| `audio_button` | boolean | `false` | Show an audio on/off button in the top-right corner. Without it, tapping the video turns the sound on. |
| `fullscreen_button` | boolean | `true` | Show the full screen button in the bottom-right corner of the video (hidden where full screen is not supported). |
| `labels` | boolean | `true` | Show the button names under the buttons. |
| `clock` | boolean | `true` | Show the time on the video while it plays. |
| `live_position` | string | `top_left` | Position of the **LIVE** badge: `top_left`, `top_center`, `top_right`, `bottom_left`, `bottom_center`, `bottom_right`, or `hidden`. |
| `clock_position` | string | `top_right` | Corner of the clock, same values (`hidden` = no clock). In the same corner as LIVE, it goes next to it. |
| `standby` | number/`always` | `30` | Seconds the stream stays connected, silent, after the card is hidden (e.g. a closed pop-up). Reopening within this time is instant. `0` stops at once; `always` keeps it connected all the time (instant also at first open, uses more bandwidth). |
| `watchdog` | number | `20` | Seconds without frames before reconnecting. `0` disables it, and the minimum is `5`. |
| `confirm_timeout` | number | `3` | Seconds a button waits for the confirming second tap. |
| `language` | string | HA language | Built-in texts: `en` or `it`. |
| `text` | map | — | Overrides for any text (see below). |
| `buttons` | list | `[]` | Action buttons (see below). |
| `call` | map | — | Links the card to the intercom's call (see below). |

### Button options

A button can be just an entity id (`- light.ingresso`) or an object:

| Option | Type | Default | Description |
|---|---|---|---|
| `entity` | string | — | Entity whose state drives the button. Required unless `tap_action` is set. |
| `name` | string | friendly name | Tooltip and accessible label. |
| `icon` | string | entity icon | Icon, e.g. `mdi:door`. |
| `active_icon` | string | `icon` | Icon while the entity is active. |
| `position` | `left`/`right`/`video_left`/`video_right` | `left` | Side of the Talk button, or on the left/right edge of the video (good for pan arrows). |
| `appearance` | string | `default` | Colour preset: `default`, `primary`, `success`, `warning`, `alert` (tinted button with a coloured icon). |
| `success_status` | string | — | Message shown for a few seconds after the action is sent. |
| `tap_action` | action | see below | A standard Home Assistant [action](https://www.home-assistant.io/dashboards/actions/). |
| `confirm` | boolean/string | `false` | Require a second tap within `confirm_timeout`. A string replaces the prompt text. |
| `active_states` | list | `on, open, opening, unlocked, unlocking, playing, home, active` | States that highlight the button. |
| `disabled_states` | list | `[]` | States that disable the button (e.g. `[opening, closing]`). |
| `disabled` | boolean | `false` | Always disabled. |
| `color` / `active_color` | string | white | Icon color, normal / active. Overrides `appearance`. |
| `background` / `active_background` | string | dark / amber | Button background, normal / active. Overrides `appearance`. |

Buttons are always disabled when their entity is `unavailable`, `unknown` or missing. Buttons without `entity` (only `tap_action`) are always enabled.

The default `tap_action` depends on the entity domain:
- `button.press` for `button`, `input_button.press` for `input_button`.
- `script.turn_on` for `script`, `scene.turn_on` for `scene`.
- `toggle` for everything else.

When `confirm` is set, the card's double tap replaces Home Assistant's `confirmation:` dialog, so the action is not confirmed twice.

### Intercom call

With `call:` the card follows the intercom's call state:
- While the call state is ringing, the Talk button reads **Answer** and pulses green.
- When you tap **Answer**, `answer_action` runs (if set), then the microphone turns on.
- When you hang up with the red button, `hangup_action` runs, unless the call is already over. Closing the pop-up while talking also hangs up.
- When the call ends by itself while you talk (the visitor leaves, someone else answers, it times out), the microphone closes and *Call ended* is shown. Nothing is sent to the intercom.

| Option | Type | Default | Description |
|---|---|---|---|
| `entity` | string | — | Entity with the call state, e.g. `sensor.videocitofono_call_state`. |
| `ringing_states` | list | `[ringing]` | States that mean the intercom is ringing. |
| `idle_states` | list | `[idle]` | States that mean there is no call. |
| `hangup_action` | action | — | What ends the call on the intercom, e.g. press `button.videocitofono_reject_call`. |
| `answer_action` | action | — | Only if the intercom must be told that you answered. |

```yaml
call:
  entity: sensor.videocitofono_call_state
  hangup_action:
    action: perform-action
    perform_action: button.press
    target:
      entity_id: button.videocitofono_reject_call
```

Some intercoms accept *reject* only while ringing, and need a different command (*hang up*) once the call is answered. Check which states your integration shows while you talk, and which buttons it offers.

### Texts

Keys for `text:` are `connecting`, `reconnecting`, `no_signal`, `error`, `talk`, `answer`, `hang_up`, `call_ended`, `talk_starting`, `talking`, `mic_denied`, `mic_https`, `mic_unavailable`, `mute`, `unmute`, `fullscreen`, `exit_fullscreen`, `main`, `sub`, `switch_stream`, `confirm`, `unavailable`, `missing_source` and `missing_dependency`.

```yaml
text:
  talk: Answer
  hang_up: End call
  confirm: Tap again to open
```

### Styling

These CSS variables can be set with card-mod or a theme:
- `--citofono-button-size` (default `58px`)
- `--citofono-background` (default `#0f1115`)
- `--citofono-accent` (header icon, default `#f5a623`)
- `--citofono-gap`
- `--citofono-talk-background`
- `--citofono-hangup-background`

## Examples

### Simple card

```yaml
type: custom:citofono-card
entity: camera.citofono
sub_entity: camera.citofono_sub
title: Front door
buttons:
  - entity: light.porch
    icon: mdi:lightbulb-outline
    active_icon: mdi:lightbulb-on
  - entity: lock.front_door
    icon: mdi:door-closed-lock
    active_icon: mdi:door-open
    position: right
    confirm: true
    tap_action:
      action: perform-action
      perform_action: lock.open
      target:
        entity_id: lock.front_door
```

### Bubble Card pop-up

See [`examples/popup-citofono.yaml`](examples/popup-citofono.yaml): a [Bubble Card](https://github.com/Clooos/Bubble-Card) pop-up (`#citofono`).
- The intercom has its buttons under the video (`controls: below`).
- It has two door relays with `success_status`, PTZ left/right scripts and a gate that is disabled while it moves.

## Troubleshooting

| Symptom | Fix |
|---|---|
| *Custom element doesn't exist: citofono-card* | The resource is not loaded. Check it under **Resources**, then clear the browser/app cache. |
| *WebRTC Camera integration not found* | Install and configure AlexxIT/WebRTC, then restart Home Assistant. |
| Stays on *Connecting…* | Open the browser console and look for `citofono-card` messages. Check that the camera works in the WebRTC Camera card. |
| Works for admins, not for other users | WebRTC Camera 3.7.0+ does not allow `url:` or `server:` for non-admin users. Use `entity:` instead. |
| Video black when away from home | WebRTC needs a reachable go2rtc. With `mode: webrtc,mse,hls,mjpeg` the card falls back to MSE through Home Assistant. |
| *Talk requires HTTPS* | Open Home Assistant over HTTPS (or use the mobile app) and allow the microphone. |
| Reconnects in a loop | The camera is slow to deliver the first frame. Raise `watchdog` (e.g. `40`) or set it to `0`. |
| Spins for a while after hanging up | Many intercoms stay busy for a moment after a talk session. The card retries after 1, 2, 4 and 8 s. If it keeps spinning, check the go2rtc log. |
| *Hang up* does not end the call on the intercom | Hanging up only closes the microphone, unless `call.hangup_action` is set. Some intercoms ignore *reject* once a call is answered: use their *hang up* command. |

## Changelog

See [CHANGELOG.md](CHANGELOG.md). Releases are published automatically from it, and the Marketplace notifies you of each new version.

## Credits

- [VideoRTC](https://github.com/AlexxIT/go2rtc) by AlexxIT (MIT), loaded at runtime from the [WebRTC Camera](https://github.com/AlexxIT/WebRTC) integration.
- Layout inspired by [intercom-camera-card](https://github.com/alphasixtyfive/intercom-camera-card) (MIT).

## License

[MIT](LICENSE)

---

## Italiano

**Citofono Card** trasforma una telecamera in un citofono dentro Home Assistant:
- Video in diretta.
- **Parla** con il microfono del telefono o del PC.
- Passaggio **Main/Sub** tra due flussi.
- Pulsanti per porta, cancello e luci che seguono lo stato delle entità, con **conferma a doppio tocco**.

### Cosa fa
- Riproduce il video tramite l'integrazione **WebRTC Camera** (AlexxIT), con ripiego automatico WebRTC → MSE → HLS → MJPEG.
- Firma correttamente la richiesta: il percorso firmato contiene `entity=`, `url=` e `server=`, quindi Home Assistant non rifiuta il WebSocket.
- Il **watchdog** riconnette da solo se per 20 secondi non arrivano fotogrammi.
- Nel pop-up l'audio si spegne appena lo chiudi; lo stream resta collegato in silenzio per `standby` secondi (predefinito 30), così se lo riapri video e audio sono immediati. Con `standby: always` resta sempre collegato.
- La scritta **LIVE** e l'orologio si spostano con `live_position` e `clock_position` (`top_left`, `top_center`, `top_right`, `bottom_left`, `bottom_center`, `bottom_right`, `hidden`).
- Le frecce di rotazione possono stare sopra il video con `position: video_left` / `video_right`.
- Ha il pulsante schermo intero in basso a destra; il pulsante audio è facoltativo.
- Quando premi **Parla** o **Chiudi** l'immagine resta ferma sullo schermo mentre il microfono si accende o si spegne, invece di diventare nera.
- Con `call:` segue la chiamata del citofono. Mentre suona, **Parla** diventa **Rispondi**. Quando premi **Chiudi** la chiamata viene chiusa anche sul citofono. Se chi ha suonato se ne va mentre parli, il microfono si chiude da solo.
- I testi sono in italiano automaticamente se Home Assistant è in italiano, e si possono cambiare con `text:`.

### Requisiti
- Home Assistant 2024.11 o successivo.
- Integrazione [WebRTC Camera](https://github.com/AlexxIT/WebRTC) installata. Fornisce il lettore VideoRTC, che viene caricato all'avvio e **non** è incluso in questo repository.
- HTTPS (oppure l'app mobile) per usare **Parla**.

### Installazione
- **Marketplace:** premi il pulsante "Open your Home Assistant instance" qui sopra, oppure cerca *Citofono Card* nel Marketplace. Se non compare ancora, aggiungi `https://github.com/domotica-lab/citofono-card` come repository personalizzato di tipo **Dashboard**, poi **Scarica** e ricarica il browser.
- **Manuale:** copia `citofono-card.js` in `config/www/` e aggiungi la risorsa `/local/citofono-card.js?v=1.3.0` di tipo *Modulo JavaScript*.

### Configurazione
Tutto si configura dalla **vista grafica**, pulsanti compresi: **Modifica dashboard → Aggiungi scheda → Citofono Card**. Puoi aggiungere, ordinare ed eliminare i pulsanti, e scegliere entità, icona, colore, lato, conferma, messaggio e azione. Le opzioni avanzate, go2rtc e i testi sono in sezioni richiudibili.

Se preferisci lo YAML, tutte le opzioni sono nelle tabelle in inglese qui sopra. Un esempio completo con pop-up Bubble Card è in [`examples/popup-citofono.yaml`](examples/popup-citofono.yaml).

```yaml
type: custom:citofono-card
entity: camera.citofono
sub_entity: camera.citofono_sub
title: Ingresso
buttons:
  - entity: lock.portone
    icon: mdi:door-closed-lock
    confirm: true
    position: right
    tap_action:
      action: perform-action
      perform_action: lock.open
      target:
        entity_id: lock.portone
text:
  talk: Rispondi
```

### Chiamata del citofono (`call:`)
```yaml
call:
  entity: sensor.videocitofono_call_state   # stato della chiamata
  hangup_action:                            # cosa chiude la chiamata sul citofono
    action: perform-action
    perform_action: button.press
    target:
      entity_id: button.videocitofono_reject_call
```
- `ringing_states` (predefinito `[ringing]`) e `idle_states` (predefinito `[idle]`) dicono quali stati significano "sta suonando" e "nessuna chiamata".
- `answer_action` serve solo se il citofono deve sapere che hai risposto.
- Alcuni citofoni accettano *rifiuta* solo mentre suonano. Dopo la risposta serve un altro comando (*riaggancia*). Controlla quali stati mostra l'integrazione mentre parli, e quali pulsanti ha.

### Problemi frequenti
- **Resta su "Connessione…":** apri la console del browser e cerca i messaggi `citofono-card`. Controlla anche che la telecamera funzioni nella scheda di WebRTC Camera.
- **Funziona per l'amministratore ma non per gli altri utenti:** da WebRTC Camera 3.7.0 `url:` e `server:` sono riservati agli amministratori. Usa `entity:`.
- **"Per parlare serve HTTPS":** apri Home Assistant in HTTPS oppure usa l'app, e consenti l'uso del microfono.
- **Si riconnette di continuo:** aumenta `watchdog` (per esempio `40`) oppure mettilo a `0`.
- **Dopo aver chiuso la conversazione gira per un po':** molti citofoni restano occupati per qualche istante dopo l'audio. La card riprova dopo 1, 2, 4 e 8 secondi. Se continua, guarda il log di go2rtc.
- **"Chiudi" non chiude la chiamata sul citofono:** senza `call.hangup_action` la card chiude solo il microfono.
