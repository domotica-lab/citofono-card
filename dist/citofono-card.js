/*!
 * Citofono Card — a Lovelace intercom card for Home Assistant.
 * MIT License. https://github.com/domotica-lab/citofono-card
 *
 * Requires the WebRTC Camera integration (AlexxIT/WebRTC), which provides the
 * VideoRTC player from go2rtc (MIT). VideoRTC is loaded at runtime and is not
 * part of this file.
 */

const VERSION = '1.1.1';
const CARD_TYPE = 'citofono-card';

const DEFAULT_MODE = 'webrtc,mse,hls,mjpeg';
const DEFAULT_MEDIA = 'video,audio';
const DEFAULT_ACTIVE_STATES = ['on', 'open', 'opening', 'unlocked', 'unlocking', 'playing', 'home', 'active'];
const UNAVAILABLE_STATES = ['unavailable', 'unknown'];
const ACTION_COOLDOWN_MS = 1000;
const TALK_COOLDOWN_MS = 800;
const STATUS_HOLD_MS = 3500;
const RETRY_DELAY_MS = 5000;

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
    'title', 'main_label', 'sub_label', 'fit', 'language', 'controls',
];
const BOOL_KEYS = ['talk', 'muted', 'audio_button', 'fullscreen_button'];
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

    if (config.buttons !== undefined && !Array.isArray(config.buttons)) throw new Error('buttons must be a list.');
    config.buttons = (config.buttons || [])
        // A button just added in the visual editor has nothing yet: skip it.
        .filter(b => !(isObject(b) && !b.entity && !b.tap_action))
        .map(normalizeButton);

    config.talk = config.talk !== false;
    config.muted = config.muted === true;
    config.audio_button = config.audio_button === true;
    config.fullscreen_button = config.fullscreen_button !== false;
    config.mode = config.mode || DEFAULT_MODE;
    config.media = config.media || DEFAULT_MEDIA;
    config.fit = config.fit || 'cover';
    config.controls = config.controls || 'overlay';
    return config;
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
    if (out.position !== undefined && !['left', 'right'].includes(out.position)) {
        throw new Error(`${where}.position must be left or right.`);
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
    const preset = APPEARANCES[out.appearance] || {};
    out.color = out.color || preset.color;
    out.background = out.background || preset.background;
    return out;
}

// Ready-made colour sets for action buttons.
const APPEARANCES = {
    default: {},
    primary: {color: '#ffffff', background: '#1f6feb'},
    success: {color: '#ffffff', background: '#159447'},
    warning: {color: '#07111f', background: '#f5b640'},
    alert: {color: '#ffffff', background: '#b4552f'},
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
    ha-card { overflow: hidden; position: relative; height: 100%; }
    .stage {
        position: relative;
        width: 100%;
        aspect-ratio: var(--citofono-aspect-ratio, 16 / 9);
        background: #000;
        overflow: hidden;
    }
    .frame { position: relative; display: flex; flex-direction: column; height: 100%; }
    .frame.fill .stage { aspect-ratio: auto; flex: 1; min-height: 240px; }
    .frame:fullscreen { width: 100vw; height: 100vh; background: #000; }
    .frame:-webkit-full-screen { width: 100vw; height: 100vh; background: #000; }
    .frame:fullscreen .stage { aspect-ratio: auto; flex: 1; }
    .frame:-webkit-full-screen .stage { aspect-ratio: auto; flex: 1; }
    video {
        position: absolute; inset: 0;
        display: block; width: 100%; height: 100%;
        object-fit: var(--citofono-fit, cover);
        background: #000;
    }
    .shade {
        position: absolute; inset: 0; pointer-events: none;
        background: linear-gradient(to bottom, rgba(0,0,0,.45), transparent 22%, transparent 62%, rgba(0,0,0,.55));
    }
    .top {
        position: absolute; top: 0; left: 0; right: 0;
        display: flex; align-items: flex-start; gap: 8px; padding: 12px;
        color: #fff; font-family: var(--ha-font-family-body, sans-serif);
    }
    .info { display: flex; flex-direction: column; gap: 6px; min-width: 0; flex: 1; }
    .title { font-weight: 500; font-size: 16px; text-shadow: 0 1px 3px rgba(0,0,0,.6); }
    .title:empty { display: none; }
    .status {
        align-self: flex-start; max-width: 100%;
        padding: 5px 10px; border-radius: 8px;
        background: rgba(18,20,24,.72); font-size: 13px;
        overflow-wrap: anywhere;
    }
    .status:empty { display: none; }
    .tools { display: flex; gap: 6px; }
    .fullscreen { position: absolute; right: 12px; bottom: 12px; z-index: 1; }
    .frame:not(.below) .fullscreen { bottom: calc(var(--citofono-button-size, 60px) + 36px); }
    .tool {
        display: inline-flex; align-items: center; justify-content: center; gap: 6px;
        min-width: 40px; height: 40px; padding: 0 10px;
        border: 1px solid rgba(255,255,255,.18); border-radius: 10px;
        background: rgba(18,20,24,.72); color: #fff; font: inherit; font-size: 13px;
        cursor: pointer;
    }
    .tool ha-icon { --mdc-icon-size: 20px; }
    .tool[hidden], .action[hidden] { display: none; }
    .controls {
        position: absolute; left: 0; right: 0; bottom: 0;
        display: flex; justify-content: center; align-items: center;
        gap: var(--citofono-gap, 14px); padding: 12px; flex-wrap: wrap;
    }
    .frame.below .controls { position: static; }
    .frame.below .shade { background: linear-gradient(to bottom, rgba(0,0,0,.45), transparent 22%); }
    .controls:not(:has(.action:not([hidden]))) { display: none; }
    .group { display: contents; }
    .action {
        --fg: var(--btn-color, #fff);
        --bg: var(--btn-background, rgba(18,20,24,.72));
        display: grid; place-items: center;
        width: var(--citofono-button-size, 60px); height: var(--citofono-button-size, 60px);
        padding: 0; border-radius: 50%;
        border: 1px solid rgba(255,255,255,.22);
        background: var(--bg); color: var(--fg);
        box-shadow: 0 3px 10px rgba(0,0,0,.3);
        cursor: pointer; transition: transform .12s ease, background .15s ease;
    }
    .action ha-icon { --mdc-icon-size: calc(var(--citofono-button-size, 60px) * .45); }
    .action:active:not(:disabled) { transform: scale(.96); }
    .action.active {
        --fg: var(--btn-active-color, #fff);
        --bg: var(--btn-active-background, var(--state-active-color, #f59e0b));
    }
    .action.confirming {
        --bg: var(--warning-color, #f5b640); --fg: #111;
        animation: pulse 1s ease-in-out infinite;
    }
    .action:disabled { opacity: .45; cursor: not-allowed; }
    .talk { --bg: var(--citofono-talk-background, #159447); }
    .talk.active { --bg: var(--citofono-hangup-background, #d43d32); --fg: #fff; }
    .talk.busy { --bg: var(--warning-color, #f5b640); --fg: #111; }
    .talk.insecure { opacity: .6; }
    button:focus-visible { outline: 2px solid var(--primary-color, #03a9f4); outline-offset: 2px; }
    @keyframes pulse { 50% { transform: scale(1.06); } }
    @media (prefers-reduced-motion: reduce) { .action { transition: none; } .action.confirming { animation: none; } }
    @container (max-width: 400px) { .controls { --citofono-button-size: 52px; --citofono-gap: 10px; } }
    ha-card { container-type: inline-size; }
</style>
<ha-card>
  <div class="frame">
    <div class="stage">
        <div class="shade"></div>
        <button class="tool fullscreen" type="button" hidden><ha-icon></ha-icon></button>
        <div class="top">
            <div class="info">
                <div class="title"></div>
                <div class="status" role="status" aria-live="polite"></div>
            </div>
            <div class="tools">
                <button class="tool stream" type="button" hidden><ha-icon icon="mdi:video-switch"></ha-icon><span class="stream-label"></span></button>
                <button class="tool audio" type="button" hidden><ha-icon></ha-icon></button>
            </div>
        </div>
    </div>
    <div class="controls" role="group">
        <div class="group left"></div>
        <button class="action talk" type="button" hidden><ha-icon></ha-icon></button>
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
            this.observer = null;
            this.hideTID = 0;
            this.soundWanted = true;
            this.gestureArmed = false;
            this.onFullscreenChange = () => this.updateTools();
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
         */
        observeVisibility() {
            if (this.observer || !('IntersectionObserver' in window)) return;
            this.inView = false;
            this.observer = new IntersectionObserver(entries => {
                const visible = entries[entries.length - 1].isIntersecting;
                if (visible === this.inView) return;
                this.inView = visible;
                if (visible) {
                    clearTimeout(this.hideTID);
                    this.hideTID = 0;
                    this.lastProgress = Date.now();
                    this.onconnect();
                    this.applySound();
                } else if (!this.hideTID) {
                    this.hideTID = setTimeout(() => {
                        this.hideTID = 0;
                        if (this.inView) return;
                        if (this.talking) this.setTalking(false);
                        this.clearTimers();
                        this.ondisconnect();
                        this.setStatus('');
                    }, this.DISCONNECT_TIMEOUT || 5000);
                }
            });
            this.observer.observe(this);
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
            if (!this.isConnected || document.hidden || !this.inView) return false;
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
            if (!this.playingSince) this.setStatus(this.talking ? this.t('talk_starting') : this.t('connecting'));

            this.signPath(params).then(path => {
                if (generation !== this.generation) return;
                this.signing = false;
                this.wsURL = 'ws' + this._hass.hassUrl(path).substring(4);
                super.onconnect();
            }).catch(err => {
                if (generation !== this.generation) return;
                this.signing = false;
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
        }

        onopen() {
            const modes = super.onopen();
            this.onmessage.citofono = msg => {
                if (msg.type === 'error') {
                    console.warn(`[${CARD_TYPE}] stream error`, msg.value);
                    // Details (which may include internal URLs and tokens) only go to the console.
                    if (!this.playingSince) this.setStatus(this.t('error'), STATUS_HOLD_MS);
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

        onPlaying() {
            this.markProgress();
            if (!this.playingSince) this.playingSince = Date.now();
            this.talkBusy = false;
            this.setStatus(this.talking ? this.t('talking') : '');
            this.updateTalk();
            this.applySound();
        }

        /* ---------- Sound ---------- */

        /** Make the video's mute state follow what the user wants. */
        applySound() {
            const video = this.video;
            if (!video) return;
            if (!this.soundWanted && !this.talking) {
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
            if (!this.config?.watchdog) return;
            this.watchdogTID = setInterval(() => this.checkWatchdog(), 1000);
        }

        stopWatchdog() {
            clearInterval(this.watchdogTID);
            this.watchdogTID = 0;
        }

        checkWatchdog() {
            if (!this.config?.watchdog || !this._hass || !this.isConnected || document.hidden || !this.inView) return;
            if (!this.lastProgress) return;
            if (Date.now() - this.lastProgress < this.config.watchdog * 1000) return;
            console.info(`[${CARD_TYPE}] watchdog: no video for ${this.config.watchdog}s, reconnecting`);
            this.reconnect(this.t('no_signal'));
        }

        clearTimers() {
            clearTimeout(this.retryTID);
            this.retryTID = 0;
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

        setStatus(text, holdMs = 0) {
            if (!this.shadowRoot) return;
            clearTimeout(this.statusTID);
            this.statusTID = 0;
            this.$('.status').textContent = text || '';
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
            if (!this.talking && !this.canTalk()) {
                this.setStatus(window.isSecureContext ? this.t('mic_unavailable') : this.t('mic_https'), STATUS_HOLD_MS);
                return;
            }
            const talking = !this.talking;
            this.setTalking(talking);
            if (talking) {
                this.talkBusy = true;
                this.video.muted = false;
            }
            this.updateTalk();
            this.updateTools();
            this.reconnect(talking ? this.t('talk_starting') : '');
        }

        setTalking(value) {
            this.talking = !!value;
            if (!this.talking) this.talkBusy = false;
            this.applyMode();
            this.updateTalk();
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
            btn.classList.toggle('active', this.talking);
            btn.classList.toggle('busy', this.talkBusy);
            btn.classList.toggle('insecure', !this.canTalk());
            const label = this.talking ? this.t('hang_up') : this.canTalk() ? this.t('talk') : this.t('mic_https');
            btn.title = label;
            btn.setAttribute('aria-label', label);
            btn.setAttribute('aria-pressed', String(this.talking));
            btn.firstElementChild.setAttribute('icon', this.talking ? 'mdi:phone-hangup' : 'mdi:microphone');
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
            if (!this.video || !this._hass || !this.config || this.playingSince) return;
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
            this.$('.title').textContent = this.config.title || '';
            this.$('.controls').setAttribute('aria-label', this.config.title || 'Intercom');
            if (this.video) this.applySound();
            this.renderButtons();
            this.updateTalk();
            this.updateTools();
            this.updatePoster();
            this.startWatchdog();
        }

        /* ---------- Action buttons ---------- */

        renderButtons() {
            for (const t of this.confirmTimers.values()) clearTimeout(t);
            this.confirmTimers.clear();
            this.buttonEls.clear();
            const groups = {left: [], right: []};
            for (const cfg of this.config.buttons) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'action';
                btn.dataset.button = cfg.id;
                btn.appendChild(document.createElement('ha-icon'));
                btn.addEventListener('click', ev => {
                    ev.stopPropagation();
                    this.onButtonTap(cfg, btn);
                });
                this.buttonEls.set(cfg.id, {cfg, btn});
                groups[cfg.position].push(btn);
            }
            this.$('.left').replaceChildren(...groups.left);
            this.$('.right').replaceChildren(...groups.right);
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
            for (const {cfg, btn} of this.buttonEls.values()) {
                const {available, active, blocked, stateObj} = this.buttonState(cfg);
                const confirming = this.confirmTimers.has(cfg.id);
                const name = cfg.name || stateObj?.attributes?.friendly_name || cfg.entity || '';
                const icon = (active && cfg.active_icon) || cfg.icon || stateObj?.attributes?.icon || 'mdi:gesture-tap-button';

                btn.disabled = !available || blocked || cfg.disabled === true;
                btn.classList.toggle('active', active);
                btn.classList.toggle('confirming', confirming && available);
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
            if (cfg.success_status) this.setStatus(cfg.success_status, STATUS_HOLD_MS);
        }

        fireAction(cfg) {
            // The card's own double tap replaces Home Assistant's confirmation dialog.
            const {confirmation, ...tapAction} = cfg.tap_action;
            this.dispatchEvent(new CustomEvent('hass-action', {
                bubbles: true,
                composed: true,
                detail: {action: 'tap', config: {entity: cfg.entity, tap_action: tapAction}},
            }));
        }
    };
}

function setVar(el, name, value) {
    if (value) el.style.setProperty(name, value);
    else el.style.removeProperty(name);
}

/* ------------------------------------------------------------------------ */
/* Visual editor                                                            */
/* ------------------------------------------------------------------------ */

const EDITOR_LABELS = {
    en: {
        entity: 'Camera', url: 'go2rtc stream (instead of the camera)', sub_entity: 'Sub stream camera',
        sub_url: 'Sub go2rtc stream', poster_entity: 'Image while loading', title: 'Title',
        fit: 'Video fit', controls: 'Buttons position', talk: 'Talk button', fullscreen_button: 'Full screen button',
        audio_button: 'Audio on/off button', muted: 'Start muted',
        button_entity: 'Entity (state shown on the button)', button_entity_help: 'Optional. Without a tap action, the button toggles it.',
        name: 'Name', icon: 'Icon', active_icon: 'Icon when active', appearance: 'Colour', position: 'Side',
        confirm: 'Ask for a second tap', success_status: 'Message after tap', tap_action: 'Tap action',
        buttons: 'Buttons', add: 'Add button', remove: 'Remove', up: 'Move up', down: 'Move down',
        cover: 'Fill (crop)', contain: 'Whole image', overlay: 'Over the video', below: 'Below the video',
        left: 'Left of Talk', right: 'Right of Talk',
        default: 'Default', primary: 'Blue', success: 'Green', warning: 'Yellow', alert: 'Red',
        button: 'Button', yaml_hint: 'Add the buttons that open doors, gates or run scripts.',
        advanced: 'Advanced', texts: 'Texts', auto: 'Automatic', text_for: 'Text instead of',
        main_label: 'Main stream label', sub_label: 'Sub stream label', aspect_ratio: 'Aspect ratio',
        watchdog: 'Reconnect after no video for', confirm_timeout: 'Time for the second tap', language: 'Language',
        server: 'go2rtc server', mode: 'Playback modes',
        active_states: 'Active states (highlighted)', disabled_states: 'States that disable the button',
        background: 'Background colour (e.g. #f5b640)', color: 'Icon colour',
        talk: 'Talk button', hang_up: 'Hang up', talking: 'While talking', connecting: 'Connecting', no_signal: 'No video', main: 'Main', sub: 'Sub',
        watchdog_help: '0 disables the watchdog.',
        mode_help: 'Default: webrtc,mse,hls,mjpeg',
        url_help: 'Only for go2rtc streams without a camera entity. Admin users only.',
    },
    it: {
        entity: 'Telecamera', url: 'Stream go2rtc (al posto della telecamera)', sub_entity: 'Telecamera stream Sub',
        sub_url: 'Stream go2rtc Sub', poster_entity: 'Immagine durante il caricamento', title: 'Titolo',
        fit: 'Adattamento video', controls: 'Posizione pulsanti', talk: 'Pulsante Parla', fullscreen_button: 'Pulsante schermo intero',
        audio_button: 'Pulsante audio on/off', muted: 'Avvia senza audio',
        button_entity: 'Entità (stato mostrato sul pulsante)', button_entity_help: 'Facoltativa. Senza azione al tocco, il pulsante la commuta.',
        name: 'Nome', icon: 'Icona', active_icon: 'Icona quando attivo', appearance: 'Colore', position: 'Lato',
        confirm: 'Chiedi un secondo tocco', success_status: 'Messaggio dopo il tocco', tap_action: 'Azione al tocco',
        buttons: 'Pulsanti', add: 'Aggiungi pulsante', remove: 'Elimina', up: 'Sposta su', down: 'Sposta giù',
        cover: 'Riempi (ritaglia)', contain: 'Immagine intera', overlay: 'Sopra il video', below: 'Sotto il video',
        left: 'A sinistra di Parla', right: 'A destra di Parla',
        default: 'Predefinito', primary: 'Blu', success: 'Verde', warning: 'Giallo', alert: 'Rosso',
        button: 'Pulsante', yaml_hint: 'Aggiungi i pulsanti che aprono porte, cancelli o avviano script.',
        advanced: 'Avanzate', texts: 'Testi', auto: 'Automatico', text_for: 'Testo al posto di',
        main_label: 'Etichetta stream Main', sub_label: 'Etichetta stream Sub', aspect_ratio: 'Formato',
        watchdog: 'Riconnetti se nessun video per', confirm_timeout: 'Tempo per il secondo tocco', language: 'Lingua',
        server: 'Server go2rtc', mode: 'Modalità di riproduzione',
        active_states: 'Stati attivi (evidenziato)', disabled_states: 'Stati che disattivano il pulsante',
        background: 'Colore di sfondo (es. #f5b640)', color: 'Colore icona',
        talk: 'Pulsante Parla', hang_up: 'Chiudi', talking: 'Durante la conversazione', connecting: 'Connessione', no_signal: 'Nessun video', main: 'Main', sub: 'Sub',
        watchdog_help: '0 disattiva il watchdog.',
        mode_help: 'Predefinito: webrtc,mse,hls,mjpeg',
        url_help: 'Solo per stream go2rtc senza entità telecamera. Solo utenti amministratori.',
    },
};

const COMMON_STATES = ['on', 'off', 'open', 'opening', 'closed', 'closing', 'locked', 'unlocked', 'unlocking', 'jammed', 'playing', 'idle'];

class CitofonoCardEditor extends HTMLElement {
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

    mainSchema() {
        return [
            {name: 'entity', selector: {entity: {domain: 'camera'}}},
            {name: 'sub_entity', selector: {entity: {domain: 'camera'}}},
            {name: 'title', selector: {text: {}}},
            {
                type: 'grid', name: '', schema: [
                    {name: 'fit', selector: {select: {mode: 'dropdown', options: this.options(['cover', 'contain'])}}},
                    {name: 'controls', selector: {select: {mode: 'dropdown', options: this.options(['overlay', 'below'])}}},
                ],
            },
            {
                type: 'grid', name: '', schema: [
                    {name: 'talk', selector: {boolean: {}}},
                    {name: 'fullscreen_button', selector: {boolean: {}}},
                ],
            },
            {
                type: 'expandable', name: '', title: this.l('advanced'), icon: 'mdi:tune', schema: [
                    {
                        type: 'grid', name: '', schema: [
                            {name: 'main_label', selector: {text: {}}},
                            {name: 'sub_label', selector: {text: {}}},
                        ],
                    },
                    {
                        type: 'grid', name: '', schema: [
                            {name: 'aspect_ratio', selector: {select: {mode: 'dropdown', custom_value: true, options: [
                                {value: '16:9', label: '16:9'}, {value: '4:3', label: '4:3'}, {value: '1:1', label: '1:1'},
                                {value: 'auto', label: this.l('auto')},
                            ]}}},
                            {name: 'watchdog', selector: {number: {min: 0, max: 300, step: 1, mode: 'box', unit_of_measurement: 's'}}},
                        ],
                    },
                    {name: 'confirm_timeout', selector: {number: {min: 1, max: 15, step: 0.5, mode: 'slider', unit_of_measurement: 's'}}},
                    {name: 'poster_entity', selector: {entity: {domain: 'camera'}}},
                    {
                        type: 'grid', name: '', schema: [
                            {name: 'audio_button', selector: {boolean: {}}},
                            {name: 'muted', selector: {boolean: {}}},
                        ],
                    },
                    {name: 'language', selector: {select: {mode: 'dropdown', options: [
                        {value: 'auto', label: this.l('auto')}, {value: 'it', label: 'Italiano'}, {value: 'en', label: 'English'},
                    ]}}},
                ],
            },
            {
                type: 'expandable', name: '', title: 'go2rtc', icon: 'mdi:video-wireless', schema: [
                    {name: 'url', selector: {text: {}}},
                    {name: 'sub_url', selector: {text: {}}},
                    {name: 'server', selector: {text: {}}},
                    {name: 'mode', selector: {text: {}}},
                ],
            },
            {
                type: 'expandable', name: 'text', title: this.l('texts'), icon: 'mdi:format-text', schema:
                    ['talk', 'hang_up', 'talking', 'confirm', 'connecting', 'no_signal', 'main', 'sub']
                        .map(name => ({name, textKey: true, selector: {text: {}}})),
            },
        ];
    }

    buttonSchema() {
        return [
            {name: 'button_entity', selector: {entity: {}}},
            {
                type: 'grid', name: '', schema: [
                    {name: 'name', selector: {text: {}}},
                    {name: 'icon', selector: {icon: {}}},
                ],
            },
            {
                type: 'grid', name: '', schema: [
                    {name: 'appearance', selector: {select: {mode: 'dropdown', options: this.options(Object.keys(APPEARANCES))}}},
                    {name: 'position', selector: {select: {mode: 'dropdown', options: this.options(['left', 'right'])}}},
                ],
            },
            {name: 'confirm', selector: {boolean: {}}},
            {name: 'success_status', selector: {text: {}}},
            {name: 'tap_action', selector: {ui_action: {}}},
            {
                type: 'expandable', name: '', title: this.l('advanced'), icon: 'mdi:tune', schema: [
                    {name: 'active_icon', selector: {icon: {}}},
                    {name: 'active_states', selector: {select: {multiple: true, custom_value: true, options: COMMON_STATES}}},
                    {name: 'disabled_states', selector: {select: {multiple: true, custom_value: true, options: COMMON_STATES}}},
                    {
                        type: 'grid', name: '', schema: [
                            {name: 'background', selector: {text: {}}},
                            {name: 'color', selector: {text: {}}},
                        ],
                    },
                ],
            },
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

    addButton() {
        this.setButtons([...this.buttons, {position: 'left'}]);
    }

    removeButton(i) {
        const buttons = this.buttons;
        buttons.splice(i, 1);
        this.setButtons(buttons);
    }

    moveButton(i, delta) {
        const buttons = this.buttons;
        const j = i + delta;
        if (j < 0 || j >= buttons.length) return;
        [buttons[i], buttons[j]] = [buttons[j], buttons[i]];
        this.setButtons(buttons);
    }

    updateButton(i, value) {
        const buttons = this.buttons;
        const prev = buttons[i];
        const next = {...prev, ...value};
        // Keep a custom confirm text written in YAML while the box stays ticked.
        if (next.confirm === true && typeof prev.confirm === 'string') next.confirm = prev.confirm;
        for (const [k, v] of Object.entries(next)) {
            if (v === '' || v === undefined || v === null || (k === 'confirm' && v === false)) delete next[k];
            else if (Array.isArray(v) && !v.length) delete next[k];
        }
        if (next.appearance === 'default') delete next.appearance;
        buttons[i] = next;
        this.emit({...this._config, buttons}); // no re-render: keeps focus while typing
    }

    updateMain(value) {
        const next = {...this._config, ...value};
        const defaults = {
            fit: 'cover', controls: 'overlay', talk: true, fullscreen_button: true, audio_button: false, muted: false,
            language: 'auto', aspect_ratio: '16:9', watchdog: 20, confirm_timeout: 3,
        };
        if (isObject(next.text)) {
            next.text = Object.fromEntries(Object.entries(next.text).filter(([, v]) => typeof v === 'string' && v.trim()));
        }
        for (const [k, v] of Object.entries(next)) {
            if (v === '' || v === undefined || v === null || defaults[k] === v || (isObject(v) && !Object.keys(v).length)) delete next[k];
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
        b.addEventListener('click', onClick);
        return b;
    }

    render() {
        if (!this._config) return;
        if (!this.shadowRoot) this.attachShadow({mode: 'open'});
        const root = this.shadowRoot;
        root.innerHTML = `
<style>
    .section { margin-top: 24px; }
    h3 { margin: 0 0 8px; font-size: 16px; font-weight: 500; }
    .hint { color: var(--secondary-text-color); font-size: 13px; margin: 0 0 12px; }
    .button-box { border: 1px solid var(--divider-color, #ccc); border-radius: 12px; padding: 12px; margin-bottom: 12px; }
    .button-head { display: flex; align-items: center; gap: 4px; margin-bottom: 8px; }
    .button-head span { flex: 1; font-weight: 500; }
    .icon-btn { display: inline-grid; place-items: center; width: 36px; height: 36px; border: 0; border-radius: 50%;
        background: none; color: var(--primary-text-color); cursor: pointer; }
    .icon-btn:hover:not(:disabled) { background: var(--secondary-background-color, rgba(0,0,0,.06)); }
    .icon-btn:disabled { opacity: .3; cursor: default; }
    .add { display: inline-flex; align-items: center; gap: 8px; padding: 8px 16px; border-radius: 18px; cursor: pointer;
        border: 1px solid var(--primary-color); background: none; color: var(--primary-color); font: inherit; }
</style>
<div class="main"></div>
<div class="section">
    <h3></h3>
    <p class="hint"></p>
    <div class="list"></div>
    <button type="button" class="add"><ha-icon icon="mdi:plus"></ha-icon><span></span></button>
</div>`;
        const mainData = {
            fit: 'cover', controls: 'overlay', talk: true, fullscreen_button: true, audio_button: false, muted: false,
            language: 'auto', aspect_ratio: '16:9', watchdog: 20, confirm_timeout: 3, ...this._config,
        };
        root.querySelector('.main').appendChild(this.makeForm(mainData, this.mainSchema(), v => this.updateMain(v)));
        root.querySelector('h3').textContent = this.l('buttons');
        root.querySelector('.hint').textContent = this.l('yaml_hint');
        root.querySelector('.add span').textContent = this.l('add');
        root.querySelector('.add').addEventListener('click', () => this.addButton());

        const list = root.querySelector('.list');
        const buttons = this.buttons;
        buttons.forEach((button, i) => {
            const box = document.createElement('div');
            box.className = 'button-box';
            box.dataset.index = String(i);
            const head = document.createElement('div');
            head.className = 'button-head';
            const title = document.createElement('span');
            title.textContent = button.name || button.entity || `${this.l('button')} ${i + 1}`;
            head.append(
                title,
                this.makeIconButton('mdi:arrow-up', this.l('up'), () => this.moveButton(i, -1), i === 0),
                this.makeIconButton('mdi:arrow-down', this.l('down'), () => this.moveButton(i, 1), i === buttons.length - 1),
                this.makeIconButton('mdi:delete', this.l('remove'), () => this.removeButton(i)),
            );
            const data = {appearance: 'default', position: 'left', ...button, confirm: !!button.confirm, button_entity: button.entity};
            delete data.entity;
            box.append(head, this.makeForm(data, this.buttonSchema(), v => {
                const {button_entity: entity, ...rest} = v;
                this.updateButton(i, {...rest, entity});
            }));
            list.appendChild(box);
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
