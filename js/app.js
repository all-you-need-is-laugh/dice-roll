import * as THREE from '../vendor/three.module.min.js';
import * as CANNON from '../vendor/cannon-es.js';
import { SETS, THEMES, buildDie } from './dice.js';
import { unlockAudio, setSoundEnabled, playHit, playQuack } from './sound.js';

const $ = (s) => document.querySelector(s);
const stage = $('#stage');
const resultEl = $('#result');
const historyEl = $('#history');
const rollBtn = $('#roll');
const motionBtn = $('#enable-motion');
const hintEl = $('#hint');
const picker = $('#picker');
const soundBtn = $('#sound-btn');
const themeBtn = $('#theme-btn');
const modeBtn = $('#mode-btn');

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

// ---------- Scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
stage.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color();
scene.fog = new THREE.Fog(0x000000, 9, 18);

const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200);

// The camera always looks at the table from the same angle; only its focus point and distance change.
const BASE_TARGET = new THREE.Vector3(0, 0.2, 0.15);
const VIEW_OFFSET = new THREE.Vector3(0, 6.6, 5.4).sub(BASE_TARGET);
const BASE_DIST = VIEW_OFFSET.length();
const VIEW_DIR = VIEW_OFFSET.clone().normalize();
const ZOOM_OUT = 3; // while rolling the camera sees 3x the width and height: a 3x3 screen area
const cam = {
  target: BASE_TARGET.clone(), dist: BASE_DIST, // current
  goalTarget: BASE_TARGET.clone(), goalDist: BASE_DIST, // where it is heading
  speed: 3,
};
function placeCamera(c, target, dist) {
  c.position.copy(target).addScaledVector(VIEW_DIR, dist);
  c.lookAt(target);
  c.updateMatrixWorld();
}
placeCamera(camera, cam.target, cam.dist);

scene.add(new THREE.HemisphereLight(0xffffff, 0x3a4560, 1.4));
const sun = new THREE.DirectionalLight(0xffffff, 2.4);
const SUN_OFFSET = new THREE.Vector3(2.5, 8, 3.5);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.radius = 5;
scene.add(sun, sun.target);

const table = new THREE.Mesh(
  new THREE.CircleGeometry(40, 96),
  new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 }),
);
table.rotation.x = -Math.PI / 2;
table.receiveShadow = true;
scene.add(table);

// ---------- Physics ----------
const GRAVITY = -32; // dice are ~1 unit across; stronger gravity keeps the motion snappy
const world = new CANNON.World({ gravity: new CANNON.Vec3(0, GRAVITY, 0) });
world.allowSleep = true;
world.broadphase = new CANNON.NaiveBroadphase();
world.solver.iterations = 14;

const diceMat = new CANNON.Material('dice');
const tableMat = new CANNON.Material('table');
const wallMat = new CANNON.Material('wall');
world.addContactMaterial(new CANNON.ContactMaterial(diceMat, tableMat, { friction: 0.35, restitution: 0.35 }));
world.addContactMaterial(new CANNON.ContactMaterial(diceMat, diceMat, { friction: 0.2, restitution: 0.45 }));
world.addContactMaterial(new CANNON.ContactMaterial(diceMat, wallMat, { friction: 0.1, restitution: 0.6 }));

const floorBody = new CANNON.Body({ mass: 0, material: tableMat, shape: new CANNON.Plane() });
floorBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
world.addBody(floorBody);

// Invisible walls at the edges of what the camera sees, so dice never roll out of view.
const walls = [
  [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
].map(([x, y, z]) => {
  const b = new CANNON.Body({ mass: 0, material: wallMat, shape: new CANNON.Plane() });
  // A cannon Plane faces +z; turn it to face inward along (x, z).
  b.quaternion.setFromVectors(new CANNON.Vec3(0, 0, 1), new CANNON.Vec3(x, y, z));
  world.addBody(b);
  return { body: b, dir: new THREE.Vector3(x, y, z) };
});
let bounds = { x: 2.2, zNear: 2, zFar: -2 };

// A second camera with the same lens, used to measure views without moving the real one.
const probe = new THREE.PerspectiveCamera();

function groundPoint(c, ndcX, ndcY) {
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), c);
  const p = new THREE.Vector3();
  return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p) ? p : null;
}

function resize() {
  const { clientWidth: w, clientHeight: h } = stage;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const minHorizontal = THREE.MathUtils.degToRad(36);
  camera.fov = Math.max(36, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(minHorizontal / 2) / (w / h))));
  camera.updateProjectionMatrix();
  probe.copy(camera);
  // Walls go at the edges of the zoomed-out view (3x3 screens), so the dice have room to roll.
  placeCamera(probe, BASE_TARGET, BASE_DIST * ZOOM_OUT);
  const near = groundPoint(probe, 0.92, -0.92), far = groundPoint(probe, 0, 0.8), nearMid = groundPoint(probe, 0, -0.92);
  bounds = {
    x: Math.max(4, Math.abs(near?.x ?? 6.6) - 0.3),
    zNear: (nearMid?.z ?? 7) - 0.4,
    zFar: (far?.z ?? -7) + 0.4,
  };
  if (state === 'idle') fitDice(true);
  walls[0].body.position.set(-bounds.x, 0, 0);
  walls[1].body.position.set(bounds.x, 0, 0);
  walls[2].body.position.set(0, 0, bounds.zFar);
  walls[3].body.position.set(0, 0, bounds.zNear);
}
new ResizeObserver(resize).observe(stage);

// ---------- Camera moves ----------
function zoomOut() {
  cam.goalTarget.copy(BASE_TARGET);
  cam.goalDist = BASE_DIST * ZOOM_OUT;
  cam.speed = 4;
}

/** Aim at the dice and come as close as possible while keeping every die on screen. */
function fitDice(instant = false) {
  if (!dice.length) return;
  const min = new THREE.Vector3(Infinity, 0, Infinity), max = new THREE.Vector3(-Infinity, 0, -Infinity);
  for (const d of dice) {
    min.x = Math.min(min.x, d.body.position.x); max.x = Math.max(max.x, d.body.position.x);
    min.z = Math.min(min.z, d.body.position.z); max.z = Math.max(max.z, d.body.position.z);
  }
  const target = new THREE.Vector3((min.x + max.x) / 2, BASE_TARGET.y, (min.z + max.z) / 2 + BASE_TARGET.z);
  const pts = dice.flatMap((d) => {
    const p = d.body.position, r = d.radius;
    return [[r, 0, 0], [-r, 0, 0], [0, 0, r], [0, 0, -r], [0, r * 1.2, 0]]
      .map(([x, y, z]) => new THREE.Vector3(p.x + x, p.y + y, p.z + z));
  });
  probe.copy(camera);
  const fits = (dist) => {
    placeCamera(probe, target, dist);
    // Leave room at the top for the result.
    return pts.every((p) => {
      const v = p.clone().project(probe);
      return Math.abs(v.x) < 0.85 && v.y > -0.85 && v.y < 0.55;
    });
  };
  let lo = BASE_DIST, hi = BASE_DIST * ZOOM_OUT;
  if (!fits(lo)) {
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) hi = mid; else lo = mid;
    }
    lo = hi;
  }
  cam.goalTarget.copy(target);
  cam.goalDist = lo;
  cam.speed = 2.2;
  if (instant) { cam.target.copy(target); cam.dist = lo; }
}

function updateCamera(dt) {
  const k = 1 - Math.exp(-dt * cam.speed);
  cam.target.lerp(cam.goalTarget, k);
  cam.dist += (cam.goalDist - cam.dist) * k;
  placeCamera(camera, cam.target, cam.dist);
  // Keep the shadow area matched to what is on screen.
  const zoom = cam.dist / BASE_DIST;
  sun.position.copy(cam.target).add(SUN_OFFSET);
  sun.target.position.copy(cam.target);
  const s = 4.5 * zoom;
  const sc = sun.shadow.camera;
  if (sc.right !== s) {
    sc.left = sc.bottom = -s;
    sc.right = sc.top = s;
    sc.far = 30 + 10 * zoom;
    sc.updateProjectionMatrix();
  }
  scene.fog.near = cam.dist + 2;
  scene.fog.far = cam.dist * 2.2 + 6;
}

// ---------- Helpers ----------
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), NEG_Z = new THREE.Vector3(0, 0, -1);
function randomInt(n) {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] % n;
}
const rand = (a, b) => a + Math.random() * (b - a);

/** Readable resting orientation used when dice first appear (before any roll). */
function displayPose(die) {
  let m;
  if (die.vertices) {
    const v = die.vertices[randomInt(die.vertices.length)];
    const a = v.pos.clone().normalize();
    const f = die.faces.find((face) => face.verts.some((p) => p.distanceTo(v.pos) < 1e-4));
    const b = f.normal.clone().addScaledVector(a, -f.normal.dot(a)).normalize();
    m = new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(a, b), a, b).transpose();
  } else {
    const f = die.faces[randomInt(die.faces.length)];
    m = new THREE.Matrix4().makeBasis(X, NEG_Z, Y)
      .multiply(new THREE.Matrix4().makeBasis(f.right, f.up, f.normal).transpose());
  }
  const quat = new THREE.Quaternion().setFromAxisAngle(Y, rand(-0.3, 0.3))
    .multiply(new THREE.Quaternion().setFromRotationMatrix(m));
  let minY = Infinity;
  const p = new THREE.Vector3();
  for (const f of die.faces) for (const v of f.verts) minY = Math.min(minY, p.copy(v).applyQuaternion(quat).y);
  return { quat, y: -minY };
}

/** Which value is on top: the face pointing most upward, or for a D4 the highest vertex. */
function readTop(d) {
  const q = d.group.quaternion;
  const v = new THREE.Vector3();
  if (d.die.vertices) {
    let best = null, bestY = -Infinity;
    for (const vert of d.die.vertices) {
      const y = v.copy(vert.pos).normalize().applyQuaternion(q).y;
      if (y > bestY) { bestY = y; best = vert; }
    }
    return { value: best.value, flat: bestY > 0.97 };
  }
  let best = null, bestY = -Infinity;
  for (const f of d.die.faces) {
    const y = v.copy(f.normal).applyQuaternion(q).y;
    if (y > bestY) { bestY = y; best = f; }
  }
  return { value: best.value, flat: bestY > 0.97 };
}

function makeBody(die) {
  const verts = [];
  const index = (p) => {
    let i = verts.findIndex((q) => q.distanceTo(p) < 1e-4);
    if (i < 0) { verts.push(p); i = verts.length - 1; }
    return i;
  };
  const faces = die.faces.map((f) => f.verts.map(index));
  const shape = new CANNON.ConvexPolyhedron({
    vertices: verts.map((p) => new CANNON.Vec3(p.x, p.y, p.z)),
    faces,
  });
  const body = new CANNON.Body({
    mass: 1,
    material: diceMat,
    shape,
    linearDamping: 0.12,
    angularDamping: 0.12,
    allowSleep: true,
    sleepSpeedLimit: 0.12,
    sleepTimeLimit: 0.25,
  });
  return body;
}

// ---------- State ----------
let setKey = SETS[store.get('dice-type')] ? store.get('dice-type') : 'd20';
const fromUrl = new URLSearchParams(location.search).get('die');
if (fromUrl && SETS[fromUrl]) setKey = fromUrl;
let themeKey = THEMES[store.get('dice-theme')] ? store.get('dice-theme') : 'classic';
let soundOn = store.get('dice-sound') !== 'off';
// Rolling style: false = held in the air and thrown, true = dice lying in a box that gets shaken.
let boxMode = store.get('dice-mode') === 'box';
// D% advantage layers: > 0 advantage, < 0 disadvantage; each layer adds a tens die.
const MAX_LAYERS = 4;
let advMode = THREE.MathUtils.clamp(Math.trunc(Number(store.get('dice-adv')) || 0), -MAX_LAYERS, MAX_LAYERS);
// How many dice of the chosen type to throw (single-die sets only).
const MAX_COUNT = 6;
let diceCount = THREE.MathUtils.clamp(Math.trunc(Number(store.get('dice-count')) || 1), 1, MAX_COUNT);
setSoundEnabled(soundOn);

let dice = []; // { die, group, body, homeX, radius, spawnT, lastSound }
let state = 'idle'; // idle | shaking | rolling
let intensity = 1;
let lastShake = 0;
let rollStart = 0;
let nudges = 0;
const history = [];

function applyTheme() {
  const t = THEMES[themeKey];
  scene.background.set(t.bg);
  scene.fog.color.set(t.bg);
  table.material.color.set(t.table);
  document.documentElement.dataset.theme = themeKey;
  document.querySelector('meta[name="theme-color"]').setAttribute('content', t.pageBg);
  themeBtn.setAttribute('aria-pressed', String(themeKey === 'ducks'));
}

function setDice(key) {
  setKey = key;
  store.set('dice-type', key);
  for (const d of dice) {
    scene.remove(d.group);
    world.removeBody(d.body);
    d.die.mesh.geometry.dispose();
    d.die.mesh.material.forEach((m) => { m.map.dispose(); m.dispose(); });
  }
  const types = diceTypes(key);
  const spacing = 2.2;
  dice = types.map((type, i) => {
    const die = buildDie(type, renderer, THEMES[themeKey]);
    const group = new THREE.Group();
    group.add(die.mesh);
    scene.add(group);
    const homeX = (i - (types.length - 1) / 2) * spacing;
    const pose = displayPose(die);
    group.quaternion.copy(pose.quat);
    group.position.set(homeX + rand(-0.2, 0.2), pose.y, rand(-0.2, 0.2));
    const body = makeBody(die);
    body.position.set(group.position.x, group.position.y, group.position.z);
    body.quaternion.set(pose.quat.x, pose.quat.y, pose.quat.z, pose.quat.w);
    world.addBody(body);
    body.sleep();
    const radius = Math.max(...die.faces.flatMap((f) => f.verts.map((v) => v.length())));
    const d = { die, group, body, homeX, radius, spawnT: 0, lastSound: 0 };
    body.addEventListener('collide', (e) => onCollide(d, e));
    return d;
  });
  state = 'idle';
  resultEl.classList.remove('show');
  for (const b of picker.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.type === key));
  renderAdv();
  fitDice(true);
}

/** The dice thrown for a set: a layered set (D%) gets one extra tens die per advantage layer. */
function diceTypes(key) {
  const set = SETS[key];
  if (!set.layered) return set.dice.length === 1 ? Array(diceCount).fill(set.dice[0]) : set.dice;
  if (!advMode) return set.dice;
  const [tens, ones] = set.dice;
  return [...Array(1 + Math.abs(advMode)).fill(tens), ones];
}

function advText(mode, short = false) {
  if (!mode) return short ? '' : 'Normal';
  const n = Math.abs(mode);
  const word = mode > 0 ? (short ? 'adv' : 'Advantage') : (short ? 'dis' : 'Disadvantage');
  return n > 1 ? `${word} ×${n}` : word;
}

function renderAdv() {
  const advEl = $('#adv');
  advEl.hidden = !SETS[setKey].layered;
  advEl.dataset.mode = advMode > 0 ? 'adv' : advMode < 0 ? 'dis' : '';
  $('#adv-label').textContent = advText(advMode);
  $('#adv-btn').disabled = advMode >= MAX_LAYERS;
  $('#dis-btn').disabled = advMode <= -MAX_LAYERS;
  const countEl = $('#count');
  countEl.hidden = SETS[setKey].layered || SETS[setKey].dice.length !== 1;
  $('#count-label').textContent = `${diceCount} × ${SETS[setKey].label}`;
  $('#count-minus').disabled = diceCount <= 1;
  $('#count-plus').disabled = diceCount >= MAX_COUNT;
}

function setCount(n) {
  diceCount = THREE.MathUtils.clamp(n, 1, MAX_COUNT);
  store.set('dice-count', String(diceCount));
  setDice(setKey);
}

function setAdv(mode) {
  advMode = THREE.MathUtils.clamp(mode, -MAX_LAYERS, MAX_LAYERS);
  store.set('dice-adv', String(advMode));
  setDice(setKey);
}

function onCollide(d, e) {
  const now = performance.now();
  if (now - d.lastSound < 45) return;
  const v = Math.abs(e.contact.getImpactVelocityAlongNormal());
  if (v < 0.8) return;
  d.lastSound = now;
  const otherIsDie = dice.some((o) => o.body === e.body);
  // Small dice sound higher; die-on-die is a sharper click.
  const pitch = (1.25 - d.radius * 0.25) * (otherIsDie ? 1.5 : 1);
  playHit(Math.min(1, v / 9), pitch);
}

function startShake(strength = 1) {
  if (state !== 'shaking') {
    state = 'shaking';
    resultEl.classList.remove('show');
    zoomOut();
    // Each die is picked up where it lies (nothing gathers in the middle) and gets its own random
    // throw direction, re-drawn if it would aim at a nearby die or straight into a close wall.
    for (const d of dice) {
      d.hover = {
        x: THREE.MathUtils.clamp(d.body.position.x, -bounds.x + 2, bounds.x - 2),
        z: THREE.MathUtils.clamp(d.body.position.z, bounds.zFar + 2, bounds.zNear - 2),
      };
    }
    for (const d of dice) {
      for (let tries = 0; tries < 30; tries++) {
        d.throwAng = rand(0, Math.PI * 2);
        const dx = Math.cos(d.throwAng), dz = Math.sin(d.throwAng);
        const end = { x: d.hover.x + dx * 3, z: d.hover.z + dz * 3 };
        const intoWall = Math.abs(end.x) > bounds.x - 1 || end.z > bounds.zNear - 1 || end.z < bounds.zFar + 1;
        const atDie = dice.some((o) => {
          if (o === d) return false;
          const ox = o.hover.x - d.hover.x, oz = o.hover.z - d.hover.z, dist = Math.hypot(ox, oz);
          return dist < 4 && (ox * dx + oz * dz) / (dist || 1) > 0.5; // within 60° of a neighbour
        });
        if (!intoWall && !atDie) break;
      }
    }
    for (const d of dice) {
      d.body.wakeUp();
      d.body.velocity.set(rand(-1, 1), 6, rand(-1, 1));
      d.body.angularVelocity.set(rand(-15, 15), rand(-15, 15), rand(-15, 15));
    }
  }
  intensity = THREE.MathUtils.clamp(strength, 0.6, 1.6);
  lastShake = performance.now();
}

// ---------- Box mode ----------
// The dice lie in a box the size of the walled table (3x3 screens). Shaking moves the box: the dice
// feel the opposite (inertial) push and roll on by themselves; nothing holds or throws them.
const BOX_SCALE = -GRAVITY / 9.81; // m/s² from the phone -> world units
const boxAccel = new CANNON.Vec3();
let boxAccelT = 0;
let jolts = []; // { t, ang } scheduled box knocks for the Roll button
let lastJoltAng = 0;

function startBoxShake() {
  if (state !== 'shaking') {
    state = 'shaking';
    resultEl.classList.remove('show');
    zoomOut();
    for (const d of dice) d.body.wakeUp();
  }
  lastShake = performance.now();
}

/** The Roll button in box mode: several strong knocks of the box in changing directions. */
function boxRoll() {
  const now = performance.now();
  startBoxShake();
  lastJoltAng = rand(0, Math.PI * 2);
  jolts = [0, 150, 300, 450].map((t) => ({ t: now + t }));
  lastShake = now + 450;
}

function applyJolt() {
  // Each knock turns at least 60° from the previous one, so the dice keep tumbling.
  const ang = (lastJoltAng += rand(Math.PI / 3, (Math.PI * 5) / 3));
  const speed = rand(7, 10), up = rand(3, 6);
  for (const d of dice) {
    const b = d.body;
    b.wakeUp();
    // The box moves one way, so the dice slide the other way, all together (with a little spread).
    b.velocity.x += Math.cos(ang) * speed * rand(0.85, 1.15);
    b.velocity.z += Math.sin(ang) * speed * 0.8 * rand(0.85, 1.15);
    b.velocity.y += up * rand(0.85, 1.15);
    b.angularVelocity.x += rand(-10, 10);
    b.angularVelocity.y += rand(-10, 10);
    b.angularVelocity.z += rand(-10, 10);
  }
}

function boxShakeFrame(now) {
  while (jolts.length && now >= jolts[0].t) { jolts.shift(); applyJolt(); }
  // The phone's own acceleration, felt as an inertial force by every die.
  if (now - boxAccelT < 120) {
    const f = new CANNON.Vec3();
    boxAccel.scale(-BOX_SCALE, f);
    const m = f.length(), max = 160;
    if (m > max) f.scale(max / m, f);
    // A shaken box floor is never perfectly flat: dice on it get bumped up and set spinning,
    // otherwise they would only slide and never change face.
    const k = Math.min(1, m / 80);
    for (const d of dice) {
      const b = d.body;
      b.wakeUp();
      b.applyForce(f.scale(b.mass));
      if (b.position.y < d.radius * 1.05 && Math.random() < 0.12) {
        b.velocity.y += rand(2, 4.5) * k;
        b.angularVelocity.x += rand(-12, 12) * k;
        b.angularVelocity.y += rand(-6, 6) * k;
        b.angularVelocity.z += rand(-12, 12) * k;
      }
    }
  }
}

function release() {
  state = 'rolling';
  rollStart = performance.now();
  nudges = 0;
  jolts = [];
  if (boxMode) return; // box mode: the dice simply keep the energy they have
  for (const d of dice) {
    const b = d.body;
    // Throw hard along the die's own random direction (picked in startShake): the table is 3x3 screens big.
    const ang = d.throwAng ?? rand(0, Math.PI * 2), speed = rand(4, 9);
    b.velocity.set(Math.cos(ang) * speed, rand(-6, -3), Math.sin(ang) * speed * 0.8);
    b.angularVelocity.set(rand(-20, 20), rand(-20, 20), rand(-20, 20));
  }
}

function finishRoll() {
  state = 'idle';
  fitDice();
  const set = SETS[setKey];
  const values = dice.map((d) => readTop(d).value);
  const mode = set.layered ? advMode : 0;
  const { total, detail } = set.result
    ? set.result(values, mode)
    : { total: values.reduce((s, v) => s + Number(v), 0), detail: values.length > 1 ? values.join(' + ') : '' };
  const label = mode ? `${set.label} ${advText(mode, true)}`
    : !set.layered && values.length > 1 ? `${values.length}${set.label}` : set.label;
  resultEl.innerHTML = `<span class="total">${total}</span>${detail ? `<span class="detail">${detail}</span>` : ''}`;
  resultEl.classList.add('show');
  navigator.vibrate?.(25);
  if (THEMES[themeKey].quack) playQuack();
  history.unshift({ label, value: total });
  history.length = Math.min(history.length, 12);
  historyEl.innerHTML = history
    .map((h, i) => `<li class="${i === 0 ? 'latest' : ''}"><span>${h.label}</span>${h.value}</li>`)
    .join('');
}

function checkSettled(now) {
  const resting = dice.every((d) => d.body.sleepState === CANNON.Body.SLEEPING);
  const timedOut = now - rollStart > 7000;
  if (!resting && !timedOut) return;
  // A die leaning on another die or a wall: give it a little shove and keep rolling.
  const cocked = dice.filter((d) => !readTop(d).flat);
  if (cocked.length && nudges < 4 && !timedOut) {
    nudges++;
    for (const d of cocked) {
      d.body.wakeUp();
      // Hop away from the nearest other die, and back off a wall if it is pressed against one.
      const p = d.body.position;
      let push = new THREE.Vector2(rand(-1, 1), rand(-1, 1)), nearest = Infinity;
      for (const o of dice) {
        if (o === d) continue;
        const away = new THREE.Vector2(p.x - o.body.position.x, p.z - o.body.position.z);
        if (away.length() < nearest) { nearest = away.length(); push = away.setLength(1.5).add(push.multiplyScalar(0.5)); }
      }
      if (Math.abs(p.x) > bounds.x - 1.5) push.x -= Math.sign(p.x) * 2;
      if (p.z > bounds.zNear - 1.5) push.y -= 2;
      if (p.z < bounds.zFar + 1.5) push.y += 2;
      d.body.velocity.set(push.x, 3, push.y);
      d.body.angularVelocity.set(rand(-6, 6), rand(-6, 6), rand(-6, 6));
    }
    return;
  }
  finishRoll();
}

// ---------- Animation ----------
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const spring = new CANNON.Vec3();
let prev = performance.now();

function frame() {
  const now = performance.now();
  const dt = Math.min((now - prev) / 1000, 0.05);
  prev = now;

  if (state === 'shaking' && boxMode) {
    boxShakeFrame(now);
    if (now - lastShake > 380) release();
  } else if (state === 'shaking') {
    // Hold the dice in the air like a cupped hand: a spring toward a hover point plus random jolts.
    // Each die hovers above the spot it was picked up from.
    dice.forEach((d) => {
      const b = d.body;
      const tx = d.hover.x, tz = d.hover.z;
      spring.set(
        (tx - b.position.x) * 60 - b.velocity.x * 6,
        (2.6 - b.position.y) * 60 - b.velocity.y * 6 - GRAVITY,
        (tz - b.position.z) * 60 - b.velocity.z * 6,
      );
      b.applyForce(spring);
      const j = 0.8 * intensity;
      b.applyImpulse(new CANNON.Vec3(rand(-j, j), rand(-j, j), rand(-j, j)));
      const w = b.angularVelocity;
      w.x += rand(-4, 4); w.y += rand(-4, 4); w.z += rand(-4, 4);
      const s = w.length(), max = 14 + 10 * intensity;
      if (s > max) w.scale(max / s, w);
    });
    if (now - lastShake > 380) release();
  }

  world.step(1 / 120, dt, 10);

  for (const d of dice) {
    d.group.position.set(d.body.position.x, d.body.position.y, d.body.position.z);
    d.group.quaternion.set(d.body.quaternion.x, d.body.quaternion.y, d.body.quaternion.z, d.body.quaternion.w);
    if (d.spawnT < 1) {
      d.spawnT = Math.min(1, d.spawnT + dt * 3);
      d.group.scale.setScalar(0.3 + 0.7 * easeOut(d.spawnT) + Math.sin(d.spawnT * Math.PI) * 0.08);
    }
  }

  if (state === 'rolling') checkSettled(now);

  updateCamera(dt);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// ---------- Input ----------
function roll() {
  unlockAudio();
  if (boxMode) { boxRoll(); return; }
  startShake(1);
  lastShake = performance.now() + 350; // rattle a moment before the throw
}
rollBtn.addEventListener('click', roll);
stage.addEventListener('click', roll);
document.addEventListener('keydown', (e) => {
  if ((e.code === 'Space' || e.code === 'Enter') && e.target === document.body) { e.preventDefault(); roll(); }
});
// Any touch unlocks audio, so shake-to-roll can make sound too.
for (const ev of ['pointerdown', 'touchend', 'click']) document.addEventListener(ev, unlockAudio, { passive: true });

picker.innerHTML = Object.entries(SETS)
  .map(([k, s]) => `<button type="button" data-type="${k}" aria-pressed="false">${s.label}</button>`)
  .join('');
picker.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) setDice(b.dataset.type);
});

$('#adv-btn').addEventListener('click', () => setAdv(advMode + 1));
$('#dis-btn').addEventListener('click', () => setAdv(advMode - 1));
$('#adv-label').addEventListener('click', () => setAdv(0));
$('#count-minus').addEventListener('click', () => setCount(diceCount - 1));
$('#count-plus').addEventListener('click', () => setCount(diceCount + 1));

function renderSoundBtn() {
  soundBtn.textContent = soundOn ? '🔊' : '🔇';
  soundBtn.setAttribute('aria-label', soundOn ? 'Mute sound' : 'Turn sound on');
}
soundBtn.addEventListener('click', () => {
  soundOn = !soundOn;
  store.set('dice-sound', soundOn ? 'on' : 'off');
  setSoundEnabled(soundOn);
  unlockAudio();
  renderSoundBtn();
});
function renderModeBtn() {
  modeBtn.setAttribute('aria-pressed', String(boxMode));
  const label = boxMode ? 'Rolling: dice in a box (tap for throw)' : 'Rolling: throw (tap for dice in a box)';
  modeBtn.setAttribute('aria-label', label);
  modeBtn.title = label;
}
modeBtn.addEventListener('click', () => {
  boxMode = !boxMode;
  store.set('dice-mode', boxMode ? 'box' : 'throw');
  // A shake in progress just ends; the dice roll on with what they have.
  if (state === 'shaking') { state = 'rolling'; rollStart = performance.now(); nudges = 0; jolts = []; }
  renderModeBtn();
});
themeBtn.addEventListener('click', () => {
  themeKey = themeKey === 'ducks' ? 'classic' : 'ducks';
  store.set('dice-theme', themeKey);
  applyTheme();
  setDice(setKey);
  unlockAudio();
  if (themeKey === 'ducks') playQuack();
});

// Shake detection.
const gravity = new THREE.Vector3();
let gravityInit = false;
function onMotion(e) {
  const lin = new THREE.Vector3();
  const a = e.acceleration;
  if (a && a.x != null) {
    lin.set(a.x, a.y, a.z);
  } else if (e.accelerationIncludingGravity?.x != null) {
    const g = e.accelerationIncludingGravity;
    if (!gravityInit) { gravity.set(g.x, g.y, g.z); gravityInit = true; }
    gravity.lerp(new THREE.Vector3(g.x, g.y, g.z), 0.1);
    lin.set(g.x - gravity.x, g.y - gravity.y, g.z - gravity.z);
  } else {
    return;
  }
  const mag = lin.length();
  hintEl.hidden = false;
  if (boxMode) {
    // Screen right -> table right, screen top -> far side of the table, out of the screen -> up.
    if (mag > 6) {
      boxAccel.set(lin.x, lin.z, -lin.y);
      boxAccelT = performance.now();
      startBoxShake();
    }
    return;
  }
  if (mag > 11) startShake(mag / 18);
}

const touchDevice = matchMedia('(pointer: coarse)').matches;
if (touchDevice && typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
  motionBtn.hidden = false;
  motionBtn.addEventListener('click', async () => {
    unlockAudio();
    try {
      if ((await DeviceMotionEvent.requestPermission()) === 'granted') {
        window.addEventListener('devicemotion', onMotion);
        motionBtn.hidden = true;
      }
    } catch { /* user dismissed */ }
  });
} else if ('DeviceMotionEvent' in window) {
  window.addEventListener('devicemotion', onMotion);
}

// ---------- Go ----------
renderSoundBtn();
renderModeBtn();
applyTheme();
resize();
setDice(setKey);
requestAnimationFrame(frame);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
