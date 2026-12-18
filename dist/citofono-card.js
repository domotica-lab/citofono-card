/*!
 * Citofono Card — a Lovelace intercom card for Home Assistant.
 * MIT License. https://github.com/domotica-lab/citofono-card
 *
 * Requires the WebRTC Camera integration (AlexxIT/WebRTC), which provides the
 * VideoRTC player from go2rtc (MIT). VideoRTC is loaded at runtime and is not
 * part of this file.
 */

const VERSION = '1.3.0';
const CARD_TYPE = 'citofono-card';

const DEFAULT_MODE = 'webrtc,mse,hls,mjpeg';
const DEFAULT_MEDIA = 'video,audio';
const DEFAULT_ACTIVE_STATES = ['on', 'open', 'opening', 'unlocked', 'unlocking', 'playing', 'home', 'active'];
const UNAVAILABLE_STATES = ['unavailable', 'unknown'];
const ACTION_COOLDOWN_MS = 1000;
const TALK_COOLDOWN_MS = 800;
const STATUS_HOLD_MS = 3500;
const RETRY_DELAY_MS = 5000;
const DONE_HOLD_MS = 1500;
const DEFAULT_STANDBY = 30;
// After the intercom refuses a stream (e.g. still busy with the last talk), retry soon, then less often.
const REFUSED_RETRY_MS = 1000;
const REFUSED_RETRY_MAX_MS = 8000;
// VideoRTC waits 15 s before reopening a closed socket: too long for an intercom.
const SOCKET_RETRY_MS = 5000;
const DEFAULT_RINGING_STATES = ['ringing'];
const DEFAULT_IDLE_STATES = ['idle'];
const POSITIONS = ['left', 'right', 'video_left', 'video_right'];
const CORNERS = ['top_left', 'top_center', 'top_right', 'bottom_left', 'bottom_center', 'bottom_right', 'hidden'];
const CORNER_CLASS = {
    top_left: 'tl', top_center: 'tc', top_right: 'tr', bottom_left: 'bl', bottom_center: 'bc', bottom_right: 'br',
};

const TEXTS = {
    en: {
        connecting: 'Connecting…',
        reconnecting: 'Reconnecting…',
        no_signal: 'No video, reconnecting…',
        error: 'Connection error',
        talk: 'Talk',
        hang_up: 'Hang up',
        talk_starting: 'Starting microphone…',
        talking: 'Talking',
        answer: 'Answer',
        call_ended: 'Call ended',
        mic_denied: 'Microphone access denied',
        mic_https: 'Talk requires HTTPS',
        mic_unavailable: 'Microphone unavailable',
        mute: 'Mute',
        unmute: 'Unmute',
        fullscreen: 'Full screen',
        exit_fullscreen: 'Exit full screen',
        main: 'Main',
        sub: 'Sub',
        switch_stream: 'Switch stream',
        confirm: 'Tap again to confirm',
        confirm_short: 'Tap again',
        live: 'LIVE',
        unavailable: 'Unavailable',
        missing_source: 'Set entity or url in the card configuration',
        missing_dependency: 'WebRTC Camera integration not found. Install AlexxIT/WebRTC.',
    },
    it: {
        connecting: 'Connessione…',
        reconnecting: 'Riconnessione…',
        no_signal: 'Nessun video, riconnessione…',
        error: 'Errore di connessione',
        talk: 'Parla',
        hang_up: 'Chiudi',
        talk_starting: 'Attivo il microfono…',
        talking: 'In conversazione',
        answer: 'Rispondi',
        call_ended: 'Chiamata terminata',
        mic_denied: 'Accesso al microfono negato',
        mic_https: 'Per parlare serve HTTPS',
        mic_unavailable: 'Microfono non disponibile',
        mute: 'Disattiva audio',
        unmute: 'Attiva audio',
        fullscreen: 'Schermo intero',
        exit_fullscreen: 'Esci da schermo intero',
        main: 'Main',
        sub: 'Sub',
        switch_stream: 'Cambia flusso',
        confirm: 'Tocca di nuovo per confermare',
        confirm_short: 'Tocca ancora',
        live: 'LIVE',
        unavailable: 'Non disponibile',
        missing_source: 'Imposta entity o url nella configurazione',
        missing_dependency: 'Integrazione WebRTC Camera non trovata. Installa AlexxIT/WebRTC.',
    },
};

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/* ------------------------------------------------------------------------ */
/* VideoRTC loader                                                          */
/* ------------------------------------------------------------------------ */

async function loadVideoRTC() {
    // 1. The WebRTC card is already registered: its parent class is VideoRTC.
    const registered = customElements.get('webrtc-camera');
    if (registered) {
        const parent = Object.getPrototypeOf(registered);
        if (parent && parent.prototype && typeof parent.prototype.onwebrtc === 'function') return parent;
    }
    // 2. WebRTC Camera up to v3.6.x serves the player as a separate module.
    // 3. WebRTC Camera v3.7.0+ bundles it into webrtc-camera.js (export kept).
    for (const url of ['/webrtc/video-rtc.js', '/webrtc/webrtc-camera.js']) {
        try {
            const mod = await import(url);
            if (typeof mod.VideoRTC === 'function') return mod.VideoRTC;
        } catch (e) {
            console.debug(`[${CARD_TYPE}] ${url} not available`, e);
        }
    }
    return null;
}

const VideoRTC = await loadVideoRTC();

/* ------------------------------------------------------------------------ */
/* Configuration                                                            */
/* ------------------------------------------------------------------------ */

const STRING_KEYS = [
    'entity', 'url', 'sub_entity', 'sub_url', 'server', 'mode', 'media', 'poster_entity',
    'title', 'main_label', 'sub_label', 'fit', 'language', 'controls', 'icon', 'live_position', 'clock_position',
];
const BOOL_KEYS = ['talk', 'muted', 'audio_button', 'fullscreen_button', 'labels', 'clock'];
const CAMERA_RE = /^camera\.[a-z0-9_]+$/;
const ENTITY_RE = /^[a-z0-9_]+\.[a-z0-9_]+$/;

function normalizeConfig(input) {
    if (!isObject(input)) throw new Error('Card configuration must be an object.');
    const config = {...input};

    for (const key of STRING_KEYS) {
        if (config[key] === undefined || config[key] === null) {
            delete config[key];
            continue;
        }
        if (typeof config[key] !== 'string') throw new Error(`${key} must be a string.`);
        config[key] = config[key].trim();
        if (!config[key]) delete config[key];
    }
    for (const key of BOOL_KEYS) {
        if (config[key] !== undefined && typeof config[key] !== 'boolean') throw new Error(`${key} must be true or false.`);
    }

    if (!config.entity && !config.url) throw new Error('Set a camera entity or a go2rtc url/stream name.');
    for (const key of ['entity', 'sub_entity', 'poster_entity']) {
        if (config[key] && !CAMERA_RE.test(config[key])) throw new Error(`${key} must be a camera entity.`);
    }
    if (config.fit && !['cover', 'contain'].includes(config.fit)) throw new Error('fit must be cover or contain.');
    if (config.controls && !['overlay', 'below'].includes(config.controls)) throw new Error('controls must be overlay or below.');
    for (const key of ['live_position', 'clock_position']) {
        if (config[key] && !CORNERS.includes(config[key])) throw new Error(`${key} must be one of ${CORNERS.join(', ')}.`);
    }

    if (config.aspect_ratio !== undefined) {
        const ar = parseAspectRatio(config.aspect_ratio);
        if (ar === null) throw new Error('aspect_ratio must look like 16:9, a number, or auto.');
        config.aspect_ratio = ar;
    } else {
        config.aspect_ratio = '16 / 9';
    }

    if (config.watchdog === undefined) config.watchdog = 20;
    if (typeof config.watchdog !== 'number' || !Number.isFinite(config.watchdog) || config.watchdog < 0) {
        throw new Error('watchdog must be a number of seconds (0 disables it).');
    }
    if (config.watchdog > 0 && config.watchdog < 5) config.watchdog = 5;

    if (config.standby === undefined) config.standby = DEFAULT_STANDBY;
    if (config.standby !== 'always' && (typeof config.standby !== 'number' || !Number.isFinite(config.standby) || config.standby < 0)) {
        throw new Error('standby must be a number of seconds or always.');
    }

    if (config.confirm_timeout === undefined) config.confirm_timeout = 3;
    if (typeof config.confirm_timeout !== 'number' || !(config.confirm_timeout > 0)) {
        throw new Error('confirm_timeout must be a positive number of seconds.');
    }

    if (config.text !== undefined) {
        if (!isObject(config.text)) throw new Error('text must be a map of strings.');
        for (const [k, v] of Object.entries(config.text)) {
            if (typeof v !== 'string') throw new Error(`text.${k} must be a string.`);
        }
    }

    if (config.call !== undefined && config.call !== null) config.call = normalizeCall(config.call);
    else delete config.call;

    if (config.buttons !== undefined && !Array.isArray(config.buttons)) throw new Error('buttons must be a list.');
    config.buttons = (config.buttons || [])
        // A button just added in the visual editor has nothing yet: skip it.
        .filter(b => !(isObject(b) && !b.entity && !b.tap_action))
        .map(normalizeButton);

    config.talk = config.talk !== false;
    config.muted = config.muted === true;
    config.audio_button = config.audio_button === true;
    config.fullscreen_button = config.fullscreen_button !== false;
    config.labels = config.labels !== false;
    config.clock = config.clock !== false && config.clock_position !== 'hidden';
    config.live_position = config.live_position || 'top_left';
    config.clock_position = config.clock_position || 'top_right';
    config.mode = config.mode || DEFAULT_MODE;
    config.media = config.media || DEFAULT_MEDIA;
    config.fit = config.fit || 'cover';
    config.controls = config.controls || 'overlay';
    return config;
}

/** `call:` links the card to the intercom's call: answer, hang up, end of call. */
function normalizeCall(input) {
    if (!isObject(input)) throw new Error('call must be an object.');
    const call = {...input};
    if (call.entity !== undefined && (typeof call.entity !== 'string' || !ENTITY_RE.test(call.entity))) {
        throw new Error('call.entity must be an entity id.');
    }
    for (const key of ['ringing_states', 'idle_states']) {
        if (call[key] !== undefined && (!Array.isArray(call[key]) || call[key].some(v => typeof v !== 'string'))) {
            throw new Error(`call.${key} must be a list of states.`);
        }
    }
    for (const key of ['answer_action', 'hangup_action']) {
        if (call[key] === undefined || call[key] === null) delete call[key];
        else if (!isObject(call[key])) throw new Error(`call.${key} must be an action.`);
    }
    call.ringing_states = call.ringing_states || DEFAULT_RINGING_STATES;
    call.idle_states = call.idle_states || DEFAULT_IDLE_STATES;
    return call;
}

function parseAspectRatio(value) {
    if (value === 'auto') return 'auto';
    if (typeof value === 'number' && value > 0) return String(value);
    if (typeof value === 'string') {
        const m = value.trim().match(/^(\d+(?:\.\d+)?)\s*[:/x]\s*(\d+(?:\.\d+)?)$/);
        if (m && Number(m[1]) > 0 && Number(m[2]) > 0) return `${m[1]} / ${m[2]}`;
        if (/^\d+(\.\d+)?$/.test(value.trim()) && Number(value) > 0) return value.trim();
    }
    return null;
}

function normalizeButton(input, index) {
    const where = `buttons[${index}]`;
    const button = typeof input === 'string' ? {entity: input} : input;
    if (!isObject(button)) throw new Error(`${where} must be an entity id or an object.`);
    const out = {...button};

    for (const key of ['entity', 'name', 'icon', 'active_icon', 'color', 'active_color', 'background', 'active_background', 'success_status', 'appearance']) {
        if (out[key] !== undefined && typeof out[key] !== 'string') throw new Error(`${where}.${key} must be a string.`);
    }
    if (out.entity && !ENTITY_RE.test(out.entity)) throw new Error(`${where}.entity must be an entity id.`);
    if (out.appearance !== undefined && !APPEARANCES[out.appearance]) {
        throw new Error(`${where}.appearance must be one of ${Object.keys(APPEARANCES).join(', ')}.`);
    }
    if (out.position !== undefined && !POSITIONS.includes(out.position)) {
        throw new Error(`${where}.position must be one of ${POSITIONS.join(', ')}.`);
    }
    if (out.confirm !== undefined && typeof out.confirm !== 'boolean' && typeof out.confirm !== 'string') {
        throw new Error(`${where}.confirm must be true, false or a text.`);
    }
    if (out.tap_action !== undefined && !isObject(out.tap_action)) throw new Error(`${where}.tap_action must be an object.`);
    for (const key of ['active_states', 'disabled_states']) {
        if (out[key] !== undefined && (!Array.isArray(out[key]) || out[key].some(s => typeof s !== 'string'))) {
            throw new Error(`${where}.${key} must be a list of states.`);
        }
    }
    if (out.disabled !== undefined && typeof out.disabled !== 'boolean') throw new Error(`${where}.disabled must be true or false.`);

    out.id = `b${index}`;
    out.position = out.position || 'left';
    out.tap_action = out.tap_action ? {...out.tap_action} : defaultTapAction(out.entity);
    out.active_states = out.active_states || DEFAULT_ACTIVE_STATES;
    out.disabled_states = out.disabled_states || [];
    out.accent = (APPEARANCES[out.appearance] || {}).accent;
    return out;
}

// Ready-made colour sets for action buttons.
const APPEARANCES = {
    default: {},
    primary: {accent: '#3b8cff'},
    success: {accent: '#34c759'},
    warning: {accent: '#f5a623'},
    alert: {accent: '#ff453a'},
};

const PRESS_SERVICES = {
    button: 'button.press',
    input_button: 'input_button.press',
    script: 'script.turn_on',
    scene: 'scene.turn_on',
};

function defaultTapAction(entity) {
    const service = PRESS_SERVICES[entity.split('.', 1)[0]];
    return service
        ? {action: 'perform-action', perform_action: service, target: {entity_id: entity}}
        : {action: 'toggle'};
}

/* ------------------------------------------------------------------------ */
/* Template                                                                 */
/* ------------------------------------------------------------------------ */

const TEMPLATE = `
<style>
    :host { display: block; }
    ha-card {
        display: block;
        overflow: hidden; position: relative; height: 100%;
        container-type: inline-size;
        background: var(--citofono-background, #0f1115);
        color: #fff;
        border-radius: var(--ha-card-border-radius, 20px);
        font-family: var(--ha-font-family-body, Roboto, sans-serif);
    }
    .frame { position: relative; display: flex; flex-direction: column; height: 100%; }
    .frame:fullscreen, .frame:-webkit-full-screen { width: 100vw; height: 100vh; background: #000; }
    .frame:fullscreen .stage, .frame:-webkit-full-screen .stage { aspect-ratio: auto; flex: 1; }
    .frame:fullscreen .head, .frame:-webkit-full-screen .head { display: none; }

    /* Header */
    .head { display: flex; align-items: center; gap: 12px; padding: 14px 16px 12px; }
    .head[hidden] { display: none; }
    .badge {
        flex: none; width: 38px; height: 38px; border-radius: 50%;
        display: grid; place-items: center;
        background: color-mix(in srgb, var(--citofono-accent, #f5a623) 16%, transparent);
        color: var(--citofono-accent, #f5a623);
    }
    .badge ha-icon { --mdc-icon-size: 21px; }
    .title { font-weight: 600; font-size: 16px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    /* Video */
    .stage {
        position: relative; width: 100%;
        aspect-ratio: var(--citofono-aspect-ratio, 16 / 9);
        background: #000; overflow: hidden;
    }
    .frame.fill .stage { aspect-ratio: auto; flex: 1; min-height: 240px; }
    video {
        position: absolute; inset: 0;
        display: block; width: 100%; height: 100%;
        object-fit: var(--citofono-fit, cover);
        background: #000;
        transition: filter .3s ease;
    }
    .frame.is-loading video { filter: blur(3px) brightness(.65); }
    /* Talk on/off: the last picture stays sharp while the stream switches. */
    .frame.is-switching.is-loading video { filter: none; }
    .shade {
        position: absolute; inset: 0; pointer-events: none;
        background: linear-gradient(to bottom, rgba(0,0,0,.5), transparent 26%, transparent 70%, rgba(0,0,0,.5));
    }
    .frame:not(.below) .shade { background: linear-gradient(to bottom, rgba(0,0,0,.5), transparent 26%, transparent 45%, rgba(0,0,0,.8)); }
    .glass {
        background: rgba(20,22,26,.45);
        -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
        border: 1px solid rgba(255,255,255,.14);
        color: #fff;
    }
    .live {
        display: none; align-items: center; gap: 6px;
        padding: 4px 10px 4px 8px; border-radius: 999px;
        font-size: 12px; font-weight: 700; letter-spacing: .8px;
    }
    .frame.is-live .live { display: inline-flex; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #ff3b30; animation: blink 2s ease-in-out infinite; }
    .frame.is-talking .live { background: rgba(255,59,48,.85); border-color: transparent; }
    .frame.is-talking .dot { background: #fff; }
    .clock {
        font: 500 12px ui-monospace, SFMono-Regular, Menlo, monospace;
        text-shadow: 0 1px 3px rgba(0,0,0,.8);
    }
    .clock:empty, .frame:not(.is-live) .clock { display: none; }
    .status {
        position: absolute; top: 12px; left: 50%; transform: translateX(-50%);
        max-width: calc(100% - 24px); z-index: 2;
        padding: 6px 14px; border-radius: 999px;
        background: rgba(20,22,26,.8);
        -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
        font-size: 13px; font-weight: 500; text-align: center;
        overflow-wrap: anywhere;
        animation: drop .2s ease-out;
    }
    .status.note { background: var(--citofono-accent, #f5a623); color: #1a1204; }
    .status:empty { display: none; }
    .spinner {
        position: absolute; top: 50%; left: 50%; width: 38px; height: 38px; margin: -19px 0 0 -19px;
        border-radius: 50%; border: 3px solid rgba(255,255,255,.25); border-top-color: #fff;
        animation: spin .9s linear infinite; display: none; pointer-events: none;
    }
    .frame.is-loading .spinner { display: block; }
    .side {
        position: absolute; top: 50%; transform: translateY(-50%);
        display: flex; flex-direction: column; gap: 10px; z-index: 1;
    }
    .side.video_left { left: 10px; }
    .side.video_right { right: 10px; }
    .frame:not(.below) .side { top: 40%; }
    .corner { position: absolute; display: flex; align-items: center; gap: 8px; z-index: 1; pointer-events: none; }
    .corner > button { pointer-events: auto; }
    .corner.tl { top: 12px; left: 12px; }
    .corner.tr { top: 12px; right: 12px; }
    .corner.bl { bottom: 10px; left: 10px; }
    .corner.br { bottom: 10px; right: 10px; }
    .corner.tc { top: 12px; left: 50%; transform: translateX(-50%); }
    .corner.bc { bottom: 10px; left: 50%; transform: translateX(-50%); }
    .frame:not(.below) .corner.bl, .frame:not(.below) .corner.br { bottom: auto; top: 46px; }
    .frame:not(.below) .corner.bc { bottom: auto; top: 46px; }
    .frame:has(.corner.tc > *) .status { top: 48px; }
    .frame.nolive .live { display: none; }
    .tool {
        display: inline-flex; align-items: center; justify-content: center; gap: 6px;
        min-width: 36px; height: 36px; padding: 0 9px; border-radius: 11px;
        font: inherit; font-size: 12px; font-weight: 600; cursor: pointer;
    }
    .tool ha-icon { --mdc-icon-size: 20px; }
    .stream ha-icon { display: none; }
    .tool[hidden], .action[hidden], .item[hidden] { display: none; }

    /* Buttons */
    .controls {
        display: flex; justify-content: space-evenly; align-items: flex-start;
        gap: var(--citofono-gap, 8px); padding: 18px 10px 18px; flex-wrap: wrap;
    }
    .frame:not(.below) .controls { position: absolute; left: 0; right: 0; bottom: 0; padding: 12px 10px; }
    .controls:not(:has(.action:not([hidden]))) { display: none; }
    .group { display: contents; }
    .item {
        display: flex; flex-direction: column; align-items: center; gap: 8px;
        width: calc(var(--citofono-button-size, 58px) + 22px);
    }
    .label {
        font-size: 12px; line-height: 1.25; color: #c9ced6; text-align: center;
        overflow-wrap: anywhere; transition: color .15s ease;
    }
    .frame:not(.below) .label { color: #fff; text-shadow: 0 1px 3px rgba(0,0,0,.8); }
    .frame.nolabels .label { display: none; }
    .item:has(.confirming) .label { color: var(--warning-color, #f5a623); }
    .item:has(:disabled) .label { opacity: .5; }
    .action {
        --fg: var(--btn-color, #fff);
        --bg: var(--btn-background, rgba(255,255,255,.09));
        --edge: transparent;
        position: relative;
        display: grid; place-items: center;
        width: var(--citofono-button-size, 58px); height: var(--citofono-button-size, 58px);
        padding: 0; border: 0; border-radius: 50%;
        background: var(--bg); color: var(--fg);
        box-shadow: inset 0 0 0 1.5px var(--edge);
        cursor: pointer; transition: transform .12s ease, background .2s ease, color .2s ease, box-shadow .2s ease;
        -webkit-tap-highlight-color: transparent;
    }
    .frame:not(.below) .action:not(.tinted) { --bg: var(--btn-background, rgba(255,255,255,.16)); }
    .frame:not(.below) .action { -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px); }
    .action.tinted {
        --fg: var(--btn-color, var(--btn-accent));
        --bg: var(--btn-background, color-mix(in srgb, var(--btn-accent) 16%, transparent));
        --edge: color-mix(in srgb, var(--btn-accent) 55%, transparent);
    }
    .action ha-icon { --mdc-icon-size: calc(var(--citofono-button-size, 58px) * .45); }
    .action:active:not(:disabled) { transform: scale(.93); }
    .action.active {
        --fg: var(--btn-active-color, #1a1204);
        --bg: var(--btn-active-background, var(--btn-accent, var(--state-active-color, #f5a623)));
        --edge: transparent;
    }
    .action.confirming { --edge: transparent; }
    .action.done { --fg: #fff; --bg: #34c759; --edge: transparent; }
    .action:disabled { opacity: .4; cursor: not-allowed; }
    .ring {
        position: absolute; inset: -5px; width: calc(100% + 10px); height: calc(100% + 10px);
        transform: rotate(-90deg); pointer-events: none; display: none; overflow: visible;
    }
    .ring circle { fill: none; stroke: var(--warning-color, #f5a623); stroke-width: 2; stroke-linecap: round; stroke-dasharray: 100 100; }
    .confirming .ring { display: block; }
    .confirming .ring circle { animation: drain var(--citofono-confirm-ms, 3000ms) linear forwards; }
    .action.ptz { width: 42px; height: 42px; border: 1px solid rgba(255,255,255,.14); }
    .action.ptz:not(.tinted) {
        --bg: var(--btn-background, rgba(20,22,26,.45));
        -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
    }
    .action.ptz ha-icon { --mdc-icon-size: 24px; }
    .action.ptz .ring { inset: -4px; width: calc(100% + 8px); height: calc(100% + 8px); }
    .talk { --btn-accent: var(--citofono-talk-background, #34c759); }
    .talk.active { --bg: var(--citofono-hangup-background, #ff3b30); --fg: #fff; --edge: transparent; }
    .talk.active::before, .talk.active::after {
        content: ''; position: absolute; inset: 0; border-radius: 50%;
        border: 2px solid var(--citofono-hangup-background, #ff3b30);
        animation: ripple 1.8s ease-out infinite; pointer-events: none;
    }
    .talk.active::after, .talk.ringing::after { animation-delay: .9s; }
    .talk.ringing { --bg: var(--citofono-talk-background, #34c759); --fg: #fff; --edge: transparent; }
    .talk.ringing::before, .talk.ringing::after {
        content: ''; position: absolute; inset: 0; border-radius: 50%;
        border: 2px solid var(--citofono-talk-background, #34c759);
        animation: ripple 1.8s ease-out infinite; pointer-events: none;
    }
    .talk.busy { --bg: rgba(245,166,35,.2); --fg: #f5a623; --edge: #f5a623; }
    .talk.insecure { opacity: .55; }
    button:focus-visible { outline: 2px solid var(--primary-color, #03a9f4); outline-offset: 3px; }
    @keyframes blink { 50% { opacity: .35; } }
    @keyframes spin { to { transform: rotate(360deg); } }
    @keyframes drain { to { stroke-dashoffset: 100; } }
    @keyframes ripple { from { transform: scale(1); opacity: .8; } to { transform: scale(1.6); opacity: 0; } }
    @keyframes drop { from { opacity: 0; transform: translate(-50%, -6px); } }
    @media (prefers-reduced-motion: reduce) {
        .action, video { transition: none; }
        .dot, .talk.active::before, .talk.active::after, .talk.ringing::before, .talk.ringing::after, .status { animation: none; }
    }
    @container (max-width: 400px) {
        .controls { --citofono-button-size: 52px; --citofono-gap: 4px; padding-left: 4px; padding-right: 4px; }
        .label { font-size: 11px; }
    }
</style>
<ha-card>
  <div class="frame">
    <div class="head" hidden>
        <div class="badge"><ha-icon></ha-icon></div>
        <div class="title"></div>
    </div>
    <div class="stage">
        <div class="shade"></div>
        <div class="spinner"></div>
        <div class="live glass"><span class="dot"></span><span class="live-text"></span></div>
        <div class="clock"></div>
        <div class="corner tl"></div>
        <div class="corner tc"></div>
        <div class="corner tr"></div>
        <div class="corner bc"></div>
        <div class="status" role="status" aria-live="polite"></div>
        <div class="side video_left"></div>
        <div class="side video_right"></div>
        <div class="corner bl">
            <button class="tool glass audio" type="button" hidden><ha-icon></ha-icon></button>
        </div>
        <div class="corner br">
            <button class="tool glass stream" type="button" hidden><ha-icon icon="mdi:video-switch"></ha-icon><span class="stream-label"></span></button>
            <button class="tool glass fullscreen" type="button" hidden><ha-icon></ha-icon></button>
        </div>
    </div>
    <div class="controls" role="group">
        <div class="group left"></div>
        <div class="item talk-item"><button class="action tinted talk" type="button" hidden><ha-icon></ha-icon><svg class="ring" viewBox="0 0 36 36"><circle cx="18" cy="18" r="17" pathLength="100"/></svg></button><span class="label talk-label"></span></div>
        <div class="group right"></div>
    </div>
  </div>
</ha-card>`;

/* ------------------------------------------------------------------------ */
/* Card                                                                     */
/* ------------------------------------------------------------------------ */

function storageGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
}

function storageSet(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* private mode */ }
}

function defineCard(Base) {
    return class CitofonoCard extends Base {
        constructor() {
            super();
            this.config = null;
            this._hass = null;
            this.generation = 0;
            this.signing = false;
            this.talking = false;
            this.talkBusy = false;
            this.talkCooldown = 0;
            this.playingSince = 0;
            this.variant = 'main';
            this.lastProgress = 0;
            this.watchdogTID = 0;
            this.retryTID = 0;
            this.statusTID = 0;
            this.confirmTimers = new Map();
            this.cooldowns = new Map();
            this.buttonEls = new Map();
            // VideoRTC's own visibility observer is replaced by ours (see observeVisibility).
            this.visibilityThreshold = 0;
            this.inView = !('IntersectionObserver' in window);
            this.audible = this.inView;
            this.observer = null;
            this.doneTimers = new Map();
            this.hideTID = 0;
            this.soundWanted = true;
            this.gestureArmed = false;
            this.onFullscreenChange = () => this.updateTools();
            this.callState = undefined;
            this.frozen = false;
            this.refusedTID = 0;
            this.refusals = 0;
            this.RECONNECT_TIMEOUT = SOCKET_RETRY_MS;
        }

        /* ---------- Lovelace API ---------- */

        static getStubConfig(hass) {
            const camera = Object.keys(hass?.states || {}).find(id => id.startsWith('camera.'));
            return camera ? {entity: camera} : {url: 'citofono'};
        }

        static getConfigElement() {
            return document.createElement('citofono-card-editor');
        }

        setConfig(input) {
            const config = normalizeConfig(input);
            const prev = this.config;
            const sourceChanged = !prev || ['entity', 'url', 'sub_entity', 'sub_url', 'server', 'mode', 'media']
                .some(k => prev[k] !== config[k]);
            this.config = config;
            this.texts = null;
            if (prev?.call?.entity !== config.call?.entity) this.callState = undefined;
            if (!prev || prev.muted !== config.muted) this.soundWanted = !config.muted;
            if (sourceChanged) {
                this.variant = this.hasSub() && storageGet(this.variantKey()) === 'sub' ? 'sub' : 'main';
                if (this.talking) this.setTalking(false);
            }
            this.applyMode();
            if (this.shadowRoot) this.render();
            if (sourceChanged && prev) this.reconnect(this.t('connecting'));
        }

        set hass(hass) {
            const first = !this._hass;
            this._hass = hass;
            if (!this.shadowRoot) return;
            this.updateButtons();
            this.updateCall();
            this.updatePoster();
            if (first) {
                this.texts = null;
                this.render();
                this.onconnect();
            }
        }

        get hass() {
            return this._hass;
        }

        getCardSize() {
            return 6;
        }

        getGridOptions() {
            return {columns: 12, min_columns: 6, min_rows: 4};
        }

        /* ---------- Texts ---------- */

        t(key) {
            if (!this.texts) {
                const configured = this.config?.language && this.config.language !== 'auto' ? this.config.language : null;
                const lang = (configured || this._hass?.locale?.language || this._hass?.language || 'en').toLowerCase();
                const base = TEXTS[lang.split('-')[0]] || TEXTS.en;
                this.texts = {...TEXTS.en, ...base, ...(this.config?.text || {})};
            }
            return this.texts[key] ?? key;
        }

        /* ---------- Streams ---------- */

        hasSub() {
            return !!(this.config?.sub_entity || this.config?.sub_url);
        }

        variantKey() {
            return `${CARD_TYPE}:variant:${this.config.entity || this.config.url}`;
        }

        streamParams() {
            const c = this.config;
            if (!c) return null;
            const sub = this.variant === 'sub' && this.hasSub();
            const entity = sub ? c.sub_entity : c.entity;
            const url = sub ? c.sub_url : c.url;
            const params = new URLSearchParams();
            if (entity) params.set('entity', entity);
            else if (url) params.set('url', url);
            else return null;
            if (c.server) params.set('server', c.server);
            return params;
        }

        /** Sign the full path, query included: Home Assistant checks the signature against it. */
        async signPath(params) {
            const path = `/api/webrtc/ws?${params.toString()}`;
            const result = await this._hass.callWS({type: 'auth/sign_path', path});
            return result.path;
        }

        applyMode() {
            if (!this.config) return;
            // The microphone only travels over WebRTC.
            this.mode = this.talking ? 'webrtc' : this.config.mode;
            this.media = this.talking ? `${this.config.media},microphone` : this.config.media;
        }

        /* ---------- VideoRTC lifecycle ---------- */

        oninit() {
            super.oninit();
            const video = this.video;
            video.controls = false;
            video.muted = true; // turned on by applySound() once playback may have sound
            video.playsInline = true;

            const root = this.attachShadow({mode: 'open'});
            root.innerHTML = TEMPLATE;
            this.$ = sel => root.querySelector(sel);
            this.$('.stage').prepend(video);

            video.addEventListener('playing', () => this.onPlaying());
            video.addEventListener('volumechange', () => this.updateTools());
            this.trackFrames();

            this.$('.talk').addEventListener('click', () => this.toggleTalk());
            this.$('.audio').addEventListener('click', () => this.toggleAudio());
            this.$('.fullscreen').addEventListener('click', () => this.toggleFullscreen());
            this.$('.stream').addEventListener('click', () => this.toggleVariant());
            this.$('.stage').addEventListener('click', ev => {
                if (ev.target === this.video && this.video.muted) this.toggleAudio();
            });
            document.addEventListener('fullscreenchange', this.onFullscreenChange);
            document.addEventListener('webkitfullscreenchange', this.onFullscreenChange);

            this.render();
        }

        trackFrames() {
            const video = this.video;
            if (typeof video.requestVideoFrameCallback !== 'function') {
                // Older browsers: playback time is the best progress signal available.
                video.addEventListener('timeupdate', () => this.markProgress());
                return;
            }
            const onFrame = () => {
                this.markProgress();
                video.requestVideoFrameCallback(onFrame);
            };
            video.requestVideoFrameCallback(onFrame);
        }

        connectedCallback() {
            this.lastProgress = Date.now();
            super.connectedCallback();
            this.observeVisibility();
            this.startWatchdog();
        }

        /**
         * Stream only while the card is on screen. A Bubble Card pop-up keeps its
         * cards in the page while closed: starting there would waste bandwidth and,
         * with no user gesture yet, the browser would force the audio to mute.
         *
         * Sound follows visibility at once (muted as soon as less than half the card
         * is on screen, e.g. while a pop-up slides away). The connection stays open,
         * silent, for `standby` seconds so that reopening is instant.
         */
        observeVisibility() {
            if (this.observer || !('IntersectionObserver' in window)) return;
            this.inView = false;
            this.audible = false;
            this.observer = new IntersectionObserver(entries => {
                const entry = entries[entries.length - 1];
                const visible = entry.isIntersecting;
                const rootHeight = entry.rootBounds?.height || window.innerHeight || 1;
                const audible = visible
                    && (entry.intersectionRatio >= 0.5 || entry.intersectionRect.height >= rootHeight * 0.5);
                if (visible !== this.inView) {
                    this.inView = visible;
                    this.audible = audible;
                    if (visible) this.onShown();
                    else this.onHidden();
                } else if (audible !== this.audible) {
                    this.audible = audible;
                    this.applySound();
                }
            }, {threshold: [0, 0.25, 0.5, 0.75, 1]});
            this.observer.observe(this);
        }

        alwaysOn() {
            return this.config?.standby === 'always';
        }

        onShown() {
            clearTimeout(this.hideTID);
            this.hideTID = 0;
            this.lastProgress = Date.now();
            if (!this.onconnect() && (this.ws || this.pc) && this.video?.paused) this.video.play().catch(() => {});
            this.applySound();
        }

        onHidden() {
            this.applySound(); // silent at once
            if (this.talking) {
                // Never keep the microphone open on a card that is not shown:
                // closing the pop-up while talking ends the call.
                this.setTalking(false);
                this.runHangup();
                this.stopStream();
                return;
            }
            if (this.alwaysOn() || this.hideTID) return;
            const ms = (this.config?.standby ?? DEFAULT_STANDBY) * 1000;
            if (!ms) {
                this.stopStream();
                return;
            }
            this.hideTID = setTimeout(() => {
                this.hideTID = 0;
                if (!this.inView) this.stopStream();
            }, ms);
        }

        stopStream() {
            this.clearTimers();
            this.ondisconnect();
            this.unfreeze();
            this.setStatus('');
        }

        unobserveVisibility() {
            this.observer?.disconnect();
            this.observer = null;
            clearTimeout(this.hideTID);
            this.hideTID = 0;
        }

        disconnectedCallback() {
            // Never keep the microphone open on a card that is not shown.
            if (this.talking) {
                this.setTalking(false);
                this.clearTimers();
                this.ondisconnect();
            }
            if (!this.ws && !this.pc) {
                this.generation++;
                this.signing = false;
            }
            this.stopWatchdog();
            this.unobserveVisibility();
            super.disconnectedCallback();
        }

        onconnect() {
            if (!this.config || !this._hass || !this.video) return false;
            if (!this.isConnected || document.hidden || (!this.inView && !this.alwaysOn())) return false;
            if (this.ws || this.pc || this.signing) return false;

            const params = this.streamParams();
            if (!params) {
                this.setStatus(this.t('missing_source'));
                return false;
            }

            clearTimeout(this.retryTID);
            this.retryTID = 0;
            const generation = ++this.generation;
            this.signing = true;
            this.lastProgress = Date.now();
            if (!this.playingSince && this.talking) this.setStatus(this.t('talk_starting'));
            this.updateLive();

            this.signPath(params).then(path => {
                if (generation !== this.generation) return;
                this.signing = false;
                this.wsURL = 'ws' + this._hass.hassUrl(path).substring(4);
                super.onconnect();
            }).catch(err => {
                if (generation !== this.generation) return;
                this.signing = false;
                this.updateLive();
                console.warn(`[${CARD_TYPE}] auth/sign_path failed`, err);
                this.setStatus(this.t('error'), STATUS_HOLD_MS);
                this.retryTID = setTimeout(() => {
                    this.retryTID = 0;
                    this.onconnect();
                }, RETRY_DELAY_MS);
            });
            return true;
        }

        ondisconnect() {
            this.generation++;
            this.signing = false;
            this.playingSince = 0;
            super.ondisconnect();
            this.updateLive();
        }

        /** Frame classes: spinner while connecting, LIVE badge while playing. */
        updateLive() {
            if (!this.shadowRoot) return;
            const frame = this.$('.frame');
            const live = !!this.playingSince;
            frame.classList.toggle('is-live', live);
            frame.classList.toggle('is-loading', !live && !!(this.signing || this.ws || this.pc));
            frame.classList.toggle('is-talking', this.talking && live);
            if (!live) this.$('.clock').textContent = '';
        }

        onopen() {
            const modes = super.onopen();
            this.onmessage.citofono = msg => {
                if (msg.type === 'error') {
                    console.warn(`[${CARD_TYPE}] stream error`, msg.value);
                    if (this.playingSince) return;
                    if (String(msg.value).startsWith('webrtc')) {
                        // VideoRTC closes the refused peer connection but keeps waiting on it.
                        // The intercom is often still busy with the last talk: retry soon.
                        this.retryRefused();
                    } else {
                        // Details (which may include internal URLs and tokens) only go to the console.
                        this.setStatus(this.t('error'), STATUS_HOLD_MS);
                    }
                }
            };
            return modes;
        }

        onmjpeg() {
            super.onmjpeg();
            const handler = this.ondata;
            this.ondata = data => {
                this.markProgress();
                if (!this.playingSince) this.onPlaying();
                handler(data);
            };
        }

        async createOffer(pc) {
            if (this.media.includes('microphone')) {
                try {
                    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('insecure');
                    const stream = await navigator.mediaDevices.getUserMedia({audio: true});
                    if (!this.talking || (this.pc && this.pc !== pc)) {
                        stream.getTracks().forEach(t => t.stop());
                    } else {
                        stream.getTracks().forEach(track => pc.addTransceiver(track, {direction: 'sendonly'}));
                    }
                } catch (err) {
                    this.onMicrophoneError(err);
                }
            }
            for (const kind of ['video', 'audio']) {
                if (this.media.includes(kind)) pc.addTransceiver(kind, {direction: 'recvonly'});
            }
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            return offer;
        }

        retryRefused() {
            if (this.refusedTID) return;
            const delay = Math.min(REFUSED_RETRY_MS * 2 ** this.refusals, REFUSED_RETRY_MAX_MS);
            this.refusals++;
            this.setStatus(this.talking ? this.t('talk_starting') : this.t('reconnecting'));
            this.refusedTID = setTimeout(() => {
                this.refusedTID = 0;
                if (!this.playingSince) this.reconnect('');
            }, delay);
        }

        onPlaying() {
            this.markProgress();
            if (!this.playingSince) this.playingSince = Date.now();
            this.refusals = 0;
            this.unfreeze();
            this.talkBusy = false;
            this.setStatus(this.talking ? this.t('talking') : '');
            this.updateTalk();
            this.updateLive();
            this.updateClock();
            this.applySound();
        }

        /* ---------- Sound ---------- */

        /** Make the video's mute state follow what the user wants. */
        applySound() {
            const video = this.video;
            if (!video) return;
            if ((!this.soundWanted && !this.talking) || (!this.audible && !this.talking)) {
                video.muted = true;
            } else if (video.muted) {
                if (navigator.userActivation && !navigator.userActivation.hasBeenActive) {
                    this.armUnmuteOnGesture(); // the browser would refuse sound now
                } else {
                    video.muted = false;
                    const p = video.play();
                    if (p && p.catch) {
                        p.catch(err => {
                            if (err?.name !== 'NotAllowedError') return;
                            video.muted = true;
                            video.play().catch(() => {});
                            this.armUnmuteOnGesture();
                        });
                    }
                }
            }
            this.updateTools();
        }

        /**
         * Browsers (and the Home Assistant mobile apps) allow sound only from
         * inside a tap. Try at every tap until the browser accepts it.
         */
        armUnmuteOnGesture() {
            if (this.gestureArmed) return;
            this.gestureArmed = true;
            const types = ['pointerdown', 'touchend', 'click', 'keydown'];
            const stop = () => {
                this.gestureArmed = false;
                types.forEach(t => document.removeEventListener(t, handler, true));
            };
            const handler = ev => {
                // The audio button handles its own tap.
                if (ev.composedPath?.().includes(this.shadowRoot?.querySelector('.audio'))) return;
                if (!this.audible) return; // card not on screen: keep waiting
                const video = this.video;
                if (!video || !video.muted || !(this.soundWanted || this.talking)) {
                    stop();
                    return;
                }
                video.muted = false;
                const p = video.play();
                if (p && p.then) {
                    p.then(stop, err => {
                        if (err?.name === 'NotAllowedError') {
                            video.muted = true; // not accepted from this event: wait for the next one
                            video.play().catch(() => {});
                        } else {
                            stop();
                        }
                    });
                } else {
                    stop();
                }
                this.updateTools();
            };
            types.forEach(t => document.addEventListener(t, handler, true));
        }

        markProgress() {
            this.lastProgress = Date.now();
        }

        /* ---------- Watchdog ---------- */

        startWatchdog() {
            this.stopWatchdog();
            if (!this.config) return;
            this.watchdogTID = setInterval(() => {
                this.updateClock();
                this.checkWatchdog();
            }, 1000);
        }

        updateClock() {
            if (!this.shadowRoot || !this.config?.clock || !this.playingSince || !this.inView) return;
            const lang = this._hass?.locale?.language || this._hass?.language || undefined;
            let text;
            try {
                text = new Date().toLocaleTimeString(lang, {hour: '2-digit', minute: '2-digit', second: '2-digit'});
            } catch (e) {
                text = new Date().toLocaleTimeString();
            }
            this.$('.clock').textContent = text;
        }

        stopWatchdog() {
            clearInterval(this.watchdogTID);
            this.watchdogTID = 0;
        }

        checkWatchdog() {
            if (!this.config?.watchdog || !this._hass || !this.isConnected || document.hidden) return;
            if (!this.inView && !this.alwaysOn()) return;
            if (!this.lastProgress) return;
            if (Date.now() - this.lastProgress < this.config.watchdog * 1000) return;
            console.info(`[${CARD_TYPE}] watchdog: no video for ${this.config.watchdog}s, reconnecting`);
            this.reconnect(this.t('no_signal'));
        }

        clearTimers() {
            clearTimeout(this.retryTID);
            this.retryTID = 0;
            clearTimeout(this.refusedTID);
            this.refusedTID = 0;
            if (this.reconnectTID) {
                clearTimeout(this.reconnectTID);
                this.reconnectTID = 0;
            }
            if (this.disconnectTID) {
                clearTimeout(this.disconnectTID);
                this.disconnectTID = 0;
            }
        }

        reconnect(status) {
            if (!this.video) return;
            this.clearTimers();
            this.ondisconnect();
            this.applyMode();
            this.lastProgress = Date.now();
            if (status) this.setStatus(status);
            this.onconnect();
        }

        /* ---------- Status ---------- */

        setStatus(text, holdMs = 0, note = false) {
            if (!this.shadowRoot) return;
            clearTimeout(this.statusTID);
            this.statusTID = 0;
            const el = this.$('.status');
            el.textContent = text || '';
            el.classList.toggle('note', !!(text && note));
            if (text && holdMs) {
                this.statusTID = setTimeout(() => {
                    this.statusTID = 0;
                    this.setStatus(this.talking && this.playingSince ? this.t('talking') : '');
                }, holdMs);
            }
        }

        /* ---------- Talk ---------- */

        canTalk() {
            return window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && 'RTCPeerConnection' in window;
        }

        toggleTalk() {
            if (!this.config?.talk || Date.now() < this.talkCooldown) return;
            this.talkCooldown = Date.now() + TALK_COOLDOWN_MS;
            if (this.talking) {
                this.endTalk(true);
                return;
            }
            if (!this.canTalk()) {
                this.setStatus(window.isSecureContext ? this.t('mic_unavailable') : this.t('mic_https'), STATUS_HOLD_MS);
                return;
            }
            const answer = this.config.call?.answer_action;
            if (answer && !this.callIdle()) this.runAction(answer, this.config.call.entity);
            this.setTalking(true);
            this.talkBusy = true;
            this.video.muted = false;
            this.updateTalk();
            this.updateTools();
            this.switchStream(this.t('talk_starting'));
        }

        /** Stop talking. `byUser`: the user hung up, so the intercom's call is ended too. */
        endTalk(byUser) {
            this.setTalking(false);
            if (byUser) this.runHangup();
            this.updateTools();
            this.switchStream('');
        }

        runHangup() {
            const hangup = this.config?.call?.hangup_action;
            if (hangup && !this.callIdle()) this.runAction(hangup, this.config.call.entity);
        }

        /**
         * Talking needs a new WebRTC session (with the microphone). Keep the last
         * picture on screen, sharp, until the new stream plays.
         */
        switchStream(status) {
            this.freezeFrame();
            this.refusals = 0;
            this.reconnect('');
            this.setStatus(status);
        }

        freezeFrame() {
            const video = this.video;
            if (!video || !this.playingSince || !video.videoWidth) return;
            try {
                const canvas = document.createElement('canvas');
                const scale = Math.min(1, 1280 / video.videoWidth);
                canvas.width = Math.round(video.videoWidth * scale);
                canvas.height = Math.round(video.videoHeight * scale);
                canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
                video.poster = canvas.toDataURL('image/jpeg', 0.85);
                this.frozen = true;
                this.$('.frame').classList.add('is-switching');
            } catch (e) {
                // No picture to keep: the camera snapshot is shown instead.
            }
        }

        unfreeze() {
            if (!this.frozen) return;
            this.frozen = false;
            this.$('.frame').classList.remove('is-switching');
        }

        /* ---------- Intercom call ---------- */

        callIdle() {
            const call = this.config?.call;
            if (!call?.entity) return false; // unknown: assume there is a call
            const state = this.callState;
            return !state || UNAVAILABLE_STATES.includes(state) || call.idle_states.includes(state);
        }

        ringing() {
            const call = this.config?.call;
            return !!call?.entity && call.ringing_states.includes(this.callState);
        }

        /** Follow the intercom's call: when it ends while talking, close the microphone. */
        updateCall() {
            const call = this.config?.call;
            if (!call?.entity) return;
            const prev = this.callState;
            const state = this._hass?.states?.[call.entity]?.state;
            if (state === prev) return;
            this.callState = state;
            if (this.talking && prev !== undefined && call.idle_states.includes(state)) {
                this.endTalk(false);
                this.setStatus(this.t('call_ended'), STATUS_HOLD_MS, true);
            }
            this.updateTalk();
        }

        setTalking(value) {
            this.talking = !!value;
            if (!this.talking) this.talkBusy = false;
            this.applyMode();
            this.updateTalk();
            this.updateLive();
        }

        onMicrophoneError(err) {
            console.warn(`[${CARD_TYPE}] microphone unavailable`, err);
            const name = err?.name;
            const text = err?.message === 'insecure' ? this.t('mic_https')
                : name === 'NotAllowedError' || name === 'SecurityError' ? this.t('mic_denied')
                    : this.t('mic_unavailable');
            this.setTalking(false);
            this.setStatus(text, STATUS_HOLD_MS);
        }

        updateTalk() {
            if (!this.shadowRoot || !this.config) return;
            const btn = this.$('.talk');
            btn.hidden = !this.config.talk;
            this.$('.talk-item').hidden = !this.config.talk;
            const ringing = !this.talking && this.ringing();
            btn.classList.toggle('active', this.talking);
            btn.classList.toggle('ringing', ringing && this.canTalk());
            btn.classList.toggle('busy', this.talkBusy);
            btn.classList.toggle('insecure', !this.canTalk());
            const idleLabel = ringing ? this.t('answer') : this.t('talk');
            const label = this.talking ? this.t('hang_up') : this.canTalk() ? idleLabel : this.t('mic_https');
            btn.title = label;
            btn.setAttribute('aria-label', label);
            btn.setAttribute('aria-pressed', String(this.talking));
            btn.firstElementChild.setAttribute('icon', this.talking ? 'mdi:phone-hangup' : ringing ? 'mdi:phone' : 'mdi:microphone');
            this.$('.talk-label').textContent = this.talking ? this.t('hang_up') : idleLabel;
        }

        /* ---------- Tools: audio, fullscreen, stream ---------- */

        toggleAudio() {
            this.video.muted = !this.video.muted;
            this.soundWanted = !this.video.muted;
            if (!this.video.muted) this.play();
            this.updateTools();
        }

        fullscreenElement() {
            return document.fullscreenElement || document.webkitFullscreenElement || null;
        }

        toggleFullscreen() {
            const stage = this.$('.frame');
            if (this.fullscreenElement()) {
                (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
                return;
            }
            const request = stage.requestFullscreen || stage.webkitRequestFullscreen;
            if (request) {
                Promise.resolve(request.call(stage)).catch(() => this.video.webkitEnterFullscreen?.());
            } else {
                this.video.webkitEnterFullscreen?.(); // iPhone
            }
        }

        toggleVariant() {
            if (!this.hasSub()) return;
            this.variant = this.variant === 'sub' ? 'main' : 'sub';
            storageSet(this.variantKey(), this.variant);
            this.updateTools();
            this.reconnect(this.t('connecting'));
        }

        updateTools() {
            if (!this.shadowRoot || !this.config) return;
            const stream = this.$('.stream');
            stream.hidden = !this.hasSub();
            const current = this.variant === 'sub'
                ? this.config.sub_label || this.t('sub')
                : this.config.main_label || this.t('main');
            this.$('.stream-label').textContent = current;
            stream.title = this.t('switch_stream');
            stream.setAttribute('aria-label', `${this.t('switch_stream')} (${current})`);

            const audio = this.$('.audio');
            audio.hidden = !this.config.audio_button;
            const muted = this.video ? this.video.muted : true;
            audio.firstElementChild.setAttribute('icon', muted ? 'mdi:volume-off' : 'mdi:volume-high');
            audio.title = muted ? this.t('unmute') : this.t('mute');
            audio.setAttribute('aria-label', audio.title);
            audio.setAttribute('aria-pressed', String(!muted));

            const fs = this.$('.fullscreen');
            const supported = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled || this.video?.webkitEnterFullscreen);
            fs.hidden = !this.config.fullscreen_button || !supported;
            const inFs = !!this.fullscreenElement();
            fs.firstElementChild.setAttribute('icon', inFs ? 'mdi:fullscreen-exit' : 'mdi:fullscreen');
            fs.title = inFs ? this.t('exit_fullscreen') : this.t('fullscreen');
            fs.setAttribute('aria-label', fs.title);
        }

        updatePoster() {
            if (!this.video || !this._hass || !this.config || this.playingSince || this.frozen) return;
            const id = this.config.poster_entity || (this.variant === 'sub' ? this.config.sub_entity : null) || this.config.entity;
            const picture = id && this._hass.states?.[id]?.attributes?.entity_picture;
            const url = picture ? this._hass.hassUrl(picture) : '';
            if (url && this.video.getAttribute('poster') !== url) this.video.poster = url;
        }

        /* ---------- Render ---------- */

        render() {
            if (!this.shadowRoot || !this.config) return;
            const frame = this.$('.frame');
            frame.classList.toggle('fill', this.config.aspect_ratio === 'auto');
            frame.classList.toggle('below', this.config.controls === 'below');
            const stage = this.$('.stage');
            stage.style.setProperty('--citofono-aspect-ratio', this.config.aspect_ratio);
            stage.style.setProperty('--citofono-fit', this.config.fit);
            frame.classList.toggle('nolabels', !this.config.labels);
            this.$('.head').hidden = !this.config.title;
            this.$('.title').textContent = this.config.title || '';
            this.$('.badge ha-icon').setAttribute('icon', this.config.icon || 'mdi:doorbell-video');
            this.$('.live-text').textContent = this.t('live');
            this.placeBadges();
            this.$('.controls').setAttribute('aria-label', this.config.title || 'Intercom');
            frame.style.setProperty('--citofono-confirm-ms', `${this.config.confirm_timeout * 1000}ms`);
            this.updateLive();
            if (this.video) this.applySound();
            this.renderButtons();
            this.updateCall();
            this.updateTalk();
            this.updateTools();
            this.updatePoster();
            this.startWatchdog();
        }

        /** Put the LIVE badge and the clock in their corners (before the corner's buttons). */
        placeBadges() {
            const live = this.$('.live');
            const clock = this.$('.clock');
            const frame = this.$('.frame');
            frame.classList.toggle('nolive', this.config.live_position === 'hidden');
            const liveCorner = CORNER_CLASS[this.config.live_position] || 'tl';
            const clockCorner = CORNER_CLASS[this.config.clock_position] || 'tr';
            this.$(`.corner.${clockCorner}`).prepend(clock);
            this.$(`.corner.${liveCorner}`).prepend(live); // same corner: LIVE first, then the clock
        }

        /* ---------- Action buttons ---------- */

        renderButtons() {
            for (const t of this.confirmTimers.values()) clearTimeout(t);
            this.confirmTimers.clear();
            for (const t of this.doneTimers.values()) clearTimeout(t);
            this.doneTimers.clear();
            this.buttonEls.clear();
            const groups = {left: [], right: [], video_left: [], video_right: []};
            for (const cfg of this.config.buttons) {
                const onVideo = cfg.position.startsWith('video_');
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = onVideo ? 'action ptz' : 'action';
                btn.classList.toggle('tinted', !!cfg.accent);
                btn.dataset.button = cfg.id;
                btn.appendChild(document.createElement('ha-icon'));
                btn.insertAdjacentHTML('beforeend', RING);
                btn.addEventListener('click', ev => {
                    ev.stopPropagation();
                    this.onButtonTap(cfg, btn);
                });
                let label = null;
                let el = btn;
                if (!onVideo) {
                    el = document.createElement('div');
                    el.className = 'item';
                    label = document.createElement('span');
                    label.className = 'label';
                    el.append(btn, label);
                }
                this.buttonEls.set(cfg.id, {cfg, btn, label});
                groups[cfg.position].push(el);
            }
            for (const [group, els] of Object.entries(groups)) this.$(`.${group}`).replaceChildren(...els);
            this.updateButtons();
        }

        buttonState(cfg) {
            if (!cfg.entity) return {available: true, active: false, blocked: false, stateObj: null};
            const stateObj = this._hass?.states?.[cfg.entity];
            const available = !!stateObj && !UNAVAILABLE_STATES.includes(stateObj.state);
            const active = available && cfg.active_states.includes(stateObj.state);
            const blocked = available && cfg.disabled_states.includes(stateObj.state);
            return {available, active, blocked, stateObj};
        }

        updateButtons() {
            if (!this.shadowRoot || !this.config) return;
            for (const {cfg, btn, label: labelEl} of this.buttonEls.values()) {
                const {available, active, blocked, stateObj} = this.buttonState(cfg);
                const confirming = this.confirmTimers.has(cfg.id);
                const done = this.doneTimers.has(cfg.id);
                const name = cfg.name || stateObj?.attributes?.friendly_name || cfg.entity || '';
                const icon = done ? 'mdi:check'
                    : (active && cfg.active_icon) || cfg.icon || stateObj?.attributes?.icon || 'mdi:gesture-tap-button';

                btn.disabled = !available || blocked || cfg.disabled === true;
                btn.classList.toggle('active', active);
                btn.classList.toggle('confirming', confirming && available);
                btn.classList.toggle('done', done);
                if (labelEl) labelEl.textContent = confirming && available ? this.t('confirm_short') : name;
                btn.dataset.state = stateObj?.state ?? '';
                if (btn.firstElementChild.getAttribute('icon') !== icon) btn.firstElementChild.setAttribute('icon', icon);

                const label = !available ? `${name} – ${this.t('unavailable')}` : confirming ? `${name} – ${this.confirmText(cfg)}` : name;
                btn.title = label;
                btn.setAttribute('aria-label', label);
                if (cfg.entity) btn.setAttribute('aria-pressed', String(active));

                setVar(btn, '--btn-color', cfg.color);
                setVar(btn, '--btn-background', cfg.background);
                setVar(btn, '--btn-active-color', cfg.active_color);
                setVar(btn, '--btn-active-background', cfg.active_background);
                setVar(btn, '--btn-accent', cfg.accent);
            }
        }

        confirmText(cfg) {
            return typeof cfg.confirm === 'string' ? cfg.confirm : this.t('confirm');
        }

        onButtonTap(cfg, btn) {
            if (btn.disabled || this.cooldowns.has(cfg.id)) return;
            const state = this.buttonState(cfg);
            if (!state.available || state.blocked || cfg.disabled === true) return;

            if (cfg.confirm) {
                if (!this.confirmTimers.has(cfg.id)) {
                    const timer = setTimeout(() => {
                        this.confirmTimers.delete(cfg.id);
                        this.updateButtons();
                        this.setStatus(this.talking && this.playingSince ? this.t('talking') : '');
                    }, this.config.confirm_timeout * 1000);
                    this.confirmTimers.set(cfg.id, timer);
                    this.updateButtons();
                    this.setStatus(this.confirmText(cfg), this.config.confirm_timeout * 1000);
                    return;
                }
                clearTimeout(this.confirmTimers.get(cfg.id));
                this.confirmTimers.delete(cfg.id);
                this.setStatus('');
            }

            this.cooldowns.set(cfg.id, setTimeout(() => this.cooldowns.delete(cfg.id), ACTION_COOLDOWN_MS));
            this.updateButtons();
            this.fireAction(cfg);
            clearTimeout(this.doneTimers.get(cfg.id));
            this.doneTimers.set(cfg.id, setTimeout(() => {
                this.doneTimers.delete(cfg.id);
                this.updateButtons();
            }, DONE_HOLD_MS));
            this.updateButtons();
            if (cfg.success_status) this.setStatus(cfg.success_status, STATUS_HOLD_MS, true);
        }

        fireAction(cfg) {
            this.runAction(cfg.tap_action, cfg.entity);
        }

        runAction(action, entity) {
            // The card's own double tap replaces Home Assistant's confirmation dialog.
            const {confirmation, ...tapAction} = action;
            this.dispatchEvent(new CustomEvent('hass-action', {
                bubbles: true,
                composed: true,
                detail: {action: 'tap', config: {entity, tap_action: tapAction}},
            }));
        }
    };
}

const RING = '<svg class="ring" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="17" pathLength="100"/></svg>';

function setVar(el, name, value) {
    if (value) el.style.setProperty(name, value);
    else el.style.removeProperty(name);
}

/* ------------------------------------------------------------------------ */
/* Visual editor                                                            */
/* ------------------------------------------------------------------------ */

const EDITOR_LABELS = {
    en: {
        entity: 'Camera', sub_entity: 'Second camera (Sub stream)', talk: 'Talk button', fullscreen_button: 'Full screen button',
        look: 'Look', audio_section: 'Audio and pop-up', streams: 'Second stream (Main/Sub)', advanced: 'Advanced', texts: 'Texts',
        title: 'Title', card_icon: 'Title icon', controls: 'Buttons', fit: 'Video', labels: 'Names under the buttons',
        live_position: 'LIVE badge', clock_position: 'Clock', aspect_ratio: 'Aspect ratio',
        audio_button: 'Audio on/off button', muted: 'Start muted',
        standby: 'Keep the stream after closing (s)',
        standby_help: 'Muted at once when closed; reopening within this time is instant. 0 stops at once.',
        always_on: 'Always connected (instant, uses more bandwidth)',
        main_label: 'Main label', sub_label: 'Sub label',
        watchdog: 'Reconnect after no video for', watchdog_help: '0 disables it.',
        confirm_timeout: 'Time for the second tap', poster_entity: 'Image while loading', language: 'Language',
        url: 'go2rtc stream (instead of the camera)', url_help: 'Only for go2rtc streams without a camera entity. Admin users only.',
        sub_url: 'Sub go2rtc stream', server: 'go2rtc server', mode: 'Playback modes', mode_help: 'Default: webrtc,mse,hls,mjpeg',
        text_for: 'Text instead of', auto: 'Automatic',
        cover: 'Fill (crop)', contain: 'Whole image', overlay: 'Over the video', below: 'Below the video',
        top_left: 'Top left', top_center: 'Top centre', top_right: 'Top right',
        bottom_left: 'Bottom left', bottom_center: 'Bottom centre', bottom_right: 'Bottom right', hidden: 'Hidden',
        buttons: 'Buttons', buttons_hint: 'Tap a button to change it.', add: 'Other', add_door: 'Door / gate',
        add_left: 'Turn left', add_right: 'Turn right', no_buttons: 'No buttons yet: add one below.',
        preset_door: 'Open', preset_left: 'Turn left', preset_right: 'Turn right',
        button: 'Button', name: 'Name', icon: 'Icon',
        control_entity: 'What it controls',
        control_entity_help: 'A switch, script, button, light, lock…: the tap operates it and the button shows its state.',
        appearance: 'Colour', position: 'Where', confirm: 'Ask for a second tap', success_status: 'Message after the tap',
        more: 'More settings', tap_action: 'Custom tap action', tap_action_help: 'Only if the tap must do something else.',
        active_icon: 'Icon when on', active_states: 'States shown as on', disabled_states: 'States that disable it',
        background: 'Background colour (e.g. #f5a623)', color: 'Icon colour',
        left: 'Below, left', right: 'Below, right', video_left: 'On the video, left', video_right: 'On the video, right',
        default: 'Grey', primary: 'Blue', success: 'Green', warning: 'Yellow', alert: 'Red',
        up: 'Move up', down: 'Move down', remove: 'Remove', with_confirm: 'second tap', no_action: 'nothing to control yet',
        call_section: 'Intercom call', call_entity: 'Call state',
        call_entity_help: 'E.g. sensor.…_call_state. While it rings, Talk becomes Answer; when the call ends, the microphone closes.',
        hangup_action: 'When you hang up', hangup_action_help: 'Ends the call on the intercom, e.g. press button.…_reject_call or …_hangup.',
        answer_action: 'When you answer', answer_action_help: 'Only if the intercom must be told that you answered.',
        answer_text: 'Answer', call_ended_text: 'Call ended',
        talk_text: 'Talk', hang_up: 'Hang up', talking: 'While talking', confirm_text: 'Second tap', connecting: 'Connecting', no_signal: 'No video', main: 'Main', sub: 'Sub',
    },
    it: {
        entity: 'Telecamera', sub_entity: 'Seconda telecamera (stream Sub)', talk: 'Pulsante Parla', fullscreen_button: 'Pulsante schermo intero',
        look: 'Aspetto', audio_section: 'Audio e pop-up', streams: 'Secondo stream (Main/Sub)', advanced: 'Avanzate', texts: 'Testi',
        title: 'Titolo', card_icon: 'Icona del titolo', controls: 'Pulsanti', fit: 'Video', labels: 'Nomi sotto i pulsanti',
        live_position: 'Scritta LIVE', clock_position: 'Orologio', aspect_ratio: 'Formato',
        audio_button: 'Pulsante audio on/off', muted: 'Avvia senza audio',
        standby: 'Mantieni lo stream dopo la chiusura (s)',
        standby_help: 'Audio muto appena si chiude; riaprendo entro questo tempo è immediato. 0 lo ferma subito.',
        always_on: 'Sempre connesso (immediato, usa più banda)',
        main_label: 'Etichetta Main', sub_label: 'Etichetta Sub',
        watchdog: 'Riconnetti se nessun video per', watchdog_help: '0 lo disattiva.',
        confirm_timeout: 'Tempo per il secondo tocco', poster_entity: 'Immagine durante il caricamento', language: 'Lingua',
        url: 'Stream go2rtc (al posto della telecamera)', url_help: 'Solo per stream go2rtc senza entità telecamera. Solo amministratori.',
        sub_url: 'Stream go2rtc Sub', server: 'Server go2rtc', mode: 'Modalità di riproduzione', mode_help: 'Predefinito: webrtc,mse,hls,mjpeg',
        text_for: 'Testo al posto di', auto: 'Automatico',
        cover: 'Riempi (ritaglia)', contain: 'Immagine intera', overlay: 'Sopra il video', below: 'Sotto il video',
        top_left: 'In alto a sinistra', top_center: 'In alto al centro', top_right: 'In alto a destra',
        bottom_left: 'In basso a sinistra', bottom_center: 'In basso al centro', bottom_right: 'In basso a destra', hidden: 'Nascosto',
        buttons: 'Pulsanti', buttons_hint: 'Tocca un pulsante per modificarlo.', add: 'Altro', add_door: 'Porta / cancello',
        add_left: 'Gira a sinistra', add_right: 'Gira a destra', no_buttons: 'Nessun pulsante: aggiungine uno qui sotto.',
        preset_door: 'Apri', preset_left: 'Gira a sinistra', preset_right: 'Gira a destra',
        button: 'Pulsante', name: 'Nome', icon: 'Icona',
        control_entity: 'Cosa comanda',
        control_entity_help: 'Interruttore, script, pulsante, luce, serratura…: il tocco lo comanda e il pulsante ne mostra lo stato.',
        appearance: 'Colore', position: 'Dove', confirm: 'Chiedi un secondo tocco', success_status: 'Messaggio dopo il tocco',
        more: 'Altre impostazioni', tap_action: 'Azione personalizzata', tap_action_help: 'Solo se il tocco deve fare altro.',
        active_icon: 'Icona quando acceso', active_states: 'Stati mostrati come acceso', disabled_states: 'Stati che lo disattivano',
        background: 'Colore di sfondo (es. #f5a623)', color: 'Colore icona',
        left: 'Sotto, a sinistra', right: 'Sotto, a destra', video_left: 'Sul video, a sinistra', video_right: 'Sul video, a destra',
        default: 'Grigio', primary: 'Blu', success: 'Verde', warning: 'Giallo', alert: 'Rosso',
        up: 'Sposta su', down: 'Sposta giù', remove: 'Elimina', with_confirm: 'doppio tocco', no_action: 'non comanda ancora nulla',
        call_section: 'Chiamata del citofono', call_entity: 'Stato della chiamata',
        call_entity_help: 'Es. sensor.…_call_state. Mentre suona, Parla diventa Rispondi; quando la chiamata finisce, il microfono si chiude.',
        hangup_action: 'Quando chiudi', hangup_action_help: 'Chiude la chiamata sul citofono, es. premi button.…_reject_call o …_hangup.',
        answer_action: 'Quando rispondi', answer_action_help: 'Solo se il citofono deve sapere che hai risposto.',
        answer_text: 'Rispondi', call_ended_text: 'Chiamata terminata',
        talk_text: 'Parla', hang_up: 'Chiudi', talking: 'Durante la conversazione', confirm_text: 'Secondo tocco', connecting: 'Connessione', no_signal: 'Nessun video', main: 'Main', sub: 'Sub',
    },
};

const COMMON_STATES = ['on', 'off', 'open', 'opening', 'closed', 'closing', 'locked', 'unlocked', 'unlocking', 'jammed', 'playing', 'idle'];

// Text keys shown in the editor, and the editor label of each.
const EDITOR_TEXTS = {talk: 'talk_text', answer: 'answer_text', hang_up: 'hang_up', call_ended: 'call_ended_text', talking: 'talking', confirm: 'confirm_text', connecting: 'connecting', no_signal: 'no_signal', main: 'main', sub: 'sub'};

const MAIN_DEFAULTS = {
    fit: 'cover', controls: 'overlay', talk: true, fullscreen_button: true, audio_button: false, muted: false,
    language: 'auto', aspect_ratio: '16:9', watchdog: 20, confirm_timeout: 3,
    labels: true, clock: true, standby: DEFAULT_STANDBY, live_position: 'top_left', clock_position: 'top_right',
};

/** The entity a "perform-action" tap targets, when it targets exactly one. */
function actionTarget(action) {
    if (!isObject(action) || !['perform-action', 'call-service'].includes(action.action)) return undefined;
    const id = action.target?.entity_id ?? action.data?.entity_id;
    return typeof id === 'string' ? id : undefined;
}

class CitofonoCardEditor extends HTMLElement {
    constructor() {
        super();
        this._open = -1; // index of the button being edited
    }

    setConfig(config) {
        // Home Assistant echoes every config-changed back here: re-rendering
        // would drop the focus of the field being edited.
        if (this._config && JSON.stringify(config) === JSON.stringify(this._config)) return;
        this._config = {...config};
        this.render();
    }

    set hass(hass) {
        this._hass = hass;
        this.shadowRoot?.querySelectorAll('ha-form').forEach(form => { form.hass = hass; });
        if (!this.shadowRoot) this.render();
    }

    l(key) {
        const lang = (this._hass?.locale?.language || this._hass?.language || 'en').split('-')[0];
        return (EDITOR_LABELS[lang] || EDITOR_LABELS.en)[key] ?? EDITOR_LABELS.en[key] ?? key;
    }

    defaultText(key) {
        const lang = (this._config?.language && this._config.language !== 'auto' ? this._config.language
            : this._hass?.locale?.language || this._hass?.language || 'en').split('-')[0];
        return (TEXTS[lang] || TEXTS.en)[key];
    }

    helper(name) {
        return this.l(`${name}_help`) === `${name}_help` ? undefined : this.l(`${name}_help`);
    }

    options(values) {
        return values.map(value => ({value, label: this.l(value)}));
    }

    select(values) {
        return {select: {mode: 'dropdown', options: this.options(values)}};
    }

    grid(...schema) {
        return {type: 'grid', name: '', schema};
    }

    section(title, icon, schema, name = '') {
        return {type: 'expandable', name, title, icon, schema};
    }

    mainSchema() {
        return [
            {name: 'entity', selector: {entity: {domain: 'camera'}}},
            this.grid(
                {name: 'talk', selector: {boolean: {}}},
                {name: 'fullscreen_button', selector: {boolean: {}}},
            ),
            this.section(this.l('call_section'), 'mdi:phone-ring', [
                {name: 'call_entity', selector: {entity: {}}},
                {name: 'hangup_action', selector: {ui_action: {}}},
                {name: 'answer_action', selector: {ui_action: {}}},
            ]),
            this.section(this.l('look'), 'mdi:palette-outline', [
                this.grid({name: 'controls', selector: this.select(['below', 'overlay'])}, {name: 'fit', selector: this.select(['cover', 'contain'])}),
                this.grid({name: 'live_position', selector: this.select(CORNERS)}, {name: 'clock_position', selector: this.select(CORNERS)}),
                this.grid({name: 'title', selector: {text: {}}}, {name: 'card_icon', selector: {icon: {}}}),
                this.grid(
                    {name: 'aspect_ratio', selector: {select: {mode: 'dropdown', custom_value: true, options: [
                        {value: '16:9', label: '16:9'}, {value: '4:3', label: '4:3'}, {value: '1:1', label: '1:1'},
                        {value: 'auto', label: this.l('auto')},
                    ]}}},
                    {name: 'labels', selector: {boolean: {}}},
                ),
            ]),
            this.section(this.l('audio_section'), 'mdi:volume-high', [
                this.grid({name: 'audio_button', selector: {boolean: {}}}, {name: 'muted', selector: {boolean: {}}}),
                {name: 'standby', selector: {number: {min: 0, max: 600, step: 1, mode: 'box', unit_of_measurement: 's'}}},
                {name: 'always_on', selector: {boolean: {}}},
            ]),
            this.section(this.l('streams'), 'mdi:video-switch', [
                {name: 'sub_entity', selector: {entity: {domain: 'camera'}}},
                this.grid({name: 'main_label', selector: {text: {}}}, {name: 'sub_label', selector: {text: {}}}),
            ]),
            this.section(this.l('advanced'), 'mdi:tune', [
                this.grid(
                    {name: 'watchdog', selector: {number: {min: 0, max: 300, step: 1, mode: 'box', unit_of_measurement: 's'}}},
                    {name: 'confirm_timeout', selector: {number: {min: 1, max: 15, step: 0.5, mode: 'box', unit_of_measurement: 's'}}},
                ),
                {name: 'poster_entity', selector: {entity: {domain: 'camera'}}},
                {name: 'language', selector: {select: {mode: 'dropdown', options: [
                    {value: 'auto', label: this.l('auto')}, {value: 'it', label: 'Italiano'}, {value: 'en', label: 'English'},
                ]}}},
                {name: 'url', selector: {text: {}}},
                {name: 'sub_url', selector: {text: {}}},
                {name: 'server', selector: {text: {}}},
                {name: 'mode', selector: {text: {}}},
            ]),
            this.section(this.l('texts'), 'mdi:format-text',
                Object.keys(EDITOR_TEXTS).map(name => ({name, textKey: true, selector: {text: {}}})), 'text'),
        ];
    }

    buttonSchema() {
        return [
            this.grid({name: 'name', selector: {text: {}}}, {name: 'icon', selector: {icon: {}}}),
            {name: 'control_entity', selector: {entity: {}}},
            this.grid({name: 'appearance', selector: this.select(Object.keys(APPEARANCES))}, {name: 'position', selector: this.select(POSITIONS)}),
            {name: 'confirm', selector: {boolean: {}}},
            {name: 'success_status', selector: {text: {}}},
            this.section(this.l('more'), 'mdi:tune', [
                {name: 'tap_action', selector: {ui_action: {}}},
                {name: 'active_icon', selector: {icon: {}}},
                {name: 'active_states', selector: {select: {multiple: true, custom_value: true, options: COMMON_STATES}}},
                {name: 'disabled_states', selector: {select: {multiple: true, custom_value: true, options: COMMON_STATES}}},
                this.grid({name: 'background', selector: {text: {}}}, {name: 'color', selector: {text: {}}}),
            ]),
        ];
    }

    get buttons() {
        return (this._config.buttons || []).map(b => (typeof b === 'string' ? {entity: b} : {...b}));
    }

    emit(config) {
        this._config = config;
        this.dispatchEvent(new CustomEvent('config-changed', {detail: {config}, bubbles: true, composed: true}));
    }

    setButtons(buttons) {
        this.emit({...this._config, buttons});
        this.render();
    }

    addButton(preset = {}) {
        const buttons = [...this.buttons, {position: 'left', ...preset}];
        this._open = buttons.length - 1;
        this.setButtons(buttons);
    }

    presets() {
        return [
            {key: 'add_door', icon: 'mdi:door-open', button: {name: this.l('preset_door'), icon: 'mdi:door-open', appearance: 'warning', confirm: true}},
            {key: 'add_left', icon: 'mdi:chevron-left', button: {name: this.l('preset_left'), icon: 'mdi:chevron-left', position: 'video_left'}},
            {key: 'add_right', icon: 'mdi:chevron-right', button: {name: this.l('preset_right'), icon: 'mdi:chevron-right', position: 'video_right'}},
            {key: 'add', icon: 'mdi:plus', button: {}},
        ];
    }

    removeButton(i) {
        const buttons = this.buttons;
        buttons.splice(i, 1);
        if (this._open === i) this._open = -1;
        else if (this._open > i) this._open--;
        this.setButtons(buttons);
    }

    moveButton(i, delta) {
        const buttons = this.buttons;
        const j = i + delta;
        if (j < 0 || j >= buttons.length) return;
        [buttons[i], buttons[j]] = [buttons[j], buttons[i]];
        if (this._open === i) this._open = j;
        else if (this._open === j) this._open = i;
        this.setButtons(buttons);
    }

    toggleOpen(i) {
        this._open = this._open === i ? -1 : i;
        this.render();
    }

    updateButton(i, value) {
        const buttons = this.buttons;
        const prev = buttons[i];
        const {control_entity: control, ...rest} = value;
        const next = {...prev, ...rest};
        // Keep a custom confirm text written in YAML while the box stays ticked.
        if (next.confirm === true && typeof prev.confirm === 'string') next.confirm = prev.confirm;

        // "What it controls": the button's entity, or the target of a simple action.
        const before = prev.entity || actionTarget(prev.tap_action);
        const actionEdited = JSON.stringify(rest.tap_action) !== JSON.stringify(prev.tap_action);
        if ((control || undefined) !== before && !actionEdited) {
            if (!prev.entity && actionTarget(prev.tap_action)) {
                const action = structuredClone(prev.tap_action);
                if (action.target?.entity_id !== undefined) action.target.entity_id = control;
                else action.data.entity_id = control;
                next.tap_action = control ? action : undefined;
            } else {
                next.entity = control;
            }
        }

        for (const [k, v] of Object.entries(next)) {
            if (v === '' || v === undefined || v === null || (k === 'confirm' && v === false)) delete next[k];
            else if (Array.isArray(v) && !v.length) delete next[k];
        }
        if (next.appearance === 'default') delete next.appearance;
        buttons[i] = next;
        this.emit({...this._config, buttons}); // no re-render: keeps focus while typing
        this.updateHead(i, next);
    }

    updateMain(value) {
        const {card_icon: icon, always_on: alwaysOn, call_entity: callEntity, hangup_action: hangup, answer_action: answer, ...rest} = value;
        const next = {...this._config, ...rest};
        if ('card_icon' in value) next.icon = icon;
        const call = {...(isObject(this._config.call) ? this._config.call : {}), entity: callEntity, hangup_action: hangup, answer_action: answer};
        for (const [k, v] of Object.entries(call)) {
            if (v === '' || v === undefined || v === null || (isObject(v) && (!Object.keys(v).length || v.action === 'none'))) delete call[k];
        }
        next.call = call;
        if (next.clock_position && next.clock_position !== 'hidden') delete next.clock;
        if (alwaysOn) next.standby = 'always';
        else if (next.standby === 'always' || next.standby === undefined) next.standby = DEFAULT_STANDBY;
        if (isObject(next.text)) {
            next.text = Object.fromEntries(Object.entries(next.text).filter(([, v]) => typeof v === 'string' && v.trim()));
        }
        for (const [k, v] of Object.entries(next)) {
            if (v === '' || v === undefined || v === null || MAIN_DEFAULTS[k] === v || (isObject(v) && !Object.keys(v).length)) delete next[k];
        }
        this.emit(next);
    }

    makeForm(data, schema, onChange) {
        const form = document.createElement('ha-form');
        form.hass = this._hass;
        form.data = data;
        form.schema = schema;
        form.computeLabel = item => (item.textKey ? `${this.l('text_for')} “${this.defaultText(item.name)}”` : this.l(item.name));
        form.computeHelper = item => this.helper(item.name);
        form.addEventListener('value-changed', ev => {
            ev.stopPropagation();
            onChange(ev.detail.value);
        });
        return form;
    }

    makeIconButton(icon, label, onClick, disabled = false) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'icon-btn';
        b.title = label;
        b.setAttribute('aria-label', label);
        b.disabled = disabled;
        const i = document.createElement('ha-icon');
        i.setAttribute('icon', icon);
        b.appendChild(i);
        b.addEventListener('click', ev => {
            ev.stopPropagation();
            onClick();
        });
        return b;
    }

    /** One line that says what the button is and does. */
    summary(button) {
        const parts = [this.l(button.position || 'left')];
        const target = button.entity || actionTarget(button.tap_action);
        const service = isObject(button.tap_action) ? button.tap_action.perform_action || button.tap_action.service : undefined;
        if (target) parts.push(this._hass?.states?.[target]?.attributes?.friendly_name || target);
        else if (service) parts.push(service);
        else if (!button.tap_action) parts.push(this.l('no_action'));
        if (button.confirm) parts.push(this.l('with_confirm'));
        return parts.join(' · ');
    }

    buttonTitle(button, i) {
        const target = button.entity && this._hass?.states?.[button.entity]?.attributes?.friendly_name;
        return button.name || target || button.entity || `${this.l('button')} ${i + 1}`;
    }

    updateHead(i, button) {
        const box = this.shadowRoot?.querySelector(`.button-box[data-index="${i}"]`);
        if (!box) return;
        box.querySelector('.bname').textContent = this.buttonTitle(button, i);
        box.querySelector('.bsub').textContent = this.summary(button);
        box.querySelector('.bicon ha-icon').setAttribute('icon', button.icon || 'mdi:gesture-tap-button');
        box.querySelector('.bicon').style.setProperty('--accent', (APPEARANCES[button.appearance] || {}).accent || 'var(--secondary-text-color)');
    }

    render() {
        if (!this._config) return;
        if (!this.shadowRoot) this.attachShadow({mode: 'open'});
        const root = this.shadowRoot;
        root.innerHTML = `
<style>
    .section { margin-top: 24px; }
    h3 { margin: 0 0 4px; font-size: 16px; font-weight: 500; }
    .hint { color: var(--secondary-text-color); font-size: 13px; margin: 0 0 12px; }
    .button-box { border: 1px solid var(--divider-color, #ccc); border-radius: 12px; margin-bottom: 8px; overflow: hidden; }
    .button-box.open { border-color: var(--primary-color); }
    .button-head { display: flex; align-items: center; gap: 10px; padding: 8px 6px 8px 10px; cursor: pointer; }
    .button-head:hover { background: var(--secondary-background-color, rgba(0,0,0,.04)); }
    .bicon { flex: none; width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center;
        color: var(--accent); background: color-mix(in srgb, var(--accent) 15%, transparent); }
    .bicon ha-icon { --mdc-icon-size: 20px; }
    .btext { flex: 1; min-width: 0; }
    .bname { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bsub { font-size: 12px; color: var(--secondary-text-color); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chevron { color: var(--secondary-text-color); transition: transform .2s ease; }
    .open .chevron { transform: rotate(180deg); }
    .body { padding: 4px 12px 12px; }
    .icon-btn { display: inline-grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: 50%;
        background: none; color: var(--secondary-text-color); cursor: pointer; padding: 0; }
    .icon-btn ha-icon { --mdc-icon-size: 20px; }
    .icon-btn:hover:not(:disabled) { background: var(--secondary-background-color, rgba(0,0,0,.06)); color: var(--primary-text-color); }
    .icon-btn:disabled { opacity: .3; cursor: default; }
    .empty { color: var(--secondary-text-color); font-size: 14px; padding: 8px 0 12px; }
    .adds { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
    .preset { display: inline-flex; align-items: center; gap: 6px; padding: 6px 14px 6px 10px; border-radius: 18px; cursor: pointer;
        border: 1px solid var(--primary-color); background: none; color: var(--primary-color); font: inherit; font-size: 14px; }
    .preset ha-icon { --mdc-icon-size: 18px; }
    .preset:hover { background: color-mix(in srgb, var(--primary-color) 10%, transparent); }
</style>
<div class="main"></div>
<div class="section">
    <h3></h3>
    <p class="hint"></p>
    <div class="list"></div>
    <div class="adds"></div>
</div>`;
        const mainData = {...MAIN_DEFAULTS, ...this._config};
        if (this._config.clock === false && !this._config.clock_position) mainData.clock_position = 'hidden';
        mainData.card_icon = this._config.icon;
        const call = isObject(this._config.call) ? this._config.call : {};
        mainData.call_entity = call.entity;
        mainData.hangup_action = call.hangup_action;
        mainData.answer_action = call.answer_action;
        delete mainData.call;
        mainData.always_on = this._config.standby === 'always';
        mainData.standby = typeof this._config.standby === 'number' ? this._config.standby : DEFAULT_STANDBY;
        delete mainData.icon;
        delete mainData.clock;
        root.querySelector('.main').appendChild(this.makeForm(mainData, this.mainSchema(), v => this.updateMain(v)));

        root.querySelector('h3').textContent = this.l('buttons');
        const buttons = this.buttons;
        root.querySelector('.hint').textContent = buttons.length ? this.l('buttons_hint') : this.l('no_buttons');

        const adds = root.querySelector('.adds');
        for (const preset of this.presets()) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = preset.key === 'add' ? 'preset add' : 'preset';
            b.dataset.preset = preset.key;
            b.innerHTML = '<ha-icon></ha-icon><span></span>';
            b.querySelector('ha-icon').setAttribute('icon', preset.icon);
            b.querySelector('span').textContent = this.l(preset.key);
            b.addEventListener('click', () => this.addButton(preset.button));
            adds.appendChild(b);
        }

        const list = root.querySelector('.list');
        buttons.forEach((button, i) => {
            const open = this._open === i;
            const box = document.createElement('div');
            box.className = open ? 'button-box open' : 'button-box';
            box.dataset.index = String(i);
            const head = document.createElement('div');
            head.className = 'button-head';
            head.innerHTML = '<span class="bicon"><ha-icon></ha-icon></span><div class="btext"><div class="bname"></div><div class="bsub"></div></div>';
            head.append(
                this.makeIconButton('mdi:arrow-up', this.l('up'), () => this.moveButton(i, -1), i === 0),
                this.makeIconButton('mdi:arrow-down', this.l('down'), () => this.moveButton(i, 1), i === buttons.length - 1),
                this.makeIconButton('mdi:delete-outline', this.l('remove'), () => this.removeButton(i)),
            );
            const chevron = document.createElement('ha-icon');
            chevron.className = 'chevron';
            chevron.setAttribute('icon', 'mdi:chevron-down');
            head.appendChild(chevron);
            head.addEventListener('click', () => this.toggleOpen(i));
            box.appendChild(head);
            list.appendChild(box);
            this.updateHead(i, button);
            if (!open) return;

            const data = {appearance: 'default', position: 'left', ...button, confirm: !!button.confirm,
                control_entity: button.entity || actionTarget(button.tap_action)};
            delete data.entity;
            const body = document.createElement('div');
            body.className = 'body';
            body.appendChild(this.makeForm(data, this.buttonSchema(), v => this.updateButton(i, v)));
            box.appendChild(body);
        });
    }
}

if (!customElements.get('citofono-card-editor')) {
    customElements.define('citofono-card-editor', CitofonoCardEditor);
}

/* ------------------------------------------------------------------------ */
/* Fallback when WebRTC Camera is missing                                   */
/* ------------------------------------------------------------------------ */

class CitofonoMissingDependency extends HTMLElement {
    setConfig(config) {
        this.config = config;
    }

    set hass(hass) {
        if (this.shadowRoot) return;
        const lang = (hass?.locale?.language || hass?.language || 'en').split('-')[0];
        const text = (TEXTS[lang] || TEXTS.en).missing_dependency;
        const root = this.attachShadow({mode: 'open'});
        root.innerHTML = '<ha-alert alert-type="error"></ha-alert>';
        root.firstElementChild.textContent = text;
    }

    getCardSize() {
        return 1;
    }
}

/* ------------------------------------------------------------------------ */
/* Registration                                                             */
/* ------------------------------------------------------------------------ */

if (!customElements.get(CARD_TYPE)) {
    customElements.define(CARD_TYPE, VideoRTC ? defineCard(VideoRTC) : CitofonoMissingDependency);
}

window.customCards = window.customCards || [];
if (!window.customCards.some(card => card.type === CARD_TYPE)) {
    window.customCards.push({
        type: CARD_TYPE,
        name: 'Citofono Card',
        preview: false,
        description: 'Intercom card: live video, two-way talk, Main/Sub stream and door/gate buttons.',
        documentationURL: 'https://github.com/domotica-lab/citofono-card',
    });
}

console.info(`%c CITOFONO-CARD %c v${VERSION} `, 'color:#fff;background:#159447;font-weight:700', 'color:#159447;background:#fff');
