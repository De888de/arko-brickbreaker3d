// Web front end: drives the wasm game core from requestAnimationFrame, adds
// the visual effects (particles, trails, shockwaves, camera shake), builds
// each frame's draw list for the WebGL2 renderer, draws the HUD on a 2D
// canvas overlay, plays sounds through Web Audio and handles input.
// A port of the desktop src/GameWidget.cpp.

import {
  Core, State, PowerUpType, POWER_UP_COUNT, EventType, BrickType, MATERIAL_TEXTURE_COUNT,
  FIELD_HALF_WIDTH, FIELD_HALF_HEIGHT, BALL_RADIUS, POWER_UP_WIDTH, POWER_UP_HEIGHT,
  LASER_WIDTH, LASER_HEIGHT,
} from './core.js';
import { Renderer, Material, Shape, MAX_POINT_LIGHTS, MAX_SHOCKWAVES } from './renderer.js';
import { perspective, lookAt, multiply, invert, transform, modelMatrix, modelMatrixAxis, normalize } from './math.js';
import { Sounds, Sound } from './sound.js';
import { LEVELS } from '../build/levels.js';

const CAMERA_BASE = [0, -FIELD_HALF_HEIGHT - 9, 17];
const CAMERA_TARGET = [0, -0.5, 0];
const CAMERA_PORTRAIT = [0, -FIELD_HALF_HEIGHT - 4, 21];  // camera on very tall screens
const MAX_SHAKE_OFFSET = 0.45;  // world units at full trauma
const SHAKE_DECAY = 1.6;        // trauma per second
const GRAVITY = 18;             // particle gravity, toward the floor (-z)
const MAX_PARTICLES = 1500;
const GHOST_LIFE = 0.18;        // seconds a trail ghost lasts
const RIPPLE_LIFE = 0.7;        // seconds a shockwave lasts
const RIPPLE_SPACING = 0.1;     // least seconds between two bricks' shockwaves
const RIPPLE_MAX_RADIUS = 0.35; // in units of screen height
const HIT_FLASH_LIFE = 0.15;
const MAX_GHOSTS = 400;
const MAX_HIT_FLASHES = 64;
const WALL_THICKNESS = 0.5;
const BLOCK_DEPTH = 0.6;        // thickness of bricks and paddle along z

const POWER_UP_LOOK = [
  { color: [0.20, 0.55, 1.00], label: 'W' },  // Wide
  { color: [0.95, 0.85, 0.20], label: 'M' },  // MultiBall
  { color: [0.30, 0.90, 0.85], label: 'S' },  // Slow
  { color: [1.00, 0.45, 0.75], label: '+' },  // ExtraLife
  { color: [0.40, 0.90, 0.35], label: 'C' },  // Catch
  { color: [1.00, 0.45, 0.10], label: 'F' },  // Fireball
  { color: [0.95, 0.20, 0.20], label: 'L' },  // Laser
  { color: [0.45, 0.45, 0.50], label: '-' },  // Shrink
];

const BRICK_LOOK = {
  [BrickType.Normal]: { material: Material.Block, shininess: 48 },
  [BrickType.Tough]: { material: Material.Block, shininess: 128 },
  [BrickType.Unbreakable]: { material: Material.Block, shininess: 128 },
  [BrickType.Glass]: { material: Material.BrickGlass, shininess: 160, reflect: 1, opacity: 0.9, castsShadow: false },
  [BrickType.Wood]: { material: Material.BrickWood, shininess: 14 },
  [BrickType.Stone]: { material: Material.BrickStone, shininess: 8 },
  [BrickType.Metal]: { material: Material.BrickMetal, shininess: 110, reflect: 0.75, metallic: 1 },
  [BrickType.Ice]: { material: Material.BrickIce, shininess: 120, reflect: 0.6, opacity: 0.95 },
  [BrickType.Explosive]: { material: Material.BrickExplosive, shininess: 24 },
  [BrickType.Gold]: { material: Material.BrickGold, shininess: 110, reflect: 0.55, metallic: 1 },
};
const MATERIAL_HINTS = [
  [BrickType.Glass, 'Glass: the ball flies straight through'],
  [BrickType.Wood, 'Wood: burns, and the fire spreads'],
  [BrickType.Stone, 'Stone: cracks, then crumbles after 3 hits'],
  [BrickType.Metal, 'Metal: 4 hits, speeds up the ball, deflects lasers'],
  [BrickType.Ice, 'Ice: slows the ball down'],
  [BrickType.Explosive, 'TNT: blows up everything around it'],
  [BrickType.Gold, 'Gold: 2 hits, always drops a good power-up'],
];
const AREA = [0.45, 0.2];  // debris starts inside the brick

// One kind of debris: how many pieces, how they look and how they move.
const DEBRIS = {
  count: 10, color: [1, 1, 1], size: [0.1, 0.1, 0.1], speed: 4,
  life: 0.75,     // average seconds
  gravity: 1,     // negative rises
  drag: 0,        // slows down in the air, per second
  bounce: 0.35,   // speed kept when hitting the floor
  grow: 0,        // size gained over its life; 0 = shrinks instead
  emissive: 0,
  opacity: 1,     // below 1 = see-through, fades out
  reflect: 0, metallic: 0,
  round: false,   // sphere (or coin, when flattened) instead of a box
  soft: false,    // smoke and dust
};
const ITEM_DEFAULTS = {
  shininess: 32, emissive: 0, uvScale: [1, 1], castsShadow: true, energy: false, flash: 0,
  opacity: 1,     // below 1 = blended, drawn after opaque items
  reflect: 0,     // 0..1 fake sky reflection
  metallic: 0,    // 1 = reflections take the item's color
  damage: 0,      // 0..1 cracks, or dents if metallic
  burn: 0,        // 0..1 charred and glowing
  soft: false,    // fades towards the silhouette
  seed: 0,        // varies cracks and embers between items
};

class App {
  constructor(core, canvas, hud, options) {
    this.core = core;
    this.canvas = canvas;
    this.hud = hud;
    this.ctx = hud.getContext('2d');
    this.cheats = options.cheats;

    this.renderer = new Renderer(canvas, {
      textures: { brick: core.texture(0, 128), floor: core.texture(1, 256), metal: core.texture(2, 256),
        bricks: Array.from({ length: MATERIAL_TEXTURE_COUNT }, (_, i) => core.texture(3 + i, 256)) },
      meshes: { cube: core.mesh(0), sphere: core.mesh(1) },
    });
    this.sound = new Sounds(core);

    this.particles = [];
    this.ghosts = [];
    this.ripples = [];
    this.hitFlashes = [];
    this.flashLights = [];
    this.shake = 0;
    this.effectTime = 0;
    this.redFlash = 0;
    this.aberrationKick = 0;
    this.leftHeld = false;
    this.rightHeld = false;
    this.lastTime = null;
    this.width = 1;
    this.height = 1;
    this.snap = core.snapshot();

    this.resize();
    this.installInput();
  }

  // --- frame loop -------------------------------------------------------

  start() {
    const loop = (now) => {
      this.frame(now);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  frame(now) {
    const dt = this.lastTime === null ? 0 : Math.min((now - this.lastTime) / 1000, 0.1);
    this.lastTime = now;
    this.advance(dt);
    this.draw();
  }

  advance(dt) {
    this.core.update(dt);
    this.snap = this.core.snapshot();
    this.handleGameEvents();
    if (this.snap.state !== State.Paused) this.updateEffects(dt);
  }

  draw() {
    this.resize();
    const frame = this.buildFrame();
    this.renderer.render(frame, this.canvas.width, this.canvas.height);
    this.drawHud();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, this.canvas.clientWidth);
    const h = Math.max(1, this.canvas.clientHeight);
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
      this.hud.width = pw;
      this.hud.height = ph;
    }
    this.width = w;
    this.height = h;
    this.dpr = dpr;
    // 45 degrees vertically, like the desktop game; on tall (portrait)
    // screens widen it so the whole field still fits across.
    // On tall (portrait) screens the camera moves up for a steeper view so
    // the field fills more of the height, and the view widens so the whole
    // field still fits across.
    const aspect = w / h;
    const k = Math.min(1, Math.max(0, (1 - aspect) / 0.55));
    this.cameraBase = CAMERA_BASE.map((v, i) => v + (CAMERA_PORTRAIT[i] - v) * k);
    let fov = 45;
    if (aspect < 0.95) fov = Math.min(80, (2 * Math.atan(Math.tan((22.5 * Math.PI) / 180) * 0.95 / aspect) * 180) / Math.PI);
    this.proj = perspective(fov, aspect, 0.1, 200);
  }

  // --- game events and effects ------------------------------------------

  handleGameEvents() {
    for (const e of this.core.takeEvents()) {
      const at = [e.x, e.y];
      switch (e.type) {
        case EventType.PaddleHit:
          this.sound.play(Sound.Paddle);
          this.spawnBurst(at, [1, 1, 1], 5, 3, 0.06);
          break;
        case EventType.WallHit:
          this.sound.play(Sound.Wall);
          break;
        case EventType.BrickDamaged:
          this.brickHitEffect(e);
          this.addShake(0.12);
          if (this.hitFlashes.length < MAX_HIT_FLASHES) this.hitFlashes.push({ x: e.x, y: e.y, life: HIT_FLASH_LIFE });
          break;
        case EventType.BrickBroken:
          this.brickBreakEffect(e);
          this.addShake(0.15);
          // One shockwave is enough when a blast breaks many bricks at once.
          if (!this.ripples.length || this.ripples.at(-1).age > RIPPLE_SPACING)
            this.ripples.push({ position: [e.x, e.y, 0], age: 0 });
          break;
        case EventType.UnbreakableHit:
          this.sound.play(Sound.Unbreakable);
          this.spawnBurst(at, [1, 0.9, 0.6], 4, 2.5, 0.05);
          if (this.hitFlashes.length < MAX_HIT_FLASHES) this.hitFlashes.push({ x: e.x, y: e.y, life: HIT_FLASH_LIFE });
          break;
        case EventType.BrickIgnited:
          this.sound.play(Sound.Ignite);
          break;
        case EventType.LaserDeflected:
          this.brickHitEffect(e);
          break;
        case EventType.PowerUpCollected:
          this.sound.play(Sound.PowerUp);
          this.spawnBurst(at, POWER_UP_LOOK[e.powerUp].color, 24, 4, 0.08);
          this.ripples.push({ position: [e.x, e.y, 0], age: 0 });
          this.aberrationKick = 1;
          break;
        case EventType.LaserFired:
          this.sound.play(Sound.Laser);
          break;
        case EventType.LifeLost:
        case EventType.GameOver:
          this.sound.play(Sound.LifeLost);
          this.addShake(0.8);
          this.redFlash = 1;
          this.aberrationKick = 1;
          break;
        case EventType.LevelCleared:
          this.sound.play(Sound.LevelCleared);
          break;
      }
    }
  }

  spawnBurst(at, color, count, speed, size) {
    this.spawnDebris(at, { count, color, size: [size, size, size], speed, emissive: 0.6 });
  }

  // debris: any of the DEBRIS fields. area: half extents of the start area.
  spawnDebris(at, debris, area = [0, 0]) {
    const look = { ...DEBRIS, ...debris };
    for (let i = 0; i < look.count && this.particles.length < MAX_PARTICLES; ++i) {
      // Random direction biased upward (toward the camera, +z).
      const theta = Math.random() * 2 * Math.PI;
      const up = 0.3 + 0.7 * Math.random();
      const s = look.speed * (0.4 + 0.6 * Math.random());
      const maxLife = look.life * (0.67 + 0.66 * Math.random());
      const tint = 0.85 + 0.3 * Math.random();
      this.particles.push({
        look,
        p: [at[0] + (Math.random() * 2 - 1) * area[0], at[1] + (Math.random() * 2 - 1) * area[1], 0.2],
        v: [Math.cos(theta) * s, Math.sin(theta) * s, up * s * 1.2],
        color: look.color.map((c) => c * tint),
        axis: normalize([Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5]),
        scale: 0.6 + 0.8 * Math.random(),
        life: maxLife,
        maxLife,
      });
    }
  }

  brickHitEffect(e) {
    const at = [e.x, e.y];
    switch (e.brick) {
      case BrickType.Wood:
        this.sound.play(Sound.WoodHit);
        this.spawnDebris(at, { count: 7, color: e.color, size: [0.24, 0.04, 0.04], speed: 3.2, life: 0.6 }, AREA);
        break;
      case BrickType.Stone:
        this.sound.play(Sound.StoneHit);
        this.spawnDebris(at, { count: 7, color: e.color, size: [0.11, 0.09, 0.09], speed: 2.8, life: 0.7,
          gravity: 1.3, bounce: 0.25 }, AREA);
        this.spawnDebris(at, { count: 3, color: e.color, size: [0.16, 0.16, 0.16], speed: 1.8, life: 0.8,
          gravity: 0.03, drag: 2.5, grow: 1.6, opacity: 0.25, round: true, soft: true }, AREA);
        break;
      case BrickType.Metal:
        this.sound.play(Sound.MetalHit);
        this.spawnDebris(at, { count: 12, color: [1, 0.72, 0.32], size: [0.16, 0.022, 0.022], speed: 7, life: 0.4,
          bounce: 0.5, emissive: 4 }, AREA);
        break;
      case BrickType.Gold:
        this.sound.play(Sound.MetalHit);
        this.spawnDebris(at, { count: 8, color: [1, 0.85, 0.4], size: [0.16, 0.022, 0.022], speed: 5, life: 0.4,
          bounce: 0.5, emissive: 4 }, AREA);
        break;
      default:
        this.sound.play(Sound.Tough);
        this.spawnBurst(at, e.color, 6, 3, 0.08);
        break;
    }
  }

  // Each material comes apart its own way. src/GameWidget.cpp has the same table.
  brickBreakEffect(e) {
    const at = [e.x, e.y];
    switch (e.brick) {
      case BrickType.Glass:
        this.sound.play(Sound.GlassBreak);
        this.spawnDebris(at, { count: 26, color: [0.72, 0.93, 1], size: [0.24, 0.15, 0.018], speed: 4.4, life: 1,
          bounce: 0.3, opacity: 0.6, reflect: 1 }, AREA);
        this.spawnDebris(at, { count: 10, color: [0.9, 0.98, 1], size: [0.035, 0.035, 0.035], speed: 5, life: 0.6,
          bounce: 0.4, emissive: 2.5 }, AREA);
        break;
      case BrickType.Wood:
        if (e.burnt) {
          this.sound.play(Sound.Sizzle);
          this.spawnDebris(at, { count: 12, color: [0.07, 0.06, 0.055], size: [0.16, 0.07, 0.05], speed: 2, life: 0.9,
            bounce: 0.15 }, AREA);
          this.spawnDebris(at, { count: 18, color: [1, 0.5, 0.12], size: [0.045, 0.045, 0.045], speed: 2.4, life: 1.1,
            gravity: -0.22, drag: 1.2, emissive: 4 }, AREA);
          this.spawnDebris(at, { count: 6, color: [0.1, 0.095, 0.09], size: [0.24, 0.24, 0.24], speed: 1.8, life: 1,
            gravity: -0.15, drag: 2.5, grow: 1.6, opacity: 0.35, round: true, soft: true }, AREA);
          break;
        }
        this.sound.play(Sound.WoodBreak);
        this.spawnDebris(at, { count: 20, color: e.color, size: [0.38, 0.055, 0.05], speed: 4.4, life: 0.95,
          bounce: 0.3 }, AREA);
        this.spawnDebris(at, { count: 5, color: e.color, size: [0.3, 0.12, 0.05], speed: 3, life: 1,
          bounce: 0.3 }, AREA);
        this.spawnDebris(at, { count: 6, color: [0.8, 0.62, 0.4], size: [0.2, 0.2, 0.2], speed: 1.8, life: 0.8,
          gravity: 0.03, drag: 2.5, grow: 1.6, opacity: 0.25, round: true, soft: true }, AREA);
        break;
      case BrickType.Stone:
        this.sound.play(Sound.StoneBreak);
        this.spawnDebris(at, { count: 14, color: e.color, size: [0.23, 0.18, 0.17], speed: 3.2, life: 1.35,
          gravity: 1.4, bounce: 0.2 }, AREA);
        this.spawnDebris(at, { count: 12, color: e.color, size: [0.08, 0.07, 0.07], speed: 4.2, life: 0.9,
          gravity: 1.3, bounce: 0.3 }, AREA);
        this.spawnDebris(at, { count: 9, color: [0.62, 0.6, 0.56], size: [0.28, 0.28, 0.28], speed: 1.8, life: 0.8,
          gravity: 0.03, drag: 2.5, grow: 1.6, opacity: 0.32, round: true, soft: true }, AREA);
        break;
      case BrickType.Metal:
        if (e.burnt) {
          this.sound.play(Sound.Sizzle);
          this.spawnDebris(at, { count: 24, color: [1, 0.42, 0.08], size: [0.085, 0.085, 0.085], speed: 2.8, life: 1.2,
            gravity: 1.2, bounce: 0.05, emissive: 3.5, round: true }, AREA);
          this.spawnDebris(at, { count: 10, color: [1, 0.72, 0.32], size: [0.16, 0.022, 0.022], speed: 6, life: 0.4,
            bounce: 0.5, emissive: 4 }, AREA);
          this.spawnDebris(at, { count: 5, color: [0.1, 0.095, 0.09], size: [0.24, 0.24, 0.24], speed: 1.8, life: 1,
            gravity: -0.15, drag: 2.5, grow: 1.6, opacity: 0.35, round: true, soft: true }, AREA);
          break;
        }
        this.sound.play(Sound.MetalBreak);
        this.spawnDebris(at, { count: 11, color: e.color, size: [0.32, 0.22, 0.03], speed: 4, life: 1.25,
          gravity: 1.2, bounce: 0.45, reflect: 0.8, metallic: 1 }, AREA);
        this.spawnDebris(at, { count: 26, color: [1, 0.72, 0.32], size: [0.16, 0.022, 0.022], speed: 8, life: 0.4,
          bounce: 0.5, emissive: 4 }, AREA);
        break;
      case BrickType.Ice:
        if (e.burnt) {
          this.sound.play(Sound.Sizzle);
          this.spawnDebris(at, { count: 12, color: e.color, size: [0.06, 0.06, 0.06], speed: 3, life: 0.7,
            opacity: 0.7, reflect: 0.7, round: true }, AREA);
          this.spawnDebris(at, { count: 12, color: [0.85, 0.93, 1], size: [0.28, 0.28, 0.28], speed: 1.8, life: 0.8,
            gravity: -0.25, drag: 2.5, grow: 1.6, opacity: 0.28, round: true, soft: true }, AREA);
          break;
        }
        this.sound.play(Sound.IceBreak);
        this.spawnDebris(at, { count: 17, color: e.color, size: [0.18, 0.14, 0.12], speed: 3.6, life: 1,
          bounce: 0.35, opacity: 0.75, reflect: 0.7 }, AREA);
        this.spawnDebris(at, { count: 16, color: [0.88, 0.95, 1], size: [0.04, 0.04, 0.04], speed: 2.6, life: 1.4,
          gravity: 0.07, drag: 1.8, emissive: 0.9 }, AREA);
        this.spawnDebris(at, { count: 8, color: [0.8, 0.92, 1], size: [0.26, 0.26, 0.26], speed: 1.8, life: 0.8,
          gravity: 0.03, drag: 2.5, grow: 1.6, opacity: 0.25, round: true, soft: true }, AREA);
        break;
      case BrickType.Explosive:
        this.sound.play(Sound.Explosion);
        this.spawnDebris(at, { count: 12, color: [1, 0.45, 0.1], size: [0.36, 0.36, 0.36], speed: 6, life: 0.45,
          gravity: 0, drag: 5, grow: 1.3, opacity: 0.85, round: true, soft: true, emissive: 2 }, AREA);
        this.spawnDebris(at, { count: 12, color: [0.1, 0.095, 0.09], size: [0.42, 0.42, 0.42], speed: 3.5, life: 1.2,
          gravity: -0.12, drag: 3, grow: 1.6, opacity: 0.38, round: true, soft: true }, AREA);
        this.spawnDebris(at, { count: 14, color: e.color, size: [0.18, 0.12, 0.03], speed: 7, life: 1,
          bounce: 0.3 }, AREA);
        this.spawnDebris(at, { count: 30, color: [1, 0.72, 0.32], size: [0.16, 0.022, 0.022], speed: 10, life: 0.4,
          bounce: 0.5, emissive: 4 }, AREA);
        if (this.flashLights.length < MAX_POINT_LIGHTS)
          this.flashLights.push({ position: [e.x, e.y, 1], color: [9, 4, 1.2], radius: 8, life: 0.4, maxLife: 0.4 });
        this.aberrationKick = Math.max(this.aberrationKick, 0.6);
        this.addShake(0.3);
        break;
      case BrickType.Gold:
        this.sound.play(Sound.GoldBreak);
        this.spawnDebris(at, { count: 17, color: e.color, size: [0.13, 0.13, 0.03], speed: 4.2, life: 1.35,
          bounce: 0.6, reflect: 1, metallic: 1, round: true }, AREA);
        this.spawnDebris(at, { count: 16, color: [1, 0.88, 0.45], size: [0.04, 0.04, 0.04], speed: 4.5, life: 0.8,
          gravity: 0.4, drag: 1, emissive: 3 }, AREA);
        break;
      default:
        this.sound.play(Sound.Brick);
        this.spawnBurst(at, e.color, 18, 5, 0.12);
        break;
    }
  }

  addShake(amount) {
    this.shake = Math.min(1, this.shake + amount);
  }

  updateEffects(dt) {
    const s = this.snap;
    this.effectTime += dt;
    this.shake = Math.max(0, this.shake - SHAKE_DECAY * dt);
    this.redFlash = Math.max(0, this.redFlash - 1.5 * dt);
    this.aberrationKick = Math.max(0, this.aberrationKick - 2 * dt);

    // Shockwaves expand and fade; keep only the newest few.
    for (const r of this.ripples) r.age += dt;
    this.ripples = this.ripples.filter((r) => r.age < RIPPLE_LIFE).slice(-MAX_SHOCKWAVES);

    for (const f of this.hitFlashes) f.life -= dt;
    this.hitFlashes = this.hitFlashes.filter((f) => f.life > 0);

    for (const l of this.flashLights) l.life -= dt;
    this.flashLights = this.flashLights.filter((l) => l.life > 0);

    // Flames and smoke rise from burning wood, sparks fly from a lit fuse.
    for (const b of s.bricks) {
      if (b.lit < 0 || Math.random() > 45 * dt) continue;
      if (b.type === BrickType.Wood) {
        const smoke = Math.random() < 0.25;
        this.spawnDebris([b.x, b.y], {
          count: 1, color: smoke ? [0.10, 0.095, 0.09] : [1, 0.42, 0.08], size: [0.17, 0.17, 0.17], speed: 1.6,
          life: smoke ? 0.9 : 0.45, gravity: -0.35, drag: 1.5, grow: smoke ? 1.5 : 0.2,
          emissive: smoke ? 0 : 4, opacity: smoke ? 0.3 : 0.7, round: true, soft: true,
        }, AREA);
      } else {
        this.spawnDebris([b.x, b.y], { count: 1, color: [1, 0.8, 0.4], size: [0.05, 0.05, 0.05], emissive: 4 }, AREA);
      }
    }

    // Ball trails: drop a fading ghost at each moving ball every frame.
    for (const g of this.ghosts) g.life -= dt;
    this.ghosts = this.ghosts.filter((g) => g.life > 0);
    const playing = s.state === State.Playing;
    if (playing) {
      const trailColor = s.fire > 0 ? [1, 0.45, 0.1] : [0.55, 0.75, 1];
      for (const b of s.balls) {
        if (!b.stuck && this.ghosts.length < MAX_GHOSTS)
          this.ghosts.push({ position: [b.x, b.y, 0], color: trailColor, life: GHOST_LIFE });
      }
    }

    // Fireballs leave a short trail of embers.
    if (s.fire > 0 && playing) {
      for (const b of s.balls) {
        if (!b.stuck) this.spawnBurst([b.x, b.y], [1, 0.5 + 0.3 * Math.random(), 0.1], 1, 0.8, 0.07);
      }
    }

    const floorZ = -0.3;
    for (const p of this.particles) {
      p.v[2] -= GRAVITY * p.look.gravity * dt;
      const keep = Math.max(0, 1 - p.look.drag * dt);
      p.v = p.v.map((v) => v * keep);
      p.p[0] += p.v[0] * dt;
      p.p[1] += p.v[1] * dt;
      p.p[2] += p.v[2] * dt;
      if (p.p[2] < floorZ) {
        // Bounce off the floor, losing most of the energy.
        p.p[2] = floorZ;
        p.v = [p.v[0] * 0.6, p.v[1] * 0.6, -p.v[2] * p.look.bounce];
      }
      p.life -= dt;
    }
    this.particles = this.particles.filter((p) => p.life > 0);
  }

  // --- frame building ---------------------------------------------------

  addBox(items, material, c, size, color, shininess = 32, angleZ = 0) {
    const item = {
      ...ITEM_DEFAULTS, shape: Shape.Cube, material,
      model: modelMatrix(c[0], c[1], c[2], size[0], size[1], size[2], angleZ),
      color, shininess,
    };
    items.push(item);
    return item;
  }

  addSphere(items, c, radius, color) {
    const item = {
      ...ITEM_DEFAULTS, shape: Shape.Sphere, material: Material.Plain,
      model: modelMatrix(c[0], c[1], c[2], radius, radius, radius),
      color, shininess: 96,
    };
    items.push(item);
    return item;
  }

  buildFrame() {
    const s = this.snap;
    // Camera shake: offset camera and target together by smooth pseudo-noise
    // scaled by trauma squared, so small hits barely move it.
    const amount = this.shake * this.shake * MAX_SHAKE_OFFSET;
    const t = this.effectTime;
    const shake = [
      amount * Math.sin(t * 47) * Math.cos(t * 13),
      amount * Math.sin(t * 39 + 1.3),
      amount * 0.5 * Math.sin(t * 53 + 2.1),
    ];
    const cameraPos = this.cameraBase.map((v, i) => v + shake[i]);
    const view = lookAt(cameraPos, CAMERA_TARGET.map((v, i) => v + shake[i]), [0, 1, 0]);
    this.viewProj = multiply(this.proj, view);

    const items = [];
    const lights = [];

    const shockwaves = this.ripples.map((r) => {
      const p = this.projectToScreen(r.position);
      const k = r.age / RIPPLE_LIFE;
      return { center: [p[0] / this.width, 1 - p[1] / this.height], radius: RIPPLE_MAX_RADIUS * Math.sqrt(k), strength: 1 - k };
    });

    const halfW = FIELD_HALF_WIDTH;
    const halfH = FIELD_HALF_HEIGHT;

    // Floor under the play field, tiled.
    const floorSize = [2 * (halfW + WALL_THICKNESS), 2 * halfH + WALL_THICKNESS, 0.5];
    this.addBox(items, Material.Floor, [0, WALL_THICKNESS * 0.5, -0.55], floorSize, [0.30, 0.33, 0.44], 16)
      .uvScale = [floorSize[0] / 4, floorSize[1] / 4];

    // Side and top walls, brushed metal.
    const wallColor = [0.70, 0.73, 0.80];
    const wallHeight = 2 * halfH + WALL_THICKNESS;
    for (const side of [-1, 1]) {
      this.addBox(items, Material.Metal, [side * (halfW + WALL_THICKNESS * 0.5), WALL_THICKNESS * 0.5, 0],
        [WALL_THICKNESS, wallHeight, 0.8], wallColor, 64).uvScale = [1, wallHeight / 4];
    }
    this.addBox(items, Material.Metal, [0, halfH + WALL_THICKNESS * 0.5, 0], [2 * halfW, WALL_THICKNESS, 0.8], wallColor, 64)
      .uvScale = [(2 * halfW) / 4, 1];

    for (const b of s.bricks) {
      const look = BRICK_LOOK[b.type];
      const item = this.addBox(items, look.material, [b.x, b.y, 0], [b.w, b.h, BLOCK_DEPTH], b.color);
      Object.assign(item, look);
      item.seed = b.x * 1.7 + b.y * 3.1 + 40;
      if (look.material !== Material.Block) item.damage = b.damage;
      if (b.type === BrickType.Explosive) {
        item.color = [1, 1, 1];  // the texture has its own colors
        if (b.lit >= 0) item.flash = 0.35 + 0.35 * Math.sin(this.effectTime * 60);
      } else if (b.lit >= 0) {
        item.burn = 0.3 + 0.7 * b.lit;
      }
      for (const f of this.hitFlashes) {
        if ((f.x - b.x) ** 2 + (f.y - b.y) ** 2 < 0.01) item.flash = Math.max(item.flash, f.life / HIT_FLASH_LIFE);
      }
    }

    // Paddle: tinted green while it can catch, with red cannons for the laser.
    const pad = s.paddle;
    const paddleColor = s.catchTime > 0 ? [0.60, 0.95, 0.60] : [0.85, 0.88, 0.95];
    this.addBox(items, Material.Block, [pad.x, pad.y, 0], [pad.w, pad.h, BLOCK_DEPTH], paddleColor, 96);
    if (s.laser > 0) {
      const edge = pad.w * 0.5 - 0.15;
      for (const side of [-1, 1]) {
        this.addBox(items, Material.Metal, [pad.x + side * edge, pad.y + 0.25, 0], [0.18, 0.35, 0.35], [0.9, 0.15, 0.15], 64)
          .emissive = 0.4;
      }
    }

    // Balls glow and light up their surroundings; orange while on fire.
    if (s.state !== State.GameOver) {
      const fire = s.fire > 0;
      const ballColor = fire ? [1, 0.55, 0.15] : [0.95, 0.97, 1];
      const lightColor = fire ? [2.2, 0.9, 0.25] : [0.9, 1, 1.4];
      for (const b of s.balls) {
        this.addSphere(items, [b.x, b.y, 0], BALL_RADIUS, ballColor).emissive = fire ? 1.6 : 0.5;
        if (lights.length < MAX_POINT_LIGHTS - 2) lights.push({ position: [b.x, b.y, 0.6], color: lightColor, radius: fire ? 5 : 3.5 });
      }
    }

    // Explosions and burning bricks light their surroundings.
    for (const l of this.flashLights) {
      if (lights.length < MAX_POINT_LIGHTS)
        lights.push({ position: l.position, color: l.color.map((c) => c * l.life / l.maxLife), radius: l.radius });
    }
    for (const b of s.bricks) {
      if (b.lit >= 0 && lights.length < MAX_POINT_LIGHTS) {
        const flicker = 0.8 + 0.2 * Math.sin(this.effectTime * 23 + b.x * 5);
        lights.push({ position: [b.x, b.y, 0.9], color: [2.6 * flicker, flicker, 0.25 * flicker], radius: 3 });
      }
    }

    // Falling power-up capsules sway as they fall.
    for (const p of s.powerUps) {
      this.addBox(items, Material.Block, [p.x, p.y, 0.1], [POWER_UP_WIDTH, POWER_UP_HEIGHT, 0.4],
        POWER_UP_LOOK[p.type].color, 96, Math.sin(this.effectTime * 4) * 25).energy = true;
    }

    // Ball trails: shrinking, glowing ghosts.
    for (const g of this.ghosts) {
      const k = g.life / GHOST_LIFE;
      const item = this.addSphere(items, g.position, BALL_RADIUS * (0.3 + 0.6 * k), g.color);
      item.emissive = 2 * k;
      item.castsShadow = false;
    }

    for (const bolt of s.lasers) {
      const item = this.addBox(items, Material.Plain, [bolt.x, bolt.y, 0.1], [LASER_WIDTH, LASER_HEIGHT, LASER_WIDTH], [1, 0.3, 0.3], 8);
      item.emissive = 3;
      item.castsShadow = false;
      if (lights.length < MAX_POINT_LIGHTS) lights.push({ position: [bolt.x, bolt.y, 0.4], color: [2, 0.3, 0.3], radius: 2 });
    }

    for (const p of this.particles) {
      const look = p.look;
      const k = p.life / p.maxLife;
      const scale = p.scale * (look.grow > 0 ? 1 + look.grow * (1 - k) : 0.3 + 0.7 * k);
      items.push({
        ...ITEM_DEFAULTS,
        shape: look.round ? Shape.Sphere : Shape.Cube,
        material: Material.Plain,
        model: modelMatrixAxis(p.p, look.size.map((v) => v * scale), p.axis, look.soft ? 0 : p.life * 400),
        color: p.color,
        shininess: look.reflect > 0 ? 96 : 16,
        emissive: look.emissive * k,
        reflect: look.reflect,
        metallic: look.metallic,
        soft: look.soft,
        opacity: look.opacity < 1 ? look.opacity * Math.min(1, k * 1.5) : 1,
        castsShadow: false,
      });
    }

    return {
      view, projection: this.proj, cameraPosition: cameraPos, time: this.effectTime, items, lights,
      post: {
        shockwaves,
        aberration: 0.008 * this.shake + 0.010 * this.aberrationKick,
        flash: 0.6 * this.redFlash,
        bloomThreshold: 1,
      },
    };
  }

  // World position to CSS pixels, (0,0) top-left.
  projectToScreen(world) {
    const c = transform(this.viewProj, world[0], world[1], world[2], 1);
    return [(c[0] / c[3] * 0.5 + 0.5) * this.width, (1 - (c[1] / c[3] * 0.5 + 0.5)) * this.height];
  }

  // --- HUD --------------------------------------------------------------

  drawHud() {
    const ctx = this.ctx;
    const s = this.snap;
    const W = this.width, H = this.height;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const font = (px) => `bold ${px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;

    // Letters on the falling power-ups.
    ctx.font = font(16);
    ctx.fillStyle = '#000';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const p of s.powerUps) {
      const c = this.projectToScreen([p.x, p.y, 0.35]);
      ctx.fillText(POWER_UP_LOOK[p.type].label, c[0], c[1]);
    }

    // Top bar: score, level, lives (hidden on the title screen).
    if (s.state !== State.Title) {
      const narrow = W < 600;  // level name gets its own line
      ctx.font = font(narrow ? 17 : 20);
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillText(`Score: ${s.score}`, 16, 10);
      ctx.textAlign = 'center';
      ctx.fillText(`Level ${s.levelIndex + 1}/${s.levelCount}: ${this.core.levelName()}`, W / 2, narrow ? 36 : 10);
      ctx.textAlign = 'right';
      ctx.fillText(`Lives: ${s.lives}`, W - 16, 10);

      // Active timed power-ups, bottom left.
      const actives = [
        [PowerUpType.Wide, 'Wide', s.wide],
        [PowerUpType.Shrink, 'Shrink', s.shrink],
        [PowerUpType.Catch, 'Catch', s.catchTime],
        [PowerUpType.Fireball, 'Fireball', s.fire],
        [PowerUpType.Laser, this.touch ? 'Laser (tap to fire)' : 'Laser (Space to fire)', s.laser],
      ];
      ctx.font = font(16);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      let y = H - 16;
      for (const [type, name, time] of actives) {
        if (time <= 0) continue;
        const c = POWER_UP_LOOK[type].color;
        ctx.fillStyle = `rgb(${c.map((v) => Math.round(v * 255)).join(',')})`;
        ctx.fillText(`${name}  ${Math.ceil(time)}s`, 16, y);
        y -= 22;
      }
      if (this.sound.muted) {
        ctx.fillStyle = '#888';
        ctx.textAlign = 'right';
        ctx.fillText('Sound off (M)', W - 16, H - 16);
      }
    }

    const tap = this.touch ? 'Tap' : 'Press Space or click';
    let title = '';
    let subtitle = '';
    let dim = true;
    switch (s.state) {
      case State.Title:
        title = 'BRICK BREAKER 3D';
        subtitle = `${tap} to start\n\n`
          + (this.touch ? 'Move: drag   Pause: two-finger tap\n\n'
                        : 'Move: mouse or Left/Right   Pause: P or Esc   Mute: M   Fullscreen: F\n\n')
          + 'Power-ups:  W wide   M multi-ball   S slow   + extra life\n'
          + 'C catch   F fireball   L laser   - shrink (avoid!)';
        break;
      case State.Ready:
        subtitle = `${tap} to launch${this.newMaterialHints()}`;
        dim = false;
        break;
      case State.Playing:
        return;
      case State.Paused:
        title = 'Paused';
        subtitle = this.touch ? 'Tap to resume' : 'Press P, Esc or Space to resume';
        break;
      case State.LevelCleared:
        title = 'Level cleared!';
        subtitle = `${tap} for the next level`;
        break;
      case State.Victory:
        title = 'You win!';
        subtitle = `Final score: ${s.score}\n${tap} to return to the title`;
        break;
      case State.GameOver:
        title = 'Game over';
        subtitle = `Score: ${s.score}\n${tap} to return to the title`;
        break;
    }

    if (dim) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(0, 0, W, H);
    }
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    // Shrink the text on narrow screens so the longest line fits.
    const scale = Math.min(1, W / 760);
    if (title) {
      ctx.font = font(Math.round(48 * Math.max(scale, 0.6)));
      ctx.textBaseline = 'middle';
      ctx.fillText(title, W / 2, H / 2 - 42);
    }
    ctx.font = font(Math.round(22 * Math.max(scale, 0.55)));
    ctx.textBaseline = 'top';
    // Without a title (Ready state) the hint sits lower, over the empty field.
    // Lines about new bricks need more room, so they start higher.
    let y = title ? H / 2 + 10 : subtitle.includes('\n') ? H * 0.45 : (H * 2) / 3;
    const lineHeight = Math.round(28 * Math.max(scale, 0.55));
    for (const line of subtitle.split('\n')) {
      ctx.fillText(line, W / 2, y);
      y += lineHeight;
    }
  }

  newMaterialHints() {
    const mask = this.core.newMaterials();
    const hints = MATERIAL_HINTS.filter(([type]) => mask & (1 << type)).map(([, text]) => text);
    return hints.length ? `\n\nNew bricks\n${hints.join('\n')}` : '';
  }

  // --- input ------------------------------------------------------------

  // Cast a ray from the (unshaken) camera through a CSS-pixel position and
  // intersect it with the play-field plane z = 0.
  fieldXAt(px, py) {
    const view = lookAt(this.cameraBase, CAMERA_TARGET, [0, 1, 0]);
    const inv = invert(multiply(this.proj, view));
    const nx = (px / this.width) * 2 - 1;
    const ny = 1 - (py / this.height) * 2;
    const a = transform(inv, nx, ny, -1, 1);
    const b = transform(inv, nx, ny, 1, 1);
    const near = [a[0] / a[3], a[1] / a[3], a[2] / a[3]];
    const far = [b[0] / b[3], b[1] / b[3], b[2] / b[3]];
    const dz = far[2] - near[2];
    if (Math.abs(dz) < 1e-6) return null;
    const t = -near[2] / dz;
    return near[0] + t * (far[0] - near[0]);
  }

  action() {
    this.sound.unlock();
    this.core.launchOrRestart();
  }

  installInput() {
    const updateDirection = () => this.core.setPaddleDirection((this.rightHeld ? 1 : 0) - (this.leftHeld ? 1 : 0));

    window.addEventListener('keydown', (e) => {
      this.sound.unlock();
      const key = e.key;
      if (this.cheats && key >= '1' && key <= String(POWER_UP_COUNT)) {
        this.core.applyPowerUp(Number(key) - 1);
        return;
      }
      if (e.repeat && key !== ' ') return;
      switch (key) {
        case 'ArrowLeft': case 'a': case 'A':
          this.leftHeld = true; updateDirection(); break;
        case 'ArrowRight': case 'd': case 'D':
          this.rightHeld = true; updateDirection(); break;
        case ' ': case 'Enter':
          // Holding Space keeps the laser firing; other actions (pause,
          // menus) ignore repeats.
          if (!e.repeat || (this.snap.state === State.Playing && this.snap.laser > 0)) this.action();
          break;
        case 'p': case 'P': case 'Escape':
          this.core.togglePause(); break;
        case 'm': case 'M':
          this.sound.setMuted(!this.sound.muted); break;
        case 'f': case 'F':
          if (document.fullscreenElement) document.exitFullscreen();
          else document.documentElement.requestFullscreen?.().catch(() => {});
          break;
        default:
          return;
      }
      e.preventDefault();
    });
    window.addEventListener('keyup', (e) => {
      switch (e.key) {
        case 'ArrowLeft': case 'a': case 'A':
          this.leftHeld = false; updateDirection(); break;
        case 'ArrowRight': case 'd': case 'D':
          this.rightHeld = false; updateDirection(); break;
        default:
          return;
      }
      e.preventDefault();
    });

    const target = this.hud;  // the HUD canvas sits on top and gets the pointer
    target.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;  // touch handled below
      const x = this.fieldXAt(e.offsetX, e.offsetY);
      if (x !== null) this.core.setPaddleTarget(x);
    });
    target.addEventListener('mousedown', (e) => {
      if (e.button === 0) this.action();
    });
    target.addEventListener('contextmenu', (e) => e.preventDefault());

    // Touch: drag to move the paddle, tap to launch / fire / continue,
    // two-finger tap to pause.
    let touchStart = null;
    const touchX = (t) => {
      const r = target.getBoundingClientRect();
      return this.fieldXAt(t.clientX - r.left, t.clientY - r.top);
    };
    target.addEventListener('touchstart', (e) => {
      e.preventDefault();
      this.touch = true;
      if (e.touches.length >= 2) {
        this.core.togglePause();
        touchStart = null;
        return;
      }
      const t = e.touches[0];
      touchStart = { x: t.clientX, y: t.clientY, time: performance.now() };
      const x = touchX(t);
      if (x !== null) this.core.setPaddleTarget(x);
    }, { passive: false });
    target.addEventListener('touchmove', (e) => {
      e.preventDefault();
      const x = touchX(e.touches[0]);
      if (x !== null) this.core.setPaddleTarget(x);
    }, { passive: false });
    target.addEventListener('touchend', (e) => {
      e.preventDefault();
      if (!touchStart) return;
      const t = e.changedTouches[0];
      const moved = Math.hypot(t.clientX - touchStart.x, t.clientY - touchStart.y);
      if (moved < 20 && performance.now() - touchStart.time < 350) this.action();
      touchStart = null;
    }, { passive: false });

    // Don't let the ball run while the player is in another tab or window.
    const pauseAndRelease = () => {
      this.core.pause();
      this.leftHeld = this.rightHeld = false;
      updateDirection();
    };
    window.addEventListener('blur', pauseAndRelease);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) pauseAndRelease();
    });
  }
}

async function main() {
  const status = document.getElementById('status');
  try {
    const params = new URLSearchParams(location.search);
    const core = await Core.load();
    const seed = params.has('seed') ? Number(params.get('seed')) : Math.floor(Math.random() * 2 ** 32);
    const errors = core.createGame(LEVELS, seed);
    for (const e of errors) console.warn('Level error:', e);
    if (params.has('level')) {
      const n = Number(params.get('level'));
      if (Number.isInteger(n) && n >= 1) core.startAtLevel(n - 1);
    }
    const app = new App(core, document.getElementById('gl'), document.getElementById('hud'), {
      cheats: params.has('cheats'),
    });
    window.bb = app;  // handy for debugging from the console
    status.remove();
    if (!params.has('noloop')) app.start();
  } catch (err) {
    console.error(err);
    status.textContent = `Could not start the game: ${err.message}`;
  }
}

main();
