#include "Game.h"

#include <algorithm>
#include <cmath>
#include <utility>

namespace {

constexpr float kPi = 3.14159265358979f;
constexpr float degToRad(float d) { return d * kPi / 180.0f; }

constexpr float kFixedStep = 1.0f / 240.0f;  // physics step, seconds
constexpr float kMaxFrameTime = 0.1f;        // clamp long frames (e.g. window drag)
constexpr float kPaddleSpeed = 14.0f;        // units per second
constexpr float kNormalPaddleWidth = 2.2f;
constexpr float kWidePaddleWidth = 3.6f;
constexpr float kShrunkPaddleWidth = 1.4f;
constexpr float kPaddleResizeRate = 6.0f;    // units per second
constexpr float kBallStartSpeed = 9.0f;
constexpr float kBallMaxSpeed = 16.0f;
constexpr float kBallSpeedUpPerBrick = 0.12f;
constexpr int kMaxBalls = 12;
// Largest bounce angle off the paddle, measured from straight up.
constexpr float kMaxBounceAngle = degToRad(60.0f);
// Keep the ball from travelling almost horizontally forever.
constexpr float kMinVerticalRatio = 0.25f;
// Multi-ball splits each ball into copies rotated by this angle.
constexpr float kSplitAngle = degToRad(20.0f);

constexpr float kPowerUpFallSpeed = 3.5f;
constexpr float kPowerUpDuration = 15.0f;    // seconds, timed power-ups
constexpr float kLaserSpeed = 18.0f;
constexpr float kLaserCooldown = 0.3f;

// Brick materials.
constexpr float kMetalSpeedUp = 0.25f;       // ball speed gained per bounce off metal
constexpr float kIceSlowDown = 1.5f;         // ball speed lost per broken ice brick
constexpr float kWoodBurnTime = 1.1f;        // seconds from ignition to ash
constexpr float kFireSpreadTime = 0.45f;     // seconds until fire reaches the neighbors
constexpr float kExplosiveFuse = 0.14f;      // delay between TNT bricks in a chain
constexpr float kExplosionRadius = 1.3f;     // reaches bricks whose edge is this close
constexpr int kExplosionHits = 3;            // enough for anything but intact metal

Vec2 rotated(const Vec2 &v, float angle)
{
    const float c = std::cos(angle);
    const float s = std::sin(angle);
    return {v.x * c - v.y * s, v.x * s + v.y * c};
}

bool overlaps(const Vec2 &aCenter, const Vec2 &aSize,
              const Vec2 &bCenter, const Vec2 &bSize)
{
    return std::abs(aCenter.x - bCenter.x) * 2.0f < aSize.x + bSize.x
        && std::abs(aCenter.y - bCenter.y) * 2.0f < aSize.y + bSize.y;
}

} // namespace

Game::Game(const std::vector<Level> &levels)
    : m_levels(levels)
{
    if (m_levels.empty()) {
        Level fallback;
        std::string error;
        const std::string text = "name: Default\nRRRRRRRRRR\nOOOOOOOOOO\n"
                                 "YYYYYYYYYY\nGGGGGGGGGG\nBBBBBBBBBB\nPPPPPPPPPP\n";
        LevelFormat::parse(text, &fallback, &error);
        m_levels.push_back(fallback);
    }
    reset();
}

void Game::reset()
{
    m_score = 0;
    m_lives = kStartLives;
    m_paddleX = 0.0f;
    m_paddleDirection = 0;
    m_useMouseTarget = false;
    m_events.clear();
    loadLevel(0);
    resetBallOnPaddle();
    m_state = State::Title;
}

void Game::startGame()
{
    reset();
    m_state = State::Ready;
}

void Game::startAtLevel(int index)
{
    startGame();
    loadLevel(std::clamp(index, 0, levelCount() - 1));
}

void Game::loadLevel(int index)
{
    m_levelIndex = index;
    m_bricks = m_levels.at(index).bricks;
    m_bricksLeft = int(std::count_if(m_bricks.cbegin(), m_bricks.cend(),
                                     [](const Brick &b) { return b.countsForClear(); }));
}

void Game::clearEffects()
{
    m_powerUps.clear();
    m_lasers.clear();
    m_wideTime = 0.0f;
    m_shrinkTime = 0.0f;
    m_catchTime = 0.0f;
    m_fireTime = 0.0f;
    m_laserTime = 0.0f;
    m_laserCooldown = 0.0f;
    m_paddleWidth = kNormalPaddleWidth;
}

void Game::resetBallOnPaddle()
{
    clearEffects();
    m_state = State::Ready;
    m_ballSpeed = kBallStartSpeed;
    Ball ball;
    ball.stuck = true;
    ball.stuckOffset = 0.0f;
    ball.position = Vec2(m_paddleX, kPaddleY + kPaddleHeight * 0.5f + kBallRadius + 0.05f);
    m_balls = {ball};
    m_accumulator = 0.0f;
}

void Game::launchOrRestart()
{
    switch (m_state) {
    case State::Title:
        startGame();
        break;
    case State::Ready:
    case State::Playing: {
        bool launched = false;
        for (Ball &ball : m_balls) {
            if (!ball.stuck)
                continue;
            // Launch angle follows where the ball sits on the paddle, with a
            // small default tilt so the first bounce isn't perfectly vertical.
            const float offset = ball.stuckOffset / (m_paddleWidth * 0.5f);
            float angle = offset * kMaxBounceAngle;
            if (std::abs(offset) < 0.05f)
                angle = degToRad(m_paddleDirection != 0 ? 25.0f * m_paddleDirection : 15.0f);
            ball.velocity = Vec2(std::sin(angle), std::cos(angle)) * m_ballSpeed;
            ball.stuck = false;
            launched = true;
        }
        if (launched)
            m_state = State::Playing;
        else if (m_laserTime > 0.0f)
            fireLaser();
        break;
    }
    case State::Paused:
        togglePause();
        break;
    case State::LevelCleared:
        loadLevel(m_levelIndex + 1);
        resetBallOnPaddle();
        break;
    case State::Victory:
    case State::GameOver:
        reset();
        break;
    }
}

void Game::togglePause()
{
    if (m_state == State::Paused) {
        m_state = m_stateBeforePause;
        m_accumulator = 0.0f;
    } else if (m_state == State::Ready || m_state == State::Playing) {
        m_stateBeforePause = m_state;
        m_state = State::Paused;
    }
}

void Game::pause()
{
    if (m_state == State::Ready || m_state == State::Playing)
        togglePause();
}

void Game::setPaddleDirection(int direction)
{
    m_paddleDirection = std::clamp(direction, -1, 1);
    if (m_paddleDirection != 0)
        m_useMouseTarget = false;
}

void Game::setPaddleTarget(float x)
{
    m_paddleTarget = x;
    m_useMouseTarget = true;
}

std::vector<GameEvent> Game::takeEvents()
{
    std::vector<GameEvent> events;
    events.swap(m_events);
    return events;
}

void Game::emitEvent(GameEvent::Type type, const Vec2 &position, const Vec3 &color,
                     PowerUp::Type powerUp)
{
    // Cap the queue in case nobody drains it (e.g. headless use).
    if (m_events.size() < 256)
        m_events.push_back({type, position, color, powerUp});
}

void Game::emitBrickEvent(GameEvent::Type type, const Brick &brick, bool burnt)
{
    if (m_events.size() < 256)
        m_events.push_back({type, brick.position, brick.color, PowerUp::Type::Wide, brick.type, burnt});
}

void Game::update(float dt)
{
    m_accumulator += (std::min)(dt, kMaxFrameTime);
    while (m_accumulator >= kFixedStep) {
        step(kFixedStep);
        m_accumulator -= kFixedStep;
    }
}

void Game::step(float dt)
{
    if (m_state != State::Ready && m_state != State::Playing)
        return;

    updateTimers(dt);
    movePaddle(dt);

    for (Ball &ball : m_balls)
        updateBall(ball);

    updatePowerUps(dt);
    updateLasers(dt);
    updateBricks(dt);

    if (m_bricksLeft == 0) {
        const bool last = m_levelIndex + 1 >= levelCount();
        m_state = last ? State::Victory : State::LevelCleared;
        emitEvent(GameEvent::Type::LevelCleared, paddlePosition());
        return;
    }

    // Drop balls that fell past the paddle.
    const auto lost = std::remove_if(m_balls.begin(), m_balls.end(), [](const Ball &b) {
        return b.position.y < -kFieldHalfHeight - kBallRadius;
    });
    m_balls.erase(lost, m_balls.end());

    if (m_balls.empty()) {
        --m_lives;
        if (m_lives <= 0) {
            m_state = State::GameOver;
            emitEvent(GameEvent::Type::GameOver, paddlePosition());
        } else {
            emitEvent(GameEvent::Type::LifeLost, paddlePosition());
            resetBallOnPaddle();
        }
    }
}

void Game::updateTimers(float dt)
{
    m_wideTime = (std::max)(0.0f, m_wideTime - dt);
    m_shrinkTime = (std::max)(0.0f, m_shrinkTime - dt);
    m_catchTime = (std::max)(0.0f, m_catchTime - dt);
    m_fireTime = (std::max)(0.0f, m_fireTime - dt);
    m_laserTime = (std::max)(0.0f, m_laserTime - dt);
    m_laserCooldown = (std::max)(0.0f, m_laserCooldown - dt);

    // Ease the paddle toward its target width.
    float target = kNormalPaddleWidth;
    if (m_wideTime > 0.0f)
        target = kWidePaddleWidth;
    else if (m_shrinkTime > 0.0f)
        target = kShrunkPaddleWidth;
    const float maxChange = kPaddleResizeRate * dt;
    m_paddleWidth += std::clamp(target - m_paddleWidth, -maxChange, maxChange);

    // When Catch runs out, nothing new sticks, but balls already held stay
    // until launched.
}

void Game::movePaddle(float dt)
{
    const float halfW = m_paddleWidth * 0.5f;
    if (m_useMouseTarget) {
        const float maxMove = kPaddleSpeed * 2.0f * dt;
        m_paddleX += std::clamp(m_paddleTarget - m_paddleX, -maxMove, maxMove);
    } else {
        m_paddleX += m_paddleDirection * kPaddleSpeed * dt;
    }
    m_paddleX = std::clamp(m_paddleX, -kFieldHalfWidth + halfW, kFieldHalfWidth - halfW);
}

void Game::updateBall(Ball &ball)
{
    if (ball.stuck) {
        const float limit = m_paddleWidth * 0.5f;
        ball.stuckOffset = std::clamp(ball.stuckOffset, -limit, limit);
        ball.position = Vec2(m_paddleX + ball.stuckOffset,
                                  kPaddleY + kPaddleHeight * 0.5f + kBallRadius + 0.05f);
        return;
    }

    ball.position += ball.velocity * kFixedStep;
    collideWalls(ball);
    collidePaddle(ball);
    collideBricks(ball);
}

void Game::collideWalls(Ball &ball)
{
    const float minX = -kFieldHalfWidth + kBallRadius;
    const float maxX = kFieldHalfWidth - kBallRadius;
    const float maxY = kFieldHalfHeight - kBallRadius;
    bool hit = false;

    if (ball.position.x < minX) {
        ball.position.x = minX;
        ball.velocity.x = std::abs(ball.velocity.x);
        hit = true;
    } else if (ball.position.x > maxX) {
        ball.position.x = maxX;
        ball.velocity.x = -std::abs(ball.velocity.x);
        hit = true;
    }
    if (ball.position.y > maxY) {
        ball.position.y = maxY;
        ball.velocity.y = -std::abs(ball.velocity.y);
        hit = true;
    }
    if (hit)
        emitEvent(GameEvent::Type::WallHit, ball.position);
}

void Game::collidePaddle(Ball &ball)
{
    if (ball.velocity.y >= 0.0f)
        return;  // only bounce when moving down

    const Vec2 paddle = paddlePosition();
    const float halfW = m_paddleWidth * 0.5f;
    const float halfH = kPaddleHeight * 0.5f;

    const float closestX = std::clamp(ball.position.x, paddle.x - halfW, paddle.x + halfW);
    const float closestY = std::clamp(ball.position.y, paddle.y - halfH, paddle.y + halfH);
    const float dx = ball.position.x - closestX;
    const float dy = ball.position.y - closestY;
    if (dx * dx + dy * dy > kBallRadius * kBallRadius)
        return;

    // Ignore hits once the ball is already below the paddle's top face; it
    // is lost and should not be scooped back up from the side.
    if (ball.position.y < paddle.y)
        return;

    emitEvent(GameEvent::Type::PaddleHit, ball.position);

    if (m_catchTime > 0.0f) {
        ball.stuck = true;
        ball.stuckOffset = ball.position.x - paddle.x;
        ball.velocity = Vec2();
        ball.position.y = paddle.y + halfH + kBallRadius + 0.05f;
        return;
    }

    // Bounce angle depends on where the ball hits: center goes straight up,
    // the edges send it off at up to kMaxBounceAngle.
    const float offset = std::clamp((ball.position.x - paddle.x) / (halfW + kBallRadius), -1.0f, 1.0f);
    const float angle = offset * kMaxBounceAngle;
    ball.velocity = Vec2(std::sin(angle), std::cos(angle)) * m_ballSpeed;
    ball.position.y = paddle.y + halfH + kBallRadius;
}

void Game::collideBricks(Ball &ball)
{
    // Resolve at most one brick per step: the one with the deepest overlap.
    // With a small fixed step the ball cannot tunnel through a brick.
    int hitIndex = -1;
    float bestDepth = 0.0f;
    Vec2 bestNormal;

    for (int i = 0; i < int(m_bricks.size()); ++i) {
        const Brick &b = m_bricks.at(i);
        if (!b.alive)
            continue;

        const Vec2 half = b.size * 0.5f;
        const float closestX = std::clamp(ball.position.x, b.position.x - half.x, b.position.x + half.x);
        const float closestY = std::clamp(ball.position.y, b.position.y - half.y, b.position.y + half.y);
        const Vec2 delta(ball.position.x - closestX, ball.position.y - closestY);
        const float distSq = delta.lengthSquared();
        if (distSq > kBallRadius * kBallRadius)
            continue;

        Vec2 normal;
        float depth;
        if (distSq > 1e-8f) {
            const float dist = std::sqrt(distSq);
            normal = delta / dist;
            depth = kBallRadius - dist;
        } else {
            // Ball center inside the brick: push out along the shallow axis.
            const float px = half.x - std::abs(ball.position.x - b.position.x);
            const float py = half.y - std::abs(ball.position.y - b.position.y);
            if (px < py)
                normal = Vec2(ball.position.x < b.position.x ? -1.0f : 1.0f, 0.0f);
            else
                normal = Vec2(0.0f, ball.position.y < b.position.y ? -1.0f : 1.0f);
            depth = kBallRadius + (std::min)(px, py);
        }

        if (hitIndex < 0 || depth > bestDepth) {
            hitIndex = i;
            bestDepth = depth;
            bestNormal = normal;
        }
    }

    if (hitIndex < 0)
        return;

    const bool fire = m_fireTime > 0.0f;
    const Brick::Type type = m_bricks.at(hitIndex).type;
    const bool broke = damageBrick(hitIndex, fire ? Damage::Fireball : Damage::Ball);

    float speed = m_ballSpeed;
    if (broke && type == Brick::Type::Ice)
        speed = (std::max)(speed - kIceSlowDown, kBallStartSpeed);
    else if (broke)
        speed = (std::min)(speed + kBallSpeedUpPerBrick, kBallMaxSpeed);
    else if (type == Brick::Type::Metal)
        speed = (std::min)(speed + kMetalSpeedUp, kBallMaxSpeed);

    // A fireball ploughs straight through anything it can break, and any
    // ball flies on through shattering glass.
    if ((fire && type != Brick::Type::Unbreakable) || type == Brick::Type::Glass) {
        if (broke)
            setBallSpeed(speed);
        return;
    }

    // Reflect only if the ball is moving into the brick.
    const float vn = Vec2::dot(ball.velocity, bestNormal);
    if (vn < 0.0f)
        ball.velocity -= 2.0f * vn * bestNormal;
    ball.position += bestNormal * bestDepth;

    if (speed != m_ballSpeed)
        setBallSpeed(speed);
    else
        applyBallSpeed(ball);
}

bool Game::damageBrick(int index, Damage cause)
{
    Brick &brick = m_bricks[index];
    if (brick.type == Brick::Type::Unbreakable) {
        if (cause != Damage::Explosion)
            emitBrickEvent(GameEvent::Type::UnbreakableHit, brick);
        return false;
    }

    if (cause == Damage::Laser) {
        if (brick.type == Brick::Type::Metal) {
            emitBrickEvent(GameEvent::Type::LaserDeflected, brick);
            return false;
        }
        if (brick.type == Brick::Type::Wood && !brick.isLit()) {
            igniteBrick(index);
            return false;
        }
    }
    // In a blast wood catches fire, and TNT goes off a moment later so that
    // chain reactions are visible.
    if (cause == Damage::Explosion
        && (brick.type == Brick::Type::Explosive || brick.type == Brick::Type::Wood)) {
        igniteBrick(index);
        return false;
    }

    switch (cause) {
    case Damage::Ball:
    case Damage::Laser:
        --brick.hitsLeft;
        break;
    case Damage::Explosion:
        brick.hitsLeft -= kExplosionHits;
        break;
    case Damage::Fireball:
    case Damage::Burn:
        brick.hitsLeft = 0;
        break;
    }

    if (brick.hitsLeft > 0) {
        if (brick.type == Brick::Type::Tough)
            brick.color *= 0.6f;  // show the damage (other materials show cracks or dents)
        emitBrickEvent(GameEvent::Type::BrickDamaged, brick);
        return false;
    }

    const bool burnt = cause == Damage::Burn || cause == Damage::Fireball;
    brick.alive = false;
    brick.fuse = -1.0f;
    --m_bricksLeft;
    m_score += brick.points;
    emitBrickEvent(GameEvent::Type::BrickBroken, brick, burnt);
    dropPowerUp(brick.position, brick.type == Brick::Type::Gold);

    if (cause == Damage::Fireball)
        spreadFire(index);
    if (brick.type == Brick::Type::Explosive)
        explode(brick.position);
    return true;
}

void Game::igniteBrick(int index)
{
    Brick &brick = m_bricks[index];
    if (!brick.alive || brick.isLit())
        return;
    if (brick.type == Brick::Type::Wood)
        brick.fuseLength = kWoodBurnTime;
    else if (brick.type == Brick::Type::Explosive)
        brick.fuseLength = kExplosiveFuse;
    else
        return;
    brick.fuse = brick.fuseLength;
    emitBrickEvent(GameEvent::Type::BrickIgnited, brick);
}

void Game::spreadFire(int index)
{
    const Vec2 from = m_bricks.at(index).position;
    const Vec2 size = m_bricks.at(index).size;
    for (int i = 0; i < int(m_bricks.size()); ++i) {
        if (i == index)
            continue;
        const Vec2 d = m_bricks.at(i).position - from;
        const float cellsX = std::abs(d.x) / size.x;
        const float cellsY = std::abs(d.y) / size.y;
        // Side by side or directly above/below, allowing for the gaps.
        if ((cellsX < 1.5f && cellsY < 0.5f) || (cellsX < 0.5f && cellsY < 1.5f))
            igniteBrick(i);
    }
}

void Game::explode(const Vec2 &center)
{
    for (int i = 0; i < int(m_bricks.size()); ++i) {
        const Brick &b = m_bricks.at(i);
        if (!b.alive)
            continue;
        const float dx = (std::max)(0.0f, std::abs(b.position.x - center.x) - b.size.x * 0.5f);
        const float dy = (std::max)(0.0f, std::abs(b.position.y - center.y) - b.size.y * 0.5f);
        if (dx * dx + dy * dy <= kExplosionRadius * kExplosionRadius)
            damageBrick(i, Damage::Explosion);
    }
}

void Game::updateBricks(float dt)
{
    for (int i = 0; i < int(m_bricks.size()); ++i) {
        Brick &brick = m_bricks[i];
        if (!brick.alive || !brick.isLit())
            continue;
        const float spreadAt = brick.fuseLength - kFireSpreadTime;
        const bool spreads = brick.type == Brick::Type::Wood
            && brick.fuse > spreadAt && brick.fuse - dt <= spreadAt;
        brick.fuse = (std::max)(0.0f, brick.fuse - dt);
        if (spreads)
            spreadFire(i);
        if (brick.fuse <= 0.0f)
            damageBrick(i, Damage::Burn);
    }
}

unsigned Game::newMaterials() const
{
    const auto materials = [this](int level) {
        unsigned mask = 0;
        for (const Brick &b : m_levels.at(level).bricks)
            mask |= 1u << unsigned(b.type);
        return mask;
    };
    unsigned mask = materials(m_levelIndex);
    for (int i = 0; i < m_levelIndex; ++i)
        mask &= ~materials(i);
    const unsigned plain = (1u << unsigned(Brick::Type::Normal)) | (1u << unsigned(Brick::Type::Tough))
        | (1u << unsigned(Brick::Type::Unbreakable));
    return mask & ~plain;
}

void Game::dropPowerUp(const Vec2 &position, bool guaranteed)
{
    if (!guaranteed && std::uniform_real_distribution<float>(0.0f, 1.0f)(m_rng) >= m_dropChance)
        return;

    // Relative weights per type, in PowerUp::Type order. Extra lives and the
    // bad Shrink are rarer.
    int weights[PowerUp::kTypeCount] = {
        /* Wide */ 5, /* MultiBall */ 5, /* Slow */ 4, /* ExtraLife */ 1,
        /* Catch */ 4, /* Fireball */ 3, /* Laser */ 4, /* Shrink */ 3,
    };
    if (guaranteed)
        weights[int(PowerUp::Type::Shrink)] = 0;
    int total = 0;
    for (int w : weights)
        total += w;

    int roll = std::uniform_int_distribution<int>(0, total - 1)(m_rng);
    int type = 0;
    while (roll >= weights[type]) {
        roll -= weights[type];
        ++type;
    }

    PowerUp p;
    p.position = position;
    p.type = PowerUp::Type(type);
    m_powerUps.push_back(p);
}

void Game::updatePowerUps(float dt)
{
    const Vec2 paddleSz(m_paddleWidth, kPaddleHeight);
    const Vec2 capsuleSz(kPowerUpWidth, kPowerUpHeight);

    for (int i = int(m_powerUps.size()) - 1; i >= 0; --i) {
        PowerUp &p = m_powerUps[i];
        p.position.y = p.position.y - kPowerUpFallSpeed * dt;

        if (overlaps(p.position, capsuleSz, paddlePosition(), paddleSz)) {
            const PowerUp::Type type = p.type;
            const Vec2 where = p.position;
            m_powerUps.erase(m_powerUps.begin() + i);
            applyPowerUp(type);
            emitEvent(GameEvent::Type::PowerUpCollected, where, Vec3(), type);
        } else if (p.position.y < -kFieldHalfHeight - 1.0f) {
            m_powerUps.erase(m_powerUps.begin() + i);
        }
    }
}

void Game::applyPowerUp(PowerUp::Type type)
{
    if (m_state != State::Ready && m_state != State::Playing)
        return;

    m_score += 50;
    switch (type) {
    case PowerUp::Type::Wide:
        m_wideTime = kPowerUpDuration;
        m_shrinkTime = 0.0f;
        break;
    case PowerUp::Type::Shrink:
        m_shrinkTime = kPowerUpDuration;
        m_wideTime = 0.0f;
        break;
    case PowerUp::Type::MultiBall: {
        std::vector<Ball> extra;
        for (const Ball &b : std::as_const(m_balls)) {
            if (b.stuck)
                continue;
            for (float a : {-kSplitAngle, kSplitAngle}) {
                if (int(m_balls.size() + extra.size()) >= kMaxBalls)
                    break;
                Ball copy = b;
                copy.velocity = rotated(b.velocity, a);
                extra.push_back(copy);
            }
        }
        // All balls held on the paddle: launch one copy each way instead.
        if (extra.empty() && !m_balls.empty()) {
            for (float a : {-0.4f, 0.4f}) {
                Ball copy = m_balls.front();
                copy.stuck = false;
                copy.velocity = Vec2(std::sin(a), std::cos(a)) * m_ballSpeed;
                extra.push_back(copy);
            }
            m_state = State::Playing;
        }
        m_balls.insert(m_balls.end(), extra.begin(), extra.end());
        break;
    }
    case PowerUp::Type::Slow:
        setBallSpeed(kBallStartSpeed);
        break;
    case PowerUp::Type::ExtraLife:
        m_lives = (std::min)(m_lives + 1, kMaxLives);
        break;
    case PowerUp::Type::Catch:
        m_catchTime = kPowerUpDuration;
        break;
    case PowerUp::Type::Fireball:
        m_fireTime = kPowerUpDuration;
        break;
    case PowerUp::Type::Laser:
        m_laserTime = kPowerUpDuration;
        break;
    }
}

void Game::fireLaser()
{
    if (m_laserCooldown > 0.0f)
        return;
    m_laserCooldown = kLaserCooldown;

    const float edge = m_paddleWidth * 0.5f - 0.15f;
    const float y = kPaddleY + kPaddleHeight * 0.5f + kLaserHeight * 0.5f;
    m_lasers.push_back({Vec2(m_paddleX - edge, y)});
    m_lasers.push_back({Vec2(m_paddleX + edge, y)});
    emitEvent(GameEvent::Type::LaserFired, paddlePosition());
}

void Game::updateLasers(float dt)
{
    const Vec2 boltSz(kLaserWidth, kLaserHeight);

    for (int i = int(m_lasers.size()) - 1; i >= 0; --i) {
        LaserBolt &bolt = m_lasers[i];
        bolt.position.y = bolt.position.y + kLaserSpeed * dt;

        bool remove = bolt.position.y > kFieldHalfHeight;
        if (!remove) {
            for (int b = 0; b < int(m_bricks.size()); ++b) {
                const Brick &brick = m_bricks.at(b);
                if (brick.alive && overlaps(bolt.position, boltSz, brick.position, brick.size)) {
                    damageBrick(b, Damage::Laser);
                    remove = true;
                    break;
                }
            }
        }
        if (remove)
            m_lasers.erase(m_lasers.begin() + i);
    }
}

void Game::setBallSpeed(float speed)
{
    m_ballSpeed = speed;
    for (Ball &ball : m_balls)
        applyBallSpeed(ball);
}

void Game::applyBallSpeed(Ball &ball) const
{
    if (ball.stuck || ball.velocity.isNull())
        return;
    Vec2 dir = ball.velocity.normalized();
    // Avoid near-horizontal paths that take forever to come back down.
    if (std::abs(dir.y) < kMinVerticalRatio) {
        const float x = std::sqrt(1.0f - kMinVerticalRatio * kMinVerticalRatio);
        dir = Vec2(dir.x < 0.0f ? -x : x, dir.y < 0.0f ? -kMinVerticalRatio : kMinVerticalRatio);
    }
    ball.velocity = dir * m_ballSpeed;
}
