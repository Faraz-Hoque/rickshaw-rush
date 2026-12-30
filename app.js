/* ------------------------------------------------------------------ *
 * Rickshaw Rush, in first person.
 *
 * app.js holds the rules, controls, sound and interface. street.js
 * builds and draws the 3D street. Distances are metres; the rider stays
 * at z = 0 and everything else moves toward them.
 * ------------------------------------------------------------------ */
(() => {
'use strict';

/** Shorthand for document.getElementById. */
const $ = id => document.getElementById(id);
const canvas = $('stage');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** Tuning. Speeds are metres per second. */
const START_SPEED = 14;
const TOP_SPEED = 30;
const SPEED_GAIN = .16;      // added every second
const GRAVITY = 18;
const JUMP = 7.2;            // peaks at about 1.4 m, twice what a barricade needs
const HOP = 5.4;             // second jump in mid-air
const STEER = 11;            // how sharply the rickshaw moves to its new lane
const STOP_METRES = 250;
const FLOWER_POINTS = 10;
const SPAWN_AHEAD = 290;     // rows are planned well beyond the fog
const SEE_AHEAD = 190;

/**
 * Obstacle types. `pace` is how fast it closes in, relative to a parked object:
 * below 1 it is riding our way, above 1 it is oncoming. `half` is half its width,
 * `long` half its length, and `clear` the height that jumps over it.
 */
const KINDS = {
    barricade: { pace: 1,    half: .85, long: .15, clear: .55 },
    ahead:     { pace: .65,  half: .62, long: 1.3, clear: 9 },
    oncoming:  { pace: 1.35, half: .62, long: 1.3, clear: 9 },
    cng:       { pace: 1.35, half: .66, long: 1.2, clear: 9 }
};

let street;                  // created once the images have loaded

/** Decode the artwork packed in assets.js. */
function loadImages() {
    const images = {};
    return Promise.all(Object.entries(ASSETS).map(([name, src]) => new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => { images[name] = image; resolve(); };
        image.onerror = () => reject(new Error('Could not read image: ' + name));
        image.src = src;
    }))).then(() => images);
}

/** Shop signs are painted once, so give the web fonts a moment to arrive first. */
function loadFonts() {
    const fonts = document.fonts?.load ? Promise.all([document.fonts.load('40px Galada', 'Aa'), document.fonts.load('40px Galada', 'রিকশা')]) : Promise.resolve();
    return Promise.race([fonts.catch(() => {}), new Promise(done => setTimeout(done, 2500))]);
}

/* ---------- Sound ---------- */

const CRASH_SOUND = 'Bruh Sound Effect 2 (ConvertBox7.Com).mp3';

/** localStorage wrapper that never throws, so blocked storage only loses the best score and mute setting. */
const store = {
    get(key) { try { return localStorage.getItem('rickshaw-rush.' + key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem('rickshaw-rush.' + key, value); } catch { /* private mode */ } }
};

/** All audio. The crash uses the project's mp3; the other effects are synthesised with Web Audio. */
const sound = {
    ctx: null, master: null, crashBuffer: null,
    muted: store.get('muted') === '1',
    crashElement: new Audio(encodeURI(CRASH_SOUND)),

    // Browsers only allow audio to begin inside a tap, click or key press.
    unlock() {
        if (!this.ctx) {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return;
            this.ctx = new AC();
            this.master = this.ctx.createGain();
            this.master.gain.value = this.muted ? 0 : 1;
            this.master.connect(this.ctx.destination);
            // Pages opened straight from disk cannot fetch; they use the <audio> element.
            if (location.protocol !== 'file:') {
                fetch(encodeURI(CRASH_SOUND))
                    .then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
                    .then(data => this.ctx.decodeAudioData(data))
                    .then(buffer => { this.crashBuffer = buffer; })
                    .catch(() => {});
            }
        }
        if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    },
    setMuted(muted) {
        this.muted = muted;
        store.set('muted', muted ? '1' : '0');
        if (this.master) this.master.gain.value = muted ? 0 : 1;
        if (muted) this.crashElement.pause();
    },
    /**
     * Play one short synthesised note.
     * @param {number} freq Starting pitch in Hz.
     * @param {object} [options] `to` is the final pitch in Hz; `length` and `delay` are in seconds.
     */
    tone(freq, { to = freq, length = .15, type = 'sine', volume = .15, delay = 0 } = {}) {
        if (!this.ctx || this.muted || this.ctx.state !== 'running') return;
        const t = this.ctx.currentTime + delay;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t);
        osc.frequency.exponentialRampToValueAtTime(to, t + length);
        gain.gain.setValueAtTime(volume, t);
        gain.gain.exponentialRampToValueAtTime(.0001, t + length);
        osc.connect(gain).connect(this.master);
        osc.start(t);
        osc.stop(t + length);
    },
    bell() {
        for (const delay of [0, .13]) {
            this.tone(2100, { length: .4, volume: .1, delay });
            this.tone(3170, { length: .25, volume: .05, delay });
        }
    },
    jump() { this.tone(280, { to: 620, length: .16, type: 'triangle', volume: .16 }); },
    hop() { this.tone(420, { to: 900, length: .14, type: 'triangle', volume: .16 }); },
    /** Pickup note that climbs a semitone per marigold in a row, up to one octave. */
    flower(streak) { this.tone(660 * 2 ** (Math.min(streak, 12) / 12), { length: .14, type: 'triangle', volume: .13 }); },
    /** Soft swish when changing lanes. */
    swish() { this.tone(300, { to: 190, length: .12, volume: .1 }); },
    /** Two-note horn from an approaching CNG. */
    horn() {
        for (const delay of [0, .2]) this.tone(392, { length: .14, type: 'square', volume: .035, delay });
    },
    /** Play the mp3 from the decoded buffer when served over http, or the <audio> element otherwise. */
    crash() {
        if (this.muted) return;
        if (this.crashBuffer && this.ctx.state === 'running') {
            const source = this.ctx.createBufferSource();
            source.buffer = this.crashBuffer;
            source.connect(this.master);
            source.start();
        } else {
            this.crashElement.currentTime = 0;
            this.crashElement.play().catch(() => {});
        }
    }
};

/* ---------- Game state ---------- */

let state = 'loading';          // loading, menu, playing, paused, crashing, over
let best = Number(store.get('best-3d')) || 0;
/**
 * Per-ride state, created by reset().
 * - world: distance, speed, score and spawning
 * - player: lane, position and jump
 * - things: obstacles, marigolds and gates. `at` is the distance at which each reaches the rider
 */
let world, player, things = [];

/** Start a fresh ride. Also used for the ride shown behind the menu. */
function reset() {
    for (const t of things) if (t.mesh) street.give(t.mesh);
    things = [];
    world = { travel: 0, time: 0, speed: START_SPEED, picked: 0, streak: 0, stop: 0, nextRow: 48, nextGate: STOP_METRES, shake: 0, overIn: 0, history: [], openLane: 1 };
    player = { lane: 1, x: 0, lean: 0, y: 0, vy: 0, hops: 0, grounded: true, dip: 0, queued: 0, fall: 0 };
}

const metres = () => Math.floor(world.travel);
const score = () => metres() + world.picked * FLOWER_POINTS;
const speedAt = time => Math.min(TOP_SPEED, START_SPEED + time * SPEED_GAIN);

/* ---------- Spawning ---------- */

function add(kind, model, at, lane, extra) {
    things.push({ kind, model, at, x: LANES[lane], y: 0, pace: 1, ...KINDS[kind], mesh: null, ...extra });
}

/**
 * Plan one row of obstacles that reach the rider together at distance `at`.
 * Every row can be survived: either a lane is empty, or all three hold barricades to jump.
 */
function addRow(at) {
    const progress = Math.min(1, world.travel / 1500);
    // Vehicles must not ride through other obstacles, so a lane only takes a new kind
    // of movement once nothing at a different pace is close by in that lane.
    const fits = (lane, pace) => world.history.every(row => !row[lane] || row[lane] === pace);
    const row = [0, 0, 0];

    if (world.travel > 120 && Math.random() < .1 + progress * .1 && [0, 1, 2].every(l => fits(l, 1))) {
        row.fill(1);
        for (let l = 0; l < 3; l++) add('barricade', 'barricade', at, l);
    } else {
        const lanes = [0, 1, 2].sort(() => Math.random() - .5).slice(0, Math.random() < .3 + progress * .45 ? 2 : 1);
        for (const lane of lanes) {
            const roll = Math.random();
            const kind = roll < .42 ? 'barricade' : roll < .7 ? 'ahead' : roll < .84 ? 'oncoming' : 'cng';
            const { pace } = KINDS[kind];
            if (!fits(lane, pace)) continue;
            row[lane] = pace;
            add(kind, kind === 'cng' || kind === 'barricade' ? kind : 'rickshaw' + Math.floor(Math.random() * 3), at, lane);
        }
    }
    world.history = [row, ...world.history].slice(0, 4);

    // Marigolds lead through an open lane, or over the barricades
    const open = [0, 1, 2].filter(l => !row[l]);
    const step = world.speed * .1;
    if (Math.random() < .75) {
        const lane = open.length ? open[Math.floor(Math.random() * open.length)] : world.openLane;
        for (let i = -2; i <= 2; i++) {
            add('flower', 'flower', at + i * step, lane, { y: open.length ? 1 : 2.35 - i * i * .16 });
        }
        world.openLane = lane;
    }
}

/** Seconds between rows, shrinking as the ride goes on. */
const rowGap = () => Math.max(1.05, 1.55 - world.travel / 4200) * world.speed;

/* ---------- Simulation ---------- */

/** Move one lane left (-1) or right (1). Works in the air too. */
function steer(direction) {
    if (state !== 'playing') return;
    const lane = Math.max(0, Math.min(2, player.lane + direction));
    if (lane === player.lane) return;
    player.lane = lane;
    sound.swish();
}

/** Handle a jump press from any input device. */
function pressJump() {
    if (state === 'playing' && !tryJump()) player.queued = .13;     // slightly early: jump on landing
}

/** Jump from the road, or do the single mid-air hop. @returns {boolean} False if neither is available. */
function tryJump() {
    if (player.grounded) {
        player.vy = JUMP;
        player.grounded = false;
        player.hops = 1;
        sound.jump();
    } else if (player.hops === 1 && player.y > .3) {
        player.vy = HOP;
        player.hops = 2;
        sound.hop();
    } else return false;
    player.queued = 0;
    return true;
}

/** Distance along the road to a thing: negative is ahead of the rider. */
const depth = t => -(t.at - world.travel) * t.pace;

/** Whether an obstacle overlaps the rider's rickshaw. */
function hits(t, z) {
    return Math.abs(t.x - player.x) < t.half + .38 && z > -1 - t.long && z < .3 + t.long && player.y < t.clear;
}

/** Advance the simulation. @param {number} dt Seconds, at most 1/120 (see frame). */
function step(dt) {
    world.time += dt;
    if (state === 'playing') world.speed = speedAt(world.time);
    else if (state === 'menu') world.speed = 9;
    else world.speed *= Math.exp(-6 * dt);
    world.travel += world.speed * dt;

    // Steering and jumping
    const target = LANES[player.lane], before = player.x;
    if (state !== 'crashing' && state !== 'over') player.x += (target - player.x) * (1 - Math.exp(-STEER * dt));
    const sideways = (player.x - before) / dt;
    player.lean += (Math.max(-1, Math.min(1, sideways / 12)) - player.lean) * Math.min(1, dt * 12);
    player.queued -= dt;
    player.dip = Math.max(0, player.dip - dt * 4);
    if (!player.grounded) {
        player.vy -= GRAVITY * dt;
        player.y += player.vy * dt;
        if (player.y <= 0) {
            player.y = 0;
            player.vy = 0;
            player.grounded = true;
            player.hops = 0;
            player.dip = 1;
            if (state === 'playing' && player.queued > 0) tryJump();
        }
    }
    world.shake = Math.max(0, world.shake - dt * 2);
    if (state === 'crashing' || state === 'over') player.fall += (1 - player.fall) * Math.min(1, dt * 6);

    if (state === 'playing') {
        while (world.nextRow < world.travel + SPAWN_AHEAD) {
            // Leave the road clear around each gate, so its name can be read
            if (Math.abs(world.nextRow - world.nextGate) > 8) addRow(world.nextRow);
            world.nextRow += rowGap();
            if (world.nextRow > world.nextGate + 20) {
                add('gate', 'gate', world.nextGate, 1, { stop: world.nextGate / STOP_METRES });
                world.nextGate += STOP_METRES;
            }
        }
        for (const t of things) {
            const z = depth(t);
            if (t.kind === 'flower') {
                if (z > -1.2 && z < .6 && Math.abs(t.x - player.x) < 1.1 && Math.abs(t.y - 1.1 - player.y) < 1.15) {
                    t.done = true;
                    world.picked++;
                    world.streak++;
                    sound.flower(world.streak);
                    street.burst(t.x, t.y, -1.3, 5, 2);
                } else if (z > 1) { t.done = true; world.streak = 0; }
            } else if (t.half) {
                if (t.kind === 'cng' && !t.warned && z > -45) { t.warned = true; sound.horn(); }
                if (hits(t, z)) { crash(t); break; }
            }
            if (z > 7) t.done = true;
        }
        const stop = Math.floor(metres() / STOP_METRES);
        if (stop > world.stop) {
            world.stop = stop;
            toast(STOPS[stop % STOPS.length].name + '!');
            sound.bell();
        }
    } else if (state === 'crashing' && (world.overIn -= dt) <= 0) {
        showGameOver();
    }
}

/* ---------- Drawing ---------- */

/** Put every 3D model and the camera where the simulation says, then render. */
function draw(dt) {
    const calm = reducedMotion.matches, t = world.time, { eye, camera, cockpit, steering, ownWheel } = street;

    things = things.filter(thing => {
        if (thing.done && thing.mesh) street.give(thing.mesh);
        return !thing.done;
    });
    for (const thing of things) {
        const z = depth(thing);
        if (z < -SEE_AHEAD) continue;
        if (!thing.mesh) {
            thing.mesh = street.take(thing.model, thing.stop);
            // Oncoming traffic faces us
            thing.mesh.rotation.set(0, thing.pace > 1 ? Math.PI : 0, 0);
        }
        thing.mesh.position.set(thing.x, thing.y, z);
        if (thing.kind === 'flower') thing.mesh.rotation.set(0, Math.sin(t * 3 + thing.at) * .6, t * 1.5);
        for (const wheel of thing.mesh.userData.wheels || []) wheel.rotation.x -= world.speed * Math.abs(1 - thing.pace) * 2.2 * dt;
    }

    street.scroll(world.travel);
    street.setMood(state === 'menu' ? 0 : world.travel / STOP_METRES);
    street.moveCrumbs(dt);

    cockpit.position.set(player.x, player.y, 0);
    const pedal = player.grounded && !calm && state !== 'over' ? Math.sin(world.travel * .9) : 0;
    const shake = calm ? 0 : world.shake * .09, fall = player.fall;
    steering.rotation.set(player.y * .06, -player.lean * .35 + pedal * .018, -player.lean * .12 + fall * .5);
    steering.position.y = 1.25 - player.dip * .05 - fall * .25;
    ownWheel.rotation.x = -world.travel * 2.4;
    eye.position.set(pedal * .025 + (Math.random() - .5) * shake, 1.72 - player.dip * .09 - fall * .75 + (Math.random() - .5) * shake, .05);
    camera.rotation.set(-.13 + player.vy * (calm ? 0 : .006) * (player.grounded ? 0 : 1) + fall * .16, -player.lean * (calm ? 0 : .06), -player.lean * (calm ? 0 : .1) + pedal * .004 + fall * (calm ? .08 : .42));
    street.render();
}

/* ---------- Interface ---------- */

/** Last text written to each element, so the DOM is only touched on a change. */
const shown = {};
/** Set an element's text if it differs from what is shown. */
function text(id, value) {
    if (shown[id] !== value) { shown[id] = value; $(id).textContent = value; }
}
/** Refresh the score, marigold count and route progress. */
function updateHud() {
    text('score', String(score()));
    text('flowers', String(world.picked));
    text('stop-from', STOPS[world.stop % STOPS.length].name);
    text('stop-to', STOPS[(world.stop + 1) % STOPS.length].name);
    $('route-fill').style.transform = `scaleX(${(world.travel / STOP_METRES) % 1})`;
}
let toastTimer;
/** Show a brief banner, such as the name of a stop. */
function toast(message) {
    $('toast').textContent = message;
    $('toast').classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.remove('show'), 1600);
}
/**
 * Show one panel and hide the rest.
 * @param {'menu'|'paused'|'over'|null} panel Null during play.
 */
function show(panel) {
    for (const id of ['menu', 'paused', 'over']) $(id).hidden = id !== panel;
    $('hud').classList.toggle('quiet', panel !== null);
    $('pause').hidden = state !== 'playing';
}

/** Begin a ride from the menu or the results card. */
function start() {
    if (state !== 'menu' && state !== 'over') return;
    sound.unlock();
    reset();
    state = 'playing';
    show(null);
    document.activeElement?.blur();
    updateHud();
    toast(STOPS[0].name + '!');
    sound.bell();
}
/** Pause the ride. Also runs when the window loses focus. */
function pause() {
    if (state !== 'playing') return;
    state = 'paused';
    show('paused');
    $('resume').focus({ preventScroll: true });
}
/** Continue a paused ride. */
function resume() {
    if (state !== 'paused') return;
    sound.unlock();
    state = 'playing';
    show(null);
    document.activeElement?.blur();
}
/** End the ride: jolt, topple and play the sound. The results card follows after `overIn` seconds. */
function crash(thing) {
    state = 'crashing';
    world.overIn = 1.05;
    world.shake = 1;
    thing.pace = 1;                           // stop dead against the obstacle
    thing.at = world.travel + thing.long + 1;
    world.speed = 0;
    street.burst(player.x, 1, -1.2, 24, 4);
    $('pause').hidden = true;
    sound.crash();
    navigator.vibrate?.(80);
}
/** Fill in and show the results card, saving a new best score. */
function showGameOver() {
    state = 'over';
    const final = score(), record = final > best;
    if (record) { best = final; store.set('best-3d', String(best)); }
    updateHud();
    text('over-title', record ? 'New best!' : 'Bruh.');
    text('over-text', world.stop ? `You made it to ${STOPS[world.stop % STOPS.length].name}.` : `You never left ${STOPS[0].name}.`);
    text('final-score', String(final));
    text('best', record ? 'Your best ride yet' : `Best ${best}`);
    text('final-dist', metres() + ' m');
    text('final-flowers', String(world.picked));
    show('over');
    $('again').focus({ preventScroll: true });
    if (record) street.burst(player.x, 1.4, -1.6, 40, 3);
}

/* ---------- Input ---------- */

$('play').addEventListener('click', start);
$('again').addEventListener('click', start);
$('resume').addEventListener('click', resume);
$('pause').addEventListener('click', pause);
$('mute').addEventListener('click', e => {
    sound.setMuted(!sound.muted);
    showMute();
    e.currentTarget.blur();      // so Space goes back to jumping
});
/** Match the sound button to the current mute setting. */
function showMute() {
    $('mute').setAttribute('aria-pressed', String(sound.muted));
}

/* Touch and mouse: swipe to steer or jump. A plain tap steers on the left and right
   thirds of the screen and jumps in the middle. */
let swipe = null;
canvas.addEventListener('pointerdown', e => {
    if (e.button || !e.isPrimary) return;
    swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, used: false, jumped: false };
    canvas.setPointerCapture?.(e.pointerId);
});
canvas.addEventListener('pointermove', e => {
    if (!swipe || e.pointerId !== swipe.id) return;
    const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
    if (Math.abs(dx) > 34 && Math.abs(dx) > Math.abs(dy)) {
        steer(Math.sign(dx));
        // Start again from here, so one long swipe can cross two lanes
        Object.assign(swipe, { x: e.clientX + Math.sign(dx) * 30, y: e.clientY, used: true });
    } else if (dy < -34 && !swipe.jumped) {
        pressJump();
        Object.assign(swipe, { x: e.clientX, y: e.clientY, used: true, jumped: true });
    }
});
canvas.addEventListener('pointerup', e => {
    if (swipe && !swipe.used && e.pointerId === swipe.id) {
        const third = e.clientX / innerWidth * 3;
        if (third < 1) steer(-1);
        else if (third > 2) steer(1);
        else pressJump();
    }
    swipe = null;
});
canvas.addEventListener('pointercancel', () => { swipe = null; });
addEventListener('pointerup', () => sound.unlock());
canvas.addEventListener('contextmenu', e => e.preventDefault());

const JUMP_KEYS = ['Space', 'ArrowUp', 'KeyW', 'Enter'];
const STEER_KEYS = { ArrowLeft: -1, KeyA: -1, ArrowRight: 1, KeyD: 1 };
addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'KeyP' || e.code === 'Escape') {
        if (!e.repeat) state === 'paused' ? resume() : pause();
        return;
    }
    if (e.code === 'KeyM' && !e.repeat) return $('mute').click();
    if (STEER_KEYS[e.code]) {
        e.preventDefault();
        if (!e.repeat) steer(STEER_KEYS[e.code]);
        return;
    }
    if (!JUMP_KEYS.includes(e.code)) return;
    if (e.target instanceof HTMLButtonElement && (e.code === 'Space' || e.code === 'Enter')) {
        if (e.repeat) e.preventDefault();      // a held jump must not restart the game
        return;
    }
    e.preventDefault();
    if (e.repeat) return;
    sound.unlock();
    if (state === 'playing') pressJump();
    else if (state === 'paused') resume();
    else start();
});
addEventListener('blur', pause);
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
addEventListener('resize', () => street?.resize());

/* ---------- Main loop ---------- */

let last = 0, slow = 0, counted = 0;
/** Animation loop. @param {number} now Timestamp from requestAnimationFrame, in milliseconds. */
function frame(now) {
    requestAnimationFrame(frame);
    const elapsed = (now - last) / 1000;
    last = now;
    const dt = Math.min(elapsed, .05);
    if (dt <= 0) return;
    if (state !== 'paused') {
        // Small sub-steps keep collisions identical at 60, 120 or 144 Hz.
        const n = Math.ceil(dt * 120);
        for (let i = 0; i < n; i++) step(dt / n);
        if (state === 'playing') updateHud();
    }
    draw(state === 'paused' ? 0 : dt);

    // If most frames over two seconds are slow, trade sharpness for smoothness.
    counted++;
    if (elapsed > .024 && elapsed < .25) slow++;
    if (counted >= 120) {
        if (slow > 70) street.lowerQuality();
        counted = slow = 0;
    }
}

showMute();
show('menu');
Promise.all([loadImages(), loadFonts()]).then(([images]) => {
    try {
        street = createStreet(canvas, images);
    } catch (error) {
        throw Object.assign(error, { hint: 'This game needs WebGL' });
    }
    reset();
    state = 'menu';
    $('play').disabled = false;
    $('play').textContent = 'Start riding';
    $('play').focus({ preventScroll: true });
    requestAnimationFrame(now => { last = now; frame(now); });
}).catch(error => {
    console.error(error);
    $('play').textContent = error.hint || 'The game failed to load';
});
})();
