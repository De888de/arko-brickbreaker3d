#pragma once

#include <cstdint>
#include <random>
#include <string>
#include <vector>

#include "Level.h"

// Pure game logic, independent of rendering and of Qt (a std-only port of
// the desktop src/Game.h, compiled to WebAssembly for the web version). Everything happens on the 2D
// play field: x runs left/right, y runs from the paddle up to the top wall.
// The renderer places these 2D positions on the z = 0 plane of the 3D scene.

struct Ball
{
    Vec2 position;
    Vec2 velocity;
    bool stuck = false;        // resting on the paddle (start or Catch power-up)
    float stuckOffset = 0.0f;  // x offset from the paddle center while stuck
};

struct PowerUp
{
    enum class Type {
        Wide,       // wider paddle for a while
        MultiBall,  // every ball splits into three
        Slow,       // ball speed back to the starting speed
        ExtraLife,
        Catch,      // the paddle catches the ball; launch it again
        Fireball,   // balls smash through breakable bricks
        Laser,      // the paddle fires lasers
        Shrink,     // narrower paddle for a while (a bad one)
    };
    static constexpr int kTypeCount = 8;

    Vec2 position;
    Type type = Type::Wide;
};

struct LaserBolt
{
    Vec2 position;  // center
};

// Something that happened during a step, for sound, particles and camera
// shake. The renderer drains these with Game::takeEvents().
struct GameEvent
{
    enum class Type {
        PaddleHit,
        WallHit,
        BrickDamaged,      // a tough brick lost a hit
        BrickBroken,
        UnbreakableHit,
        PowerUpCollected,
        LaserFired,
        LifeLost,
        LevelCleared,
        GameOver,
        BrickIgnited,      // wood caught fire or TNT was lit
        LaserDeflected,    // a laser bolt bounced off metal
    };

    Type type;
    Vec2 position;
    Vec3 color;                                // brick color, if any
    PowerUp::Type powerUp = PowerUp::Type::Wide;    // for PowerUpCollected
    Brick::Type brick = Brick::Type::Normal;        // for the brick and laser events
    bool burnt = false;                             // destroyed by fire, not by impact
};

class Game
{
public:
    enum class State {
        Title,         // start screen
        Ready,         // ball rests on the paddle, waiting for launch
        Playing,
        Paused,
        LevelCleared,  // waiting to continue to the next level
        Victory,       // all levels cleared
        GameOver,
    };

    // Field dimensions (world units).
    static constexpr float kFieldHalfWidth = 6.0f;
    static constexpr float kFieldHalfHeight = 8.0f;
    static constexpr float kBallRadius = 0.3f;
    static constexpr float kPaddleY = -kFieldHalfHeight + 1.0f;
    static constexpr float kPowerUpWidth = 0.9f;
    static constexpr float kPowerUpHeight = 0.4f;
    static constexpr float kLaserWidth = 0.08f;
    static constexpr float kLaserHeight = 0.5f;
    static constexpr int kStartLives = 3;
    static constexpr int kMaxLives = 9;

    // Starts on the title screen with the given levels. If the list is
    // empty, a built-in level is used so the game is always playable.
    explicit Game(const std::vector<Level> &levels = {});

    // Returns to the title screen with level 1 shown.
    void reset();

    // Advances the simulation by dt seconds.
    void update(float dt);

    // The "action" input (Space / click): starts the game from the title,
    // launches stuck balls, fires the laser, continues to the next level,
    // resumes from pause, or returns to the title after the game ends.
    void launchOrRestart();

    // Skips the title and starts a new game at the given level (0-based,
    // clamped to the valid range). Handy for testing levels.
    void startAtLevel(int index);

    // Toggles pause while a level is in progress (Ready or Playing).
    void togglePause();
    // Pauses if a level is in progress; does nothing otherwise.
    void pause();

    // Input: keyboard direction (-1, 0 or +1) and an absolute target from
    // the mouse. A mouse target overrides keyboard movement until the
    // keyboard is used again.
    void setPaddleDirection(int direction);
    void setPaddleTarget(float x);

    // Power-up drops are random; tests can make them repeatable.
    void setRandomSeed(std::uint32_t seed) { m_rng.seed(seed); }
    // Chance (0..1) that a broken brick drops a power-up.
    void setDropChance(float chance) { m_dropChance = chance; }
    // Applies a power-up directly, as if it had been collected. Ignored
    // unless a level is in progress (Ready or Playing).
    void applyPowerUp(PowerUp::Type type);

    // Returns and clears the events since the last call.
    std::vector<GameEvent> takeEvents();

    State state() const { return m_state; }
    int score() const { return m_score; }
    int lives() const { return m_lives; }
    const std::vector<Brick> &bricks() const { return m_bricks; }
    const std::vector<Ball> &balls() const { return m_balls; }
    const std::vector<PowerUp> &powerUps() const { return m_powerUps; }
    const std::vector<LaserBolt> &laserBolts() const { return m_lasers; }
    Vec2 paddlePosition() const { return {m_paddleX, kPaddleY}; }
    Vec2 paddleSize() const { return {m_paddleWidth, kPaddleHeight}; }
    int bricksLeft() const { return m_bricksLeft; }
    int levelIndex() const { return m_levelIndex; }
    int levelCount() const { return int(m_levels.size()); }
    const std::string &levelName() const { return m_levels.at(m_levelIndex).name; }

    // Special materials in the current level that no earlier level had, as a
    // bit mask of (1 << Brick::Type). Used to introduce them to the player.
    unsigned newMaterials() const;

    // Seconds left on the timed power-ups (0 when inactive).
    float wideTimeLeft() const { return m_wideTime; }
    float shrinkTimeLeft() const { return m_shrinkTime; }
    float catchTimeLeft() const { return m_catchTime; }
    float fireTimeLeft() const { return m_fireTime; }
    float laserTimeLeft() const { return m_laserTime; }

private:
    static constexpr float kPaddleHeight = 0.4f;

    void startGame();
    void loadLevel(int index);
    void resetBallOnPaddle();
    void clearEffects();
    void step(float dt);
    void movePaddle(float dt);
    void updateTimers(float dt);
    void updateBall(Ball &ball);
    void collideWalls(Ball &ball);
    void collidePaddle(Ball &ball);
    void collideBricks(Ball &ball);
    void updatePowerUps(float dt);
    void updateLasers(float dt);
    void fireLaser();
    // What hits a brick. Materials react differently to each.
    enum class Damage {
        Ball,
        Fireball,
        Laser,
        Explosion,
        Burn,  // the brick's own fuse ran out
    };
    // Damages a brick; returns true if it broke.
    bool damageBrick(int index, Damage cause);
    void igniteBrick(int index);
    // Lights the wood and TNT directly next to a brick.
    void spreadFire(int index);
    void explode(const Vec2 &center);
    void updateBricks(float dt);
    void dropPowerUp(const Vec2 &position, bool guaranteed);
    void setBallSpeed(float speed);
    void applyBallSpeed(Ball &ball) const;
    void emitEvent(GameEvent::Type type, const Vec2 &position,
                   const Vec3 &color = Vec3(),
                   PowerUp::Type powerUp = PowerUp::Type::Wide);
    void emitBrickEvent(GameEvent::Type type, const Brick &brick, bool burnt = false);

    State m_state = State::Title;
    State m_stateBeforePause = State::Ready;
    std::vector<Level> m_levels;
    int m_levelIndex = 0;
    std::vector<Brick> m_bricks;
    int m_bricksLeft = 0;
    int m_score = 0;
    int m_lives = kStartLives;

    float m_paddleX = 0.0f;
    float m_paddleWidth = 2.2f;
    int m_paddleDirection = 0;
    float m_paddleTarget = 0.0f;
    bool m_useMouseTarget = false;

    std::vector<Ball> m_balls;
    float m_ballSpeed = 0.0f;
    std::vector<PowerUp> m_powerUps;
    std::vector<LaserBolt> m_lasers;
    float m_laserCooldown = 0.0f;

    float m_wideTime = 0.0f;
    float m_shrinkTime = 0.0f;
    float m_catchTime = 0.0f;
    float m_fireTime = 0.0f;
    float m_laserTime = 0.0f;

    std::mt19937 m_rng{std::random_device{}()};
    float m_dropChance = 0.2f;
    std::vector<GameEvent> m_events;
    float m_accumulator = 0.0f;
};
