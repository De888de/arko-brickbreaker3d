#include "Level.h"

#include <algorithm>
#include <cctype>

namespace {

// Field geometry the level grid is laid out on (matches Game).
constexpr float kFieldHalfWidth = 6.0f;
constexpr float kFieldHalfHeight = 8.0f;
constexpr float kGap = 0.12f;
constexpr float kBrickHeight = 0.5f;
constexpr float kTopMargin = 1.2f;

struct CellInfo
{
    Brick::Type type;
    Vec3 color;
    int hits;
    int points;
};

bool cellInfo(char c, CellInfo *info)
{
    switch (std::toupper(static_cast<unsigned char>(c))) {
    case 'R': *info = {Brick::Type::Normal, {0.90f, 0.25f, 0.25f}, 1, 60}; return true;
    case 'O': *info = {Brick::Type::Normal, {0.95f, 0.55f, 0.20f}, 1, 50}; return true;
    case 'Y': *info = {Brick::Type::Normal, {0.95f, 0.85f, 0.25f}, 1, 40}; return true;
    case 'G': *info = {Brick::Type::Normal, {0.35f, 0.80f, 0.35f}, 1, 30}; return true;
    case 'B': *info = {Brick::Type::Normal, {0.25f, 0.60f, 0.95f}, 1, 20}; return true;
    case 'P': *info = {Brick::Type::Normal, {0.65f, 0.40f, 0.90f}, 1, 10}; return true;
    case 'T': *info = {Brick::Type::Tough, {0.78f, 0.80f, 0.86f}, 2, 100}; return true;
    case 'X': *info = {Brick::Type::Unbreakable, {0.42f, 0.44f, 0.50f}, 0, 0}; return true;
    case 'L': *info = {Brick::Type::Glass, {0.62f, 0.88f, 0.95f}, 1, 30}; return true;
    case 'W': *info = {Brick::Type::Wood, {0.76f, 0.50f, 0.27f}, 2, 40}; return true;
    case 'S': *info = {Brick::Type::Stone, {0.62f, 0.60f, 0.57f}, 3, 80}; return true;
    case 'M': *info = {Brick::Type::Metal, {0.66f, 0.71f, 0.78f}, 4, 150}; return true;
    case 'I': *info = {Brick::Type::Ice, {0.55f, 0.80f, 1.00f}, 1, 40}; return true;
    case 'E': *info = {Brick::Type::Explosive, {0.85f, 0.16f, 0.12f}, 1, 50}; return true;
    case '$': *info = {Brick::Type::Gold, {1.00f, 0.74f, 0.22f}, 2, 250}; return true;
    default: return false;
    }
}

std::string trimmed(const std::string &s)
{
    const auto isSpace = [](unsigned char c) { return std::isspace(c) != 0; };
    auto begin = std::find_if_not(s.begin(), s.end(), isSpace);
    auto end = std::find_if_not(s.rbegin(), s.rend(), isSpace).base();
    return begin < end ? std::string(begin, end) : std::string();
}

bool startsWithNoCase(const std::string &s, const char *prefix)
{
    for (std::size_t i = 0; prefix[i]; ++i) {
        if (i >= s.size()
            || std::tolower(static_cast<unsigned char>(s[i])) != std::tolower(static_cast<unsigned char>(prefix[i])))
            return false;
    }
    return true;
}

} // namespace

namespace LevelFormat {

bool parse(const std::string &text, Level *level, std::string *error)
{
    if (text.size() > kMaxLevelBytes) {
        *error = "file too large";
        return false;
    }

    Level result;
    std::vector<std::string> grid;

    std::size_t start = 0;
    int lineNo = 0;
    while (start <= text.size()) {
        std::size_t end = text.find('\n', start);
        if (end == std::string::npos)
            end = text.size();
        ++lineNo;
        const std::string line = trimmed(text.substr(start, end - start));
        start = end + 1;

        if (line.empty() || line[0] == '#')
            continue;
        if (startsWithNoCase(line, "name:")) {
            result.name = trimmed(line.substr(5));
            continue;
        }
        if (line.size() > std::size_t(kColumns)) {
            *error = "line " + std::to_string(lineNo) + ": " + std::to_string(line.size())
                + " cells, at most " + std::to_string(kColumns) + " allowed";
            return false;
        }
        for (char c : line) {
            CellInfo info;
            if (c != '.' && !cellInfo(c, &info)) {
                *error = "line " + std::to_string(lineNo) + ": unknown cell '" + std::string(1, c) + "'";
                return false;
            }
        }
        grid.push_back(line);
    }

    if (grid.size() > std::size_t(kMaxRows)) {
        *error = std::to_string(grid.size()) + " rows, at most " + std::to_string(kMaxRows) + " allowed";
        return false;
    }

    const float brickW = (2.0f * kFieldHalfWidth - kGap * (kColumns + 1)) / kColumns;
    const float topY = kFieldHalfHeight - kTopMargin;

    for (std::size_t r = 0; r < grid.size(); ++r) {
        const std::string &row = grid[r];
        for (std::size_t c = 0; c < row.size(); ++c) {
            CellInfo info;
            if (!cellInfo(row[c], &info))
                continue;  // '.' (others were rejected above)
            Brick b;
            b.size = Vec2(brickW, kBrickHeight);
            b.position = Vec2(-kFieldHalfWidth + kGap + brickW * 0.5f + float(c) * (brickW + kGap),
                              topY - kBrickHeight * 0.5f - float(r) * (kBrickHeight + kGap));
            b.type = info.type;
            b.color = info.color;
            b.hitsLeft = info.hits;
            b.maxHits = info.hits;
            b.points = info.points;
            result.bricks.push_back(b);
        }
    }

    const bool hasBreakable = std::any_of(result.bricks.cbegin(), result.bricks.cend(),
                                          [](const Brick &b) { return b.countsForClear(); });
    if (!hasBreakable) {
        *error = "level has no breakable bricks";
        return false;
    }

    *level = result;
    return true;
}

} // namespace LevelFormat
