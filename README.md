# Brick Breaker 3D — Telegram Mini App & Web

Играть в Telegram: [@Arko_brickbreaker_bot](https://t.me/Arko_brickbreaker_bot) → `/start` → «🎮 Играть».
Веб-версия: https://de888de.github.io/arko-brickbreaker3d/

---

# Brick Breaker 3D for the web

The browser version of the game: HTML + JavaScript + WebAssembly. It plays
the same as the desktop build (same rules, levels, power-ups, effects and
sounds) and needs only a browser with WebGL 2 (any current Chrome, Edge,
Firefox or Safari, desktop or phone).

## How it is split

- `core/` (C++17, compiled to WebAssembly with Emscripten): the game rules
  and 2D physics (`Game.*`, a Qt-free port of `../src/Game.*` with the same
  fixed 240 Hz step), the level parser (`Level.*`), and the procedural
  assets (`Assets.*`: brick/floor/metal textures, cube and sphere meshes,
  synthesized sound effects). `Api.cpp` is the C interface JS calls.
- `js/`: everything that touches the browser.
  - `core.js` loads the wasm module and turns its buffers into JS objects.
  - `renderer.js` + `shaders.js`: WebGL 2 port of the desktop renderer
    (shadow map, 4x MSAA HDR buffer, bloom, shockwaves, aberration, ACES).
    Without float render targets it falls back to 8-bit buffers.
  - `main.js`: frame loop, particles/trails/shake, draw list, HUD (2D canvas
    on top of the GL canvas), mouse/keyboard/touch input.
  - `sound.js`: Web Audio playback of the wasm-synthesized sounds.
- Levels: the desktop game's `../levels/*.txt`; `build.sh` bakes them into
  `build/levels.js` in file-name order, so both versions share one set.
- `build/`: the build output (`bbcore.js`, `bbcore.wasm`, `levels.js`). It is
  checked in so the game runs without installing Emscripten.

## Run it

The page uses ES modules and loads a `.wasm` file, so it must be served over
HTTP (opening `index.html` as a file does not work):

    cd web
    python3 -m http.server 8000

then open http://localhost:8000/. Any static web host works the same way
(GitHub Pages, Netlify, nginx...): upload `index.html`, `js/` and `build/`.

## Rebuild the wasm core

Install the Emscripten SDK once
(https://emscripten.org/docs/getting_started/downloads.html):

    git clone https://github.com/emscripten-core/emsdk.git
    cd emsdk && ./emsdk install latest && ./emsdk activate latest
    source ./emsdk_env.sh

Then, from `web/`:

    ./build.sh

Rebuild after changing anything in `core/` or `../levels/`. JS changes need
no build, just a page reload.

## Controls

- Mouse or Left/Right (A/D): move the paddle
- Space, Enter or left click: start, launch, fire the laser (hold), continue
- P or Esc: pause (also pauses when the tab loses focus)
- M: mute (remembered), F: fullscreen
- Touch: drag to move, tap to launch/fire/continue, two-finger tap to pause

Sound starts after the first click or key press (browsers require that).

## URL options

- `?level=N`: skip the title and start at level N (1-based)
- `?cheats`: number keys 1-8 grant power-ups (W M S + C F L -)
- `?seed=N`: fixed random seed for power-up drops

## Differences from the desktop build

- No Q to quit (close the tab); F toggles fullscreen instead.
- Custom levels: drop `.txt` files into `../levels/` and run `./build.sh`
  (there is no `--levels DIR` option in the browser).
- On tall phone screens the camera tilts steeper and widens so the whole
  field fits.
