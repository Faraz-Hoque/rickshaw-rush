/* ------------------------------------------------------------------ *
 * street.js: everything you can see. Textures, 3D models, the scrolling
 * street, the sky and the rider's handlebars. No game rules live here.
 *
 * Units are metres. The rider stays at z = 0 looking toward -z, and the
 * street moves past. x is left/right, y is up.
 * ------------------------------------------------------------------ */

/** Distance between lane centres, and the centre x of each lane. */
const LANE = 2.5;
const LANES = [-LANE, 0, LANE];
const ROAD_HALF = 4.1;
const CHUNK = 44;            // length of one recycled stretch of street
const CHUNKS = 6;

/** Each stop on the route has its own time of day. `dark` runs from 0 to 1. */
const STOPS = [
    { name: 'Sadarghat', bn: 'সদরঘাট',  top: '#2f9fd8', low: '#ffe9bd', light: '#fff4dc', dark: 0 },
    { name: 'Lalbagh',   bn: 'লালবাগ',  top: '#2f86e0', low: '#cdefff', light: '#ffffff', dark: 0 },
    { name: 'Shahbagh',  bn: 'শাহবাগ',  top: '#e8694f', low: '#ffd58c', light: '#ffd9a0', dark: .2 },
    { name: 'Farmgate',  bn: 'ফার্মগেট', top: '#6b3a96', low: '#ff9c7c', light: '#ffb08c', dark: .5 },
    { name: 'Gulshan',   bn: 'গুলশান',  top: '#141a4d', low: '#5b4a94', light: '#9aa4ff', dark: 1 },
    { name: 'Uttara',    bn: 'উত্তরা',  top: '#4a6fc4', low: '#ffc9b4', light: '#ffe0cc', dark: .25 }
];

const PAINT = { pink: '#d81b60', yellow: '#ffb300', green: '#00897b', blue: '#1e78c8', red: '#e53935', cream: '#fff3d6', ink: '#2b1a35' };
const pick = list => list[Math.floor(Math.random() * list.length)];
const between = (a, b) => a + Math.random() * (b - a);

/* ---------- Materials ---------- */

/** How far the street bends sideways and dips per metre squared. Shared by all street materials. */
const bend = { value: new THREE.Vector2(0, -.00028) };

/** Make a material follow the bend, so a street that is straight in the game rules looks winding. */
function bendy(material) {
    material.onBeforeCompile = shader => {
        shader.uniforms.uBend = bend;
        shader.vertexShader = 'uniform vec2 uBend;\n' + shader.vertexShader.replace('#include <project_vertex>', `
            vec4 bentPosition = modelMatrix * vec4(transformed, 1.0);
            float ahead = min(bentPosition.z, 0.0);
            bentPosition.xy += uBend * ahead * ahead;
            vec4 mvPosition = viewMatrix * bentPosition;
            gl_Position = projectionMatrix * mvPosition;`);
    };
    return material;
}

/** Shared material for every plain coloured part; the colour is stored in the geometry. */
const painted = bendy(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
/** Same, but unaffected by light: lamps, headlights and marigolds. */
const glowing = bendy(new THREE.MeshBasicMaterial({ vertexColors: true }));
const shadowMaterial = bendy(new THREE.MeshBasicMaterial({ color: '#1a1030', transparent: true, opacity: .35, depthWrite: false }));

/* ---------- Geometry helpers ---------- */

/** Colour a geometry, then move, rotate and scale it into place. */
function part(geometry, colour, x = 0, y = 0, z = 0, { rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1 } = {}) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    g.scale(sx, sy, sz).rotateX(rx).rotateY(ry).rotateZ(rz).translate(x, y, z);
    const c = new THREE.Color(colour), n = g.attributes.position.count, colours = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) colours.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(colours, 3));
    g.deleteAttribute('uv');
    return g;
}
const box = (w, h, d, colour, x, y, z, turn) => part(new THREE.BoxGeometry(w, h, d), colour, x, y, z, turn);
const ball = (r, colour, x, y, z, turn) => part(new THREE.IcosahedronGeometry(r, 2), colour, x, y, z, turn);

/** A round bar between two points. */
function bar(a, b, radius, colour) {
    const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(...a), new THREE.Vector3(...b)]);
    return part(new THREE.TubeGeometry(curve, 1, radius, 8), colour);
}
/** A bent tube through several points. */
function tube(points, radius, colour) {
    return part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p))), 20, radius, 10), colour);
}
/** Merge parts into one mesh, so a whole model costs a single draw call. */
function model(parts, material = painted) {
    const mesh = new THREE.Mesh(THREE.mergeGeometries(parts), material);
    mesh.frustumCulled = false;      // the bend moves things after culling would run
    return mesh;
}
function panel(w, h, texture, x, y, z, ry = 0, options = {}) {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), bendy(new THREE.MeshLambertMaterial({ map: texture, ...options })));
    mesh.position.set(x, y, z);
    mesh.rotation.y = ry;
    mesh.frustumCulled = false;
    return mesh;
}
function shadow(w, d) {
    const mesh = new THREE.Mesh(new THREE.CircleGeometry(.5, 20).rotateX(-Math.PI / 2).scale(w, 1, d), shadowMaterial);
    mesh.position.y = .03;
    mesh.frustumCulled = false;
    return mesh;
}

/* ---------- Textures, painted on canvases at start-up ---------- */

/** Paint a canvas texture. @param {(g: CanvasRenderingContext2D, w: number, h: number) => void} draw */
function paintTexture(w, h, draw) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    draw(canvas.getContext('2d'), w, h);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
}
function label(g, words, x, y, size, colour, maxWidth) {
    g.font = `${size}px Galada, "Nirmala UI", "Noto Sans Bengali", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = colour;
    g.fillText(words, x, y, maxWidth);
}
/** Scalloped border in the style of rickshaw painting. */
function scallops(g, w, h, colour, size = 14) {
    g.fillStyle = colour;
    g.beginPath();
    for (let x = 0; x <= w; x += size * 2) { for (const y of [0, h]) { g.moveTo(x, y); g.arc(x, y, size, 0, 7); } }
    for (let y = 0; y <= h; y += size * 2) { for (const x of [0, w]) { g.moveTo(x, y); g.arc(x, y, size, 0, 7); } }
    g.fill();
}
function paintedFlower(g, x, y, r, colour) {
    g.fillStyle = colour;
    for (let i = 0; i < 8; i++) {
        g.beginPath();
        g.arc(x + Math.cos(i * Math.PI / 4) * r * .65, y + Math.sin(i * Math.PI / 4) * r * .65, r * .42, 0, 7);
        g.fill();
    }
    g.fillStyle = PAINT.yellow;
    g.beginPath(); g.arc(x, y, r * .38, 0, 7); g.fill();
}

/** Turn the paper around the skyline drawing transparent, working in from the top edge. */
function cutOutSkyline(image) {
    const top = 90, w = 800, h = 280;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    g.drawImage(image, 0, top, w, h, 0, 0, w, h);
    g.fillStyle = '#fff';
    g.fillRect(520, 0, 62, 19);      // end of a cloud that pokes into the crop
    const pixels = g.getImageData(0, 0, w, h), d = pixels.data, seen = new Uint8Array(w * h), queue = [];
    const visit = i => {
        if (seen[i] || Math.min(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) < 212) return;
        seen[i] = 1;
        queue.push(i);
    };
    for (let x = 0; x < w; x++) visit(x);
    while (queue.length) {
        const i = queue.pop(), x = i % w;
        d[i * 4 + 3] = 0;
        if (x > 0) visit(i - 1);
        if (x < w - 1) visit(i + 1);
        if (i >= w) visit(i - w);
        if (i < w * (h - 1)) visit(i + w);
    }
    g.putImageData(pixels, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
}

/** One building front with a shop below. Returns the day texture and a matching map of lit windows. */
function facade(wall, trim, floors, sign, signColour) {
    const w = 256, floorH = 72, shopH = 110, h = shopH + floors * floorH;
    const lit = Array.from({ length: floors * 3 }, () => Math.random() < .6);
    const windows = (g, fill) => {
        for (let f = 0; f < floors; f++) for (let i = 0; i < 3; i++) fill(20 + i * 78, f * floorH + 16, 60, 42, lit[f * 3 + i], g);
    };
    const map = paintTexture(w, h, g => {
        g.fillStyle = wall;
        g.fillRect(0, 0, w, h);
        windows(g, (x, y, ww, wh) => {
            g.fillStyle = trim; g.fillRect(x - 5, y - 5, ww + 10, wh + 10);
            g.fillStyle = '#37536b'; g.fillRect(x, y, ww, wh);
            g.fillStyle = '#6d93ad'; g.fillRect(x, y, ww / 2 - 2, wh / 2);
            g.fillStyle = trim; g.fillRect(x + ww / 2 - 2, y, 4, wh);
        });
        for (let f = 0; f < floors; f++) { g.fillStyle = trim; g.fillRect(0, f * floorH + 67, w, 5); }
        const y = h - shopH;
        g.fillStyle = signColour; g.fillRect(0, y, w, 42);
        label(g, sign, w / 2, y + 23, 30, '#fff8e1', w - 20);
        g.fillStyle = '#4a3b45'; g.fillRect(10, y + 48, w - 20, 62);
        const goods = [PAINT.yellow, PAINT.red, PAINT.green, PAINT.blue, PAINT.pink, '#fff'];
        for (let row = 0; row < 3; row++) for (let i = 0; i < 14; i++) { g.fillStyle = goods[(i * 5 + row * 2) % 6]; g.fillRect(16 + i * 16.3, y + 53 + row * 18, 12, 13); }
    });
    const glow = paintTexture(w, h, g => {
        g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
        windows(g, (x, y, ww, wh, on) => { if (on) { g.fillStyle = '#ffc766'; g.fillRect(x, y, ww, wh); } });
        g.fillStyle = '#a8752c'; g.fillRect(10, h - 62, w - 20, 62);
        g.fillStyle = '#4a3a2a'; g.fillRect(0, h - shopH, w, 42);
    });
    const material = bendy(new THREE.MeshLambertMaterial({ map, emissive: '#ffffff', emissiveMap: glow, emissiveIntensity: 0 }));
    return { material, height: 4 + floors * 2.9 };
}

/* ---------- The street ---------- */

/**
 * Build the whole scene.
 * @param {HTMLCanvasElement} canvas
 * @param {Record<string, HTMLImageElement>} images Loaded artwork, keyed as in assets.js.
 */
function createStreet(canvas, images) {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 1, .05, 600);
    camera.rotation.order = 'YXZ';
    scene.fog = new THREE.Fog('#ffe9bd', 50, 185);

    const hemisphere = new THREE.HemisphereLight('#ffffff', '#b98f7a', 2.3);
    const sun = new THREE.DirectionalLight('#ffffff', 1.7);
    sun.position.set(-5, 9, 6);
    scene.add(hemisphere, sun);

    /* Sky */
    const skyUniforms = { top: { value: new THREE.Color() }, low: { value: new THREE.Color() } };
    const sky = new THREE.Mesh(new THREE.SphereGeometry(500, 24, 16), new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false, uniforms: skyUniforms,
        vertexShader: 'varying float h; void main() { h = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `varying float h; uniform vec3 top; uniform vec3 low;
            void main() { gl_FragColor = vec4(mix(low, top, smoothstep(0.0, 0.55, h)), 1.0);
            #include <colorspace_fragment>
            }`
    }));
    sky.renderOrder = -3;
    scene.add(sky);

    const starSpots = [];
    for (let i = 0; i < 350; i++) {
        const a = between(-1.6, 1.6), e = between(.12, 1.3);
        starSpots.push(Math.sin(a) * Math.cos(e) * 450, Math.sin(e) * 450, -Math.cos(a) * Math.cos(e) * 450);
    }
    const stars = new THREE.Points(
        new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(starSpots, 3)),
        new THREE.PointsMaterial({ color: '#fff', size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }));
    stars.renderOrder = -2;
    const disc = new THREE.Mesh(new THREE.CircleGeometry(24, 40), new THREE.MeshBasicMaterial({ fog: false, depthWrite: false, transparent: true }));
    disc.position.set(120, 150, -400);
    disc.lookAt(0, 0, 0);
    disc.renderOrder = -2;
    scene.add(stars, disc);

    /* The project's skyline drawing, standing at the end of the road */
    const skylineTexture = cutOutSkyline(images.skyline);
    const skyline = new THREE.Group();
    const skylineMaterial = new THREE.MeshBasicMaterial({ map: skylineTexture, transparent: true, alphaTest: .4, fog: false, depthWrite: false });
    for (const i of [-1, 0, 1]) {
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(210, 73.5), skylineMaterial);
        mesh.position.set(i * 205, 36, -300 + Math.abs(i) * 55);
        mesh.rotation.y = -i * .5;
        mesh.renderOrder = -1;
        skyline.add(mesh);
    }
    scene.add(skyline);

    /* Road surface: one long strip whose texture slides toward the rider */
    const ROAD_REPEAT = 8, ROAD_LENGTH = 240;
    const roadTexture = paintTexture(1024, 512, (g, w, h) => {
        const m = w / 16;                            // the texture covers 16 metres across
        const at = x => w / 2 + x * m;
        g.fillStyle = '#d9b98c'; g.fillRect(0, 0, w, h);
        g.strokeStyle = '#c4a072'; g.lineWidth = 3;
        for (let y = 0; y <= h; y += 64) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
        g.fillStyle = '#5a5566'; g.fillRect(at(-ROAD_HALF), 0, ROAD_HALF * 2 * m, h);
        for (let i = 0; i < 1800; i++) {
            g.fillStyle = Math.random() < .5 ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.07)';
            g.fillRect(between(at(-ROAD_HALF), at(ROAD_HALF)), Math.random() * h, between(2, 7), between(2, 9));
        }
        for (const side of [-1, 1]) {
            const x = at(side * ROAD_HALF) - (side > 0 ? 0 : .35 * m);
            g.fillStyle = PAINT.cream; g.fillRect(x, 0, .35 * m, h);
            g.fillStyle = PAINT.pink; g.fillRect(x, 0, .35 * m, h / 4); g.fillRect(x, h / 2, .35 * m, h / 4);
            g.fillStyle = '#ffe08a'; g.fillRect(at(side * LANE / 2) - 4, h * .1, 8, h * .42);
        }
    });
    roadTexture.wrapT = THREE.RepeatWrapping;
    roadTexture.repeat.set(1, ROAD_LENGTH / ROAD_REPEAT);
    roadTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const road = new THREE.Mesh(
        new THREE.PlaneGeometry(16, ROAD_LENGTH, 1, 80).rotateX(-Math.PI / 2),
        bendy(new THREE.MeshLambertMaterial({ map: roadTexture })));
    road.position.z = -ROAD_LENGTH / 2 + 10;
    const fields = model([part(new THREE.PlaneGeometry(500, ROAD_LENGTH, 1, 80).rotateX(-Math.PI / 2), '#5fa860', 0, -.06, -ROAD_LENGTH / 2 + 10)]);
    road.frustumCulled = false;
    scene.add(fields, road);

    /* Buildings, trees, lamps and bunting, in stretches that are reused */
    const facades = [
        facade('#f2b45c', '#fff3d6', 2, 'চা ঘর', PAINT.green),
        facade('#7cc4c0', '#fff3d6', 3, 'মিষ্টি', PAINT.pink),
        facade('#e88a78', '#ffe9c9', 2, 'বই ঘর', PAINT.blue),
        facade('#d9cdb8', '#a5533d', 4, 'ফুলের দোকান', PAINT.red),
        facade('#a9b7e0', '#ffffff', 3, 'কাপড়', '#7b3f98'),
        facade('#c9544a', '#ffd9a8', 2, 'বিরিয়ানি', '#b26a00')
    ];
    const posters = [
        paintTexture(512, 320, (g, w, h) => {
            g.fillStyle = PAINT.pink; g.fillRect(0, 0, w, h);
            scallops(g, w, h, PAINT.yellow);
            g.drawImage(images.cyclist, 34, 74, 290, 230);
            label(g, 'রিকশা', 398, 130, 66, '#ffe082');
            label(g, 'রাশ', 398, 206, 66, '#fff');
        }),
        paintTexture(512, 320, (g, w, h) => {
            g.fillStyle = PAINT.yellow; g.fillRect(0, 0, w, h);
            scallops(g, w, h, PAINT.green);
            g.drawImage(images.silhouette, 40, 70, 230, 181);
            label(g, 'রিকশা', 382, 120, 60, PAINT.ink);
            label(g, 'গ্যারেজ', 382, 196, 60, PAINT.pink);
        })
    ].map(map => bendy(new THREE.MeshLambertMaterial({ map })));

    function buildChunk(index) {
        const group = new THREE.Group();
        const solid = [], lights = [], fronts = new Map();
        const front = (material, geometry) => fronts.set(material, [...(fronts.get(material) || []), geometry]);

        for (const side of [-1, 1]) {
            for (let z = 0; z < CHUNK - 6;) {
                const w = between(7, 9.5);
                if (Math.random() < .3) {               // a gap with trees, so the skyline shows through
                    for (let i = 0; i < 2; i++) tree(solid, side * between(8.5, 12), -z - 2 - i * 4);
                    z += w;
                    continue;
                }
                const { material, height } = pick(facades), x = side * 7.6, depth = 7;
                front(material, new THREE.PlaneGeometry(w, height).rotateY(-side * Math.PI / 2).translate(x, height / 2, -z - w / 2));
                front(material, new THREE.PlaneGeometry(depth, height).translate(x + side * depth / 2, height / 2, -z));
                solid.push(box(depth + .5, .35, w + .4, '#f7e3c0', x + side * depth / 2, height + .1, -z - w / 2));
                if (Math.random() < .5) solid.push(part(new THREE.CylinderGeometry(.8, .8, 1.5, 10), '#27323d', x + side * 2.5, height + 1, -z - w / 2));
                // Striped awning
                const colour = pick([PAINT.pink, PAINT.green, PAINT.blue, PAINT.red]), stripes = 7;
                for (let i = 0; i < stripes; i++) {
                    solid.push(box(1.5, .07, w / stripes, i % 2 ? PAINT.cream : colour, x - side * .7, 2.55, -z - (i + .5) * w / stripes, { rz: side * .32 }));
                }
                z += w + between(.2, .8);
            }
            // Lamp post
            const lx = side * 5.3, lz = -CHUNK * .3 - (side > 0 ? 12 : 0);
            solid.push(bar([lx, 0, lz], [lx, 5.4, lz], .07, '#2d3a45'), bar([lx, 5.4, lz], [lx - side * 1.3, 5.6, lz], .05, '#2d3a45'));
            lights.push(ball(.2, '#fff0b8', lx - side * 1.3, 5.45, lz));
            if (Math.random() < .7) tree(solid, side * 5.8, -CHUNK * .75 - side * 4);
        }

        // Festival bunting across the street
        for (const z of [-9, -31]) {
            const poles = 6.2, colours = [PAINT.pink, PAINT.yellow, PAINT.green, PAINT.blue, PAINT.red];
            for (const s of [-1, 1]) solid.push(bar([s * 5.9, 0, z], [s * 5.9, poles, z], .05, '#8a6a4a'));
            for (let i = 0; i < 18; i++) {
                const x = -5.9 + (i + .5) * 11.8 / 18, y = poles - 1.1 * (1 - (x / 5.9) ** 2);
                solid.push(box(.7, .02, .02, '#fff', x, y, z));
                solid.push(part(new THREE.CircleGeometry(.34, 3), colours[i % 5], x, y - .2, z, { rz: -Math.PI / 2, sx: 1, sy: .9 }));
            }
        }

        // Billboard using the project's artwork
        const s = index % 2 ? 1 : -1, bx = s * 6.6, bz = -CHUNK * .52;
        solid.push(bar([bx - .9, 0, bz - .1], [bx - .9, 5, bz - .1], .08, '#5b4a3a'), bar([bx + .9, 0, bz - .1], [bx + .9, 5, bz - .1], .08, '#5b4a3a'));
        front(posters[index % 2], new THREE.PlaneGeometry(3.4, 2.1).rotateY(-s * .3).translate(bx, 4.6, bz));

        group.add(model(solid), model(lights, glowing));
        for (const [material, list] of fronts) group.add(model(list, material));
        scene.add(group);
        return group;
    }
    function tree(list, x, z) {
        const h = between(2.4, 3.4), leaves = pick(['#3f9a4d', '#2f8a55', '#e2502f']);   // red is krishnachura in bloom
        list.push(part(new THREE.CylinderGeometry(.12, .2, h, 7), '#7a5236', x, h / 2, z));
        for (let i = 0; i < 4; i++) list.push(part(new THREE.IcosahedronGeometry(between(.8, 1.2), 1), leaves, x + between(-.7, .7), h + between(0, 1), z + between(-.7, .7)));
    }
    const chunks = Array.from({ length: CHUNKS }, (_, i) => buildChunk(i));

    /* ---------- Traffic ---------- */

    const wheelGeometry = (() => {
        const list = [part(new THREE.TorusGeometry(.4, .045, 8, 24), '#1f1a26', 0, 0, 0, { ry: Math.PI / 2 }), part(new THREE.CylinderGeometry(.06, .06, .14, 8), '#1f1a26', 0, 0, 0, { rz: Math.PI / 2 })];
        for (let i = 0; i < 4; i++) list.push(box(.015, .78, .02, '#cfcbd8', 0, 0, 0, { rx: i * Math.PI / 4 }));
        return THREE.mergeGeometries(list);
    })();
    function wheel(x, y, z, size = 1) {
        const mesh = new THREE.Mesh(wheelGeometry, painted);
        mesh.position.set(x, y, z);
        mesh.scale.setScalar(size);
        mesh.frustumCulled = false;
        return mesh;
    }

    // Painted boards for the backs of rickshaws, using the project's rickshaw drawing
    const boards = [[PAINT.pink, PAINT.yellow], [PAINT.blue, PAINT.yellow], [PAINT.green, PAINT.pink]].map(([back, trim]) =>
        paintTexture(384, 256, (g, w, h) => {
            g.fillStyle = back; g.fillRect(0, 0, w, h);
            g.fillStyle = '#fff3d6';
            g.beginPath(); g.ellipse(w / 2, h / 2, 118, 98, 0, 0, 7); g.fill();
            g.drawImage(images.rickshaw, w / 2 - 78, h / 2 - 82, 156, 156);
            for (const x of [40, w - 40]) for (const y of [48, h - 48]) paintedFlower(g, x, y, 26, '#ff7eb0');
            scallops(g, w, h, trim, 12);
        }));

    /** A cycle rickshaw with driver, facing -z (away from the rider). */
    function rickshaw(variant) {
        const group = new THREE.Group();
        const colour = [PAINT.pink, PAINT.blue, PAINT.green][variant], shirt = ['#f5f5f5', '#f05938', '#ffd54f'][variant];
        const skin = '#a86a48', frame = '#241a2e';
        const parts = [
            box(1.05, .5, .75, colour, 0, .82, .55), box(1.15, .1, .85, PAINT.yellow, 0, 1.1, .5), box(1.05, .7, .1, colour, 0, 1.4, .93),
            box(.95, .1, .4, frame, 0, .5, -.05),
            // Folding hood: an arched shell with coloured ribs
            part(new THREE.CylinderGeometry(.62, .62, .95, 18, 1, true, Math.PI / 2, Math.PI), colour, 0, 1.6, .5, { rx: Math.PI / 2 }),
            part(new THREE.CircleGeometry(.62, 18, 0, Math.PI), colour, 0, 1.6, .96),
            bar([0, .45, .3], [0, .5, -1.05], .04, frame), bar([0, .5, -.75], [0, 1.02, -.62], .035, frame),
            bar([0, .42, -1.35], [0, 1.15, -1.15], .04, frame), bar([0, 1.0, -.6], [0, .95, -1.15], .035, frame),
            bar([-.33, 1.2, -1.1], [.33, 1.2, -1.1], .03, '#c8c4d2'), box(.22, .07, .28, frame, 0, 1.05, -.6),
            // Driver
            part(new THREE.CapsuleGeometry(.19, .42, 4, 10), shirt, 0, 1.45, -.68, { rx: -.35 }),
            ball(.15, skin, 0, 1.94, -.85), ball(.155, '#241a1a', 0, 1.99, -.82, { sy: .75 }),
            bar([-.2, 1.65, -.78], [-.3, 1.22, -1.1], .05, skin), bar([.2, 1.65, -.78], [.3, 1.22, -1.1], .05, skin),
            bar([-.12, 1.12, -.62], [-.14, .5, -.8], .075, '#5d7fb8'), bar([.12, 1.12, -.62], [.14, .72, -.95], .075, '#5d7fb8')
        ];
        for (const z of [.06, .5, .94]) parts.push(part(new THREE.TorusGeometry(.625, .025, 6, 18, Math.PI), PAINT.yellow, 0, 1.6, z));
        const wheels = [wheel(-.6, .45, .55, 1.05), wheel(.6, .45, .55, 1.05), wheel(0, .42, -1.35)];
        group.add(model(parts), ...wheels, shadow(1.7, 3.2), panel(1.05, .68, boards[variant], 0, 1.0, .99));
        group.userData.wheels = wheels;
        return group;
    }

    /** A green CNG auto-rickshaw, facing -z. */
    function cng() {
        const group = new THREE.Group(), green = '#1f9d55', dark = '#17333a';
        const parts = [
            box(1.35, .65, 1.9, green, 0, .72, .15), box(1.3, .12, 2.0, '#167a41', 0, 1.98, .1), box(1.3, .85, .08, green, 0, 1.45, 1.05),
            box(1.0, .6, .5, green, 0, .75, -.95), box(1.15, .8, .06, '#9fd0e0', 0, 1.48, -.9, { rx: -.12 }),
            box(1.25, .1, .08, '#ffca28', 0, 1.02, -1.0), box(.7, .45, .03, dark, 0, 1.55, 1.1), box(.9, .16, .06, PAINT.cream, 0, .62, 1.12),
            part(new THREE.CylinderGeometry(.15, .15, .1, 14), '#fff', 0, .95, -1.22, { rx: Math.PI / 2 }), box(.34, .1, .5, dark, 0, .42, -1.1)
        ];
        for (const x of [-.6, .6]) parts.push(bar([x, 1, -.85], [x, 1.95, -.75], .035, dark), bar([x, 1, .3], [x, 1.95, .3], .035, dark), bar([x, 1, 1], [x, 1.95, 1], .035, dark));
        const lamps = model([ball(.13, '#fff6c8', 0, .95, -1.24), box(.16, .12, .03, '#ff4b3e', -.52, .85, 1.12), box(.16, .12, .03, '#ff4b3e', .52, .85, 1.12)], glowing);
        const wheels = [wheel(-.58, .3, .65, .7), wheel(.58, .3, .65, .7), wheel(0, .3, -1.1, .7)];
        group.add(model(parts), lamps, ...wheels, shadow(1.9, 3));
        group.userData.wheels = wheels;
        return group;
    }

    // The project's barricade drawing on the front of a solid 3D barricade
    const barricadeTexture = paintTexture(512, 184, (g, w, h) => {
        const n = images.barricade.width / 511;      // the striped board is the top third of the drawing
        g.drawImage(images.barricade, 0, 46.5 * n, 511 * n, 172 * n, 0, 0, w, h);
    });
    function barricade() {
        const group = new THREE.Group(), parts = [box(1.9, .5, .1, '#465059', 0, .68, -.06), box(1.5, .1, .08, '#bab8b9', 0, .3, -.05)];
        for (const x of [-.72, .72]) parts.push(box(.12, .7, .12, '#d4d2d3', x, .35, -.05), box(.3, .1, .6, '#465059', x, .05, -.05));
        const lamps = model([ball(.08, '#ffb300', -.8, 1, -.06), ball(.08, '#ffb300', .8, 1, -.06)], glowing);
        group.add(model(parts), lamps, panel(1.9, .5, barricadeTexture, 0, .68, 0), shadow(2.1, .9));
        return group;
    }

    const flowerGeometry = (() => {
        const list = [ball(.09, '#c94f00', 0, 0, .1)];
        for (const [n, r, size, colour] of [[10, .2, .085, '#f57c00'], [8, .12, .08, '#ffb300']]) {
            for (let i = 0; i < n; i++) list.push(part(new THREE.IcosahedronGeometry(size, 1), colour, Math.cos(i / n * 6.283) * r, Math.sin(i / n * 6.283) * r, r < .15 ? .06 : 0));
        }
        return THREE.mergeGeometries(list);
    })();
    function flower() {
        const mesh = new THREE.Mesh(flowerGeometry, glowing);
        mesh.frustumCulled = false;
        return mesh;
    }

    /** Arch over the road that names the next stop. */
    function gate(stop) {
        const { name, bn } = STOPS[stop % STOPS.length], group = new THREE.Group();
        const sign = paintTexture(1024, 200, (g, w, h) => {
            g.fillStyle = PAINT.pink; g.fillRect(0, 0, w, h);
            scallops(g, w, h, PAINT.yellow, 16);
            label(g, name, w * .3, h / 2 + 4, 100, '#ffe082', w * .42);
            label(g, bn, w * .72, h / 2 + 4, 92, '#fff', w * .4);
        });
        const parts = [box(10.4, .25, .4, PAINT.yellow, 0, 6.35, -.1), box(10.4, .25, .4, PAINT.yellow, 0, 4.2, -.1)];
        for (const s of [-1, 1]) for (let i = 0; i < 8; i++) parts.push(box(.55, .8, .55, i % 2 ? PAINT.cream : PAINT.green, s * 4.95, .4 + i * .8, -.1));
        group.add(model(parts), panel(10, 1.95, sign, 0, 5.28, .12, 0, { emissive: '#ffffff', emissiveMap: sign, emissiveIntensity: .35 }));
        return group;
    }

    const makers = {
        barricade, flower, cng,
        rickshaw0: () => rickshaw(0), rickshaw1: () => rickshaw(1), rickshaw2: () => rickshaw(2)
    };
    const spare = {};
    /** Take a model from the pool, or build one. Gates are unique because of their text. */
    function take(kind, stop) {
        const object = kind === 'gate' ? gate(stop) : spare[kind]?.pop() || makers[kind]();
        object.userData.kind = kind;
        object.visible = true;
        scene.add(object);
        return object;
    }
    /** Return a model to the pool. */
    function give(object) {
        scene.remove(object);
        const { kind } = object.userData;
        if (kind === 'gate') {
            object.traverse(o => { if (o.isMesh) { o.geometry.dispose(); if (o.material !== painted) { o.material.map?.dispose(); o.material.dispose(); } } });
        } else (spare[kind] ||= []).push(object);
    }

    /* ---------- The rider's own rickshaw, seen from the saddle ---------- */

    const cockpit = new THREE.Group();
    const steering = new THREE.Group();
    const skin = '#d0896a', sleeve = '#f05938', chrome = '#d9d6e2';
    const grips = [
        tube([[-.36, 0, .2], [-.36, .03, .05], [-.2, .05, -.06], [0, 0, -.08], [.2, .05, -.06], [.36, .03, .05], [.36, 0, .2]], .017, chrome),
        bar([0, 0, -.08], [0, -.62, -.24], .024, '#1f1a26'),
        ball(.04, '#f2c14e', .13, .08, -.06, { sy: .7 }), ball(.01, PAINT.red, .13, .112, -.06)
    ];
    for (const s of [-1, 1]) {
        grips.push(
            part(new THREE.CylinderGeometry(.024, .024, .15, 10), PAINT.pink, s * .36, .005, .14, { rx: Math.PI / 2 }),
            part(new THREE.CapsuleGeometry(.04, .06, 4, 10), skin, s * .36, .03, .13, { rx: 1.35 }),
            bar([s * .36, .02, .2], [s * .42, -.06, .55], .042, skin), bar([s * .39, -.02, .38], [s * .47, -.12, .85], .062, sleeve),
            bar([s * .325, .03, .1], [s * .32, .005, .16], .014, skin));
        for (let i = 0; i < 4; i++) grips.push(bar([s * .36, -.01, .22], [s * (.34 + i * .018), -.13, .24], .005, [PAINT.yellow, PAINT.pink, PAINT.green, PAINT.blue][i]));
    }
    // Marigold garland along the bars
    for (let i = 0; i <= 12; i++) {
        const t = i / 12 * 2 - 1;
        grips.push(ball(.024, i % 2 ? '#ff8f00' : '#ffc107', t * .2, .035 - (1 - t * t) * .1, -.085));
    }
    steering.add(model(grips));
    const ownWheel = wheel(0, -.78, -.3, .95);
    steering.add(ownWheel);
    steering.add(model([
        part(new THREE.TorusGeometry(.43, .05, 6, 16, 1.7), PAINT.pink, 0, -.78, -.3, { ry: Math.PI / 2, sz: 1.6 }),
        ball(.055, chrome, 0, -.12, -.17)
    ]));
    steering.position.set(0, 1.25, -.85);
    steering.scale.setScalar(.88);
    cockpit.add(steering, shadow(1.3, 2.6));
    const eye = new THREE.Group();
    eye.add(camera);
    cockpit.add(eye);
    scene.add(cockpit);

    /* Particles: a small pool of little blocks */
    const crumbs = Array.from({ length: 48 }, (_, i) => {
        const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(.028), new THREE.MeshBasicMaterial({ color: ['#ffb300', '#ff7043', '#ffe082', '#d81b60'][i % 4] }));
        mesh.visible = false;
        mesh.userData = { life: 0, v: new THREE.Vector3() };
        scene.add(mesh);
        return mesh;
    });
    let nextCrumb = 0;
    /** Throw n small particles from a point. */
    function burst(x, y, z, n, power) {
        for (let i = 0; i < n; i++) {
            const c = crumbs[nextCrumb++ % crumbs.length];
            c.position.set(x + between(-.3, .3), y + between(-.25, .25), z + between(-.2, .1));
            c.userData.v.set(between(-1, 1), between(0, 1.4), between(-1, .4)).multiplyScalar(power);
            c.userData.life = between(.3, .7);
            c.visible = true;
        }
    }
    function moveCrumbs(dt) {
        for (const c of crumbs) {
            if (!c.visible) continue;
            c.userData.life -= dt;
            c.userData.v.y -= 9 * dt;
            c.position.addScaledVector(c.userData.v, dt);
            c.visible = c.userData.life > 0;
        }
    }

    /* ---------- Per-frame updates ---------- */

    const colourA = new THREE.Color(), colourB = new THREE.Color(), night = new THREE.Color('#5a5fae'), white = new THREE.Color('#ffffff');
    /** Blend the sky, fog and lights between stops. `at` is the distance in stops, e.g. 2.5. */
    function setMood(at) {
        const a = STOPS[Math.floor(at) % STOPS.length], b = STOPS[(Math.floor(at) + 1) % STOPS.length];
        const t = Math.max(0, (at % 1 - .75) / .25), mix = (out, key) => out.copy(colourA.set(a[key])).lerp(colourB.set(b[key]), t);
        const dark = a.dark + (b.dark - a.dark) * t;
        mix(skyUniforms.top.value, 'top');
        mix(skyUniforms.low.value, 'low');
        scene.fog.color.copy(skyUniforms.low.value);
        mix(sun.color, 'light');
        sun.intensity = 1.7 - dark * 1.1;
        hemisphere.color.copy(white).lerp(night, dark * .7);
        hemisphere.intensity = 2.3 - dark * .7;
        stars.material.opacity = Math.max(0, dark * 2 - 1);
        disc.material.color.copy(white).lerp(sun.color, dark < .9 ? .8 : 0);
        skylineMaterial.color.copy(white).lerp(skyUniforms.low.value, .55).multiplyScalar(1 - dark * .35);
        for (const f of facades) f.material.emissiveIntensity = dark * .95;
    }

    /** Scroll the street to a travelled distance. */
    function scroll(travel) {
        roadTexture.offset.y = (travel / ROAD_REPEAT) % 1;
        chunks.forEach((c, i) => {
            const total = CHUNK * CHUNKS;
            c.position.z = CHUNK - (((i * CHUNK - travel) % total + total) % total) + 6;
        });
        bend.value.x = Math.sin(travel / 190) * .0011 * Math.min(1, travel / 150);
        skyline.position.x = bend.value.x * 40000;
        skyline.position.y = bend.value.y * 40000 - 3;
    }

    let quality = 2;
    /** Fit the picture to the window, widening the view on tall phones so all lanes stay visible. */
    function resize() {
        const w = innerWidth, h = innerHeight;
        if (!w || !h) return;
        renderer.setPixelRatio(Math.min(devicePixelRatio || 1, quality));
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        const wide = 2 * Math.atan(Math.tan(31 * Math.PI / 180) / camera.aspect) * 180 / Math.PI;
        camera.fov = Math.max(66, Math.min(88, wide));
        camera.updateProjectionMatrix();
    }
    /** Drop the resolution one step on slow devices. @returns {boolean} False once at the lowest. */
    function lowerQuality() {
        if (quality <= 1) return false;
        quality -= .5;
        resize();
        return true;
    }
    resize();

    return {
        renderer, scene, camera, eye, cockpit, steering, ownWheel,
        take, give, burst, moveCrumbs, setMood, scroll, resize, lowerQuality,
        render: () => renderer.render(scene, camera)
    };
}
