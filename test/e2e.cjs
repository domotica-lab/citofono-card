#!/usr/bin/env node
/*
 * End-to-end tests for citofono-card.
 *
 * - Downloads the VideoRTC player from AlexxIT/WebRTC at test time (it is not
 *   part of this repository). Set WEBRTC_REF to pin a branch/tag (default: master).
 * - Serves the card plus /webrtc/* from a local HTTP server.
 * - Uses a fake `hass` whose callWS records every path sent to auth/sign_path,
 *   and a fake WebSocket that records every /api/webrtc/ws connection.
 */
'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const CARD = path.join(ROOT, 'dist', 'citofono-card.js');
const WEBRTC_REF = process.env.WEBRTC_REF || 'master';
const RAW = `https://raw.githubusercontent.com/AlexxIT/WebRTC/${WEBRTC_REF}/custom_components/webrtc/www/`;

async function download(name) {
    const res = await fetch(RAW + name);
    if (!res.ok) throw new Error(`Download of ${name} failed: HTTP ${res.status}`);
    return res.text();
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>
  // ---- fake WebSocket: records connections to /api/webrtc/ws ----
  window.__ws = [];
  class FakeWebSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      window.__ws.push(this);
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
      }, 10);
    }
    send(data) { this.sent.push(data); }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      setTimeout(() => this.dispatchEvent(new Event('close')), 0);
    }
  }
  FakeWebSocket.CONNECTING = 0; FakeWebSocket.OPEN = 1; FakeWebSocket.CLOSING = 2; FakeWebSocket.CLOSED = 3;
  window.WebSocket = FakeWebSocket;

  // ---- fake hass ----
  window.__signed = [];
  window.__actions = [];
  document.addEventListener('hass-action', ev => window.__actions.push(ev.detail));
  window.makeHass = states => ({
    language: 'en',
    locale: {language: 'en'},
    states,
    hassUrl: p => location.origin + p,
    callWS: async msg => {
      if (msg.type !== 'auth/sign_path') throw new Error('unexpected ' + msg.type);
      window.__signed.push(msg.path);
      return {path: msg.path + (msg.path.includes('?') ? '&' : '?') + 'authSig=test'};
    },
  });
</script>
<script type="module">
  import '/dist/citofono-card.js';
  window.__loaded = true;
</script>
</body></html>`;

function startServer(files) {
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname === '/' || url.pathname === '/index.html') {
            res.writeHead(200, {'content-type': 'text/html'});
            return res.end(PAGE);
        }
        if (url.pathname === '/dist/citofono-card.js') {
            res.writeHead(200, {'content-type': 'application/javascript'});
            return res.end(fs.readFileSync(CARD));
        }
        if (Object.prototype.hasOwnProperty.call(files, url.pathname)) {
            res.writeHead(200, {'content-type': 'application/javascript'});
            return res.end(files[url.pathname]);
        }
        res.writeHead(404);
        res.end('not found');
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const STATES = {
    'camera.citofono': {entity_id: 'camera.citofono', state: 'idle', attributes: {friendly_name: 'Citofono', entity_picture: '/api/camera_proxy/camera.citofono?token=x'}},
    'camera.citofono_sub': {entity_id: 'camera.citofono_sub', state: 'idle', attributes: {}},
    'lock.portone': {entity_id: 'lock.portone', state: 'locked', attributes: {friendly_name: 'Portone'}},
    'light.ingresso': {entity_id: 'light.ingresso', state: 'on', attributes: {friendly_name: 'Luce ingresso'}},
    'cover.cancello': {entity_id: 'cover.cancello', state: 'unavailable', attributes: {friendly_name: 'Cancello'}},
    'button.apri': {entity_id: 'button.apri', state: '2026-01-01T00:00:00', attributes: {friendly_name: 'Apri'}},
};

async function mountCard(page, config, states = STATES) {
    await page.waitForFunction(() => window.__loaded === true);
    await page.evaluate(({config, states}) => {
        document.querySelectorAll('citofono-card').forEach(el => el.remove());
        window.__signed.length = 0;
        window.__ws.length = 0;
        window.__actions.length = 0;
        const card = document.createElement('citofono-card');
        card.setConfig(config);
        card.hass = window.makeHass(states);
        document.body.appendChild(card);
        window.card = card;
    }, {config, states});
    await page.waitForFunction(() => window.card.shadowRoot !== null);
}

const btn = (page, i) => `citofono-card >> [data-button="b${i}"]`;

const tests = [];
const test = (name, fn) => tests.push({name, fn});

/* ---------------------------------------------------------------------- */

test('signs /api/webrtc/ws with entity= and connects with the signed URL', async page => {
    await mountCard(page, {entity: 'camera.citofono'});
    await page.waitForFunction(() => window.__ws.length > 0);
    const {signed, ws} = await page.evaluate(() => ({signed: [...window.__signed], ws: window.__ws.map(w => w.url)}));
    assert.equal(signed[0], '/api/webrtc/ws?entity=camera.citofono');
    assert.ok(signed.every(p => p.includes('entity=')), 'every signed path carries entity=');
    assert.match(ws[0], /^ws:\/\/127\.0\.0\.1:\d+\/api\/webrtc\/ws\?entity=camera\.citofono&authSig=test$/);
});

test('signs url= and server= when no entity is set', async page => {
    await mountCard(page, {url: 'citofono', server: 'http://192.168.1.2:1984/'});
    await page.waitForFunction(() => window.__signed.length > 0);
    const signed = await page.evaluate(() => window.__signed[0]);
    assert.equal(signed, '/api/webrtc/ws?url=citofono&server=http%3A%2F%2F192.168.1.2%3A1984%2F');
});

test('Main/Sub switch signs sub_entity', async page => {
    await page.evaluate(() => localStorage.clear());
    await mountCard(page, {entity: 'camera.citofono', sub_entity: 'camera.citofono_sub'});
    await page.waitForFunction(() => window.__ws.length > 0);
    await page.locator('citofono-card >> .stream').click();
    await page.waitForFunction(() => window.__signed.some(p => p.includes('camera.citofono_sub')));
    const signed = await page.evaluate(() => [...window.__signed]);
    assert.equal(signed.at(-1), '/api/webrtc/ws?entity=camera.citofono_sub');
    assert.equal(await page.locator('citofono-card >> .stream-label').textContent(), 'Sub');
    // Preference is remembered.
    await mountCard(page, {entity: 'camera.citofono', sub_entity: 'camera.citofono_sub'});
    await page.waitForFunction(() => window.__signed.length > 0);
    assert.equal(await page.evaluate(() => window.__signed[0]), '/api/webrtc/ws?entity=camera.citofono_sub');
    await page.evaluate(() => localStorage.clear());
});

test('Main/Sub switch signs sub_url', async page => {
    await page.evaluate(() => localStorage.clear());
    await mountCard(page, {entity: 'camera.citofono', sub_url: 'citofono_sub'});
    await page.waitForFunction(() => window.__ws.length > 0);
    await page.locator('citofono-card >> .stream').click();
    await page.waitForFunction(() => window.__signed.some(p => p.includes('url=citofono_sub')));
    await page.evaluate(() => localStorage.clear());
});

test('confirm needs a double tap and emits exactly one hass-action', async page => {
    await mountCard(page, {
        entity: 'camera.citofono',
        confirm_timeout: 2,
        buttons: [{entity: 'lock.portone', confirm: true, tap_action: {action: 'perform-action', perform_action: 'lock.open', target: {entity_id: 'lock.portone'}}}],
    });
    const b = page.locator(btn(page, 0));
    await b.click();
    assert.equal(await page.evaluate(() => window.__actions.length), 0, 'first tap only arms');
    assert.ok(await b.evaluate(el => el.classList.contains('confirming')));
    // The confirming button pulses: force the click instead of waiting for it to settle.
    await b.click({force: true});
    await b.click({force: true}); // within cooldown: ignored
    await b.click({force: true});
    const actions = await page.evaluate(() => window.__actions);
    assert.equal(actions.length, 1, 'exactly one hass-action');
    assert.deepEqual(actions[0], {
        action: 'tap',
        config: {entity: 'lock.portone', tap_action: {action: 'perform-action', perform_action: 'lock.open', target: {entity_id: 'lock.portone'}}},
    });
    assert.ok(!(await b.evaluate(el => el.classList.contains('confirming'))));
});

test('confirm expires after confirm_timeout', async page => {
    await mountCard(page, {entity: 'camera.citofono', confirm_timeout: 0.5, buttons: [{entity: 'lock.portone', confirm: 'Sicuro?'}]});
    const b = page.locator(btn(page, 0));
    await b.click();
    assert.equal(await page.locator('citofono-card >> .status').textContent(), 'Sicuro?');
    await page.waitForTimeout(800);
    await b.click(); // arms again instead of firing
    assert.equal(await page.evaluate(() => window.__actions.length), 0);
});

test('buttons without confirm fire once per tap with default actions', async page => {
    await mountCard(page, {entity: 'camera.citofono', buttons: ['light.ingresso', 'button.apri']});
    await page.locator(btn(page, 0)).click();
    await page.locator(btn(page, 1)).click();
    const actions = await page.evaluate(() => window.__actions.map(a => a.config));
    assert.deepEqual(actions, [
        {entity: 'light.ingresso', tap_action: {action: 'toggle'}},
        {entity: 'button.apri', tap_action: {action: 'perform-action', perform_action: 'button.press', target: {entity_id: 'button.apri'}}},
    ]);
});

test('buttons are active or disabled according to state', async page => {
    await mountCard(page, {
        entity: 'camera.citofono',
        buttons: [
            'light.ingresso',
            'lock.portone',
            'cover.cancello',
            'switch.missing',
            {entity: 'lock.portone', active_states: ['locked']},
            {entity: 'lock.portone', disabled_states: ['locked']},
        ],
    });
    const info = i => page.locator(btn(page, i)).evaluate(el => ({active: el.classList.contains('active'), disabled: el.disabled}));
    assert.deepEqual(await info(0), {active: true, disabled: false}, 'light on → active');
    assert.deepEqual(await info(1), {active: false, disabled: false}, 'lock locked → idle');
    assert.deepEqual(await info(2), {active: false, disabled: true}, 'unavailable → disabled');
    assert.deepEqual(await info(3), {active: false, disabled: true}, 'missing entity → disabled');
    assert.deepEqual(await info(4), {active: true, disabled: false}, 'custom active_states');
    assert.deepEqual(await info(5), {active: false, disabled: true}, 'disabled_states');

    // State changes are reflected.
    await page.evaluate(() => {
        const s = structuredClone(window.card.hass.states);
        s['light.ingresso'].state = 'off';
        s['lock.portone'].state = 'unlocked';
        s['cover.cancello'].state = 'closed';
        window.card.hass = window.makeHass(s);
    });
    assert.deepEqual(await info(0), {active: false, disabled: false});
    assert.deepEqual(await info(1), {active: true, disabled: false});
    assert.deepEqual(await info(2), {active: false, disabled: false});

    // Disabled buttons never emit actions.
    await page.locator(btn(page, 3)).click({force: true});
    assert.equal(await page.evaluate(() => window.__actions.length), 0);
});

test('watchdog reconnects (and re-signs) when no video arrives', async page => {
    await mountCard(page, {entity: 'camera.citofono', watchdog: 5});
    await page.waitForFunction(() => window.__signed.length === 1);
    await page.waitForFunction(() => window.__signed.length >= 2, null, {timeout: 9000});
    const signed = await page.evaluate(() => [...window.__signed]);
    assert.ok(signed.every(p => p === '/api/webrtc/ws?entity=camera.citofono'));
});

test('success_status, appearance and buttons without entity', async page => {
    await mountCard(page, {
        entity: 'camera.citofono',
        talk: false,
        buttons: [{
            name: 'Cancelletto',
            icon: 'mdi:door-open',
            appearance: 'warning',
            success_status: 'Apertura cancelletto…',
            tap_action: {action: 'perform-action', perform_action: 'switch.toggle', target: {entity_id: 'switch.cancelletto'}},
        }],
    });
    const b = page.locator(btn(page, 0));
    assert.equal(await b.evaluate(el => el.disabled), false, 'no entity → always enabled');
    assert.equal(await b.evaluate(el => el.style.getPropertyValue('--btn-accent')), '#f5a623');
    assert.ok(await b.evaluate(el => el.classList.contains('tinted')));
    assert.equal(await page.locator('citofono-card >> .left .label').textContent(), 'Cancelletto', 'name under the button');
    assert.equal(await page.locator('citofono-card >> .talk').isHidden(), true, 'talk: false hides Talk');
    await b.click();
    assert.equal(await page.locator('citofono-card >> .status').textContent(), 'Apertura cancelletto…');
    assert.equal(await page.evaluate(() => window.__actions.length), 1);
    assert.ok(await b.evaluate(el => el.classList.contains('done')), 'tick after the tap');
});

test('controls: below puts the buttons under the video', async page => {
    await page.setViewportSize({width: 600, height: 800});
    await mountCard(page, {entity: 'camera.citofono', controls: 'below', fit: 'contain', buttons: ['light.ingresso']});
    const box = await page.evaluate(() => {
        const r = s => window.card.shadowRoot.querySelector(s).getBoundingClientRect();
        return {stageBottom: r('.stage').bottom, controlsTop: r('.controls').top};
    });
    assert.ok(box.controlsTop >= box.stageBottom - 1, JSON.stringify(box));
    await mountCard(page, {entity: 'camera.citofono', buttons: ['light.ingresso']});
    const overlay = await page.evaluate(() => {
        const r = s => window.card.shadowRoot.querySelector(s).getBoundingClientRect();
        return {stageBottom: r('.stage').bottom, controlsBottom: r('.controls').bottom};
    });
    assert.ok(Math.abs(overlay.controlsBottom - overlay.stageBottom) < 1, JSON.stringify(overlay));
});

test('no mute button by default, full screen in the bottom-right corner', async page => {
    await page.setViewportSize({width: 600, height: 800});
    await mountCard(page, {entity: 'camera.citofono', controls: 'below'});
    assert.equal(await page.locator('citofono-card >> .audio').isHidden(), true, 'audio button hidden by default');
    const pos = await page.evaluate(() => {
        const r = s => window.card.shadowRoot.querySelector(s).getBoundingClientRect();
        return {stage: r('.stage').toJSON(), fs: r('.fullscreen').toJSON()};
    });
    assert.ok(pos.fs.width > 0, 'full screen button visible');
    assert.ok(pos.fs.right <= pos.stage.right && pos.stage.right - pos.fs.right < 30, JSON.stringify(pos));
    assert.ok(pos.fs.bottom <= pos.stage.bottom && pos.stage.bottom - pos.fs.bottom < 30, JSON.stringify(pos));
    await mountCard(page, {entity: 'camera.citofono', audio_button: true});
    assert.equal(await page.locator('citofono-card >> .audio').isVisible(), true, 'audio_button: true shows it');
});

test('visual editor: compact button list, presets, simple "what it controls"', async page => {
    const result = await page.evaluate(() => {
        const ed = document.createElement('citofono-card-editor');
        document.body.appendChild(ed);
        const events = [];
        ed.addEventListener('config-changed', ev => events.push(ev.detail.config));
        ed.hass = window.makeHass({});
        ed.setConfig({type: 'custom:citofono-card', entity: 'camera.citofono', buttons: [
            'light.ingresso',
            {name: 'Cancelletto', icon: 'mdi:door-open', tap_action: {action: 'perform-action', perform_action: 'switch.toggle', target: {entity_id: 'switch.a'}}},
        ]});
        const root = ed.shadowRoot;
        const forms = () => root.querySelectorAll('.button-box ha-form').length;
        const closed = forms();
        const summary = root.querySelectorAll('.bsub')[1].textContent;
        // Open the second button: only one form shown.
        root.querySelectorAll('.button-head')[1].click();
        const opened = forms();
        const form = root.querySelector('.button-box.open ha-form');
        const shown = form.data.control_entity;
        // Change what it controls: the action target follows, no entity added.
        form.dispatchEvent(new CustomEvent('value-changed', {detail: {value: {...form.data, control_entity: 'switch.b'}}}));
        const retarget = events.at(-1).buttons[1];
        // Echo from Home Assistant must not rebuild the editor.
        const formRef = root.querySelector('.button-box.open ha-form');
        ed.setConfig(events.at(-1));
        const kept = root.querySelector('.button-box.open ha-form') === formRef;
        // Preset: door button, opened for editing.
        root.querySelector('[data-preset="add_door"]').click();
        const door = events.at(-1).buttons[2];
        const openIndex = root.querySelector('.button-box.open').dataset.index;
        const newForm = root.querySelector('.button-box.open ha-form');
        newForm.dispatchEvent(new CustomEvent('value-changed', {detail: {value: {...newForm.data, control_entity: 'switch.cancello'}}}));
        const doorSet = events.at(-1).buttons[2];
        // Generic add.
        root.querySelector('.add').click();
        const generic = events.at(-1).buttons[3];
        // Move the door up, then delete the first button.
        root.querySelectorAll('.button-box')[2].querySelector('[aria-label="Move up"]').click();
        const moved = events.at(-1).buttons.map(b => b.name || b.entity || b);
        root.querySelectorAll('.button-box')[0].querySelector('[aria-label="Remove"]').click();
        const final = events.at(-1).buttons.length;
        // Main form: default values are not written to YAML.
        root.querySelector('.main ha-form').dispatchEvent(new CustomEvent('value-changed', {detail: {value: {
            ...events.at(-1), controls: 'below', talk: true, fit: 'cover', live_position: 'top_center', always_on: false,
        }}}));
        const main = events.at(-1);
        ed.remove();
        return {closed, summary, opened, shown, retarget, kept, door, openIndex, doorSet, generic, moved, final, main};
    });
    assert.equal(result.closed, 0, 'buttons start folded');
    assert.match(result.summary, /switch\.a/);
    assert.equal(result.opened, 1);
    assert.equal(result.shown, 'switch.a', 'target of the action shown as what it controls');
    assert.deepEqual(result.retarget, {name: 'Cancelletto', icon: 'mdi:door-open', position: 'left',
        tap_action: {action: 'perform-action', perform_action: 'switch.toggle', target: {entity_id: 'switch.b'}}});
    assert.ok(result.kept, 'echoed config does not re-render');
    assert.deepEqual(result.door, {position: 'left', name: 'Open', icon: 'mdi:door-open', appearance: 'warning', confirm: true});
    assert.equal(result.openIndex, '2', 'new button opened');
    assert.equal(result.doorSet.entity, 'switch.cancello');
    assert.deepEqual(result.generic, {position: 'left'});
    assert.deepEqual(result.moved, ['light.ingresso', 'Open', 'Cancelletto', {position: 'left'}]);
    assert.equal(result.final, 3);
    assert.equal(result.main.controls, 'below');
    assert.equal(result.main.live_position, 'top_center');
    assert.ok(!('talk' in result.main) && !('fit' in result.main) && !('standby' in result.main), JSON.stringify(result.main));
    // A just-added empty button does not break the card.
    await mountCard(page, {entity: 'camera.citofono', buttons: [{position: 'left'}, 'light.ingresso']});
    assert.equal(await page.evaluate(() => window.card.shadowRoot.querySelectorAll('.left .action').length), 1);
});

test('streams only while visible (closed pop-up does not connect)', async page => {
    await page.waitForFunction(() => window.__loaded === true);
    await page.evaluate(() => {
        document.querySelectorAll('citofono-card, .popup').forEach(el => el.remove());
        window.__signed.length = 0;
        window.__ws.length = 0;
        const popup = document.createElement('div');
        popup.className = 'popup';
        popup.style.display = 'none';
        const card = document.createElement('citofono-card');
        card.setConfig({entity: 'camera.citofono', standby: 0.3});
        card.hass = window.makeHass({});
        popup.appendChild(card);
        document.body.appendChild(popup);
        window.card = card;
    });
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => window.__signed.length), 0, 'hidden card must not connect');
    await page.evaluate(() => { document.querySelector('.popup').style.display = 'block'; });
    await page.waitForFunction(() => window.__ws.length === 1);
    // Close the pop-up: the stream stops after DISCONNECT_TIMEOUT.
    await page.evaluate(() => { document.querySelector('.popup').style.display = 'none'; });
    await page.waitForFunction(() => window.__ws[0].readyState === 3 && !window.card.ws && !window.card.pc);
    // Reopen: connects again.
    await page.evaluate(() => { document.querySelector('.popup').style.display = 'block'; });
    await page.waitForFunction(() => window.__ws.length === 2);
    await page.evaluate(() => document.querySelector('.popup').remove());
});

test('sound: forced mute is lifted at the first tap, audio button follows the real state', async page => {
    await mountCard(page, {entity: 'camera.citofono', audio_button: true, buttons: ['light.ingresso']});
    const state = () => page.evaluate(() => ({
        muted: window.card.video.muted,
        icon: window.card.shadowRoot.querySelector('.audio ha-icon').getAttribute('icon'),
    }));
    await page.waitForFunction(() => window.card.inView === true);
    await page.waitForTimeout(100);
    // Simulate the browser muting autoplay.
    await page.evaluate(() => { window.card.video.muted = true; window.card.armUnmuteOnGesture(); });
    await page.waitForTimeout(50);
    assert.deepEqual(await state(), {muted: true, icon: 'mdi:volume-off'}, 'icon shows the forced mute');
    await page.mouse.click(5, 5); // any tap on the page
    assert.deepEqual(await state(), {muted: false, icon: 'mdi:volume-high'});
    // The audio button still toggles normally.
    await page.locator('citofono-card >> .audio').click();
    assert.deepEqual(await state(), {muted: true, icon: 'mdi:volume-off'});
    await page.mouse.click(5, 5); // user chose mute: a tap must not unmute
    assert.equal((await state()).muted, true);
    await page.locator('citofono-card >> .audio').click();
    assert.equal((await state()).muted, false);
});

test('pop-up: muted at once when closed, reopening within standby does not reconnect', async page => {
    await page.waitForFunction(() => window.__loaded === true);
    await page.evaluate(() => {
        document.querySelectorAll('citofono-card, .popup').forEach(el => el.remove());
        window.__signed.length = 0;
        window.__ws.length = 0;
        const popup = document.createElement('div');
        popup.className = 'popup';
        const card = document.createElement('citofono-card');
        card.setConfig({entity: 'camera.citofono', standby: 30});
        card.hass = window.makeHass({});
        popup.appendChild(card);
        document.body.appendChild(popup);
        window.card = card;
    });
    await page.waitForFunction(() => window.__ws.length === 1 && window.card.audible);
    await page.mouse.click(5, 5); // user gesture
    await page.waitForFunction(() => !window.card.video.muted);
    // Slide the pop-up mostly out of the screen: sound off before it is fully gone.
    await page.evaluate(() => { document.querySelector('.popup').style.transform = 'translateY(85vh)'; });
    await page.waitForFunction(() => window.card.video.muted && window.card.inView);
    await page.evaluate(() => { document.querySelector('.popup').style.display = 'none'; });
    await page.waitForFunction(() => !window.card.inView);
    await page.mouse.click(5, 5); // a tap elsewhere must not bring the sound back
    assert.equal(await page.evaluate(() => window.card.video.muted), true);
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => window.__ws[0].readyState), 1, 'stream kept in standby');
    await page.evaluate(() => { const p = document.querySelector('.popup'); p.style.display = 'block'; p.style.transform = ''; });
    await page.waitForFunction(() => !window.card.video.muted);
    assert.equal(await page.evaluate(() => window.__ws.length), 1, 'no new connection on reopen');
    await page.evaluate(() => document.querySelector('.popup').remove());
});

test('standby: always connects even while hidden', async page => {
    await page.waitForFunction(() => window.__loaded === true);
    await page.evaluate(() => {
        document.querySelectorAll('citofono-card, .popup').forEach(el => el.remove());
        window.__ws.length = 0;
        const popup = document.createElement('div');
        popup.className = 'popup';
        popup.style.display = 'none';
        const card = document.createElement('citofono-card');
        card.setConfig({entity: 'camera.citofono', standby: 'always'});
        card.hass = window.makeHass({});
        popup.appendChild(card);
        document.body.appendChild(popup);
        window.card = card;
    });
    await page.waitForFunction(() => window.__ws.length === 1);
    assert.equal(await page.evaluate(() => window.card.video.muted), true, 'hidden → muted');
    await page.evaluate(() => document.querySelector('.popup').remove());
});

test('buttons on the video (video_left / video_right)', async page => {
    await page.setViewportSize({width: 600, height: 800});
    await mountCard(page, {entity: 'camera.citofono', controls: 'below', talk: false, buttons: [
        {name: 'Sinistra', icon: 'mdi:chevron-left', position: 'video_left', tap_action: {action: 'none'}},
        {name: 'Destra', icon: 'mdi:chevron-right', position: 'video_right', tap_action: {action: 'none'}},
    ]});
    const r = await page.evaluate(() => {
        const q = s => window.card.shadowRoot.querySelector(s).getBoundingClientRect().toJSON();
        return {stage: q('.stage'), l: q('[data-button="b0"]'), r: q('[data-button="b1"]'),
            controls: getComputedStyle(window.card.shadowRoot.querySelector('.controls')).display};
    });
    assert.ok(r.l.left - r.stage.left < 20 && r.l.top > r.stage.top && r.l.bottom < r.stage.bottom, JSON.stringify(r));
    assert.ok(r.stage.right - r.r.right < 20, JSON.stringify(r));
    assert.equal(r.controls, 'none', 'empty panel hidden');
});

test('live_position and clock_position move the LIVE badge and the clock', async page => {
    await page.setViewportSize({width: 600, height: 800});
    await mountCard(page, {entity: 'camera.citofono', controls: 'below', live_position: 'bottom_left', clock_position: 'bottom_left', audio_button: true});
    const parent = await page.evaluate(() => {
        const r = window.card.shadowRoot;
        return [...r.querySelector('.corner.bl').children].map(e => e.className.split(' ')[0]);
    });
    assert.deepEqual(parent, ['live', 'clock', 'tool'], 'LIVE, clock, then the audio button');
    await mountCard(page, {entity: 'camera.citofono', controls: 'below', live_position: 'top_center', buttons: [{name: 'X', tap_action: {action: 'none'}, success_status: 'Ok'}]});
    await page.evaluate(() => { window.card.playingSince = Date.now(); window.card.updateLive(); });
    await page.locator('citofono-card >> [data-button="b0"]').click();
    const c = await page.evaluate(() => {
        const r = s => window.card.shadowRoot.querySelector(s).getBoundingClientRect();
        const st = r('.stage'), live = r('.live'), status = r('.status');
        return {centre: Math.abs((live.left + live.right) / 2 - (st.left + st.right) / 2), overlap: status.top < live.bottom};
    });
    assert.ok(c.centre < 2, JSON.stringify(c));
    assert.equal(c.overlap, false, 'message below the centred LIVE badge');
    await mountCard(page, {entity: 'camera.citofono', live_position: 'hidden', clock_position: 'hidden'});
    const info = await page.evaluate(() => ({nolive: window.card.shadowRoot.querySelector('.frame').classList.contains('nolive'), clock: window.card.config.clock}));
    assert.deepEqual(info, {nolive: true, clock: false});
    const bad = await page.evaluate(() => { try { window.card.setConfig({entity: 'camera.x', live_position: 'middle'}); return null; } catch (e) { return e.message; } });
    assert.ok(bad);
});

test('muted: true starts muted and stays muted', async page => {
    await mountCard(page, {entity: 'camera.citofono', muted: true});
    await page.mouse.click(5, 5);
    assert.equal(await page.evaluate(() => window.card.video.muted), true);
});

test('texts can be overridden with text:', async page => {
    await mountCard(page, {entity: 'camera.citofono', text: {talk: 'Rispondi'}, sub_entity: 'camera.citofono_sub', main_label: 'HD'});
    assert.equal(await page.locator('citofono-card >> .talk').getAttribute('aria-label'), 'Rispondi');
    assert.equal(await page.locator('citofono-card >> .stream-label').textContent(), 'HD');
});

test('call: Talk reads Answer while ringing, hang up runs hangup_action once', async page => {
    const states = {...STATES, 'sensor.call': {entity_id: 'sensor.call', state: 'ringing', attributes: {}}};
    const hangup = {action: 'perform-action', perform_action: 'button.press', target: {entity_id: 'button.reject'}};
    await mountCard(page, {entity: 'camera.citofono', call: {entity: 'sensor.call', hangup_action: hangup}}, states);
    const label = () => page.locator('citofono-card >> .talk').getAttribute('aria-label');
    assert.equal(await label(), 'Answer');
    assert.ok(await page.locator('citofono-card >> .talk').evaluate(el => el.classList.contains('ringing')));
    // The call ends by itself: back to Talk, nothing sent.
    await page.evaluate(() => {
        const s = structuredClone(window.card.hass.states);
        s['sensor.call'].state = 'idle';
        window.card.hass = window.makeHass(s);
    });
    assert.equal(await label(), 'Talk');
    // Hanging up while a call is on runs hangup_action.
    await page.evaluate(() => {
        const s = structuredClone(window.card.hass.states);
        s['sensor.call'].state = 'ringing';
        window.card.hass = window.makeHass(s);
        window.card.setTalking(true);
        window.card.endTalk(true);
    });
    const actions = await page.evaluate(() => window.__actions.map(a => a.config));
    assert.deepEqual(actions, [{entity: 'sensor.call', tap_action: hangup}]);
    // The call ending while talking closes the microphone without sending anything.
    await page.evaluate(() => {
        window.__actions.length = 0;
        window.card.setTalking(true);
        const s = structuredClone(window.card.hass.states);
        s['sensor.call'].state = 'idle';
        window.card.hass = window.makeHass(s);
    });
    assert.equal(await page.evaluate(() => window.card.talking), false);
    assert.equal(await page.evaluate(() => window.__actions.length), 0);
    assert.equal(await page.locator('citofono-card >> .status').textContent(), 'Call ended');
});

test('call: visual editor writes call.entity and call.hangup_action', async page => {
    const out = await page.evaluate(() => {
        const ed = document.createElement('citofono-card-editor');
        document.body.appendChild(ed);
        const events = [];
        ed.addEventListener('config-changed', ev => events.push(ev.detail.config));
        ed.hass = window.makeHass({});
        ed.setConfig({type: 'custom:citofono-card', entity: 'camera.citofono'});
        const form = ed.shadowRoot.querySelector('.main ha-form');
        const hangup = {action: 'perform-action', perform_action: 'button.press', target: {entity_id: 'button.reject'}};
        form.dispatchEvent(new CustomEvent('value-changed', {detail: {value: {...form.data, call_entity: 'sensor.call', hangup_action: hangup}}}));
        const set = events.at(-1);
        form.dispatchEvent(new CustomEvent('value-changed', {detail: {value: {...form.data, call_entity: '', hangup_action: undefined}}}));
        const cleared = events.at(-1);
        ed.remove();
        return {set, cleared};
    });
    assert.deepEqual(out.set.call, {entity: 'sensor.call', hangup_action: {action: 'perform-action', perform_action: 'button.press', target: {entity_id: 'button.reject'}}});
    assert.ok(!('call_entity' in out.set) && !('hangup_action' in out.set), JSON.stringify(out.set));
    assert.ok(!('call' in out.cleared), JSON.stringify(out.cleared));
});

test('invalid configuration is rejected', async page => {
    const errors = await page.evaluate(() => {
        const card = document.createElement('citofono-card');
        const bad = [{}, {entity: 'light.x'}, {entity: 'camera.x', buttons: [{entity: 'not-an-entity'}]}, {entity: 'camera.x', watchdog: -1},
            {entity: 'camera.x', controls: 'top'}, {entity: 'camera.x', buttons: [{entity: 'light.x', appearance: 'pink'}]},
            {entity: 'camera.x', call: 'sensor.x'}, {entity: 'camera.x', call: {entity: 'nope'}},
            {entity: 'camera.x', call: {entity: 'sensor.x', hangup_action: 'button.x'}}];
        return bad.map(c => {
            try { card.setConfig(c); return null; } catch (e) { return e.message; }
        });
    });
    assert.ok(errors.every(Boolean), JSON.stringify(errors));
});

/* ---------------------------------------------------------------------- */

async function runSuite(browser, label, files, suite) {
    const server = await startServer(files);
    const base = `http://127.0.0.1:${server.address().port}/`;
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e));
    await page.goto(base);
    let failed = 0;
    for (const t of suite) {
        try {
            await t.fn(page);
            console.log(`  ✓ [${label}] ${t.name}`);
        } catch (e) {
            failed++;
            console.log(`  ✗ [${label}] ${t.name}\n    ${String(e.stack || e).split('\n').join('\n    ')}`);
        }
    }
    if (pageErrors.length) {
        failed++;
        console.log(`  ✗ [${label}] uncaught page errors:\n    ${pageErrors.map(String).join('\n    ')}`);
    }
    await context.close();
    server.close();
    return failed;
}

(async () => {
    console.log(`Downloading VideoRTC from AlexxIT/WebRTC@${WEBRTC_REF}`);
    const [videoRtc, ptz, camera] = await Promise.all(['video-rtc.js', 'digital-ptz.js', 'webrtc-camera.js'].map(download));
    // WebRTC Camera <= 3.6.x serves video-rtc.js as its own module;
    // >= 3.7.0 serves one bundle at /webrtc/webrtc-camera.js.
    const legacy = {'/webrtc/video-rtc.js': videoRtc};
    const bundled = {'/webrtc/webrtc-camera.js': [ptz, videoRtc, camera].join('\n')};

    const browser = await chromium.launch();
    let failed = 0;
    failed += await runSuite(browser, 'video-rtc.js', legacy, tests);
    failed += await runSuite(browser, 'bundle', bundled, tests.slice(0, 1));
    failed += await runSuite(browser, 'missing', {}, [{
        name: 'shows an error when WebRTC Camera is missing',
        fn: async page => {
            await page.waitForFunction(() => window.__loaded === true);
            const text = await page.evaluate(() => {
                const card = document.createElement('citofono-card');
                card.setConfig({entity: 'camera.citofono'});
                card.hass = window.makeHass({});
                document.body.appendChild(card);
                return card.shadowRoot.textContent;
            });
            assert.match(text, /WebRTC Camera/);
        },
    }]);
    await browser.close();
    if (failed) {
        console.log(`\n${failed} failure(s)`);
        process.exit(1);
    }
    console.log('\nAll tests passed');
})().catch(e => {
    console.error(e);
    process.exit(1);
});
