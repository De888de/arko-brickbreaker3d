#pragma once

#include <string>
#include <vector>

#include "Vec.h"

// A brick on the 2D play field.
struct Brick
{
    enum class Type {
        Normal,       // breaks in one hit
        Tough,        // needs two hits
        Unbreakable,  // never breaks, not needed to clear the level
        Glass,        // one hit; the ball flies through without bouncing
        Wood,         // two hits; fire, lasers and TNT ignite it and the fire spreads
        Stone,        // three hits, cracking a little more each time
        Metal,        // four hits; speeds the ball up, deflects lasers
        Ice,          // one hit; slows the ball down
        Explosive,    // TNT: blows up everything around it, sets off other TNT
        Gold,         // two hits; always drops a good power-up
    };
    static constexpr int kTypeCount = 10;

    Vec2 position;  // center
    Vec2 size;
    Vec3 color;
    Type type = Type::Normal;
    int hitsLeft = 1;
    int maxHits = 1;
    int points = 10;
    bool alive = true;
    // Burning wood and lit TNT count down to their destruction.
    float fuse = -1.0f;       // seconds left, negative = not lit
    float fuseLength = 1.0f;  // what fuse started at

    bool isLit() const { return fuse >= 0.0f; }
    float litAmount() const { return isLit() ? 1.0f - fuse / fuseLength : 0.0f; }  // 0..1
    // 0 = intact, towards 1 = about to break.
    float damage() const { return maxHits > 0 ? 1.0f - float(hitsLeft) / float(maxHits) : 0.0f; }
    bool countsForClear() const { return type != Type::Unbreakable; }
};

struct Level
{
    std::string name;
    std::vector<Brick> bricks;
};

// Level text format (one file per level), same as the desktop game:
//
//   # comment lines start with '#'
//   name: Level title
//   RROOYYGGBB
//   .TTTTTTTT.
//   X........X
//
// At most kColumns cells per row and kMaxRows rows. Cells:
//   .            empty
//   R O Y G B P  normal brick (red, orange, yellow, green, blue, purple)
//   T            tough brick, two hits
//   X            unbreakable brick
//   L            glass: one hit, the ball flies through
//   W            wood: two hits, burns and spreads fire
//   S            stone: three hits
//   M            metal: four hits, deflects lasers
//   I            ice: one hit, slows the ball
//   E            explosive (TNT)
//   $            gold: two hits, always drops a power-up
namespace LevelFormat {

inline constexpr int kColumns = 10;
inline constexpr int kMaxRows = 12;
inline constexpr std::size_t kMaxLevelBytes = 16 * 1024;

// Parses one level. On failure returns false and sets *error to a message
// that names the line.
bool parse(const std::string &text, Level *level, std::string *error);

} // namespace LevelFormat
