#!/usr/bin/env node
/*
 * Intercom call simulation for citofono-card.
 *
 * Runs the real card and the real VideoRTC player in Chromium against:
 * - a fake go2rtc inside the page that answers with REAL WebRTC (a moving
 *   test picture plus a tone), and records the microphone it receives
 *   (the "backchannel" to the intercom);
 * - a fake intercom: `sensor.videocitofono_call_state` goes ringing → idle,
 *   `button.videocitofono_reject_call` ends the call, the door relays turn on;
 * - Chromium's fake microphone.
 *
 * Every scenario prints a timeline of what the user would see.
 * Set WEBRTC_REF to pin the AlexxIT/WebRTC branch/tag (default: master).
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

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<style>body{margin:0;background:#222} .popup{width:420px}</style></head><body>
<script>
  // ------------------------------------------------------------------ log
  window.__t0 = performance.now();
  window.__log = [];
  window.log = msg => window.__log.push({t: Math.round(performance.now() - window.__t0), msg});

  // ------------------------------------------------------------ fake go2rtc
  // A "camera": moving picture + tone, shared by every connection.
  const canvas = document.createElement('canvas');
  canvas.width = 320; canvas.height = 180;
  const g = canvas.getContext('2d');
  let n = 0;
  setInterval(() => {
    n++;
    g.fillStyle = '#246'; g.fillRect(0, 0, 320, 180);
    g.fillStyle = '#fc0'; g.fillRect((n * 4) % 320, 70, 40, 40);
  }, 66);
  const cameraVideo = () => canvas.captureStream(15).getVideoTracks()[0];
  let audioCtx = null;
  const cameraAudio = () => {
    audioCtx = audioCtx || new AudioContext();
    const osc = audioCtx.createOscillator();
    const dst = audioCtx.createMediaStreamDestination();
    osc.connect(dst); osc.start();
    return dst.stream.getAudioTracks()[0];
  };

  window.go2rtc = {
    sessions: 0,          // WebSocket connections opened
    backchannel: 0,       // sessions that sent a microphone to the intercom
    talkingNow: 0,        // microphones currently reaching the intercom
    busyUntil: 0,         // the intercom refuses new streams until then
    busyAfterTalkMs: 0,   // how long it stays busy after a talk session ends
    exclusive: false,     // one session at a time while talking (many intercoms)
    answerDelayMs: 150,   // network + camera latency
  };

  class FakeWebSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      this.id = ++go2rtc.sessions;
      this.pc = null;
      log('go2rtc: connection #' + this.id);
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
      }, 20);
    }
    reply(obj) {
      if (this.readyState !== 1) return;
      this.dispatchEvent(new MessageEvent('message', {data: JSON.stringify(obj)}));
    }
    async send(raw) {
      const msg = JSON.parse(raw);
      if (msg.type === 'webrtc/offer') {
        if (performance.now() < go2rtc.busyUntil || (go2rtc.exclusive && go2rtc.talkingNow)) {
          log('go2rtc: #' + this.id + ' intercom busy, stream refused');
          setTimeout(() => this.reply({type: 'error', value: 'webrtc/offer: streams: intercom busy'}), 50);
          return;
        }
        const pc = this.pc = new RTCPeerConnection();
        let mic = false;
        pc.addEventListener('track', ev => {
          if (ev.track.kind !== 'audio') return;
          mic = true;
          go2rtc.backchannel++;
          go2rtc.talkingNow++;
          log('intercom: microphone ON (#' + this.id + ')');
          const end = () => {
            if (!mic) return;
            mic = false;
            go2rtc.talkingNow--;
            log('intercom: microphone OFF (#' + this.id + ')');
            if (go2rtc.busyAfterTalkMs) go2rtc.busyUntil = performance.now() + go2rtc.busyAfterTalkMs;
          };
          // Like go2rtc: the talk session ends when its audio stops arriving.
          let packets = -1, still = 0;
          const poll = setInterval(async () => {
            const stats = await pc.getStats(ev.receiver.track).catch(() => null);
            let now = 0;
            stats?.forEach(s => { if (s.type === 'inbound-rtp') now = s.packetsReceived; });
            if (packets > 0 && now === packets) still++; else still = 0;
            packets = now;
            if (still >= 3 || pc.connectionState === 'closed') { clearInterval(poll); end(); pc.close(); }
          }, 200);
        });
        pc.addTrack(cameraVideo());
        pc.addTrack(cameraAudio());
        await pc.setRemoteDescription({type: 'offer', sdp: msg.value});
        // The offer may also ask to send audio (the microphone): accept it.
        await pc.setLocalDescription(await pc.createAnswer());
        await new Promise(r => {
          if (pc.iceGatheringState === 'complete') return r();
          pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && r());
        });
        setTimeout(() => this.reply({type: 'webrtc/answer', value: pc.localDescription.sdp}), go2rtc.answerDelayMs);
      } else if (msg.type === 'webrtc/candidate' && this.pc && msg.value) {
        this.pc.addIceCandidate({candidate: msg.value, sdpMid: '0'}).catch(() => {});
      }
      // mse / hls / mjpeg requests: not served, so WebRTC wins (like most phones).
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      // A WebRTC session outlives its signalling socket (as in go2rtc).
      setTimeout(() => this.dispatchEvent(new Event('close')), 0);
    }
  }
  FakeWebSocket.CONNECTING = 0; FakeWebSocket.OPEN = 1; FakeWebSocket.CLOSING = 2; FakeWebSocket.CLOSED = 3;
  window.WebSocket = FakeWebSocket;

  // -------------------------------------------------------- fake intercom + HA
  window.intercom = {ringTimeoutMs: 30000, rejectWorksWhen: ['ringing'], ringTID: 0};
  window.calls = [];
  const states = {
    'camera.videocitofono': {entity_id: 'camera.videocitofono', state: 'idle', attributes: {}},
    'sensor.videocitofono_call_state': {entity_id: 'sensor.videocitofono_call_state', state: 'idle', attributes: {friendly_name: 'Videocitofono Call state'}},
    'switch.videocitofono_door_1_relay': {entity_id: 'switch.videocitofono_door_1_relay', state: 'off', attributes: {friendly_name: 'Cancelletto'}},
    'switch.videocitofono_door_2_relay': {entity_id: 'switch.videocitofono_door_2_relay', state: 'off', attributes: {friendly_name: 'Portone'}},
    'button.videocitofono_reject_call': {entity_id: 'button.videocitofono_reject_call', state: 'unknown', attributes: {}},
    'button.videocitofono_answer_call': {entity_id: 'button.videocitofono_answer_call', state: 'unknown', attributes: {}},
    'button.videocitofono_hangup_call': {entity_id: 'button.videocitofono_hangup_call', state: 'unknown', attributes: {}},
  };
  const makeHass = () => ({
    language: 'it', locale: {language: 'it'},
    states: structuredClone(states),
    hassUrl: p => location.origin + p,
    callWS: async msg => {
      if (msg.type !== 'auth/sign_path') throw new Error('unexpected ' + msg.type);
      return {path: msg.path + '&authSig=test'};
    },
  });
  window.setState = (id, state) => {
    if (states[id].state === state) return;
    states[id].state = state;
    log('HA: ' + id + ' = ' + state);
    document.querySelectorAll('citofono-card').forEach(c => { c.hass = makeHass(); });
  };
  window.callState = () => states['sensor.videocitofono_call_state'].state;
  window.ring = () => {
    setState('sensor.videocitofono_call_state', 'ringing');
    clearTimeout(intercom.ringTID);
    intercom.ringTID = setTimeout(() => {
      if (callState() === 'ringing') { log('intercom: nobody answered, call ends'); setState('sensor.videocitofono_call_state', 'idle'); }
    }, intercom.ringTimeoutMs);
  };
  // What the integration's buttons do on the device.
  const service = (svc, id) => {
    calls.push(svc + ' ' + id);
    log('HA: ' + svc + ' ' + id);
    const s = callState();
    if (id === 'button.videocitofono_reject_call') {
      if (intercom.rejectWorksWhen.includes(s)) setState('sensor.videocitofono_call_state', 'idle');
      else log('intercom: reject ignored (call is ' + s + ')');
    } else if (id === 'button.videocitofono_answer_call') {
      if (s === 'ringing') { clearTimeout(intercom.ringTID); setState('sensor.videocitofono_call_state', 'answered'); }
    } else if (id === 'button.videocitofono_hangup_call') {
      if (s !== 'idle') setState('sensor.videocitofono_call_state', 'idle');
    } else if (id.startsWith('switch.')) {
      setState(id, 'on');
      setTimeout(() => setState(id, 'off'), 1500);
    }
  };
  document.addEventListener('hass-action', ev => {
    const a = ev.detail.config.tap_action;
    if (a.action === 'perform-action') {
      const ids = [].concat(a.target?.entity_id || []);
      ids.forEach(id => service(a.perform_action, id));
    }
  });

  window.mount = config => {
    document.querySelectorAll('.popup').forEach(p => p.remove());
    const popup = document.createElement('div');
    popup.className = 'popup';
    const card = document.createElement('citofono-card');
    card.setConfig(config);
    card.hass = makeHass();
    popup.appendChild(card);
    document.body.appendChild(popup);
    window.card = card;
    return true;
  };

  // ----------------------------------------------------------- what the user sees
  window.view = () => {
    const c = window.card, r = c.shadowRoot, f = r.querySelector('.frame'), v = c.video;
    const talk = r.querySelector('.talk');
    return {
      picture: !!(v.srcObject && v.videoWidth) ? 'live' : v.poster ? 'still' : 'black',
      blurred: getComputedStyle(v).filter !== 'none',
      spinner: getComputedStyle(r.querySelector('.spinner')).display !== 'none',
      live: f.classList.contains('is-live'),
      status: r.querySelector('.status').textContent,
      talk: talk.getAttribute('aria-label'),
    };
  };
  window.watchView = () => {
    let last = '';
    clearInterval(window.__watch);
    window.__watch = setInterval(() => {
      const v = window.view();
      const s = 'card: ' + v.picture + (v.blurred ? ', blurred' : '') + (v.spinner ? ', spinner' : '') + (v.status ? ', "' + v.status + '"' : '') + ', button "' + v.talk + '"';
      if (s !== last) { log(s); last = s; }
    }, 50);
  };
</script>
<script type="module">
  import '/dist/citofono-card.js';
  window.__loaded = true;
</script>
</body></html>`;

function startServer(files) {
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname === '/') {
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
        res.end();
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/* ---------------------------------------------------------------------- */

// The user's pop-up, plus the new `call:` block when `withCall` is set.
const userConfig = (withCall, extraCall = {}) => ({
    entity: 'camera.videocitofono',
    controls: 'below',
    live_position: 'hidden',
    clock: false,
    standby: 'always',
    fullscreen_button: false,
    watchdog: 20,
    ...(withCall ? {call: {
        entity: 'sensor.videocitofono_call_state',
        hangup_action: {action: 'perform-action', perform_action: 'button.press', target: {entity_id: 'button.videocitofono_reject_call'}},
        ...extraCall,
    }} : {}),
    buttons: [
        {entity: 'switch.videocitofono_door_1_relay', name: 'Cancelletto', icon: 'mdi:gate', appearance: 'warning', confirm: true, disabled_states: ['on'],
            tap_action: {action: 'perform-action', perform_action: 'switch.turn_on', target: {entity_id: 'switch.videocitofono_door_1_relay'}}},
        {entity: 'switch.videocitofono_door_2_relay', name: 'Portone', icon: 'mdi:door', appearance: 'warning', confirm: true, disabled_states: ['on'], position: 'right',
            tap_action: {action: 'perform-action', perform_action: 'switch.turn_on', target: {entity_id: 'switch.videocitofono_door_2_relay'}}},
    ],
});

const live = page => page.waitForFunction(() => window.view().picture === 'live' && window.view().live, null, {timeout: 25000});
const since = page => page.evaluate(() => performance.now());
const ms = async (page, t) => Math.round((await since(page)) - t);
const talk = page => page.locator('citofono-card >> .talk').click();
// SIM_SHOTS=<folder>: save pictures of the card at the main moments.
const shot = async (page, name) => {
    if (!process.env.SIM_SHOTS) return;
    fs.mkdirSync(process.env.SIM_SHOTS, {recursive: true});
    await page.locator('.popup').screenshot({path: path.join(process.env.SIM_SHOTS, `${name}.png`), animations: 'disabled'});
};

const scenarios = [];
const scenario = (name, fn) => scenarios.push({name, fn});

const blackDuring = (page, from) => page.evaluate(t => window.__log.filter(l => l.t >= t && /card: black/.test(l.msg)).length, from);
const logTime = page => page.evaluate(() => Math.round(performance.now() - window.__t0));

scenario('Suonano, apro la notifica, guardo e chiudo il pop-up senza rispondere', async (page, r) => {
    await page.evaluate(c => mount(c), userConfig(true));
    await page.evaluate(() => { watchView(); ring(); });
    await live(page);
    r.button = (await page.evaluate(() => view())).talk;
    assert.equal(r.button, 'Rispondi', 'while it rings, Talk reads Answer');
    await page.waitForTimeout(1500);
    await page.evaluate(() => { document.querySelector('.popup').style.display = 'none'; });
    await page.waitForTimeout(500);
    r.micEverOn = await page.evaluate(() => go2rtc.backchannel);
    assert.equal(r.micEverOn, 0, 'the microphone never opens');
    r.callState = await page.evaluate(() => callState());
    assert.equal(r.callState, 'ringing', 'closing without answering does not reject the call');
});

scenario('Suonano, premo Rispondi, parlo, premo Chiudi', async (page, r) => {
    await page.evaluate(c => mount(c), userConfig(true));
    await page.evaluate(() => { watchView(); ring(); });
    await live(page);
    await page.waitForTimeout(400);
    await shot(page, '1-suona');
    let from = await logTime(page);
    let t = await since(page);
    await talk(page);
    await page.waitForFunction(() => go2rtc.talkingNow === 1 && view().live, null, {timeout: 20000});
    r.talkReadyMs = await ms(page, t);
    r.blackWhenAnswering = await blackDuring(page, from);
    assert.equal(r.blackWhenAnswering, 0, 'the picture stays on screen while the microphone starts');
    await page.waitForTimeout(1500);
    await shot(page, '2-in-conversazione');
    from = await logTime(page);
    t = await since(page);
    await talk(page); // hang up
    await page.waitForFunction(() => go2rtc.talkingNow === 0, null, {timeout: 5000});
    r.micOffMs = await ms(page, t);
    await live(page);
    r.videoBackMs = await ms(page, t);
    r.blackWhenHangingUp = await blackDuring(page, from);
    assert.equal(r.blackWhenHangingUp, 0, 'the picture stays on screen after hanging up');
    await page.waitForTimeout(300);
    r.callStateAfter = await page.evaluate(() => callState());
    assert.equal(r.callStateAfter, 'idle', 'hanging up ends the call on the intercom');
    r.status = (await page.evaluate(() => view())).status;
    assert.equal(r.status, '', 'no stale "In conversazione"');
    await shot(page, '3-chiusa');
});

scenario('Chi suona se ne va mentre sto parlando', async (page, r) => {
    await page.evaluate(c => mount(c), userConfig(true));
    await page.evaluate(() => { watchView(); ring(); });
    await live(page);
    await talk(page);
    await page.waitForFunction(() => go2rtc.talkingNow === 1 && view().live, null, {timeout: 20000});
    const t = await since(page);
    await page.evaluate(() => setState('sensor.videocitofono_call_state', 'idle'));
    await page.waitForFunction(() => go2rtc.talkingNow === 0, null, {timeout: 5000});
    r.micOffMs = await ms(page, t);
    await live(page);
    r.button = (await page.evaluate(() => view())).talk;
    assert.equal(r.button, 'Parla');
    r.hangupSent = await page.evaluate(() => calls.length);
    assert.equal(r.hangupSent, 0, 'the call is already over: nothing is sent to the intercom');
});

scenario('Il citofono è occupato finché la sessione audio non è chiusa, più 2 s', async (page, r) => {
    await page.evaluate(c => mount(c), userConfig(true));
    await page.evaluate(() => { go2rtc.exclusive = true; go2rtc.busyAfterTalkMs = 2000; watchView(); ring(); });
    await live(page);
    await talk(page);
    await page.waitForFunction(() => go2rtc.talkingNow === 1 && view().live, null, {timeout: 20000});
    await page.waitForTimeout(1000);
    const t = await since(page);
    await talk(page);
    await live(page);
    r.videoBackMs = await ms(page, t);
    assert.ok(r.videoBackMs < 8000, 'video back within a few seconds, not after the 20 s watchdog');
});

scenario('Rispondo, poi chiudo il pop-up senza premere Chiudi', async (page, r) => {
    await page.evaluate(c => mount(c), userConfig(true));
    await page.evaluate(() => { watchView(); ring(); });
    await live(page);
    await talk(page);
    await page.waitForFunction(() => go2rtc.talkingNow === 1 && view().live, null, {timeout: 20000});
    await page.evaluate(() => { document.querySelector('.popup').style.display = 'none'; });
    await page.waitForFunction(() => go2rtc.talkingNow === 0, null, {timeout: 5000});
    r.callState = await page.evaluate(() => callState());
    assert.equal(r.callState, 'idle', 'closing the pop-up while talking ends the call');
});

scenario('Nessuno risponde: la chiamata scade da sola', async (page, r) => {
    await page.evaluate(c => mount(c), userConfig(true));
    await page.evaluate(() => { intercom.ringTimeoutMs = 1500; watchView(); ring(); });
    await live(page);
    await page.waitForFunction(() => callState() === 'idle', null, {timeout: 5000});
    await page.waitForTimeout(200);
    r.button = (await page.evaluate(() => view())).talk;
    assert.equal(r.button, 'Parla');
});

scenario('Citofono che dopo la risposta ignora "rifiuta": serve un comando di chiusura', async (page, r) => {
    // The intercom moves to "answered" when told; reject only works while ringing.
    await page.evaluate(c => mount(c), userConfig(true, {
        answer_action: {action: 'perform-action', perform_action: 'button.press', target: {entity_id: 'button.videocitofono_answer_call'}},
    }));
    await page.evaluate(() => { watchView(); ring(); });
    await live(page);
    await talk(page);
    await page.waitForFunction(() => go2rtc.talkingNow === 1 && view().live, null, {timeout: 20000});
    await page.waitForTimeout(1500);
    await talk(page);
    await page.waitForTimeout(300);
    r.withReject = await page.evaluate(() => callState());
    assert.equal(r.withReject, 'answered', 'reject is ignored once answered (this is the intercom, not the card)');
    // Same call, with the integration's hang-up command.
    await page.evaluate(c => mount(c), userConfig(true, {
        answer_action: {action: 'perform-action', perform_action: 'button.press', target: {entity_id: 'button.videocitofono_answer_call'}},
        hangup_action: {action: 'perform-action', perform_action: 'button.press', target: {entity_id: 'button.videocitofono_hangup_call'}},
    }));
    await page.evaluate(() => ring());
    await live(page);
    await talk(page);
    await page.waitForFunction(() => go2rtc.talkingNow === 1 && view().live, null, {timeout: 20000});
    await page.waitForTimeout(1500);
    await talk(page);
    await page.waitForTimeout(300);
    r.withHangup = await page.evaluate(() => callState());
    assert.equal(r.withHangup, 'idle');
});

/* ---------------------------------------------------------------------- */

async function download(name) {
    const res = await fetch(RAW + name);
    if (!res.ok) throw new Error(`Download of ${name} failed: HTTP ${res.status}`);
    return res.text();
}

(async () => {
    const only = process.argv[2];
    const videoRtc = await download('video-rtc.js');
    const server = await startServer({'/webrtc/video-rtc.js': videoRtc});
    const browser = await chromium.launch({args: [
        '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    ]});
    let failed = 0;
    for (const s of scenarios) {
        if (only && !s.name.includes(only)) continue;
        const context = await browser.newContext({permissions: ['microphone']});
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e));
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        await page.waitForFunction(() => window.__loaded === true);
        const result = {};
        let error = null;
        try {
            await s.fn(page, result);
        } catch (e) {
            error = e;
        }
        if (errors.length) error = error || errors[0];
        const log = await page.evaluate(() => window.__log);
        console.log(`\n${error ? '✗' : '✓'} ${s.name}`);
        for (const l of log) console.log(`  ${String(l.t).padStart(6)} ms  ${l.msg}`);
        console.log('  result:', JSON.stringify(result));
        if (error) {
            failed++;
            console.log('  ERROR:', String(error.stack || error).split('\n').slice(0, 3).join('\n    '));
        }
        await context.close();
    }
    await browser.close();
    server.close();
    if (failed) {
        console.log(`\n${failed} scenario(s) failed`);
        process.exit(1);
    }
    console.log('\nAll scenarios passed');
})().catch(e => {
    console.error(e);
    process.exit(1);
});
