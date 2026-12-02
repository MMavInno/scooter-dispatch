// Tabletop 3D city for the dispatch dashboard.
// Built into dashboard/vendor/city3d.bundle.js by `npm run build` in tools/city.
// Models: Kenney City Kit and Car Kit (CC0). Renderer: three.js (MIT).
import * as THREE from "three";
import {GLTFLoader} from "three/examples/jsm/loaders/GLTFLoader.js";
import {EffectComposer} from "three/examples/jsm/postprocessing/EffectComposer.js";
import {RenderPass} from "three/examples/jsm/postprocessing/RenderPass.js";
import {UnrealBloomPass} from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import {OutputPass} from "three/examples/jsm/postprocessing/OutputPass.js";
import {ShaderPass} from "three/examples/jsm/postprocessing/ShaderPass.js";
import modelData from "../city-models.glb";

const BACKDROP = "#08090b";
const STOCK = {shortage: "#ff7a66", target: "#4fe0a2", surplus: "#6fb3ff"};
const SKY = [
    // hour, sun colour, sun, ambient, ground bounce, night (0 day, 1 night)
    [0, "#8ea2ff", .35, .35, "#1a2240", 1],
    [5.5, "#9aa8ff", .45, .42, "#1e2644", .9],
    [7, "#ffc08a", 2.1, .8, "#5a4a52", .25],
    [9.5, "#fff4e2", 3.0, 1.05, "#8a8f9a", 0],
    [16, "#fff0d8", 2.9, 1.0, "#8a8f9a", 0],
    [18.5, "#ff9a66", 1.9, .75, "#5e4652", .35],
    [20.5, "#8b97ff", .5, .4, "#1c2442", .95],
    [24, "#8ea2ff", .35, .35, "#1a2240", 1],
];
// Backdrop palettes: base colour and three drifting lights.
const BACKDROPS = [
    ["graphite", "Graphite", "#000000", "#ffffff", "#9aa3b5", "#d2c2b0"],
    ["midnight", "Midnight", "#01030a", "#4d7cff", "#2a3f9e", "#8fb1ff"],
    ["aurora", "Aurora", "#000605", "#2ee6a8", "#7c5cff", "#1fb5ff"],
    ["sunset", "Sunset", "#070302", "#ff7a45", "#ff3d7f", "#ffc06b"],
    ["orchid", "Orchid", "#050208", "#a26bff", "#ff5ad1", "#5b6bff"],
];
const BACKDROP_KEY = "scooter-dispatch-backdrop";
function savedBackdrop() {
    try {
        return localStorage.getItem(BACKDROP_KEY) ?? BACKDROPS[0][0];
    } catch {
        return BACKDROPS[0][0];
    }
}
const HOME = {wide: {radius: 17, polar: .86, azimuth: -.5}, compact: {radius: 18.5, polar: .8, azimuth: -.5}};
const cameraMemory = new Map();
let modelsPromise;

function supported() {
    try {
        const canvas = document.createElement("canvas");
        return Boolean(canvas.getContext("webgl2"));
    } catch {
        return false;
    }
}

function loadModels() {
    modelsPromise ??= new Promise((resolve, reject) => {
        const bytes = Uint8Array.from(atob(modelData), char => char.charCodeAt(0));
        new GLTFLoader().parse(bytes.buffer, "", gltf => {
            const models = {};
            for (const node of gltf.scene.children) {
                node.traverse(child => {
                    if (child.isMesh) {
                        child.castShadow = child.receiveShadow = true;
                        child.material.roughness = .72;
                        child.material.metalness = 0;
                    }
                });
                models[node.name] = node;
            }
            resolve(models);
        }, reject);
    });
    return modelsPromise;
}

function sky(hour) {
    const h = ((hour % 24) + 24) % 24;
    const i = SKY.findIndex(key => key[0] > h);
    const [h0, ...a] = SKY[i - 1];
    const [h1, ...b] = SKY[i];
    const t = (h - h0) / (h1 - h0);
    const mix = (x, y) => x + (y - x) * t;
    return {
        hour: h, sun: new THREE.Color(a[0]).lerp(new THREE.Color(b[0]), t), sunIntensity: mix(a[1], b[1]),
        ambient: mix(a[2], b[2]), bounce: new THREE.Color(a[3]).lerp(new THREE.Color(b[3]), t), night: mix(a[4], b[4]),
    };
}

function canvasTexture(width, height, paint, colour = true) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    paint(canvas.getContext("2d"), width, height);
    const texture = new THREE.CanvasTexture(canvas);
    if (colour) texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
}

function ribbon(segments, width, repeat = 0) {
    const positions = [];
    const uvs = [];
    const indices = [];
    for (const [[ax, az], [bx, bz]] of segments) {
        const length = Math.hypot(bx - ax, bz - az);
        if (length < 1e-4) continue;
        const nx = -(bz - az) / length * width / 2;
        const nz = (bx - ax) / length * width / 2;
        const base = positions.length / 3;
        positions.push(ax + nx, 0, az + nz, ax - nx, 0, az - nz, bx + nx, 0, bz + nz, bx - nx, 0, bz - nz);
        const end = repeat ? length * repeat : 1;
        uvs.push(0, 1, 0, 0, end, 1, end, 0);
        indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(positions.map((_, i) => i % 3 === 1 ? 1 : 0), 3));
    geometry.setIndex(indices);
    return geometry;
}

function roundedRect(width, depth, radius) {
    const shape = new THREE.Shape();
    const x = -width / 2;
    const y = -depth / 2;
    shape.moveTo(x + radius, y);
    shape.lineTo(x + width - radius, y);
    shape.quadraticCurveTo(x + width, y, x + width, y + radius);
    shape.lineTo(x + width, y + depth - radius);
    shape.quadraticCurveTo(x + width, y + depth, x + width - radius, y + depth);
    shape.lineTo(x + radius, y + depth);
    shape.quadraticCurveTo(x, y + depth, x, y + depth - radius);
    shape.lineTo(x, y + radius);
    shape.quadraticCurveTo(x, y, x + radius, y);
    return shape;
}

function distanceToSegment(x, z, [[ax, az], [bx, bz]]) {
    const dx = bx - ax;
    const dz = bz - az;
    const length = dx * dx + dz * dz;
    const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / length)) : 0;
    return {distance: Math.hypot(x - ax - t * dx, z - az - t * dz), angle: Math.atan2(dx, dz)};
}

function create(host, data, districts, label, handlers, helpers) {
    const {onDistrict, onTruck} = handlers;
    const {element, svg, mapButton, DISTRICT_TYPES, TRAIL_WINDOWS, roadKey, travelledRoads, normalize} = helpers;
    const wide = Boolean(onDistrict);
    const values = Object.values(districts);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let renderer;
    try {
        renderer = new THREE.WebGLRenderer({antialias: false, powerPreference: "high-performance"});
    } catch {
        return null;
    }
    const pixelRatio = Math.min(window.devicePixelRatio || 1, wide ? 2 : 1.5);
    renderer.setPixelRatio(pixelRatio);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.AgXToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(BACKDROP);
    const camera = new THREE.PerspectiveCamera(30, 2.25, .1, 200);
    const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, {type: THREE.HalfFloatType, samples: 4}));
    composer.addPass(new RenderPass(scene, camera));
    // A single NaN or infinite pixel would spread across the whole frame through the bloom blur.
    composer.addPass(new ShaderPass(new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        uniforms: {tDiffuse: {value: null}},
        vertexShader: "out vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader: "uniform sampler2D tDiffuse; in vec2 vUv; out vec4 outColor; void main() { vec4 c = texture(tDiffuse, vUv); bvec4 bad = bvec4(isnan(c.r) || isinf(c.r), isnan(c.g) || isinf(c.g), isnan(c.b) || isinf(c.b), isnan(c.a) || isinf(c.a)); outColor = any(bad) ? vec4(0.0, 0.0, 0.0, 1.0) : min(c, vec4(24.0)); }",
    })));
    const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), .55, .5, .82);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());

    const hemisphere = new THREE.HemisphereLight(0xdfe8ff, 0x8a8f9a, 1);
    const sun = new THREE.DirectionalLight(0xffffff, 3);
    sun.castShadow = true;
    sun.shadow.mapSize.set(wide ? 4096 : 2048, wide ? 4096 : 2048);
    Object.assign(sun.shadow.camera, {left: -10, right: 10, top: 10, bottom: -10, near: 1, far: 50});
    sun.shadow.bias = -.0004;
    sun.shadow.normalBias = .02;
    sun.shadow.radius = 4;
    scene.add(hemisphere, sun, sun.target);

    // Geometry of the board.
    const points = Object.fromEntries(values.map(district => [district.id, normalize(district)]));
    const xs = Object.values(points).map(p => p[0]);
    const zs = Object.values(points).map(p => p[1]);
    const bounds = {
        minX: Math.min(...xs) - 1.9, maxX: Math.max(...xs) + 1.9,
        minZ: Math.min(...zs) - 1.9, maxZ: Math.max(...zs) + 1.9,
    };
    const boardWidth = bounds.maxX - bounds.minX;
    const boardDepth = bounds.maxZ - bounds.minZ;
    const centre = new THREE.Vector3((bounds.minX + bounds.maxX) / 2, 0, (bounds.minZ + bounds.maxZ) / 2);
    const roadLines = data.roads.map(road => road.map(id => points[id]));

    const board = new THREE.Group();
    scene.add(board);
    const slab = new THREE.Mesh(
        new THREE.ExtrudeGeometry(roundedRect(boardWidth, boardDepth, .28), {depth: .45, bevelEnabled: true, bevelThickness: .06, bevelSize: .06, bevelSegments: 4, curveSegments: 16}),
        [new THREE.MeshStandardMaterial({color: 0xd9dbd6, roughness: .9}), new THREE.MeshStandardMaterial({color: 0x2a2e36, roughness: .7})],
    );
    slab.rotation.x = Math.PI / 2;
    slab.position.set(centre.x, 0, centre.z);
    board.position.y = .066;  // lift streets and models above the slab's bevel
    slab.receiveShadow = true;
    scene.add(slab);
    const shadowTexture = canvasTexture(256, 256, (context, size) => {
        const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
        gradient.addColorStop(0, "rgba(0,0,0,.7)");
        gradient.addColorStop(1, "rgba(0,0,0,0)");
        context.fillStyle = gradient;
        context.fillRect(0, 0, size, size);
    });
    const contact = new THREE.Mesh(new THREE.PlaneGeometry(boardWidth * 1.5, boardDepth * 1.6),
        new THREE.MeshBasicMaterial({map: shadowTexture, transparent: true, depthWrite: false}));
    contact.rotation.x = -Math.PI / 2;
    contact.position.set(centre.x, -.62, centre.z + .4);
    scene.add(contact);
    const glowTexture = canvasTexture(256, 256, (context, size) => {
        const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
        gradient.addColorStop(0, "rgba(255,255,255,.09)");
        gradient.addColorStop(1, "rgba(255,255,255,0)");
        context.fillStyle = gradient;
        context.fillRect(0, 0, size, size);
    });
    const underGlow = new THREE.Mesh(new THREE.PlaneGeometry(boardWidth * 2.4, boardDepth * 2.4),
        new THREE.MeshBasicMaterial({map: glowTexture, transparent: true, depthWrite: false}));
    underGlow.visible = false;
    // Behind the city: a black dome with slow, soft light drifting across it.
    const backdrop = new THREE.Mesh(new THREE.SphereGeometry(90, 48, 24), new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
            uTime: {value: 0}, uResolution: {value: new THREE.Vector2(1, 1)}, uBase: {value: new THREE.Color(BACKDROP)},
            uA: {value: new THREE.Color()}, uB: {value: new THREE.Color()}, uC: {value: new THREE.Color()},
        },
        vertexShader: "varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader: `
            uniform float uTime; uniform vec2 uResolution; uniform vec3 uBase; uniform vec3 uA; uniform vec3 uB; uniform vec3 uC;
            float light(vec2 p, vec2 c, float r) { vec2 d = p - c; return exp(-dot(d, d) / (r * r)); }
            void main() {
                vec2 uv = gl_FragCoord.xy / uResolution;
                vec2 p = uv - 0.5;
                p.x *= uResolution.x / uResolution.y;
                float t = uTime * 0.11;
                vec2 a = vec2(0.62 * sin(t * 0.9), 0.30 * cos(t * 0.7) + 0.10);
                vec2 b = vec2(0.70 * cos(t * 0.6 + 2.0), 0.28 * sin(t * 0.8 + 1.0) - 0.12);
                vec2 c = vec2(0.45 * sin(t * 0.5 + 4.0), 0.36 * cos(t * 0.45 + 3.0));
                vec3 colour = uBase;
                colour += uA * 0.20 * light(p, a, 0.42);
                colour += uB * 0.16 * light(p, b, 0.50);
                colour += uC * 0.10 * light(p, c, 0.34);
                colour *= 1.0 - 0.55 * smoothstep(0.35, 0.95, length(uv - 0.5) * 1.35);
                float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
                gl_FragColor = vec4(colour + (grain - 0.5) * 0.006, 1.0);
            }`,
    }));
    const setBackdrop = id => {
        const palette = BACKDROPS.find(entry => entry[0] === id) ?? BACKDROPS[0];
        const uniforms = backdrop.material.uniforms;
        uniforms.uBase.value.set(palette[2]);
        uniforms.uA.value.set(palette[3]);
        uniforms.uB.value.set(palette[4]);
        uniforms.uC.value.set(palette[5]);
        scene.background.set(palette[2]);
        for (const swatch of host.querySelectorAll("[data-backdrop]")) swatch.setAttribute("aria-checked", String(swatch.dataset.backdrop === palette[0]));
    };
    const onBackdrop = event => setBackdrop(event.detail);
    window.addEventListener("scooter-backdrop", onBackdrop);
    backdrop.renderOrder = -1;
    backdrop.frustumCulled = false;
    scene.add(backdrop);
    // The page theme sets the backdrop colour.
    const applyTheme = () => {
        const styles = getComputedStyle(host);
        const backdropColour = styles.getPropertyValue("--scene-bg").trim();
        const accent = styles.getPropertyValue("--accent").trim();
        void backdropColour;
        if (accent) underGlow.material.color.set(accent);
        const light = new THREE.Color(scene.background).getHSL({}).l > .5;
        contact.material.opacity = light ? .35 : 1;
        bloom.threshold = light ? 1.05 : .82;
    };
    window.addEventListener("scooter-theme", applyTheme);
    underGlow.rotation.x = -Math.PI / 2;
    underGlow.position.set(centre.x, -.7, centre.z);
    scene.add(underGlow);

    // Park lawn.
    const park = values.find(district => district.kind === "park");
    const parkPoint = park ? points[park.id] : null;
    if (parkPoint) {
        const lawn = new THREE.Mesh(new THREE.CircleGeometry(1.15, 48), new THREE.MeshStandardMaterial({color: 0x8fcf7a, roughness: 1}));
        lawn.rotation.x = -Math.PI / 2;
        lawn.scale.set(1.25, .85, 1);
        lawn.position.set(parkPoint[0], .006, parkPoint[1]);
        lawn.receiveShadow = true;
        board.add(lawn);
    }

    // Streets: kerb, asphalt and lane markings, with a paved plaza at each district.
    const kerb = new THREE.MeshStandardMaterial({color: 0xbfc2c0, roughness: .9});
    const asphalt = new THREE.MeshStandardMaterial({color: 0x3b3f48, roughness: .85});
    const laneTexture = canvasTexture(64, 8, context => {
        context.fillStyle = "#fff";
        context.fillRect(0, 2, 30, 4);
    });
    laneTexture.wrapS = THREE.RepeatWrapping;
    const lane = new THREE.MeshBasicMaterial({map: laneTexture, transparent: true, opacity: .75, depthWrite: false, color: 0xf3f0e6});
    const addRibbon = (segments, width, material, y) => {
        const mesh = new THREE.Mesh(ribbon(segments, width, material.map ? 3 : 0), material);
        mesh.position.y = y;
        mesh.receiveShadow = true;
        board.add(mesh);
        return mesh;
    };
    addRibbon(roadLines, .66, kerb, .012);
    addRibbon(roadLines, .5, asphalt, .02);
    addRibbon(roadLines, .035, lane, .024);
    const plazaGeometry = new THREE.CylinderGeometry(.62, .62, .03, 48);
    const plazaMaterial = new THREE.MeshStandardMaterial({color: 0xcfd1cc, roughness: .85});
    const junctionGeometry = new THREE.CircleGeometry(.46, 40);
    for (const point of Object.values(points)) {
        const plaza = new THREE.Mesh(plazaGeometry, plazaMaterial);
        plaza.position.set(point[0], .016, point[1]);
        plaza.receiveShadow = true;
        const junction = new THREE.Mesh(junctionGeometry, asphalt);
        junction.rotation.x = -Math.PI / 2;
        junction.position.set(point[0], .033, point[1]);
        junction.receiveShadow = true;
        board.add(plaza, junction);
    }

    // Dynamic road layers.
    const glow = (colour, opacity) => new THREE.MeshBasicMaterial({color: colour, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending});
    const dashTexture = canvasTexture(64, 4, context => {
        context.fillStyle = "#fff";
        context.fillRect(0, 0, 30, 4);
    });
    dashTexture.wrapS = THREE.RepeatWrapping;
    const layer = (material, y) => {
        const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
        mesh.position.y = y;
        mesh.renderOrder = 3;
        board.add(mesh);
        return mesh;
    };
    const setRibbon = (mesh, segments, width, repeat = 0) => {
        mesh.geometry.dispose();
        mesh.geometry = ribbon(segments, width, repeat);
    };
    const segmentsOf = roads => roads.map(road => road.map(id => points[id]));
    const closures = data.roads.map(road => {
        const [a, b] = road.map(id => points[id]);
        const stripes = canvasTexture(64, 64, context => {
            context.fillStyle = "#ff4d5e";
            context.fillRect(0, 0, 64, 64);
            context.fillStyle = "#ffffff";
            for (let i = -64; i < 128; i += 32) {
                context.beginPath();
                context.moveTo(i, 0);
                context.lineTo(i + 16, 0);
                context.lineTo(i + 80, 64);
                context.lineTo(i + 64, 64);
                context.fill();
            }
        });
        stripes.wrapS = stripes.wrapT = THREE.RepeatWrapping;
        const surface = new THREE.Mesh(ribbon([[a, b]], .52, 2.2), new THREE.MeshBasicMaterial({map: stripes, transparent: true, opacity: .9}));
        surface.position.y = .036;
        surface.visible = false;
        const works = new THREE.Group();
        works.position.set((a[0] + b[0]) / 2, .02, (a[1] + b[1]) / 2);
        works.rotation.y = Math.atan2(b[0] - a[0], b[1] - a[1]);
        works.visible = false;
        board.add(surface, works);
        return {key: roadKey(road), surface, works, lamps: []};
    });
    const plannedRoutes = data.trucks.map(truck => layer(new THREE.MeshBasicMaterial({
        color: truck.color, map: dashTexture, transparent: true, opacity: .9, depthWrite: false,
    }), .045));
    const trails = data.trucks.map(truck => TRAIL_WINDOWS.map(([, , opacity]) => ({
        halo: layer(glow(truck.color, .35 * opacity), .05),
        core: layer(new THREE.MeshBasicMaterial({color: new THREE.Color(truck.color).multiplyScalar(2.2), transparent: true, opacity, depthWrite: false}), .055),
        opacity,
    })));
    const originalRoute = layer(new THREE.MeshBasicMaterial({color: 0xe8e9ee, map: dashTexture, transparent: true, opacity: .8, depthWrite: false}), .06);
    const detourRoute = layer(new THREE.MeshBasicMaterial({color: new THREE.Color("#7c86ff").multiplyScalar(2.4), transparent: true, depthWrite: false}), .065);

    // District beacons: a status ring on the plaza and a light column sized by stock.
    const ringGeometry = new THREE.TorusGeometry(.58, .035, 12, 72);
    const columnGeometry = new THREE.CylinderGeometry(.09, .09, 1, 24, 1, true);
    columnGeometry.translate(0, .5, 0);
    const capGeometry = new THREE.SphereGeometry(.11, 24, 16);
    const labelLayer = element("div", "map-labels");
    const districtMarks = values.map(district => {
        const [type, colour, iconPath] = DISTRICT_TYPES[district.kind] ?? DISTRICT_TYPES.district;
        const [x, z] = points[district.id];
        const ringMaterial = new THREE.MeshBasicMaterial({color: STOCK.target});
        const ring = new THREE.Mesh(ringGeometry, ringMaterial);
        ring.rotation.x = Math.PI / 2;
        ring.position.set(x, .05, z);
        const columnMaterial = glow(STOCK.target, .4);
        const column = new THREE.Mesh(columnGeometry, columnMaterial);
        column.position.set(x, .04, z);
        const cap = new THREE.Mesh(capGeometry, new THREE.MeshBasicMaterial({color: STOCK.target}));
        board.add(ring, column, cap);

        const tag = element("div", "district-tag");
        const icon = svg("svg", {class: "tag-icon", viewBox: "-10 -10 20 20", "aria-hidden": "true"});
        icon.append(svg("path", {d: iconPath}));
        const text = element("span", "tag-text");
        const name = element("span", "tag-name", district.name);
        const stock = element("span", "tag-stock");
        text.append(name, stock);
        tag.append(icon, text);
        tag.style.setProperty("--kind", colour);
        if (onDistrict) mapButton(tag, "Inspect " + district.name, () => onDistrict(district.id));
        labelLayer.append(tag);
        return {district, type, x, z, ring, ringMaterial, column, columnMaterial, cap, tag, stock, height: .4};
    });

    // Vans and scenery wait for the models.
    const truckMarks = data.trucks.map((truck, index) => {
        const group = new THREE.Group();
        const beacon = new THREE.Mesh(new THREE.SphereGeometry(.05, 16, 12), new THREE.MeshBasicMaterial({color: new THREE.Color(truck.color).multiplyScalar(3)}));
        beacon.position.y = .3;
        beacon.visible = false;
        const halo = new THREE.Mesh(new THREE.CircleGeometry(.36, 40), glow(truck.color, .45));
        halo.rotation.x = -Math.PI / 2;
        halo.position.y = .05;
        group.add(beacon, halo);
        board.add(group);
        const tag = element("div", "truck-tag", truck.id);
        tag.style.setProperty("--van", truck.color);
        if (onTruck) mapButton(tag, "Highlight van " + truck.id, () => onTruck(truck.id));
        labelLayer.append(tag);
        return {group, beacon, halo, tag, heading: 0, index, placed: false};
    });
    const lamps = [];
    let ready = false;

    loadModels().then(models => {
        if (disposed) return;
        const place = (name, x, z, scale, angle = 0) => {
            const object = models[name].clone();
            object.scale.setScalar(scale);
            object.position.set(x, .03, z);
            object.rotation.y = angle;
            board.add(object);
            return object;
        };
        const busiest = values.find(district => district.kind === "business");
        const housing = values.filter(district => district.kind === "housing").map(district => points[district.id]);
        const businessPoint = busiest ? points[busiest.id] : [0, 0];
        let seed = 0x5eed;
        const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
        const pick = list => list[Math.floor(random() * list.length)];
        const skyscrapers = "abcde".split("").map(n => "building-skyscraper-" + n);
        const midrise = "abcdefgh".split("").map(n => "building-" + n);
        const houses = "acghijklmq".split("").map(n => "building-type-" + n);
        const towers = "abcdefghijklm".split("").map(n => "low-detail-building-" + n);
        const step = .62;
        for (let x = bounds.minX + .45; x <= bounds.maxX - .4; x += step) {
            for (let z = bounds.minZ + .45; z <= bounds.maxZ - .4; z += step) {
                const jx = x + (random() - .5) * .12;
                const jz = z + (random() - .5) * .12;
                const nearest = roadLines.map(line => distanceToSegment(jx, jz, line)).sort((a, b) => a.distance - b.distance)[0];
                if (nearest && nearest.distance < .5) continue;
                if (Object.values(points).some(([px, pz]) => Math.hypot(jx - px, jz - pz) < .85)) continue;
                const toPark = parkPoint ? Math.hypot((jx - parkPoint[0]) / 1.25, (jz - parkPoint[1]) / .85) : 9;
                if (toPark < 1.2) {
                    if (random() < .7) place(random() < .5 ? "tree-large" : "tree-small", jx, jz, 1.6 + random() * .6, random() * 6);
                    continue;
                }
                const edge = Math.min(jx - bounds.minX, bounds.maxX - jx, jz - bounds.minZ, bounds.maxZ - jz);
                const angle = nearest ? Math.round(nearest.angle / (Math.PI / 2)) * Math.PI / 2 : 0;
                const toBusiness = Math.hypot(jx - businessPoint[0], jz - businessPoint[1]);
                const toHousing = Math.min(...housing.map(([px, pz]) => Math.hypot(jx - px, jz - pz)), 9);
                if (random() < .12) {
                    place(random() < .6 ? "tree-large" : "tree-small", jx, jz, 1.5 + random() * .5, random() * 6);
                } else if (toBusiness < 2.2) {
                    place(pick(skyscrapers), jx, jz, .38 + random() * .05, angle);
                } else if (toHousing < 2.3) {
                    place(pick(houses), jx, jz, .4, angle);
                } else if (edge < .9 && random() < .5) {
                    place(pick(towers), jx, jz, .85, angle);
                } else {
                    place(pick(midrise), jx, jz, .5, angle);
                }
            }
        }
        // Street lamps along every road; they light up at night.
        const bulbMaterial = new THREE.MeshBasicMaterial({color: new THREE.Color("#ffd9a0")});
        for (const [[ax, az], [bx, bz]] of roadLines) {
            const length = Math.hypot(bx - ax, bz - az);
            const nx = -(bz - az) / length;
            const nz = (bx - ax) / length;
            for (let t = .9; t < length - .8; t += 1.1) {
                const x = ax + (bx - ax) * t / length + nx * .36;
                const z = az + (bz - az) * t / length + nz * .36;
                const lamp = place("light-square", x, z, .75, Math.atan2(nx, nz) + Math.PI);
                const bulb = new THREE.Mesh(new THREE.SphereGeometry(.03, 10, 8), bulbMaterial);
                bulb.position.set(x - nx * .14, .46, z - nz * .14);
                board.add(bulb);
                lamps.push(bulb);
            }
        }
        // Road works for each potential closure.
        for (const closure of closures) {
            for (const [dx, dz, angle] of [[-.17, -.18, 0], [0, -.18, 0], [.17, -.18, 0], [-.17, .18, 0], [0, .18, 0], [.17, .18, 0]]) {
                const barrier = models["construction-barrier"].clone();
                barrier.scale.setScalar(1.5);
                barrier.position.set(dx, 0, dz);
                barrier.rotation.y = Math.PI / 2 + angle;
                closure.works.add(barrier);
            }
            for (const dz of [-.36, .36]) {
                const cone = models.cone.clone();
                cone.scale.setScalar(.22);
                cone.position.set(0, 0, dz);
                closure.works.add(cone);
            }
            for (const dx of [-.24, .24]) {
                const light = models["construction-light"].clone();
                light.scale.setScalar(1.5);
                light.position.set(dx, 0, 0);
                closure.works.add(light);
                const flash = new THREE.Mesh(new THREE.SphereGeometry(.035, 12, 8), new THREE.MeshBasicMaterial({color: new THREE.Color("#ff8a3d").multiplyScalar(4)}));
                flash.position.set(dx, .36, 0);
                closure.works.add(flash);
                closure.lamps.push(flash);
            }
        }
        for (const mark of truckMarks) {
            const van = models.delivery.clone();
            van.scale.setScalar(.15);
            van.rotation.y = Math.PI / 2;
            mark.group.add(van);
            const lights = new THREE.MeshBasicMaterial({color: new THREE.Color("#fff4d6").multiplyScalar(3)});
            for (const side of [-.05, .05]) {
                const headlight = new THREE.Mesh(new THREE.SphereGeometry(.018, 8, 6), lights);
                headlight.position.set(.245, .09, side * 1.3);
                mark.group.add(headlight);
            }
        }
        ready = true;
        host.classList.add("is-ready");
    }).catch(() => host.classList.add("is-ready"));

    // Canvas, overlays and controls.
    const canvas = renderer.domElement;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", label);
    const controls = element("div", "map-controls");
    const control = (name, path, action) => {
        const button = element("button", "map-control");
        button.type = "button";
        button.title = name;
        button.setAttribute("aria-label", name);
        const icon = svg("svg", {viewBox: "0 0 20 20", "aria-hidden": "true"});
        icon.append(svg("path", {d: path}));
        button.append(icon);
        button.addEventListener("click", action);
        controls.append(button);
    };
    const home = wide ? HOME.wide : HOME.compact;
    const saved = cameraMemory.get(host.id);
    const view = saved ? {...saved} : {...home};
    let intro = saved || reducedMotion ? null : {start: performance.now(), from: {radius: home.radius * 1.55, polar: .38, azimuth: home.azimuth - 1.25}};
    let spin = {azimuth: 0, polar: 0};
    let autoOrbit = false;
    const zoom = factor => {
        view.radius = Math.min(32, Math.max(7, view.radius * factor));
        intro = null;
    };
    control("Zoom in", "M10 4v12M4 10h12", () => zoom(.84));
    control("Zoom out", "M4 10h12", () => zoom(1.2));
    control("Reset view", "M4 10a6 6 0 1 0 2-4.5M4 3v3.5h3.5", () => {
        Object.assign(view, home);
        spin = {azimuth: 0, polar: 0};
    });
    control("Orbit", "M10 3a7 3 0 1 1 0 .01M3 10a7 3 0 0 0 14 0", event => {
        autoOrbit = !autoOrbit;
        event.currentTarget.setAttribute("aria-pressed", String(autoOrbit));
    });
    controls.lastChild.setAttribute("aria-pressed", "false");
    const hint = element("p", "map-hint", "Drag to orbit · Ctrl + scroll to zoom");
    const picker = element("div", "backdrop-picker");
    picker.setAttribute("role", "radiogroup");
    picker.setAttribute("aria-label", "Background");
    picker.append(element("span", "backdrop-label", "Background"));
    for (const [id, name, base, a, b] of BACKDROPS) {
        const swatch = element("button", "backdrop-swatch");
        swatch.type = "button";
        swatch.title = name;
        swatch.dataset.backdrop = id;
        swatch.setAttribute("role", "radio");
        swatch.setAttribute("aria-label", name + " background");
        swatch.style.setProperty("--swatch", `radial-gradient(circle at 30% 30%, ${a}, ${b} 55%, ${base})`);
        swatch.addEventListener("click", () => {
            try {
                localStorage.setItem(BACKDROP_KEY, id);
            } catch {
                // The choice then lasts for this page only.
            }
            window.dispatchEvent(new CustomEvent("scooter-backdrop", {detail: id}));
        });
        picker.append(swatch);
    }
    const loader = element("div", "map-loader");
    loader.append(element("span", "map-loader-bar"), element("span", "", "Building the city"));
    host.classList.add("is-3d");
    host.classList.toggle("is-compact", !wide);
    host.classList.remove("is-ready");
    host.replaceChildren(canvas, labelLayer, controls, hint, loader, ...(wide ? [picker] : []));

    const pointers = new Map();
    let pinch = 0;
    canvas.addEventListener("pointerdown", event => {
        canvas.setPointerCapture(event.pointerId);
        pointers.set(event.pointerId, {x: event.clientX, y: event.clientY});
        intro = null;
        host.classList.add("is-dragging");
    });
    canvas.addEventListener("pointermove", event => {
        const last = pointers.get(event.pointerId);
        if (!last) return;
        if (pointers.size === 2) {
            const [a, b] = [...pointers.values()];
            const before = Math.hypot(a.x - b.x, a.y - b.y);
            pointers.set(event.pointerId, {x: event.clientX, y: event.clientY});
            const [c, d] = [...pointers.values()];
            const after = Math.hypot(c.x - d.x, c.y - d.y);
            if (pinch && before && after) zoom(before / after);
            pinch = after;
            return;
        }
        pointers.set(event.pointerId, {x: event.clientX, y: event.clientY});
        spin = {azimuth: -(event.clientX - last.x) * .005, polar: -(event.clientY - last.y) * .004};
        view.azimuth += spin.azimuth;
        view.polar = Math.min(1.25, Math.max(.32, view.polar + spin.polar));
    });
    const release = event => {
        pointers.delete(event.pointerId);
        pinch = 0;
        if (!pointers.size) host.classList.remove("is-dragging");
    };
    canvas.addEventListener("pointerup", release);
    canvas.addEventListener("pointercancel", release);
    canvas.addEventListener("dblclick", () => Object.assign(view, home));
    canvas.addEventListener("wheel", event => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        zoom(Math.exp(event.deltaY * .0015));
    }, {passive: false});

    let width = 0;
    let height = 0;
    const resize = () => {
        width = host.clientWidth;
        height = host.clientHeight;
        if (!width || !height) return;
        renderer.setSize(width, height, false);
        composer.setSize(width, height);
        composer.setPixelRatio(pixelRatio);
        backdrop.material.uniforms.uResolution.value.set(width * pixelRatio, height * pixelRatio);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host);
    let visible = true;
    const visibility = new IntersectionObserver(([entry]) => visible = entry.isIntersecting);
    visibility.observe(host);

    let current = null;
    let disposed = false;
    const last = {};
    const projected = new THREE.Vector3();
    const target = new THREE.Vector3();
    const ease = t => 1 - (1 - t) ** 4;

    function placeLabel(node, x, y, z, layerIndex = 0) {
        projected.set(x, y, z).project(camera);
        const hidden = projected.z > 1 || Math.abs(projected.x) > 1.05 || Math.abs(projected.y) > 1.1;
        node.classList.toggle("is-offscreen", hidden);
        if (hidden) return;
        const px = (projected.x + 1) / 2 * width;
        const py = (1 - projected.y) / 2 * height;
        node.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) translate(-50%, -100%)`;
        node.style.zIndex = String(layerIndex + Math.round((1 - projected.z) * 1e4));
    }

    function applyState(now) {
        const {frame, plan, trucks, fleet, minute, selectedDistrict = null, blocked, selectedTruck = null, demo = null} = current;
        const pulse = .5 + .5 * Math.sin(now / 240);
        if (blocked !== last.blocked) {
            for (const closure of closures) {
                const closed = blocked.has(closure.key);
                closure.surface.visible = closure.works.visible = closed;
            }
            last.blocked = blocked;
        }
        for (const closure of closures) {
            if (!closure.works.visible) continue;
            closure.lamps.forEach((lamp, i) => lamp.visible = ((now / 380) | 0) % 2 === i % 2);
            closure.surface.material.opacity = .65 + .3 * pulse;
        }
        if (demo !== last.demo) {
            setRibbon(originalRoute, demo ? segmentsOf(demo.originalRoads) : [], .1, 3.4);
            setRibbon(detourRoute, demo ? segmentsOf(demo.detourRoads) : [], .14);
            last.demo = demo;
        }
        if (frame !== last.frame || plan !== last.plan) {
            data.trucks.forEach((truck, index) => {
                const unique = new Map();
                for (const stop of plan.stops.filter(stop => stop.truck === truck.id && stop.minute > minute)) {
                    const nodes = stop.path.nodes;
                    for (let i = 1; i < nodes.length; i += 1) {
                        const ends = [nodes[i - 1], nodes[i]].sort();
                        const key = roadKey(ends);
                        if (!blocked.has(key)) unique.set(key, ends);
                    }
                }
                const offset = (index - (data.trucks.length - 1) / 2) * .09;
                const segments = segmentsOf([...unique.values()]).map(([[ax, az], [bx, bz]]) => {
                    const length = Math.hypot(bx - ax, bz - az) || 1;
                    const nx = -(bz - az) / length * offset;
                    const nz = (bx - ax) / length * offset;
                    return [[ax + nx, az + nz], [bx + nx, bz + nz]];
                });
                setRibbon(plannedRoutes[index], segments, .06, 3.4);
            });
            for (const mark of districtMarks) {
                const stock = frame.inventory[mark.district.id];
                const target = plan.targets[mark.district.id];
                const status = stock < target ? "shortage" : stock > target ? "surplus" : "target";
                if (mark.status !== status) {
                    mark.ringMaterial.color.set(STOCK[status]).multiplyScalar(1.6);
                    mark.columnMaterial.color.set(STOCK[status]);
                    mark.cap.material.color.set(STOCK[status]).multiplyScalar(2.2);
                    mark.status = status;
                }
                mark.tag.dataset.status = status;
                mark.stock.textContent = stock + " / " + target;
                mark.tag.title = mark.district.name + " (" + mark.type + "): " + stock + " available, target " + target;
                mark.height = .25 + 1.6 * Math.min(stock, 60) / 60;
            }
            last.plan = plan;
            last.frame = frame;
        }
        if (selectedTruck !== last.truck) {
            data.trucks.forEach((truck, index) => {
                const muted = selectedTruck !== null && truck.id !== selectedTruck;
                plannedRoutes[index].material.opacity = muted ? .12 : .9;
                for (const {halo, core, opacity} of trails[index]) {
                    halo.material.opacity = (muted ? .05 : .35) * opacity;
                    core.material.opacity = (muted ? .12 : 1) * opacity;
                }
                truckMarks[index].tag.classList.toggle("is-muted", muted);
                if (onTruck) truckMarks[index].tag.setAttribute("aria-pressed", String(truck.id === selectedTruck));
            });
            last.truck = selectedTruck;
        }
        if (selectedDistrict !== last.district) {
            for (const mark of districtMarks) mark.tag.setAttribute("aria-pressed", String(mark.district.id === selectedDistrict));
            last.district = selectedDistrict;
        }
        for (const mark of districtMarks) {
            const height = mark.column.scale.y + (mark.height - mark.column.scale.y) * .14;
            mark.column.scale.y = height;
            mark.cap.position.set(mark.x, .04 + height, mark.z);
            const selected = mark.district.id === selectedDistrict;
            mark.ring.scale.setScalar(selected ? 1.12 + .05 * pulse : 1);
        }
        if (minute !== last.minute) {
            data.trucks.forEach((truck, index) => {
                TRAIL_WINDOWS.forEach(([start, end], band) => {
                    const segments = travelledRoads(fleet[truck.id].roads, minute - start, minute - end).map(segment => segment.map(normalize));
                    setRibbon(trails[index][band].halo, segments, .3);
                    setRibbon(trails[index][band].core, segments, .07);
                });
            });
            last.minute = minute;
        }
        trucks.forEach((state, index) => {
            const mark = truckMarks[index];
            const [x, z] = normalize(state.position);
            let tx = x;
            let tz = z;
            if (state.road) {
                const [fx, fz] = normalize(state.road.from);
                const [ex, ez] = normalize(state.road.to);
                mark.heading = Math.atan2(-(ez - fz), ex - fx);
                const length = Math.hypot(ex - fx, ez - fz) || 1;
                tx += -(ez - fz) / length * -.11;
                tz += (ex - fx) / length * -.11;
            } else {
                const angle = index / data.trucks.length * Math.PI * 2 + .6;
                tx += Math.cos(angle) * .34;
                tz += Math.sin(angle) * .34;
            }
            const goal = new THREE.Vector3(tx, .035, tz);
            if (!mark.placed) mark.group.position.copy(goal);
            else mark.group.position.lerp(goal, .3);
            mark.placed = true;
            let delta = mark.heading - mark.group.rotation.y;
            delta = Math.atan2(Math.sin(delta), Math.cos(delta));
            mark.group.rotation.y += delta * .25;
            mark.halo.material.opacity = (mark.tag.classList.contains("is-muted") ? .1 : .3) + .2 * pulse;
            const truck = data.trucks[index];
            mark.tag.title = "Van " + truck.id + ": " + state.status +
                (state.road ? " via " + state.road.from.name + " → " + state.road.to.name : "");
        });
    }

    function frameLoop(now) {
        loop = requestAnimationFrame(frameLoop);
        if (!visible || document.hidden || !current || !width) return;
        if (intro) {
            const t = Math.min(1, (now - intro.start) / 2200);
            const e = ease(t);
            for (const key of ["radius", "polar", "azimuth"]) view[key] = intro.from[key] + (home[key] - intro.from[key]) * e;
            if (t === 1) intro = null;
        } else if (!pointers.size) {
            if (autoOrbit && !reducedMotion) view.azimuth += .0018;
            if (Math.abs(spin.azimuth) > 1e-5 || Math.abs(spin.polar) > 1e-5) {
                view.azimuth += spin.azimuth;
                view.polar = Math.min(1.25, Math.max(.32, view.polar + spin.polar));
                spin.azimuth *= .93;
                spin.polar *= .93;
            }
        }
        cameraMemory.set(host.id, {...view});
        target.set(centre.x, 0, centre.z + .3);
        camera.position.set(
            target.x + view.radius * Math.sin(view.polar) * Math.sin(view.azimuth),
            view.radius * Math.cos(view.polar),
            target.z + view.radius * Math.sin(view.polar) * Math.cos(view.azimuth),
        );
        camera.lookAt(target);

        const light = sky((data.start + current.minute) / 60);
        hemisphere.intensity = light.ambient;
        hemisphere.groundColor.copy(light.bounce);
        sun.color.copy(light.sun);
        sun.intensity = light.sunIntensity;
        const arc = (light.hour - 6) / 12 * Math.PI;
        sun.position.set(centre.x + Math.cos(arc) * 14, 6 + 12 * Math.max(.3, Math.sin(arc)), centre.z - 7);
        sun.target.position.copy(centre);
        bloom.strength = .45 + .5 * light.night;
        for (const lamp of lamps) lamp.visible = light.night > .3;
        dashTexture.offset.x = reducedMotion ? 0 : -(now / 1400) % 1;
        backdrop.position.copy(camera.position);
        if (!reducedMotion) backdrop.material.uniforms.uTime.value = now / 1000;
        laneTexture.offset.x = 0;

        applyState(now);
        composer.render();
        for (const mark of districtMarks) placeLabel(mark.tag, mark.x, .2 + Math.max(mark.column.scale.y + .3, 1.15), mark.z);
        for (const mark of truckMarks) placeLabel(mark.tag, mark.group.position.x, .55, mark.group.position.z, 2e4);
    }
    let loop = requestAnimationFrame(frameLoop);
    resize();
    applyTheme();
    setBackdrop(savedBackdrop());

    const update = state => {
        current = state;
    };
    update.dispose = () => {
        disposed = true;
        window.removeEventListener("scooter-theme", applyTheme);
        window.removeEventListener("scooter-backdrop", onBackdrop);
        cancelAnimationFrame(loop);
        resizeObserver.disconnect();
        visibility.disconnect();
        scene.traverse(object => {
            if (object.isMesh) {
                object.geometry.dispose();
                for (const material of [].concat(object.material)) {
                    material.map?.dispose();
                    material.dispose();
                }
            }
        });
        composer.dispose();
        renderer.dispose();
        renderer.forceContextLoss();
    };
    return update;
}

globalThis.ScooterCity3D = {supported, create};
