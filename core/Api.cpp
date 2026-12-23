// C interface between the WebAssembly game core and the JavaScript front end
// (web/js/). JavaScript calls these through Module._bb_*; bulk data comes
// back as pointers into the wasm heap, which JS reads as typed arrays.
//
// Snapshot layout (floats, see bb_snapshot):
//   header, kHeaderFloats floats:
//     0 state  1 score  2 lives  3 levelIndex  4 levelCount  5 bricksLeft
//     6 paddleX  7 paddleY  8 paddleWidth  9 paddleHeight
//     10 wide  11 shrink  12 catch  13 fire  14 laser  (seconds left)
//     15 brickCount  16 ballCount  17 powerUpCount  18 laserCount
//   then brickCount   x 10: x y w h r g b type damage lit   (alive bricks only;
//        damage 0..1, lit 0..1 progress of a burning brick or -1)
//   then ballCount    x 3: x y stuck
//   then powerUpCount x 3: x y type
//   then laserCount   x 2: x y
//
// Events layout (floats, see bb_take_events): count, then count x 9:
//   type x y r g b powerUpType brickType burnt

#include <emscripten/emscripten.h>

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "Assets.h"
#include "Game.h"
#include "Level.h"
#include "../../src/MaterialAssets.h"

namespace {

constexpr int kHeaderFloats = 20;

std::vector<Level> g_levels;
std::unique_ptr<Game> g_game;
std::string g_error;
std::vector<float> g_snapshot;
std::vector<float> g_events;
std::vector<std::uint8_t> g_texture;
std::vector<float> g_floats;

Game &game()
{
    if (!g_game)
        g_game = std::make_unique<Game>(g_levels);
    return *g_game;
}

} // namespace

extern "C" {

// Levels: add each level's text, then call bb_create. Returns 1 on success;
// on failure bb_last_error() says why and the level is skipped.
EMSCRIPTEN_KEEPALIVE int bb_add_level(const char *text, const char *fallbackName)
{
    Level level;
    if (!LevelFormat::parse(text, &level, &g_error))
        return 0;
    if (level.name.empty())
        level.name = fallbackName;
    g_levels.push_back(level);
    return 1;
}

EMSCRIPTEN_KEEPALIVE const char *bb_last_error() { return g_error.c_str(); }

// Builds the game from the added levels (a built-in level if none).
EMSCRIPTEN_KEEPALIVE void bb_create(std::uint32_t seed)
{
    g_game = std::make_unique<Game>(g_levels);
    g_game->setRandomSeed(seed);
}

EMSCRIPTEN_KEEPALIVE void bb_update(float dt) { game().update(dt); }
EMSCRIPTEN_KEEPALIVE void bb_launch() { game().launchOrRestart(); }
EMSCRIPTEN_KEEPALIVE void bb_start_at_level(int index) { game().startAtLevel(index); }
EMSCRIPTEN_KEEPALIVE void bb_toggle_pause() { game().togglePause(); }
EMSCRIPTEN_KEEPALIVE void bb_pause() { game().pause(); }
EMSCRIPTEN_KEEPALIVE void bb_set_paddle_direction(int d) { game().setPaddleDirection(d); }
EMSCRIPTEN_KEEPALIVE void bb_set_paddle_target(float x) { game().setPaddleTarget(x); }
EMSCRIPTEN_KEEPALIVE void bb_apply_power_up(int type)
{
    if (type >= 0 && type < PowerUp::kTypeCount)
        game().applyPowerUp(PowerUp::Type(type));
}
EMSCRIPTEN_KEEPALIVE void bb_set_drop_chance(float chance) { game().setDropChance(chance); }
EMSCRIPTEN_KEEPALIVE unsigned bb_new_materials() { return game().newMaterials(); }
EMSCRIPTEN_KEEPALIVE const char *bb_level_name() { return game().levelName().c_str(); }

EMSCRIPTEN_KEEPALIVE const float *bb_snapshot()
{
    const Game &g = game();
    std::vector<float> &s = g_snapshot;
    s.assign(kHeaderFloats, 0.0f);
    s[0] = float(int(g.state()));
    s[1] = float(g.score());
    s[2] = float(g.lives());
    s[3] = float(g.levelIndex());
    s[4] = float(g.levelCount());
    s[5] = float(g.bricksLeft());
    s[6] = g.paddlePosition().x;
    s[7] = g.paddlePosition().y;
    s[8] = g.paddleSize().x;
    s[9] = g.paddleSize().y;
    s[10] = g.wideTimeLeft();
    s[11] = g.shrinkTimeLeft();
    s[12] = g.catchTimeLeft();
    s[13] = g.fireTimeLeft();
    s[14] = g.laserTimeLeft();

    int bricks = 0;
    for (const Brick &b : g.bricks()) {
        if (!b.alive)
            continue;
        s.insert(s.end(), {b.position.x, b.position.y, b.size.x, b.size.y,
                           b.color.x, b.color.y, b.color.z, float(int(b.type)),
                           b.damage(), b.isLit() ? b.litAmount() : -1.0f});
        ++bricks;
    }
    for (const Ball &b : g.balls())
        s.insert(s.end(), {b.position.x, b.position.y, b.stuck ? 1.0f : 0.0f});
    for (const PowerUp &p : g.powerUps())
        s.insert(s.end(), {p.position.x, p.position.y, float(int(p.type))});
    for (const LaserBolt &l : g.laserBolts())
        s.insert(s.end(), {l.position.x, l.position.y});

    s[15] = float(bricks);
    s[16] = float(g.balls().size());
    s[17] = float(g.powerUps().size());
    s[18] = float(g.laserBolts().size());
    return s.data();
}

EMSCRIPTEN_KEEPALIVE const float *bb_take_events()
{
    const std::vector<GameEvent> events = game().takeEvents();
    g_events.assign(1, float(events.size()));
    for (const GameEvent &e : events) {
        g_events.insert(g_events.end(), {float(int(e.type)), e.position.x, e.position.y,
                                         e.color.x, e.color.y, e.color.z, float(int(e.powerUp)),
                                         float(int(e.brick)), e.burnt ? 1.0f : 0.0f});
    }
    return g_events.data();
}

// Assets. Each call overwrites the previous result of the same kind, so JS
// copies the data out before asking for the next one.
// kind: 0 brick, 1 floor, 2 metal, then 3.. the MaterialAssets textures. Returns size*size*4 RGBA bytes.
EMSCRIPTEN_KEEPALIVE const std::uint8_t *bb_texture(int kind, int size)
{
    switch (kind) {
    case 0: g_texture = Assets::brickTexture(size); break;
    case 1: g_texture = Assets::floorTexture(size); break;
    case 2: g_texture = Assets::metalTexture(size); break;
    default: g_texture = MaterialAssets::texture(MaterialAssets::Texture(kind - 3), size); break;
    }
    return g_texture.data();
}

// kind: 0 cube, 1 sphere. Writes the float count to *count.
EMSCRIPTEN_KEEPALIVE const float *bb_mesh(int kind, int *count)
{
    g_floats = kind == 0 ? Assets::cubeVertices() : Assets::sphereVertices();
    *count = int(g_floats.size());
    return g_floats.data();
}

// which: the Assets sounds, then the MaterialAssets sounds.
static_assert(Assets::kSampleRate == MaterialAssets::kSampleRate);
EMSCRIPTEN_KEEPALIVE int bb_sound_rate() { return Assets::kSampleRate; }
EMSCRIPTEN_KEEPALIVE float bb_sound_volume(int which) 
{
    if (which >= Assets::kSoundCount)
        return MaterialAssets::soundVolume(MaterialAssets::Sound(which - Assets::kSoundCount));
    return Assets::soundVolume(Assets::Sound(which));
}
EMSCRIPTEN_KEEPALIVE const float *bb_sound(int which, int *count)
{
    g_floats = which >= Assets::kSoundCount
        ? MaterialAssets::sound(MaterialAssets::Sound(which - Assets::kSoundCount))
        : Assets::sound(Assets::Sound(which));
    *count = int(g_floats.size());
    return g_floats.data();
}

} // extern "C"
