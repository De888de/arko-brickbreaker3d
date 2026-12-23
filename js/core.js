// Thin wrapper over the WebAssembly game core (core/Api.cpp). The game
// rules, level parser and procedural assets all run in wasm; this file turns
// its flat float buffers into plain JS objects.

import createBBCore from '../build/bbcore.js';

export const State = {
  Title: 0, Ready: 1, Playing: 2, Paused: 3, LevelCleared: 4, Victory: 5, GameOver: 6,
};
export const PowerUpType = {
  Wide: 0, MultiBall: 1, Slow: 2, ExtraLife: 3, Catch: 4, Fireball: 5, Laser: 6, Shrink: 7,
};
export const POWER_UP_COUNT = 8;
export const EventType = {
  PaddleHit: 0, WallHit: 1, BrickDamaged: 2, BrickBroken: 3, UnbreakableHit: 4,
  PowerUpCollected: 5, LaserFired: 6, LifeLost: 7, LevelCleared: 8, GameOver: 9,
  BrickIgnited: 10, LaserDeflected: 11,
};
export const BrickType = {
  Normal: 0, Tough: 1, Unbreakable: 2, Glass: 3, Wood: 4, Stone: 5, Metal: 6, Ice: 7, Explosive: 8, Gold: 9,
};
export const MATERIAL_TEXTURE_COUNT = 7;

// Field dimensions (world units), same as Game.h.
export const FIELD_HALF_WIDTH = 6;
export const FIELD_HALF_HEIGHT = 8;
export const BALL_RADIUS = 0.3;
export const POWER_UP_WIDTH = 0.9;
export const POWER_UP_HEIGHT = 0.4;
export const LASER_WIDTH = 0.08;
export const LASER_HEIGHT = 0.5;

const HEADER = 20;

export class Core {
  static async load() {
    const m = await createBBCore();
    return new Core(m);
  }

  constructor(m) {
    this.m = m;
    this.scratch = m._malloc(4);
  }

  // levels: [{file, text}]; returns error strings for levels that failed.
  createGame(levels, seed) {
    const m = this.m;
    const errors = [];
    for (const { file, text } of levels) {
      const t = m.stringToNewUTF8(text);
      const n = m.stringToNewUTF8(file.replace(/\.txt$/i, ''));
      if (!m._bb_add_level(t, n))
        errors.push(`${file}: ${m.UTF8ToString(m._bb_last_error())}`);
      m._free(t);
      m._free(n);
    }
    m._bb_create(seed >>> 0);
    return errors;
  }

  update(dt) { this.m._bb_update(dt); }
  launchOrRestart() { this.m._bb_launch(); }
  startAtLevel(i) { this.m._bb_start_at_level(i); }
  togglePause() { this.m._bb_toggle_pause(); }
  pause() { this.m._bb_pause(); }
  setPaddleDirection(d) { this.m._bb_set_paddle_direction(d); }
  setPaddleTarget(x) { this.m._bb_set_paddle_target(x); }
  applyPowerUp(t) { this.m._bb_apply_power_up(t); }
  // Bit mask of (1 << BrickType) for materials no earlier level had.
  newMaterials() { return this.m._bb_new_materials(); }
  levelName() { return this.m.UTF8ToString(this.m._bb_level_name()); }

  // Returns a plain object describing the current game state.
  snapshot() {
    const m = this.m;
    const ptr = m._bb_snapshot() >> 2;
    const f = m.HEAPF32;
    const h = (i) => f[ptr + i];
    const s = {
      state: h(0), score: h(1), lives: h(2), levelIndex: h(3), levelCount: h(4),
      bricksLeft: h(5),
      paddle: { x: h(6), y: h(7), w: h(8), h: h(9) },
      wide: h(10), shrink: h(11), catchTime: h(12), fire: h(13), laser: h(14),
      bricks: [], balls: [], powerUps: [], lasers: [],
    };
    let o = ptr + HEADER;
    for (let i = 0, n = h(15); i < n; ++i, o += 10)
      s.bricks.push({ x: f[o], y: f[o + 1], w: f[o + 2], h: f[o + 3], color: [f[o + 4], f[o + 5], f[o + 6]], type: f[o + 7], damage: f[o + 8], lit: f[o + 9] });
    for (let i = 0, n = h(16); i < n; ++i, o += 3)
      s.balls.push({ x: f[o], y: f[o + 1], stuck: f[o + 2] !== 0 });
    for (let i = 0, n = h(17); i < n; ++i, o += 3)
      s.powerUps.push({ x: f[o], y: f[o + 1], type: f[o + 2] });
    for (let i = 0, n = h(18); i < n; ++i, o += 2)
      s.lasers.push({ x: f[o], y: f[o + 1] });
    return s;
  }

  takeEvents() {
    const m = this.m;
    const ptr = m._bb_take_events() >> 2;
    const f = m.HEAPF32;
    const events = [];
    for (let i = 0, n = f[ptr], o = ptr + 1; i < n; ++i, o += 9)
      events.push({ type: f[o], x: f[o + 1], y: f[o + 2], color: [f[o + 3], f[o + 4], f[o + 5]], powerUp: f[o + 6], brick: f[o + 7], burnt: f[o + 8] !== 0 });
    return events;
  }

  // kind: 0 brick, 1 floor, 2 metal, 3.. the brick materials
  texture(kind, size) {
    const ptr = this.m._bb_texture(kind, size);
    return { size, data: this.m.HEAPU8.slice(ptr, ptr + size * size * 4) };
  }

  // kind: 0 cube, 1 sphere
  mesh(kind) {
    const ptr = this.m._bb_mesh(kind, this.scratch) >> 2;
    const n = this.m.HEAP32[this.scratch >> 2];
    return this.m.HEAPF32.slice(ptr, ptr + n);
  }

  sound(which) {
    const ptr = this.m._bb_sound(which, this.scratch) >> 2;
    const n = this.m.HEAP32[this.scratch >> 2];
    return { samples: this.m.HEAPF32.slice(ptr, ptr + n), volume: this.m._bb_sound_volume(which), rate: this.m._bb_sound_rate() };
  }
}
