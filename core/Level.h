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
    };

    Vec2 position;  // center
    Vec2 size;
    Vec3 color;
    Type type = Type::Normal;
    int hitsLeft = 1;
    int points = 10;
    bool alive = true;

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
namespace LevelFormat {

inline constexpr int kColumns = 10;
inline constexpr int kMaxRows = 12;
inline constexpr std::size_t kMaxLevelBytes = 16 * 1024;

// Parses one level. On failure returns false and sets *error to a message
// that names the line.
bool parse(const std::string &text, Level *level, std::string *error);

} // namespace LevelFormat
