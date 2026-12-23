// Web front end: drives the wasm game core from requestAnimationFrame, adds
// the visual effects (particles, trails, shockwaves, camera shake), builds
// each frame's draw list for the WebGL2 renderer, draws the HUD on a 2D
// canvas overlay, plays sounds through Web Audio and handles input.
// A port of the desktop src/GameWidget.cpp.

import {
  Core, State, PowerUpType, POWER_UP_COUNT, EventType, BrickType,
  FIELD_HALF_WIDTH, FIELD_HALF_HEIGHT, BALL_RADIUS, POWER_UP_WIDTH, POWER_UP_HEIGHT,
  LASER_WIDTH, LASER_HEIGHT,
} from './core.js';
import { Renderer, Material, Shape, MAX_POINT_LIGHTS, MAX_SHOCKWAVES } from './renderer.js';
import { perspective, lookAt, multiply, invert, transform, modelMatrix } from './math.js';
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

class App {
  constructor(core, canvas, hud, options) {
    this.core = core;
    this.canvas = canvas;
    this.hud = hud;
    this.ctx = hud.getContext('2d');
    this.cheats = options.cheats;

    this.renderer = new Renderer(canvas, {
      textures: { brick: core.texture(0, 128), floor: core.texture(1, 256), metal: core.texture(2, 256) },
      meshes: { cube: core.mesh(0), sphere: core.mesh(1) },
    });
    this.sound = new Sounds(core);

    this.particles = [];
    this.ghosts = [];
    this.ripples = [];
    this.hitFlashes = [];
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
          this.sound.play(Sound.Tough);
          this.spawnBurst(at, e.color, 6, 3, 0.08);
          this.addShake(0.12);
          if (this.hitFlashes.length < MAX_HIT_FLASHES) this.hitFlashes.push({ x: e.x, y: e.y, life: HIT_FLASH_LIFE });
          break;
        case EventType.BrickBroken:
          this.sound.play(Sound.Brick);
          this.spawnBurst(at, e.color, 18, 5, 0.12);
          this.addShake(0.15);
          this.ripples.push({ position: [e.x, e.y, 0], age: 0 });
          break;
        case EventType.UnbreakableHit:
          this.sound.play(Sound.Unbreakable);
          this.spawnBurst(at, [1, 0.9, 0.6], 4, 2.5, 0.05);
          if (this.hitFlashes.length < MAX_HIT_FLASHES) this.hitFlashes.push({ x: e.x, y: e.y, life: HIT_FLASH_LIFE });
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
    for (let i = 0; i < count && this.particles.length < MAX_PARTICLES; ++i) {
      // Random direction biased upward (toward the camera, +z).
      const theta = Math.random() * 2 * Math.PI;
      const up = 0.3 + 0.7 * Math.random();
      const s = speed * (0.4 + 0.6 * Math.random());
      const maxLife = 0.5 + 0.5 * Math.random();
      this.particles.push({
        p: [at[0], at[1], 0.2],
        v: [Math.cos(theta) * s, Math.sin(theta) * s, up * s * 1.2],
        color,
        size: size * (0.6 + 0.8 * Math.random()),
        life: maxLife,
        maxLife,
      });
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
      p.v[2] -= GRAVITY * dt;
      p.p[0] += p.v[0] * dt;
      p.p[1] += p.v[1] * dt;
      p.p[2] += p.v[2] * dt;
      if (p.p[2] < floorZ) {
        // Bounce off the floor, losing most of the energy.
        p.p[2] = floorZ;
        p.v = [p.v[0] * 0.6, p.v[1] * 0.6, -p.v[2] * 0.35];
      }
      p.life -= dt;
    }
    this.particles = this.particles.filter((p) => p.life > 0);
  }

  // --- frame building ---------------------------------------------------

  addBox(items, material, c, size, color, shininess = 32, angleZ = 0) {
    const item = {
      shape: Shape.Cube, material,
      model: modelMatrix(c[0], c[1], c[2], size[0], size[1], size[2], angleZ),
      color, shininess, emissive: 0, uvScale: [1, 1], castsShadow: true, energy: false, flash: 0,
    };
    items.push(item);
    return item;
  }

  addSphere(items, c, radius, color) {
    const item = {
      shape: Shape.Sphere, material: Material.Plain,
      model: modelMatrix(c[0], c[1], c[2], radius, radius, radius),
      color, shininess: 96, emissive: 0, uvScale: [1, 1], castsShadow: true, energy: false, flash: 0,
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
      const shine = b.type === BrickType.Normal ? 48 : 128;
      const item = this.addBox(items, Material.Block, [b.x, b.y, 0], [b.w, b.h, BLOCK_DEPTH], b.color, shine);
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
      const k = p.life / p.maxLife;
      const sz = p.size * (0.3 + 0.7 * k);
      const item = this.addBox(items, Material.Plain, p.p, [sz, sz, sz], p.color, 16, p.life * 400);
      item.emissive = 0.6 * k;
      item.castsShadow = false;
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
        subtitle = `${tap} to launch`;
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
    let y = title ? H / 2 + 10 : (H * 2) / 3;
    const lineHeight = Math.round(28 * Math.max(scale, 0.55));
    for (const line of subtitle.split('\n')) {
      ctx.fillText(line, W / 2, y);
      y += lineHeight;
    }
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
