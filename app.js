(() => {
'use strict';

/* ------------------------------------------------------------------ *
 * Rickshaw Rush
 * Everything is measured in world units. The view is always at least
 * 640 units wide and 520 tall, whatever the screen. Heights (y) are
 * measured upward from the road.
 * ------------------------------------------------------------------ */

/** Shorthand for document.getElementById. */
const $ = id => document.getElementById(id);
const canvas = $('stage');
const ctx = canvas.getContext('2d');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** Tuning. Speeds are units per second, gravity is units per second squared. */
const GRAVITY = 2100;
const JUMP = 895;           // a held jump peaks about 190 units up
const JUMP_CUT = 600;       // a quick tap still clears every barricade
const HOP = 680;            // second jump in mid-air
const START_SPEED = 380;
const TOP_SPEED = 760;
const UNITS_PER_METRE = 40;
const STOP_METRES = 250;
const FLOWER_POINTS = 10;

// Each stop has its own time of day.
const STOPS = [
    { name: 'Sadarghat',  top: '#2fa4d6', low: '#fff0c2', hedge: '#2e9e6b', dark: 0,   sun: '#fff3b0' },
    { name: 'Lalbagh',    top: '#3c8fe0', low: '#c9f0ff', hedge: '#2a9d5c', dark: 0,   sun: '#fff8d0' },
    { name: 'Shahbagh',   top: '#f0714f', low: '#ffd98a', hedge: '#3d8a5a', dark: .08, sun: '#ffe08a' },
    { name: 'Farmgate',   top: '#7b3f98', low: '#ff9d7a', hedge: '#2f6d5f', dark: .2,  sun: '#ffb26b' },
    { name: 'Gulshan',    top: '#232a6b', low: '#8a6fc0', hedge: '#23566a', dark: .36, sun: '#f4f1da' },
    { name: 'Uttara',     top: '#4a6fc4', low: '#ffc4b0', hedge: '#2c8066', dark: .1,  sun: '#ffe3c2' }
];

/* ---------- Assets ---------- */

/** Project images by the name the code uses for them. Paths are relative so the page also works from disk. */
const FILES = {
    rider: 'img/undraw_indoor_bike_pwa4 1.svg',
    runaway: 'img/rickshaw.svg',
    barricade: 'img/obstacle.svg',
    silhouette: 'img/img_486967.png',
    skyline: 'img/bangladesh-dhaka-city-skyline-architecture-editable-bangladesh-dhaka-city-skyline-architecture-buildings-streets-silhouette-99768093.jpg'
};
const CRASH_SOUND = 'Bruh Sound Effect 2 (ConvertBox7.Com).mp3';
const img = {};

/**
 * Load every file in FILES into `img`.
 * @returns {Promise<void[]>} Rejects if any image is missing.
 */
function loadImages() {
    return Promise.all(Object.entries(FILES).map(([key, src]) => new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => { img[key] = image; resolve(); };
        image.onerror = () => reject(new Error('Could not load ' + src));
        image.src = encodeURI(src);
    })));
}

/* ---------- Sound ---------- */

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

/* ---------- View and pre-rendered sprites ---------- */

/** Visible area in world units. `scale` is canvas pixels per unit; `ground` is the road's y from the top. */
const view = { w: 960, h: 540, scale: 1, ground: 420 };
/** Sprites pre-rendered at the current scale, rebuilt by buildArt() on every resize. */
const art = {};
const RIDER_SCALE = .26;                 // rider SVG pixels to world units
const RUNAWAY_SCALE = .2;
const SKY_CROP = { x: 0, y: 90, w: 800, h: 282 };   // buildings only, without the caption

/**
 * Draw something once to an off-screen canvas, so SVGs are not re-rasterised every frame.
 * @param {number} w Width in world units.
 * @param {number} h Height in world units.
 * @param {(g: CanvasRenderingContext2D) => void} draw Paints in world units.
 * @returns {{c: HTMLCanvasElement, w: number, h: number}}
 */
function sprite(w, h, draw) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w * view.scale));
    c.height = Math.max(1, Math.ceil(h * view.scale));
    const g = c.getContext('2d');
    g.scale(c.width / w, c.height / h);
    draw(g);
    return { c, w, h };
}
/** Draw a sprite with its top-left corner at x, y. */
const put = (s, x, y, g = ctx) => g.drawImage(s.c, x, y, s.w, s.h);

/** Fit the canvas to the window and recalculate the view. Pixel density is capped at 2 for speed. */
function resize() {
    const cssW = innerWidth, cssH = innerHeight;
    if (!cssW || !cssH) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const unit = Math.min(cssW / 640, cssH / 520);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    view.scale = unit * dpr;
    view.w = canvas.width / view.scale;
    view.h = canvas.height / view.scale;
    view.ground = Math.round(view.h * (view.h > view.w ? .74 : .8));
    if (img.rider) buildArt();
}

/** Render every sprite for the current scale. */
function buildArt() {
    art.rider = sprite(670 * RIDER_SCALE, 531 * RIDER_SCALE, g => g.drawImage(img.rider, 0, 0, 670 * RIDER_SCALE, 531 * RIDER_SCALE));
    art.runaway = sprite(512 * RUNAWAY_SCALE, 512 * RUNAWAY_SCALE, g => g.drawImage(img.runaway, 0, 0, 512 * RUNAWAY_SCALE, 512 * RUNAWAY_SCALE));
    art.barricade = sprite(80, 80, g => g.drawImage(img.barricade, 0, 0, 80, 80));

    const skyH = Math.min(520, Math.max(250, view.ground * .62));
    const skyW = skyH * SKY_CROP.w / SKY_CROP.h;
    art.skyline = sprite(skyW, skyH, g => {
        g.drawImage(img.skyline, SKY_CROP.x, SKY_CROP.y, SKY_CROP.w, SKY_CROP.h, 0, 0, skyW, skyH);
        // Blank the tail of a cloud that pokes into the crop; the game draws its own.
        const k = skyW / SKY_CROP.w;
        g.fillStyle = '#fff';
        g.fillRect(520 * k, 0, 62 * k, 19 * k);
    });

    art.parked = sprite(82, 64, g => {
        g.drawImage(img.silhouette, 0, 0, 82, 64);
        g.globalCompositeOperation = 'source-in';
        g.fillStyle = '#17594d';
        g.fillRect(0, 0, 82, 64);
    });
    art.flower = sprite(40, 40, g => {
        g.translate(20, 20);
        for (const [n, r, size, colour] of [[10, 12, 5.5, '#ef6c00'], [9, 8, 5, '#ffa000'], [6, 4, 4, '#ffca28']]) {
            g.fillStyle = colour;
            for (let i = 0; i < n; i++) {
                const a = i / n * Math.PI * 2 + r;
                g.beginPath();
                g.arc(Math.cos(a) * r, Math.sin(a) * r, size, 0, Math.PI * 2);
                g.fill();
            }
        }
        g.fillStyle = '#e65100';
        g.beginPath(); g.arc(0, 0, 3, 0, Math.PI * 2); g.fill();
    });
}

/* ---------- Game state ---------- */

let state = 'loading';          // loading, menu, playing, paused, crashing, over
let best = Number(store.get('best')) || 0;
/**
 * Per-ride state, created by reset().
 * - world: distance, speed, marigold count and spawn timer
 * - player: height, velocity and jump state
 * - things: obstacles, flowers: marigolds, bits: particles
 */
let world, player, things, flowers, bits;

/** Start a fresh ride. Also used for the ride shown behind the menu. */
function reset() {
    world = { travel: 0, time: 0, speed: START_SPEED, picked: 0, streak: 0, stop: 0, next: 700, shake: 0, overIn: 0, hold: false };
    player = { y: 0, vy: 0, tilt: 0, spin: 0, hops: 0, grounded: true, squash: 0, wheel: 0, since: 9, queued: 0 };
    things = [];
    flowers = [];
    bits = [];
}

const metres = () => Math.floor(world.travel / UNITS_PER_METRE);
const score = () => metres() + world.picked * FLOWER_POINTS;
/** Left edge of the rickshaw. It stays put while the world scrolls past. */
const playerX = () => Math.max(50, Math.min(view.w * .16, 170));
const rand = (a, b) => a + Math.random() * (b - a);

/* ---------- Spawning ---------- */

/** Add a marigold; y is its height above the road. */
function addFlower(x, y) { flowers.push({ x, y, phase: Math.random() * 6 }); }

/**
 * Add the next obstacle just off screen, sometimes with marigolds, and set the distance to the one after.
 * Gaps grow with speed because a jump always lasts the same time. Runaways appear from the second stop.
 */
function spawn() {
    const x = view.w + 60;
    const roll = Math.random();
    const airtime = 2 * JUMP / GRAVITY;
    let gap = world.speed * (airtime + rand(.42, 1.05));
    let width;

    if (world.stop >= 1 && roll < .24) {
        // Rolls toward the player, so it keeps extra distance from whatever is ahead of it.
        width = 100;
        things.push({ kind: 'runaway', x: x + 260, w: width, h: 80, vx: 110, wheel: 0, inset: 14 });
        gap += 260;
        sound.bell();
    } else {
        const wide = world.speed > 450 && roll > .74;
        const size = wide ? 62 : Math.random() < .5 ? 64 : 80;
        width = wide ? 118 : size;
        things.push({ kind: 'barricade', x, w: width, h: size * .82, size, count: wide ? 2 : 1, vx: 0, inset: 8 });
        if (Math.random() < .6) {
            const step = world.speed * .105;
            for (let i = -2; i <= 2; i++) addFlower(x + width / 2 + i * step, 205 - i * i * 15);
        }
    }
    if (Math.random() < .5) {
        const mid = x + width + (gap - width) * .5 + (gap > 700 ? 60 : 0);
        for (let i = 0; i < 3; i++) addFlower(mid + (i - 1) * 44, 48);
    }
    world.next = gap + width;
}

/* ---------- Simulation ---------- */

/** Handle a jump press from any input device. */
function pressJump() {
    if (state !== 'playing') return;
    world.hold = true;
    if (!tryJump()) player.queued = .12;     // pressed slightly early: jump on landing
}

/**
 * Jump from the road, or do the single mid-air hop.
 * @returns {boolean} False if no jump is available right now.
 */
function tryJump() {
    if (player.grounded) {
        player.vy = JUMP;
        player.grounded = false;
        player.hops = 1;
        player.since = 0;
        puff(6);
        sound.jump();
    } else if (player.hops === 1 && player.y > 30) {
        player.vy = HOP;
        player.hops = 2;
        player.since = 9;
        puff(5);
        sound.hop();
    } else return false;
    player.queued = 0;
    return true;
}

/** Kick up n dust particles behind the rickshaw. */
function puff(n) {
    for (let i = 0; i < n; i++) {
        bits.push({ x: playerX() + rand(5, 50), y: player.y + rand(0, 8), vx: rand(-140, -20), vy: rand(20, 110), life: .5, max: .5, size: rand(4, 9), colour: '#fff1d0', g: 0 });
    }
}
/** Throw n coloured particles outward from a point. */
function burst(x, y, colours, n, power) {
    for (let i = 0; i < n; i++) {
        const a = rand(0, Math.PI * 2), v = rand(.3, 1) * power, life = rand(.35, .8);
        bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v + power * .4, life, max: life, size: rand(3, 6), colour: colours[i % colours.length], g: 700 });
    }
}

// Forgiving boxes: seat and rider above, wheels and frame below.
function hits(o) {
    const px = playerX(), left = o.x + o.inset, right = o.x + o.w - o.inset, top = o.h - 8;
    const over = (a, b, low) => px + b > left && px + a < right && player.y + low < top;
    return over(20, 120, 3) || over(10, 104, 45);
}

/**
 * Advance the simulation.
 * @param {number} dt Seconds, at most 1/120 (see frame).
 */
function step(dt) {
    const moving = state === 'playing' || state === 'menu';
    world.time += dt;

    if (state === 'playing') {
        // Always leave at least .8s to react, even on narrow screens.
        const fair = (view.w - playerX() - 140) / .8;
        world.speed = Math.min(TOP_SPEED, Math.max(START_SPEED, fair), START_SPEED + world.time * 4.2);
    } else if (state === 'menu') {
        world.speed = 230;
    } else {
        world.speed *= Math.exp(-4 * dt);
    }

    const dx = world.speed * dt;
    world.travel += dx;
    player.wheel += dx / 20;

    // Player
    player.since += dt;
    player.queued -= dt;
    if (!player.grounded) {
        if (state === 'playing' && player.hops === 1 && !world.hold && player.since > .06 && player.since < .3 && player.vy > JUMP_CUT) player.vy = JUMP_CUT;
        player.vy -= GRAVITY * dt;
        player.y += player.vy * dt;
        if (player.y <= 0) {
            player.y = 0;
            if (state === 'crashing') {
                player.vy = player.vy < -200 ? -player.vy * .35 : 0;
                player.grounded = player.vy === 0;
            } else {
                player.vy = 0;
                player.grounded = true;
                player.hops = 0;
                player.squash = 1;
                puff(5);
                if (player.queued > 0) tryJump();
            }
        }
    }
    player.squash = Math.max(0, player.squash - dt * 6);
    if (state === 'crashing' || state === 'over') {
        player.spin += (-.5 - player.spin) * Math.min(1, dt * 7);
    } else {
        const target = player.grounded ? 0 : Math.max(-.24, Math.min(.16, -player.vy / 3600));
        player.tilt += (target - player.tilt) * Math.min(1, dt * 14);
    }

    // Obstacles
    for (const o of things) {
        const v = moving ? o.vx : 0;
        o.x -= dx + v * dt;
        if (o.kind === 'runaway') o.wheel -= (dx + v * dt) / 15;
    }
    while (things.length && things[0].x + things[0].w < -40) things.shift();

    // Marigolds
    const px = playerX();
    for (const f of flowers) {
        f.x -= dx;
        if (state === 'playing' && f.x > px - 8 && f.x < px + 148 && f.y > player.y - 14 && f.y < player.y + 132) {
            f.gone = true;
            world.picked++;
            world.streak++;
            sound.flower(world.streak);
            burst(f.x, f.y, ['#ffb300', '#ff7043', '#ffe082'], 8, 170);
        } else if (f.x < -30) {
            f.gone = true;
            world.streak = 0;
        }
    }
    flowers = flowers.filter(f => !f.gone);

    for (const b of bits) {
        b.life -= dt;
        b.vy -= b.g * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
    }
    bits = bits.filter(b => b.life > 0);
    world.shake = Math.max(0, world.shake - dt * 2.5);

    if (state === 'playing') {
        world.next -= dx;
        if (world.next <= 0) spawn();
        const stop = Math.floor(metres() / STOP_METRES);
        if (stop > world.stop) {
            world.stop = stop;
            toast(STOPS[stop % STOPS.length].name + '!');
            sound.bell();
        }
        if (things.some(hits)) crash();
    } else if (state === 'crashing' && (world.overIn -= dt) <= 0) {
        showGameOver();
    }
}

/* ---------- Drawing ---------- */

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
/** Blend two hex colours; t runs from 0 (a) to 1 (b). */
const mix = (a, b, t) => { const A = rgb(a), B = rgb(b); return `rgb(${A.map((v, i) => Math.round(v + (B[i] - v) * t))})`; };
/** Modulo that stays positive for negative numbers, used to wrap scrolling layers. */
const mod = (a, n) => ((a % n) + n) % n;

/** Sky, hedge and darkness values for the current point on the route. */
function mood() {
    const at = state === 'menu' ? 0 : world.travel / UNITS_PER_METRE / STOP_METRES;
    const a = STOPS[Math.floor(at) % STOPS.length], b = STOPS[(Math.floor(at) + 1) % STOPS.length];
    const t = Math.max(0, (at % 1 - .8) / .2);      // change over the last fifth of each leg
    return { top: mix(a.top, b.top, t), low: mix(a.low, b.low, t), hedge: mix(a.hedge, b.hedge, t), sun: mix(a.sun, b.sun, t), dark: a.dark + (b.dark - a.dark) * t };
}

/**
 * Draw everything behind the action, back to front. Slower layers look further away.
 * @param {ReturnType<typeof mood>} m
 */
function drawBackdrop(m) {
    const { w, h, ground } = view, horizon = ground - 46;
    const sky = ctx.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, m.top);
    sky.addColorStop(1, m.low);
    ctx.fillStyle = sky;
    ctx.fillRect(-20, -20, w + 40, h + 40);

    if (m.dark > .15) {
        ctx.fillStyle = `rgba(255,255,255,${Math.min(.85, (m.dark - .15) * 4)})`;
        for (let i = 0; i < 40; i++) ctx.fillRect(mod(i * 197.3, w), mod(i * 83.7, horizon * .55), 2.2, 2.2);
    }
    ctx.fillStyle = m.sun;
    ctx.beginPath();
    ctx.arc(w * .76, horizon - art.skyline.h * .82, 44, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = `rgba(255,255,255,${.85 - m.dark * 1.6})`;
    const cloudSpan = w + 260;
    for (let i = 0; i < 4; i++) {
        const x = mod(i * cloudSpan / 4 + i * 37 - world.travel * .04, cloudSpan) - 130;
        const y = horizon - art.skyline.h * (.8 + (i * .37 % .42));
        ctx.beginPath();
        ctx.roundRect(x, y, 110, 22, 11);
        ctx.roundRect(x + 26, y - 16, 56, 30, 15);
        ctx.fill();
    }

    // Multiplying lets the white paper behind the skyline take on the sky colour.
    ctx.globalCompositeOperation = 'multiply';
    const s = art.skyline;
    for (let x = -mod(world.travel * .14, s.w); x < w + 20; x += s.w) {
        const left = Math.round(x * view.scale) / view.scale;
        put(s, left, horizon - s.h + 2);
    }
    ctx.globalCompositeOperation = 'source-over';

    // Hedge, with parked rickshaws in front
    const off = world.travel * .45;
    ctx.fillStyle = m.hedge;
    ctx.beginPath();
    ctx.rect(-20, horizon - 6, w + 40, 30);
    for (let x = -mod(off, 44) - 44; x < w + 44; x += 44) {
        ctx.moveTo(x + 27, horizon - 4);
        ctx.arc(x, horizon - 4, 27, 0, Math.PI * 2);
    }
    ctx.fill();
    const lot = 430;
    for (let i = Math.floor(off / lot) - 1; i * lot - off < w + 100; i++) {
        const x = i * lot - off;
        put(art.parked, x, horizon - 48);
        if (i % 3 === 0) put(art.parked, x + 92, horizon - 48);
    }

    // Pavement and painted kerb
    ctx.fillStyle = '#e9cfa0';
    ctx.fillRect(-20, horizon + 14, w + 40, 20);
    const block = 48;
    ctx.fillStyle = '#fff6e0';
    ctx.fillRect(-20, horizon + 28, w + 40, 10);
    ctx.fillStyle = '#d81b60';
    for (let x = -mod(world.travel, block * 2) - block * 2; x < w + 20; x += block * 2) ctx.fillRect(x, horizon + 28, block, 10);

    // Road
    ctx.fillStyle = '#57506b';
    ctx.fillRect(-20, horizon + 38, w + 40, h - horizon + 20);
    ctx.fillStyle = '#48425b';
    ctx.fillRect(-20, horizon + 38, w + 40, 5);
    ctx.fillStyle = '#ffd97a';
    const dash = 130, laneY = ground + Math.min(52, (h - ground) * .5);
    for (let x = -mod(world.travel, dash) - dash; x < w + 20; x += dash) ctx.fillRect(x, laneY, 66, 7);

    if (m.dark) {
        ctx.fillStyle = `rgba(20,16,60,${m.dark})`;
        ctx.fillRect(-20, -20, w + 40, h + 40);
    }
}

/** Ground shadow that shrinks as the object rises by `lift` units. */
function shadow(x, width, lift) {
    const k = Math.max(.35, 1 - lift / 320);
    ctx.fillStyle = `rgba(20,10,40,${.34 * k})`;
    ctx.beginPath();
    ctx.ellipse(x + width / 2, view.ground + 2, width / 2 * k, 7 * k, 0, 0, Math.PI * 2);
    ctx.fill();
}

// Spinning spokes over the still wheels, in rider SVG coordinates. The frame
// parts that cross each wheel are then painted back on top.
function drawWheels(angle) {
    for (const cx of [95.4, 451.7]) {
        const cy = 412.3;
        ctx.fillStyle = '#e3e2e6';
        ctx.beginPath(); ctx.arc(cx, cy, 62.5, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#8f8b9c';
        ctx.lineWidth = 5;
        ctx.beginPath();
        for (let i = 0; i < 5; i++) {
            const a = angle + i * Math.PI / 5, x = Math.cos(a) * 62, y = Math.sin(a) * 62;
            ctx.moveTo(cx - x, cy - y);
            ctx.lineTo(cx + x, cy + y);
        }
        ctx.stroke();
        ctx.fillStyle = '#000';
        ctx.beginPath(); ctx.arc(cx, cy, 12, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillRect(95, 404.5, 80, 15);
    ctx.fillRect(444.2, 336, 15, 76);
}

/** Draw the rider with bob, tilt, landing squash and crash spin. */
function drawPlayer() {
    const x = playerX(), bob = player.grounded && state !== 'over' && state !== 'crashing' ? Math.sin(world.travel / 17) * 1.1 : 0;
    shadow(x - 4, 146, player.y);
    ctx.save();
    // Pivot on the rear wheel so a landing or crash looks grounded.
    ctx.translate(x + 66, view.ground - player.y);
    ctx.scale(1 + player.squash * .05, 1 - player.squash * .08);
    ctx.translate(-46, -20);
    ctx.rotate(player.tilt + player.spin);
    ctx.translate(-20, -107.2);
    ctx.translate(-4.8, 0);
    ctx.translate(0, bob);
    put(art.rider, 0, 0);
    ctx.translate(0, -bob);
    ctx.scale(RIDER_SCALE, RIDER_SCALE);
    drawWheels(player.wheel);
    ctx.restore();
}

/** Draw one obstacle: a runaway rickshaw, or one or two barricades. */
function drawThing(o) {
    shadow(o.x - 3, o.w + 6, 0);
    if (o.kind === 'runaway') {
        ctx.save();
        ctx.translate(o.x, view.ground - 92);
        put(art.runaway, 0, 0);
        // Same drawing as the rider's rickshaw, mirrored and 30 pixels higher.
        ctx.scale(-RUNAWAY_SCALE, RUNAWAY_SCALE);
        ctx.translate(-529, -30);
        drawWheels(-o.wheel);
        ctx.restore();
    } else {
        for (let i = 0; i < o.count; i++) {
            ctx.drawImage(art.barricade.c, o.x + i * 56, view.ground - o.size * .91, o.size, o.size);
        }
    }
}

/** Render one frame from the current state. Does not change the simulation. */
function draw() {
    ctx.setTransform(view.scale, 0, 0, view.scale, 0, 0);
    if (world.shake > 0 && !reducedMotion.matches) {
        const power = world.shake * 12;
        ctx.translate(rand(-power, power), rand(-power, power));
    }
    drawBackdrop(mood());
    things.forEach(drawThing);
    for (const f of flowers) {
        if (f.x > view.w + 30) continue;
        put(art.flower, f.x - 20, view.ground - f.y - 20 + Math.sin(world.time * 4 + f.phase) * 3);
    }
    drawPlayer();
    for (const b of bits) {
        ctx.globalAlpha = b.life / b.max;
        ctx.fillStyle = b.colour;
        ctx.beginPath();
        ctx.arc(b.x, view.ground - b.y, b.size, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.globalAlpha = 1;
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
    $('route-fill').style.transform = `scaleX(${(world.travel / UNITS_PER_METRE / STOP_METRES) % 1})`;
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
    world.hold = false;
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
/** End the ride: tumble, shake and play the sound. The results card follows after `overIn` seconds. */
function crash() {
    state = 'crashing';
    world.overIn = .95;
    world.shake = 1;
    player.vy = 430;
    player.grounded = false;
    burst(playerX() + 120, player.y + 40, ['#ffcd38', '#ff5352', '#82b1ff', '#fff6e0'], 26, 330);
    $('pause').hidden = true;
    sound.crash();
    navigator.vibrate?.(80);
}
/** Fill in and show the results card, saving a new best score. */
function showGameOver() {
    state = 'over';
    const final = score(), record = final > best;
    if (record) { best = final; store.set('best', String(best)); }
    updateHud();
    text('over-title', record ? 'New best!' : 'Bruh.');
    text('over-text', world.stop ? `You made it to ${STOPS[world.stop % STOPS.length].name}.` : `You never left ${STOPS[0].name}.`);
    text('final-score', String(final));
    text('best', record ? 'Your best ride yet' : `Best ${best}`);
    text('final-dist', metres() + ' m');
    text('final-flowers', String(world.picked));
    show('over');
    $('again').focus({ preventScroll: true });
    if (record) burst(view.w / 2, view.ground * .6, ['#ffcd38', '#d81b60', '#00bfa5', '#fff6e0'], 60, 480);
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

canvas.addEventListener('pointerdown', e => {
    if (e.button) return;
    pressJump();
});
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => { world.hold = false; sound.unlock(); });
canvas.addEventListener('contextmenu', e => e.preventDefault());

const JUMP_KEYS = ['Space', 'ArrowUp', 'KeyW', 'Enter'];
addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'KeyP' || e.code === 'Escape') {
        if (!e.repeat) state === 'paused' ? resume() : pause();
        return;
    }
    if (e.code === 'KeyM' && !e.repeat) return $('mute').click();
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
addEventListener('keyup', e => { if (JUMP_KEYS.includes(e.code)) world.hold = false; });
addEventListener('blur', pause);
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
addEventListener('resize', resize);

/* ---------- Main loop ---------- */

let last = 0;
/**
 * Animation loop.
 * @param {number} now Timestamp from requestAnimationFrame, in milliseconds.
 */
function frame(now) {
    // Small sub-steps keep collisions identical at 60, 120 or 144 Hz.
    const dt = Math.min((now - last) / 1000, .05);
    last = now;
    if (state !== 'paused' && dt > 0) {
        const n = Math.ceil(dt * 120);
        for (let i = 0; i < n; i++) step(dt / n);
        if (state === 'playing') updateHud();
    }
    draw();
    requestAnimationFrame(frame);
}

reset();
showMute();
resize();
show('menu');
loadImages().then(() => {
    state = 'menu';
    resize();
    $('play').disabled = false;
    $('play').textContent = 'Start riding';
    $('play').focus({ preventScroll: true });
    requestAnimationFrame(now => { last = now; frame(now); });
}).catch(error => {
    console.error(error);
    $('play').textContent = 'Images failed to load';
});
})();
