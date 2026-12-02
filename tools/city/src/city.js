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
import {mergeGeometries} from "three/examples/jsm/utils/BufferGeometryUtils.js";
import modelData from "../city-models.glb";

const BACKDROP = "#08090b";
const STOCK = {shortage: "#ff7a66", target: "#4fe0a2", surplus: "#6fb3ff"};
const SKY = [
    // hour, sun colour, sun, ambient, ground bounce, night (0 day, 1 night)
    [0, "#8ea2ff", .35, .35, "#1a2240", 1],
    [5.5, "#9aa8ff", .45, .42, "#1e2644", .9],
    [7, "#ffc08a", 1.7, .7, "#5a4a52", .25],
    [9.5, "#fff4e2", 2.2, .8, "#7d828c", 0],
    [16, "#fff0d8", 2.1, .78, "#7d828c", 0],
    [18.5, "#ff9a66", 1.5, .65, "#5e4652", .35],
    [20.5, "#8b97ff", .5, .4, "#1c2442", .95],
    [24, "#8ea2ff", .35, .35, "#1a2240", 1],
];
// Behind the city: near-black navy with slow blue light, and a blue glow under the board.
const BACKDROP_PALETTE = {base: "#01030a", a: "#3d6dff", b: "#1d3490", c: "#6fa4ff", glow: "#2997ff"};
const HOME = {wide: {radius: 17, polar: .78, azimuth: -.5}, compact: {radius: 18.5, polar: .74, azimuth: -.5}};
const cameraMemory = new Map();
let modelsPromise;

// Add ?perf to the page address to see the frame rate and the GPU work per frame.
function perfMeter(host, renderer) {
    renderer.info.autoReset = false;
    const meter = document.createElement("p");
    meter.className = "map-perf";
    meter.style.cssText = "position:absolute;left:12px;top:12px;margin:0;padding:6px 10px;border-radius:6px;"
        + "background:rgba(0,0,0,.65);color:#fff;font:12px/1.4 ui-monospace,monospace;pointer-events:none;z-index:5";
    host.append(meter);
    let frames = 0;
    let since = performance.now();
    // Running totals for automated checks: frames drawn and how many of them redrew the shadows.
    const totals = globalThis.__cityPerf = {frames: 0, shadows: 0};
    return (now, shadows) => {
        frames += 1;
        totals.frames += 1;
        if (shadows) totals.shadows += 1;
        if (now - since < 1000) return;
        const {calls, triangles} = renderer.info.render;
        meter.textContent = `${Math.round(frames * 1000 / (now - since))} fps · ${calls} draw calls · ${(triangles / 1000).toFixed(0)}k triangles`;
        frames = 0;
        since = now;
    };
}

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
            const buildingMaterials = new Set();
            for (const node of gltf.scene.children) {
                node.traverse(child => {
                    if (child.isMesh) {
                        child.castShadow = child.receiveShadow = true;
                        child.material.roughness = .72;
                        child.material.metalness = 0;
                        if (/building|industrial/.test(node.name)) buildingMaterials.add(child.material);
                    }
                });
                models[node.name] = node;
            }
            for (const material of buildingMaterials) windowGlow(material);
            resolve({models, buildingMaterials: [...buildingMaterials]});
        }, reject);
    });
    return modelsPromise;
}

// Kenney buildings paint their windows with the two blue swatches of the colour map; at night those glow.
function windowGlow(material) {
    const image = material.map?.image;
    if (!image || material.userData.glow) return;
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let y = 0; y < canvas.height; y += 1) {
        for (let x = 0; x < canvas.width; x += 1) {
            const window = x >= canvas.width * .5 && x < canvas.width * .75 && y >= canvas.height * .25 && y < canvas.height * .5;
            const index = (y * canvas.width + x) * 4;
            pixels.data[index] = window ? 255 : 0;
            pixels.data[index + 1] = window ? 180 : 0;
            pixels.data[index + 2] = window ? 110 : 0;
        }
    }
    context.putImageData(pixels, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.flipY = false;
    material.emissiveMap = texture;
    material.emissive = new THREE.Color(0xffffff);
    material.emissiveIntensity = 0;
    material.userData.glow = true;
    material.needsUpdate = true;
}

// Collect placements per model and draw each model's meshes as one instanced mesh.
function instancer(models) {
    const placements = new Map();
    const boxes = new Map();
    const box = name => {
        if (!boxes.has(name)) boxes.set(name, new THREE.Box3().setFromObject(models[name]));
        return boxes.get(name);
    };
    const position = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    return {
        size(name) {
            const size = box(name).getSize(new THREE.Vector3());
            return {x: size.x, y: size.y, z: size.z};
        },
        add(name, x, z, factor, angle, y = .03) {
            if (!models[name]) return;
            const centre = box(name).getCenter(new THREE.Vector3());
            const matrix = new THREE.Matrix4().compose(
                position.set(x, y, z), rotation.setFromAxisAngle(up, angle), scale.setScalar(factor),
            ).multiply(new THREE.Matrix4().makeTranslation(-centre.x, 0, -centre.z));
            if (!placements.has(name)) placements.set(name, []);
            placements.get(name).push(matrix);
        },
        build(parent) {
            const combined = new THREE.Matrix4();
            for (const [name, matrices] of placements) {
                const model = models[name];
                model.updateMatrixWorld(true);
                const rootInverse = model.matrixWorld.clone().invert();
                model.traverse(child => {
                    if (!child.isMesh) return;
                    const local = rootInverse.clone().multiply(child.matrixWorld);
                    const mesh = new THREE.InstancedMesh(child.geometry, child.material, matrices.length);
                    matrices.forEach((matrix, index) => mesh.setMatrixAt(index, combined.multiplyMatrices(matrix, local)));
                    mesh.castShadow = mesh.receiveShadow = true;
                    parent.add(mesh);
                });
            }
        },
    };
}

// A small scooter, one unit long along +x: deck, stem, handlebar and two wheels.
function scooterModel() {
    const deck = new THREE.BoxGeometry(.78, .06, .16).translate(0, .14, 0);
    const stem = new THREE.CylinderGeometry(.025, .025, .78, 8).rotateZ(-.18).translate(.42, .5, 0);
    const bar = new THREE.BoxGeometry(.05, .04, .36).translate(.49, .88, 0);
    const front = new THREE.CylinderGeometry(.1, .1, .06, 14).rotateX(Math.PI / 2).translate(.4, .1, 0);
    const back = new THREE.CylinderGeometry(.1, .1, .06, 14).rotateX(Math.PI / 2).translate(-.38, .1, 0);
    const merged = mergeGeometries([deck, stem, bar, front, back].map(geometry => geometry.toNonIndexed()));
    merged.computeVertexNormals();
    return merged;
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
    renderer.toneMappingExposure = .95;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Shadows only change when something that casts them moves, so the shadow pass is
    // redrawn on demand instead of every frame. Orbiting the camera reuses the last one.
    renderer.shadowMap.autoUpdate = false;
    const redraw = {frame: true, shadows: true};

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
    const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), .55, .5, .92);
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
    // Dense cities (the shared 64-node grids) get narrower streets, smaller plazas and buildings.
    const shortest = Math.min(...roadLines.map(([[ax, az], [bx, bz]]) => Math.hypot(bx - ax, bz - az)));
    const unit = Math.min(1, Math.max(.34, shortest / 2.4));
    const stationsOnly = values.filter(district => district.kind !== "junction");
    const dense = stationsOnly.length > 14;
    if (dense) sun.shadow.mapSize.set(2048, 2048);  // big grids: lighter shadows keep the frame rate up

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
        gradient.addColorStop(0, "rgba(255,255,255,.2)");
        gradient.addColorStop(1, "rgba(255,255,255,0)");
        context.fillStyle = gradient;
        context.fillRect(0, 0, size, size);
    });
    const underGlow = new THREE.Mesh(new THREE.PlaneGeometry(boardWidth * 2.4, boardDepth * 2.4),
        new THREE.MeshBasicMaterial({map: glowTexture, transparent: true, depthWrite: false}));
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
    const uniforms = backdrop.material.uniforms;
    uniforms.uBase.value.set(BACKDROP_PALETTE.base);
    uniforms.uA.value.set(BACKDROP_PALETTE.a);
    uniforms.uB.value.set(BACKDROP_PALETTE.b);
    uniforms.uC.value.set(BACKDROP_PALETTE.c);
    scene.background.set(BACKDROP_PALETTE.base);
    underGlow.visible = true;
    underGlow.material.color.set(BACKDROP_PALETTE.glow);
    backdrop.renderOrder = -1;
    backdrop.frustumCulled = false;
    scene.add(backdrop);
    // The page theme sets the backdrop colour.
    const applyTheme = () => {
        const styles = getComputedStyle(host);
        const backdropColour = styles.getPropertyValue("--scene-bg").trim();
        const accent = styles.getPropertyValue("--accent").trim();
        void backdropColour;
        const light = new THREE.Color(scene.background).getHSL({}).l > .5;
        contact.material.opacity = light ? .35 : 1;
        bloom.threshold = light ? 1.05 : .92;
        redraw.frame = true;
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
    const asphalt = new THREE.MeshStandardMaterial({color: 0x474c57, roughness: .85});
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
    addRibbon(roadLines, .72 * unit, kerb, .012);
    addRibbon(roadLines, .56 * unit, asphalt, .02);
    addRibbon(roadLines, .035 * Math.max(unit, .6), lane, .024);
    const edgeLines = roadLines.flatMap(([[ax, az], [bx, bz]]) => {
        const length = Math.hypot(bx - ax, bz - az) || 1;
        const ox = -(bz - az) / length * .24 * unit;
        const oz = (bx - ax) / length * .24 * unit;
        return [[[ax + ox, az + oz], [bx + ox, bz + oz]], [[ax - ox, az - oz], [bx - ox, bz - oz]]];
    });
    addRibbon(edgeLines, .018 * Math.max(unit, .6), new THREE.MeshBasicMaterial({color: 0xe9e9e4, transparent: true, opacity: .55, depthWrite: false}), .023);
    const plazaGeometry = new THREE.CylinderGeometry(.62 * unit, .62 * unit, .03, 48);
    const plazaMaterial = new THREE.MeshStandardMaterial({color: 0xcfd1cc, roughness: .85});
    const junctionGeometry = new THREE.CircleGeometry(.46 * unit, 40);
    // One instanced mesh each for all plazas and all junction discs: two draw calls instead of two per district.
    const corners = Object.values(points);
    const plazas = new THREE.InstancedMesh(plazaGeometry, plazaMaterial, corners.length);
    const junctions = new THREE.InstancedMesh(junctionGeometry, asphalt, corners.length);
    const flat = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
    corners.forEach((point, i) => {
        plazas.setMatrixAt(i, new THREE.Matrix4().makeTranslation(point[0], .016, point[1]));
        junctions.setMatrixAt(i, new THREE.Matrix4().makeTranslation(point[0], .033, point[1]).multiply(flat));
    });
    for (const mesh of [plazas, junctions]) {
        mesh.receiveShadow = true;
        mesh.computeBoundingSphere();
        board.add(mesh);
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
        const surface = new THREE.Mesh(ribbon([[a, b]], .52 * unit, 2.2), new THREE.MeshBasicMaterial({map: stripes, transparent: true, opacity: .9}));
        surface.position.y = .036;
        surface.visible = false;
        const works = new THREE.Group();
        works.position.set((a[0] + b[0]) / 2, .02, (a[1] + b[1]) / 2);
        works.rotation.y = Math.atan2(b[0] - a[0], b[1] - a[1]);
        works.visible = false;
        works.scale.setScalar(Math.max(unit, .6));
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
    const ringGeometry = new THREE.TorusGeometry(.58 * unit, .035 * Math.max(unit, .6), 12, 72);
    const columnGeometry = new THREE.CylinderGeometry(.05 * Math.max(unit, .6), .05 * Math.max(unit, .6), 1, 24, 1, true);
    columnGeometry.translate(0, .5, 0);
    const capGeometry = new THREE.SphereGeometry(.11 * Math.max(unit, .6), 24, 16);
    const labelLayer = element("div", "map-labels");
    const districtMarks = stationsOnly.map(district => {
        const [type, colour, iconPath] = DISTRICT_TYPES[district.kind] ?? DISTRICT_TYPES.district;
        const [x, z] = points[district.id];
        const ringMaterial = new THREE.MeshBasicMaterial({color: STOCK.target});
        const ring = new THREE.Mesh(ringGeometry, ringMaterial);
        ring.rotation.x = Math.PI / 2;
        ring.position.set(x, .05, z);
        const columnMaterial = glow(STOCK.target, .25);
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
    const glowMaterials = new Set();
    const night = {bulbs: null, pools: null};
    const scooterFleet = {parked: null, riding: null, rideGlow: null, slots: {}, paths: new Map()};
    let ready = false;

    loadModels().then(({models, buildingMaterials}) => {
        if (disposed) return;
        for (const material of buildingMaterials) glowMaterials.add(material);
        const batch = instancer(models);
        let seed = [...data.name].reduce((hash, char) => Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0, 0x5eed);
        const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
        const pick = list => list[Math.floor(random() * list.length)];
        const roadHalf = .37 * unit;
        const plazaR = .62 * unit;
        const lot = Math.max(unit, .55);
        const occupied = [];
        const wet = [];
        const inWater = (x, z, r = 0) => wet.some(area => area(x, z, r));
        const nearPlaza = (x, z, r) => Object.values(points).some(([px, pz]) => Math.hypot(x - px, z - pz) < plazaR + r + .05);
        const nearRoad = (x, z, r, skip = -1) => roadLines.some((line, index) => index !== skip && distanceToSegment(x, z, line).distance < roadHalf + r);
        const inside = (x, z, r) => x - r > bounds.minX + .12 && x + r < bounds.maxX - .12 && z - r > bounds.minZ + .12 && z + r < bounds.maxZ - .12;
        const free = (x, z, r, skip) => inside(x, z, r) && !nearPlaza(x, z, r) && !nearRoad(x, z, r * .9, skip) &&
            !inWater(x, z, r) &&
            occupied.every(spot => Math.hypot(spot.x - x, spot.z - z) > spot.r + r);
        const claim = (x, z, r) => occupied.push({x, z, r});

        // Zoning follows the nearest station: towers by business, houses by housing, warehouses by the depot.
        const stations = stationsOnly.map(district => ({kind: district.kind, point: points[district.id]}));
        const zoneAt = (x, z) => {
            let best = {kind: "district", distance: Infinity};
            for (const station of stations) {
                const distance = Math.hypot(x - station.point[0], z - station.point[1]);
                if (distance < best.distance) best = {kind: station.kind, distance};
            }
            return best;
        };
        const skyscrapers = "abcde".split("").map(n => "building-skyscraper-" + n);
        const midrise = "abcdefgh".split("").map(n => "building-" + n);
        const houses = "acghijklmq".split("").map(n => "building-type-" + n);
        const towers = "abcdefghijklm".split("").map(n => "low-detail-building-" + n);
        const industrial = ["industrial-building-h", "industrial-building-i", "industrial-building-j", "industrial-building-k", "industrial-building-s"];
        const trees = ["tree-large", "tree-small", "nature-tree_oak", "nature-tree_detailed", "nature-tree_default", "nature-tree_fat", "nature-tree_cone"];
        // Nature Kit trees are about twice the size of the suburban ones.
        const addTree = (x, z, factor) => {
            const name = pick(trees);
            batch.add(name, x, z, factor * (name.startsWith("nature") ? .5 : 1), random() * 6);
        };
        const edgeAt = (x, z) => Math.min(x - bounds.minX, bounds.maxX - x, z - bounds.minZ, bounds.maxZ - z);
        const spec = (x, z) => {
            const zone = zoneAt(x, z);
            const reach = 2.4 * Math.max(unit, .5);
            const edge = edgeAt(x, z);
            if (zone.kind === "park" && zone.distance < reach * .75) return {tree: true};
            // Keep the rim of the board low so the streets stay visible from every side.
            if (edge < 1.1) return {name: pick(houses), scale: .38 * lot, gap: .12, garden: true};
            if (zone.kind === "business" && zone.distance < reach) {
                return edge > 1.6 ? {name: pick(skyscrapers), scale: .4 * lot, gap: .05} : {name: pick(midrise), scale: .46 * lot, gap: .04};
            }
            if (zone.kind === "housing" && zone.distance < reach) return {name: pick(houses), scale: .4 * lot, gap: .12, garden: true};
            if (zone.kind === "depot" && zone.distance < reach) return {name: pick(industrial), scale: .42 * lot, gap: .1};
            return {name: pick(midrise), scale: .5 * lot, gap: .03};
        };


        // Landmarks: a river between two halves of the city, a park with a pond, a hospital and a stadium.
        const water = new THREE.MeshStandardMaterial({color: 0x2f6f9e, roughness: .12, metalness: .2, emissive: 0x06182a});
        const findSpot = (radius, accept, tries = 400) => {
            for (let i = 0; i < tries; i += 1) {
                const x = bounds.minX + radius + .2 + random() * (bounds.maxX - bounds.minX - 2 * radius - .4);
                const z = bounds.minZ + radius + .2 + random() * (bounds.maxZ - bounds.minZ - 2 * radius - .4);
                if (free(x, z, radius) && !inWater(x, z, radius) && accept(x, z)) return [x, z];
            }
            return null;
        };
        // River: a wide empty band between columns (or rows) of stations becomes water.
        for (const axis of [0, 1]) {
            const values = [...new Set(Object.values(points).map(point => +point[axis].toFixed(3)))].sort((a, b) => a - b);
            const gaps = values.slice(1).map((value, i) => [value - values[i], values[i], value]);
            if (gaps.length < 3) continue;
            const typical = gaps.map(gap => gap[0]).sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
            const widest = gaps.reduce((best, gap) => gap[0] > best[0] ? gap : best);
            if (widest[0] < typical * 1.8) continue;
            const low = widest[1] + .55 * unit;
            const high = widest[2] - .55 * unit;
            if (high - low < .3) continue;
            const span = axis === 0 ? [low, high, bounds.minZ, bounds.maxZ] : [bounds.minX, bounds.maxX, low, high];
            const river = new THREE.Mesh(new THREE.PlaneGeometry(span[1] - span[0], span[3] - span[2]), water);
            river.rotation.x = -Math.PI / 2;
            river.position.set((span[0] + span[1]) / 2, .008, (span[2] + span[3]) / 2);
            river.receiveShadow = true;
            board.add(river);
            wet.push((x, z, r) => (axis === 0 ? x : z) + r > low - .05 && (axis === 0 ? x : z) - r < high + .05);
            for (let t = 0; t < 1; t += .08) {
                for (const bank of [low - .06, high + .06]) {
                    const along = axis === 0 ? bounds.minZ + .2 + t * (bounds.maxZ - bounds.minZ - .4) : bounds.minX + .2 + t * (bounds.maxX - bounds.minX - .4);
                    const [x, z] = axis === 0 ? [bank, along] : [along, bank];
                    if (!nearRoad(x, z, .05) && random() < .7) batch.add(pick(["nature-rock_smallA", "nature-plant_bush", "nature-plant_bushLarge"]), x, z, .45 * lot, random() * 6);
                }
            }
            break;
        }

        if (parkPoint) {
            // Pond on the side of the park away from the busiest road, with lilies, rocks and a fountain.
            const [px, pz] = parkPoint;
            let best = null;
            for (let i = 0; i < 16; i += 1) {
                const angle = i / 16 * Math.PI * 2;
                const x = px + Math.cos(angle) * (plazaR + .42 * unit);
                const z = pz + Math.sin(angle) * (plazaR + .42 * unit);
                const clearance = Math.min(...roadLines.map(line => distanceToSegment(x, z, line).distance));
                if (!best || clearance > best[2]) best = [x, z, clearance];
            }
            const pondR = Math.min(.34 * unit, Math.max(.12, best[2] - roadHalf - .05));
            if (pondR > .12) {
                const [qx, qz] = best;
                const pond = new THREE.Mesh(new THREE.CircleGeometry(pondR, 40), water);
                pond.rotation.x = -Math.PI / 2;
                pond.scale.set(1.25, 1, 1);
                pond.position.set(qx, .02, qz);
                const rim = new THREE.Mesh(new THREE.RingGeometry(pondR, pondR + .03, 40), new THREE.MeshStandardMaterial({color: 0xb9b3a6, roughness: .9}));
                rim.rotation.x = -Math.PI / 2;
                rim.scale.set(1.25, 1, 1);
                rim.position.set(qx, .021, qz);
                board.add(pond, rim);
                claim(qx, qz, pondR * 1.25 + .05);
                for (let i = 0; i < 5; i += 1) {
                    const a = random() * Math.PI * 2;
                    const r = random() * pondR * .7;
                    batch.add(pick(["nature-lily_large", "nature-lily_small"]), qx + Math.cos(a) * r * 1.25, qz + Math.sin(a) * r, .5 * lot, random() * 6, .04);
                }
                for (let i = 0; i < 9; i += 1) {
                    const a = i / 9 * Math.PI * 2 + random() * .3;
                    const x = qx + Math.cos(a) * (pondR * 1.25 + .06);
                    const z = qz + Math.sin(a) * (pondR + .06);
                    if (!nearRoad(x, z, .03)) batch.add(pick(["nature-rock_smallA", "nature-plant_bush", "nature-flower_redA", "nature-flower_yellowA", "nature-flower_purpleA"]), x, z, .4 * lot, random() * 6);
                }
            }
            // Fountain and benches on the other side of the plaza.
            const fx = px * 2 - best[0];
            const fz = pz * 2 - best[1];
            if (free(fx, fz, .16 * lot) && !inWater(fx, fz, .16)) {
                const basin = new THREE.Mesh(new THREE.CylinderGeometry(.15 * lot, .16 * lot, .05, 28), new THREE.MeshStandardMaterial({color: 0xd2cdc2, roughness: .8}));
                basin.position.set(fx, .055, fz);
                const pool = new THREE.Mesh(new THREE.CircleGeometry(.125 * lot, 28), water);
                pool.rotation.x = -Math.PI / 2;
                pool.position.set(fx, .082, fz);
                basin.castShadow = basin.receiveShadow = true;
                board.add(basin, pool);
                batch.add("nature-statue_column", fx, fz, .22 * lot, 0, .08);
                claim(fx, fz, .17 * lot);
                for (const a of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
                    const x = fx + Math.cos(a) * .27 * lot;
                    const z = fz + Math.sin(a) * .27 * lot;
                    if (free(x, z, .04)) {
                        batch.add("urban-detail-bench", x, z, .18 * lot, -a + Math.PI / 2);
                        claim(x, z, .05);
                    }
                }
            }
        }

        const solid = (color, roughness = .8) => new THREE.MeshStandardMaterial({color, roughness});
        const awayFrom = kinds => (x, z) => {
            const zone = zoneAt(x, z);
            return !kinds.includes(zone.kind) && edgeAt(x, z) > .9;
        };
        // Hospital: white blocks, a red cross on the roof and a helipad.
        const hospitalSpot = findSpot(.32 * lot, awayFrom(["business", "depot", "park"]));
        if (hospitalSpot) {
            const [hx, hz] = hospitalSpot;
            const hospital = new THREE.Group();
            const windows = canvasTexture(64, 64, context => {
                context.fillStyle = "#f4f5f2";
                context.fillRect(0, 0, 64, 64);
                context.fillStyle = "#7fa8c8";
                for (let y = 8; y < 64; y += 16) context.fillRect(4, y, 56, 6);
            });
            const wall = new THREE.MeshStandardMaterial({map: windows, roughness: .7});
            const main = new THREE.Mesh(new THREE.BoxGeometry(.5 * lot, .34 * lot, .26 * lot), [wall, wall, solid(0xe9eae6), solid(0xe9eae6), wall, wall]);
            main.position.y = .17 * lot;
            const wing = new THREE.Mesh(new THREE.BoxGeometry(.2 * lot, .22 * lot, .4 * lot), [wall, wall, solid(0xe9eae6), solid(0xe9eae6), wall, wall]);
            wing.position.set(.18 * lot, .11 * lot, .06 * lot);
            const red = solid(0xe0393e, .5);
            const crossA = new THREE.Mesh(new THREE.BoxGeometry(.12 * lot, .012, .04 * lot), red);
            const crossB = new THREE.Mesh(new THREE.BoxGeometry(.04 * lot, .012, .12 * lot), red);
            crossA.position.set(-.1 * lot, .346 * lot, 0);
            crossB.position.set(-.1 * lot, .346 * lot, 0);
            const pad = new THREE.Mesh(new THREE.CircleGeometry(.07 * lot, 24), new THREE.MeshStandardMaterial({
                map: canvasTexture(64, 64, context => {
                    context.fillStyle = "#3a3f47";
                    context.beginPath();
                    context.arc(32, 32, 32, 0, Math.PI * 2);
                    context.fill();
                    context.fillStyle = "#ffffff";
                    context.font = "bold 40px sans-serif";
                    context.textAlign = "center";
                    context.textBaseline = "middle";
                    context.fillText("H", 32, 34);
                }), transparent: true,
            }));
            pad.rotation.x = -Math.PI / 2;
            pad.position.set(.14 * lot, .346 * lot, 0);
            for (const mesh of [main, wing]) mesh.castShadow = mesh.receiveShadow = true;
            hospital.add(main, wing, crossA, crossB, pad);
            const nearest = roadLines.map(line => distanceToSegment(hx, hz, line)).sort((a, b) => a.distance - b.distance)[0];
            hospital.rotation.y = Math.round((nearest?.angle ?? 0) / (Math.PI / 2)) * Math.PI / 2;
            hospital.position.set(hx, .03, hz);
            board.add(hospital);
            claim(hx, hz, .34 * lot);
        }
        // Stadium: a pitch with white lines inside a running track.
        const stadiumSpot = findSpot(.36 * lot, awayFrom(["business", "park"]));
        if (stadiumSpot) {
            const [sx, sz] = stadiumSpot;
            const track = new THREE.Mesh(new THREE.CircleGeometry(.34 * lot, 40), solid(0xc8613f, .9));
            track.scale.set(1.25, .8, 1);
            const pitch = new THREE.Mesh(new THREE.PlaneGeometry(.52 * lot, .3 * lot), new THREE.MeshStandardMaterial({
                roughness: .95,
                map: canvasTexture(128, 74, context => {
                    context.fillStyle = "#4f9a52";
                    context.fillRect(0, 0, 128, 74);
                    context.fillStyle = "#58a65b";
                    for (let x = 0; x < 128; x += 16) context.fillRect(x, 0, 8, 74);
                    context.strokeStyle = "#f2f2ee";
                    context.lineWidth = 2;
                    context.strokeRect(4, 4, 120, 66);
                    context.beginPath();
                    context.moveTo(64, 4);
                    context.lineTo(64, 70);
                    context.stroke();
                    context.beginPath();
                    context.arc(64, 37, 11, 0, Math.PI * 2);
                    context.stroke();
                }),
            }));
            for (const [mesh, y] of [[track, .021], [pitch, .024]]) {
                mesh.rotation.x = -Math.PI / 2;
                mesh.position.set(sx, y, sz);
                mesh.receiveShadow = true;
                board.add(mesh);
            }
            const stand = solid(0xd8d9dc);
            for (const side of [-1, 1]) {
                const seats = new THREE.Mesh(new THREE.BoxGeometry(.5 * lot, .06 * lot, .06 * lot), stand);
                seats.position.set(sx, .03 + .03 * lot, sz + side * .3 * lot);
                seats.castShadow = true;
                board.add(seats);
            }
            claim(sx, sz, .4 * lot);
        }

        // 1. Buildings line both sides of every street and face it.
        roadLines.forEach(([[ax, az], [bx, bz]], roadIndex) => {
            const length = Math.hypot(bx - ax, bz - az);
            const dx = (bx - ax) / length;
            const dz = (bz - az) / length;
            const nx = -dz;
            const nz = dx;
            for (const side of [-1, 1]) {
                let t = plazaR + .12;
                while (t < length - plazaR - .12) {
                    const probe = spec(ax + dx * t + nx * side * .6, az + dz * t + nz * side * .6);
                    if (probe.tree) {
                        const x = ax + dx * t + nx * side * (roadHalf + .14);
                        const z = az + dz * t + nz * side * (roadHalf + .14);
                        if (free(x, z, .08, roadIndex)) {
                            addTree(x, z, (1.1 + random() * .4) * lot);
                            claim(x, z, .08);
                        }
                        t += .26 * lot;
                        continue;
                    }
                    const size = batch.size(probe.name);
                    const width = size.x * probe.scale;
                    const depth = size.z * probe.scale;
                    if (t + width > length - plazaR - .1) break;
                    const offset = roadHalf + .07 + (probe.garden ? .08 : 0) + depth / 2;
                    const x = ax + dx * (t + width / 2) + nx * side * offset;
                    const z = az + dz * (t + width / 2) + nz * side * offset;
                    const radius = Math.max(width, depth) / 2 * .9;
                    if (free(x, z, radius, roadIndex) && !nearRoad(x, z, depth / 2 + .02, roadIndex)) {
                        batch.add(probe.name, x, z, probe.scale, Math.atan2(-nx * side, -nz * side));
                        claim(x, z, radius);
                        if (probe.garden && random() < .6) {
                            const tx = x + dx * (width / 2 + .07);
                            const tz = z + dz * (width / 2 + .07);
                            if (free(tx, tz, .06, roadIndex)) {
                                addTree(tx, tz, 1.3 * lot);
                                claim(tx, tz, .06);
                            }
                        }
                        t += width + probe.gap;
                    } else {
                        t += .1;
                    }
                }
            }
        });

        // 2. Courtyards get trees; the edge of the board gets a skyline; the depot gets yard props.
        const fill = .42 * lot;
        for (let x = bounds.minX + .3; x < bounds.maxX - .25; x += fill) {
            for (let z = bounds.minZ + .3; z < bounds.maxZ - .25; z += fill) {
                const jx = x + (random() - .5) * .1;
                const jz = z + (random() - .5) * .1;
                const zone = zoneAt(jx, jz);
                const edge = Math.min(jx - bounds.minX, bounds.maxX - jx, jz - bounds.minZ, bounds.maxZ - jz);
                if (edge < .75 && zone.kind !== "park") {
                    // The rim: gardens, bushes and the odd tree instead of a wall of towers.
                    if (random() < .35 && free(jx, jz, .07)) {
                        addTree(jx, jz, (1 + random() * .3) * lot);
                        claim(jx, jz, .07);
                    } else if (random() < .4 && free(jx, jz, .06)) {
                        batch.add(pick(["nature-plant_bush", "nature-plant_bushLarge", "nature-plant_bushDetailed"]), jx, jz, .55 * lot, random() * 6);
                        claim(jx, jz, .06);
                    }
                } else if (zone.kind === "depot" && zone.distance < 1.6 && random() < .5) {
                    const name = random() < .2 ? "industrial-water-tower" : random() < .4 ? "industrial-detail-tank" : random() < .3 ? "urban-detail-dumpster-closed" : pick(["industrial-shipping-container-a", "industrial-shipping-container-b", "industrial-shipping-container-c"]);
                    if (free(jx, jz, .12)) {
                        batch.add(name, jx, jz, .3 * lot, Math.round(random() * 4) * Math.PI / 2);
                        claim(jx, jz, .12);
                    }
                } else if (zone.kind === "park" && zone.distance < 1.6 * Math.max(unit, .5)) {
                    if (random() < (dense ? .35 : .6) && free(jx, jz, .07) && !nearPlaza(jx, jz, .3)) {
                        addTree(jx, jz, (1.1 + random() * .5) * lot);
                        claim(jx, jz, .07);
                    }
                } else if (random() < .6) {
                    // Inner lots: low buildings of the zone, turned to the nearest street.
                    const nearest = roadLines.map(line => distanceToSegment(jx, jz, line)).sort((a, b) => a.distance - b.distance)[0];
                    const name = zone.kind === "housing" || edgeAt(jx, jz) < 1.1 ? pick(houses) : pick(midrise);
                    const scale = (zone.kind === "housing" ? .38 : .44) * lot;
                    const size = batch.size(name);
                    const r = Math.max(size.x, size.z) * scale / 2 * .85;
                    if (free(jx, jz, r)) {
                        batch.add(name, jx, jz, scale, Math.round((nearest?.angle ?? 0) / (Math.PI / 2)) * Math.PI / 2);
                        claim(jx, jz, r);
                    } else if (random() < (dense ? .05 : .12) && free(jx, jz, .07) && !nearPlaza(jx, jz, .3)) {
                        addTree(jx, jz, (1 + random() * .4) * lot);
                        claim(jx, jz, .07);
                    }
                }
            }
        }

        // 3. Street furniture: lamps with warm pools of light, parked cars, crosswalks and traffic lights.
        const bulbs = [];
        const crossings = [];
        const degree = Object.fromEntries(Object.keys(points).map(id => [id, 0]));
        data.roads.forEach(([a, b]) => {
            degree[a] += 1;
            degree[b] += 1;
        });
        const lampSpacing = Math.max(.75, 1.05 * unit);
        roadLines.forEach(([[ax, az], [bx, bz]], roadIndex) => {
            const length = Math.hypot(bx - ax, bz - az);
            const dx = (bx - ax) / length;
            const dz = (bz - az) / length;
            const nx = -dz;
            const nz = dx;
            let side = roadIndex % 2 ? 1 : -1;
            for (let t = plazaR + .25; t < length - plazaR - .15; t += lampSpacing) {
                const x = ax + dx * t + nx * side * (roadHalf + .03);
                const z = az + dz * t + nz * side * (roadHalf + .03);
                batch.add("light-curved", x, z, .75 * lot, Math.atan2(side * nx, side * nz));
                bulbs.push([x - nx * side * .14 * lot, .48 * lot, z - nz * side * .14 * lot]);
                side = -side;
            }
            for (let t = plazaR + .35; t < length - plazaR - .3; t += .4 * lot) {
                if (random() > (dense ? .1 : .22)) continue;
                const parkSide = random() < .5 ? -1 : 1;
                const x = ax + dx * t + nx * parkSide * roadHalf * .66;
                const z = az + dz * t + nz * parkSide * roadHalf * .66;
                batch.add(pick(["sedan", "taxi", "suv"]), x, z, .085 * lot, Math.atan2(dx, dz) + (random() < .5 ? 0 : Math.PI), .028);
            }
            for (const [px, pz, sign] of [[ax, az, 1], [bx, bz, -1]]) {
                const cx = px + dx * sign * (plazaR + .06);
                const cz = pz + dz * sign * (plazaR + .06);
                crossings.push([[cx - nx * roadHalf * .85, cz - nz * roadHalf * .85], [cx + nx * roadHalf * .85, cz + nz * roadHalf * .85]]);
            }
        });
        for (const [id, count] of Object.entries(degree)) {
            if (count < 3) continue;
            const [px, pz] = points[id];
            const angle = random() * Math.PI * 2;
            batch.add("traffic-light", px + Math.cos(angle) * (plazaR - .02), pz + Math.sin(angle) * (plazaR - .02), .7 * lot, -angle);
        }
        const zebraTexture = canvasTexture(64, 8, context => {
            context.fillStyle = "#fff";
            context.fillRect(0, 0, 32, 8);
        });
        zebraTexture.wrapS = THREE.RepeatWrapping;
        const zebra = new THREE.Mesh(ribbon(crossings, .09 * Math.max(unit, .6), 9 / Math.max(unit, .5)),
            new THREE.MeshBasicMaterial({map: zebraTexture, transparent: true, opacity: .8, depthWrite: false, color: 0xf2f2ee}));
        zebra.position.y = .026;
        board.add(zebra);
        const bulbMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(.022 * lot, 10, 8),
            new THREE.MeshBasicMaterial({color: new THREE.Color("#ffd28a").multiplyScalar(3)}), Math.max(1, bulbs.length));
        const matrix = new THREE.Matrix4();
        bulbs.forEach(([x, y, z], index) => {
            bulbMesh.setMatrixAt(index, matrix.makeTranslation(x, y, z));
        });
        bulbMesh.count = bulbs.length;
        board.add(bulbMesh);
        night.bulbs = bulbMesh;
        batch.build(board);

        // 4. Scooters: parked around each station's plaza, and riding between districts.
        const scooterGeometry = scooterModel();
        const scooterMaterial = new THREE.MeshStandardMaterial({color: 0xf4f6f8, roughness: .45, metalness: .1});
        const capacity = 260;
        scooterFleet.parked = new THREE.InstancedMesh(scooterGeometry, scooterMaterial, capacity);
        scooterFleet.parked.castShadow = true;
        scooterFleet.parked.count = 0;
        scooterFleet.riding = new THREE.InstancedMesh(scooterGeometry, scooterMaterial, 160);
        scooterFleet.riding.count = 0;
        scooterFleet.rideGlow = new THREE.InstancedMesh(new THREE.SphereGeometry(.035 * lot, 10, 8),
            new THREE.MeshBasicMaterial({color: new THREE.Color("#7fd4ff").multiplyScalar(2.6)}), 160);
        scooterFleet.rideGlow.count = 0;
        board.add(scooterFleet.parked, scooterFleet.riding, scooterFleet.rideGlow);
        const scooterScale = .22 * lot;
        scooterFleet.scale = scooterScale;
        // Parking bays: neat rows of scooters side by side, filled from the middle rows outwards.
        const rowGap = .085 * lot;
        const columnGap = .29 * lot;
        for (const district of stationsOnly) {
            const [px, pz] = points[district.id];
            const slots = [];
            const reach = plazaR - .08 * lot;
            for (let row = -12; row <= 12; row += 1) {
                for (let column = -3; column <= 3; column += 1) {
                    const x = column * columnGap;
                    const z = row * rowGap;
                    if (Math.hypot(Math.abs(x) + scooterScale / 2, z) > reach) continue;
                    if (Math.abs(x) < .1 * unit && Math.abs(z) < .12 * unit) continue;  // the light column
                    slots.push([px + x, pz + z, 0, Math.abs(row) + Math.abs(column) * .6]);
                }
            }
            slots.sort((a, b) => a[3] - b[3]);
            scooterFleet.slots[district.id] = slots;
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
            van.scale.setScalar(.15 * Math.max(unit, .55));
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
        redraw.frame = redraw.shadows = true;
        host.classList.add("is-ready");
    }).catch(error => {
        console.error(error);
        host.classList.add("is-ready");
    });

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
    const memoryKey = host.id + "|" + data.name;
    const saved = cameraMemory.get(memoryKey);
    const view = saved ? {...saved} : {...home};
    let intro = saved || reducedMotion ? null : {
        start: globalThis.__scooterIntroActive ? Infinity : performance.now(),
        from: {radius: home.radius * 1.55, polar: .38, azimuth: home.azimuth - 1.25},
    };
    // While the launch screen is up, hold the camera high and start the flight when it closes.
    const onIntroDone = () => {
        if (intro && !Number.isFinite(intro.start)) intro.start = performance.now();
    };
    window.addEventListener("scooter-intro-done", onIntroDone);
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
    const loader = element("div", "map-loader");
    loader.append(element("span", "map-loader-bar"), element("span", "", "Building the city"));
    host.classList.add("is-3d");
    host.classList.toggle("is-dense", dense);
    host.classList.toggle("is-compact", !wide);
    host.classList.remove("is-ready");
    host.replaceChildren(canvas, labelLayer, controls, hint, loader);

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
        redraw.frame = true;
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
        let moving = false;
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
                mark.height = (.25 + 1.6 * Math.min(stock, 60) / 60) * (dense ? .6 : 1);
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
            if (Math.abs(mark.height - height) > 1e-3) moving = true;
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
            if (mark.group.position.distanceToSquared(goal) > 1e-7 || Math.abs(delta) > 1e-3) moving = true;
            mark.group.rotation.y += delta * .25;
            mark.halo.material.opacity = (mark.tag.classList.contains("is-muted") ? .1 : .3) + .2 * pulse;
            const truck = data.trucks[index];
            mark.tag.title = "Van " + truck.id + ": " + state.status +
                (state.road ? " via " + state.road.from.name + " → " + state.road.to.name : "") +
                " · " + state.cargo + " of " + truck.capacity + " scooters on board";
            mark.tag.style.setProperty("--cargo", String(Math.min(1, state.cargo / (truck.capacity || 10))));
        });
        showScooters(frame, minute, current.rides || []);
        return moving;
    }

    const placement = new THREE.Matrix4();
    const turn = new THREE.Quaternion();
    const axisY = new THREE.Vector3(0, 1, 0);
    const spot = new THREE.Vector3();
    const size = new THREE.Vector3();

    // Parked scooters fill rings around each plaza, one model per scooter in stock.
    function showScooters(frame, minute, rides) {
        const fleet = scooterFleet;
        if (!fleet.parked) return;
        const scale = fleet.scale;
        size.setScalar(scale);
        if (frame !== last.scooterFrame) {
            let count = 0;
            for (const [district, slots] of Object.entries(fleet.slots)) {
                const stock = Math.min(frame.inventory[district] ?? 0, slots.length);
                for (let i = 0; i < stock && count < fleet.parked.instanceMatrix.count; i += 1) {
                    const [x, z, angle] = slots[i];
                    fleet.parked.setMatrixAt(count, placement.compose(spot.set(x, .035, z), turn.setFromAxisAngle(axisY, angle), size));
                    count += 1;
                }
            }
            fleet.parked.count = count;
            fleet.parked.instanceMatrix.needsUpdate = true;
            last.scooterFrame = frame;
        }
        // Customers ride along the road path between districts.
        let active = 0;
        for (const [departure, arrival, origin, destination] of rides) {
            if (departure > minute || minute >= arrival || active >= fleet.riding.instanceMatrix.count) continue;
            const key = origin + "|" + destination;
            if (!fleet.paths.has(key)) {
                const nodes = (data.ridePaths && data.ridePaths[key]) || [origin, destination];
                const route = nodes.map(id => points[id]).filter(Boolean);
                const lengths = [0];
                for (let i = 1; i < route.length; i += 1) lengths.push(lengths[i - 1] + Math.hypot(route[i][0] - route[i - 1][0], route[i][1] - route[i - 1][1]));
                fleet.paths.set(key, {route, lengths});
            }
            const {route, lengths} = fleet.paths.get(key);
            if (route.length < 2) continue;
            const along = (minute - departure) / Math.max(1e-6, arrival - departure) * lengths[lengths.length - 1];
            let leg = 1;
            while (leg < route.length - 1 && lengths[leg] < along) leg += 1;
            const [ax, az] = route[leg - 1];
            const [bx, bz] = route[leg];
            const legLength = Math.max(1e-6, lengths[leg] - lengths[leg - 1]);
            const t = Math.min(1, Math.max(0, (along - lengths[leg - 1]) / legLength));
            const dx = (bx - ax) / legLength;
            const dz = (bz - az) / legLength;
            const lane = .12 * unit;
            const x = ax + (bx - ax) * t - dz * lane;
            const z = az + (bz - az) * t + dx * lane;
            const heading = Math.atan2(-dz, dx);
            fleet.riding.setMatrixAt(active, placement.compose(spot.set(x, .04, z), turn.setFromAxisAngle(axisY, heading), size));
            fleet.rideGlow.setMatrixAt(active, placement.makeTranslation(x, .04 + scale * 1.05, z));
            active += 1;
        }
        fleet.riding.count = fleet.rideGlow.count = active;
        fleet.riding.instanceMatrix.needsUpdate = fleet.rideGlow.instanceMatrix.needsUpdate = true;
    }

    // Frames are drawn only when they can differ from the last one: up to 60 a second while the
    // camera, the clock or a van moves, and 30 while only the small loops play (route dashes,
    // the glow under the vans, the backdrop). On a 144 Hz screen this alone saves most of the work.
    let lastDraw = -Infinity;
    let lastState = null;
    let settling = true;
    const lastView = {radius: NaN, polar: NaN, azimuth: NaN};
    const perf = /[?&]perf\b/.test(location.search) ? perfMeter(host, renderer) : null;

    function frameLoop(now) {
        loop = requestAnimationFrame(frameLoop);
        if (!visible || document.hidden || !current || !width || globalThis.__scooterIntroActive) return;
        const spinning = Math.abs(spin.azimuth) > 1e-5 || Math.abs(spin.polar) > 1e-5;
        const active = intro || pointers.size || spinning || (autoOrbit && !reducedMotion) || settling
            || redraw.frame || current !== lastState
            || view.radius !== lastView.radius || view.polar !== lastView.polar || view.azimuth !== lastView.azimuth;
        if (now - lastDraw < (active ? 15 : 32)) return;
        lastDraw = now;
        if (intro) {
            const t = Math.min(1, Math.max(0, (now - intro.start) / 2200));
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
        cameraMemory.set(memoryKey, {...view});
        Object.assign(lastView, view);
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
        const dark = Math.min(1, Math.max(0, (light.night - .15) / .6));
        if (night.bulbs) {
            night.bulbs.visible = dark > .2;
        }
        for (const material of glowMaterials) material.emissiveIntensity = .55 * dark;
        dashTexture.offset.x = reducedMotion ? 0 : -(now / 1400) % 1;
        backdrop.position.copy(camera.position);
        if (!reducedMotion) backdrop.material.uniforms.uTime.value = now / 1000;
        laneTexture.offset.x = 0;

        // A new moment moves vans, scooters and the sun; vans and columns also glide for a few frames after it.
        if (current !== lastState) redraw.shadows = true;
        lastState = current;
        settling = applyState(now);
        if (settling) redraw.shadows = true;
        renderer.shadowMap.needsUpdate = redraw.shadows;
        if (perf) renderer.info.reset();
        composer.render();
        perf?.(now, redraw.shadows);
        redraw.frame = redraw.shadows = false;
        for (const mark of districtMarks) placeLabel(mark.tag, mark.x, .2 + Math.max(mark.column.scale.y + .3, 1.15), mark.z);
        for (const mark of truckMarks) placeLabel(mark.tag, mark.group.position.x, .55, mark.group.position.z, 2e4);
    }
    let loop = requestAnimationFrame(frameLoop);
    resize();
    applyTheme();

    const update = state => {
        current = state;
    };
    update.dispose = () => {
        disposed = true;
        window.removeEventListener("scooter-theme", applyTheme);
        window.removeEventListener("scooter-intro-done", onIntroDone);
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
