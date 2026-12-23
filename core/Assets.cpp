#include "Assets.h"

#include <algorithm>
#include <cmath>
#include <random>

#include "Vec.h"

namespace {

constexpr float kPi = 3.14159265358979f;

// Smooth value noise that wraps around at `period` cells, so textures tile.
class TileNoise
{
public:
    TileNoise(int period, std::uint32_t seed)
        : m_period(period), m_values(std::size_t(period * period))
    {
        std::mt19937 rng(seed);
        std::uniform_real_distribution<float> dist(0.0f, 1.0f);
        for (float &v : m_values)
            v = dist(rng);
    }

    // x, y in cell units.
    float at(float x, float y) const
    {
        const int x0 = int(std::floor(x));
        const int y0 = int(std::floor(y));
        const float fx = smooth(x - float(x0));
        const float fy = smooth(y - float(y0));
        const float a = cell(x0, y0), b = cell(x0 + 1, y0);
        const float c = cell(x0, y0 + 1), d = cell(x0 + 1, y0 + 1);
        return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
    }

private:
    static float smooth(float t) { return t * t * (3.0f - 2.0f * t); }
    float cell(int x, int y) const
    {
        x = ((x % m_period) + m_period) % m_period;
        y = ((y % m_period) + m_period) % m_period;
        return m_values[std::size_t(y * m_period + x)];
    }

    int m_period;
    std::vector<float> m_values;
};

void putGray(std::vector<std::uint8_t> &img, int index, float v)
{
    const auto g = std::uint8_t(std::clamp(int(v * 255.0f + 0.5f), 0, 255));
    img[std::size_t(index) * 4 + 0] = g;
    img[std::size_t(index) * 4 + 1] = g;
    img[std::size_t(index) * 4 + 2] = g;
    img[std::size_t(index) * 4 + 3] = 255;
}

enum class Wave { Square, Sine, Noise };

// One tone: frequency sweeps linearly from f0 to f1 over the duration, with a
// fast attack and a linear fade-out.
std::vector<float> tone(Wave wave, float f0, float f1, float seconds, float amplitude)
{
    const int count = int(seconds * Assets::kSampleRate);
    std::vector<float> out(std::size_t(count), 0.0f);

    float phase = 0.0f;
    std::uint32_t noise = 0x12345678u;
    for (int i = 0; i < count; ++i) {
        const float t = float(i) / float(count);
        const float freq = f0 + (f1 - f0) * t;
        phase += freq / Assets::kSampleRate;
        phase -= std::floor(phase);

        float s = 0.0f;
        switch (wave) {
        case Wave::Square:
            s = phase < 0.5f ? 1.0f : -1.0f;
            break;
        case Wave::Sine:
            s = std::sin(2.0f * kPi * phase);
            break;
        case Wave::Noise:
            noise = noise * 1664525u + 1013904223u;
            s = float(noise >> 16) / 32768.0f - 1.0f;
            break;
        }

        const float attack = (std::min)(1.0f, float(i) / (0.004f * Assets::kSampleRate));
        const float envelope = attack * (1.0f - t);
        out[std::size_t(i)] = std::clamp(s * envelope * amplitude, -1.0f, 1.0f);
    }
    return out;
}

} // namespace

namespace Assets {

std::vector<std::uint8_t> brickTexture(int size)
{
    std::vector<std::uint8_t> img(std::size_t(size * size * 4));
    const TileNoise noise(16, 11);
    const float bevel = float(size) * 0.10f;

    for (int y = 0; y < size; ++y) {
        for (int x = 0; x < size; ++x) {
            // Distance to each edge; the bevel is lit from the top-left.
            const float left = float(x), right = float(size - 1 - x);
            const float top = float(y), bottom = float(size - 1 - y);
            const float edge = (std::min)({left, right, top, bottom});

            float v = 0.88f + 0.08f * (noise.at(float(x) / 8.0f, float(y) / 8.0f) - 0.5f);
            if (edge < bevel) {
                const float k = 1.0f - edge / bevel;  // 1 at the very edge
                if (edge == top || edge == left)
                    v += 0.18f * k;  // highlight
                else
                    v -= 0.35f * k;  // shadow
            }
            putGray(img, y * size + x, v);
        }
    }
    return img;
}

std::vector<std::uint8_t> floorTexture(int size)
{
    std::vector<std::uint8_t> img(std::size_t(size * size * 4));
    const TileNoise coarse(8, 23);
    const TileNoise fine(64, 37);
    const int tiles = 2;  // tiles per texture repeat
    const float tileSize = float(size) / tiles;
    const float groove = float(size) * 0.012f;

    for (int y = 0; y < size; ++y) {
        for (int x = 0; x < size; ++x) {
            const float tx = std::fmod(float(x), tileSize);
            const float ty = std::fmod(float(y), tileSize);
            const float edge = (std::min)({tx, ty, tileSize - 1 - tx, tileSize - 1 - ty});

            float v = 0.80f
                + 0.12f * (coarse.at(float(x) * 8.0f / float(size), float(y) * 8.0f / float(size)) - 0.5f)
                + 0.06f * (fine.at(float(x) * 64.0f / float(size), float(y) * 64.0f / float(size)) - 0.5f);
            if (edge < groove)
                v *= 0.45f;
            else if (edge < groove * 2.5f)
                v *= 0.85f + 0.15f * (edge - groove) / (groove * 1.5f);
            putGray(img, y * size + x, v);
        }
    }
    return img;
}

std::vector<std::uint8_t> metalTexture(int size)
{
    std::vector<std::uint8_t> img(std::size_t(size * size * 4));
    const TileNoise streaks(64, 51);
    const TileNoise blotches(4, 67);

    for (int y = 0; y < size; ++y) {
        for (int x = 0; x < size; ++x) {
            // Stretched noise along x gives the brushed look.
            const float s = streaks.at(float(x) * 2.0f / float(size), float(y) * 64.0f / float(size));
            const float b = blotches.at(float(x) * 4.0f / float(size), float(y) * 4.0f / float(size));
            putGray(img, y * size + x, 0.78f + 0.14f * (s - 0.5f) + 0.08f * (b - 0.5f));
        }
    }
    return img;
}

std::vector<float> cubeVertices()
{
    // 6 faces, 2 triangles each, with flat per-face normals.
    struct V3 { float x, y, z; };
    struct Face { V3 n, u, v; };
    const Face faces[6] = {
        {{ 1, 0, 0}, {0, 1, 0}, {0, 0, 1}},
        {{-1, 0, 0}, {0, 0, 1}, {0, 1, 0}},
        {{ 0, 1, 0}, {0, 0, 1}, {1, 0, 0}},
        {{ 0,-1, 0}, {1, 0, 0}, {0, 0, 1}},
        {{ 0, 0, 1}, {1, 0, 0}, {0, 1, 0}},
        {{ 0, 0,-1}, {0, 1, 0}, {1, 0, 0}},
    };
    const float su[4] = {-1, 1, 1, -1};
    const float sv[4] = {-1, -1, 1, 1};
    const float uvs[4][2] = {{0, 0}, {1, 0}, {1, 1}, {0, 1}};
    const int idx[6] = {0, 1, 2, 0, 2, 3};

    std::vector<float> out;
    out.reserve(36 * kFloatsPerVertex);
    for (const Face &f : faces) {
        for (int i : idx) {
            const float px = 0.5f * (f.n.x + su[i] * f.u.x + sv[i] * f.v.x);
            const float py = 0.5f * (f.n.y + su[i] * f.u.y + sv[i] * f.v.y);
            const float pz = 0.5f * (f.n.z + su[i] * f.u.z + sv[i] * f.v.z);
            out.insert(out.end(), {px, py, pz, f.n.x, f.n.y, f.n.z, uvs[i][0], uvs[i][1]});
        }
    }
    return out;
}

std::vector<float> sphereVertices(int stacks, int slices)
{
    struct V { float x, y, z, u, v; };
    auto point = [](float theta, float phi, float u, float v) {
        return V{std::sin(theta) * std::cos(phi), std::sin(theta) * std::sin(phi), std::cos(theta), u, v};
    };

    std::vector<float> out;
    out.reserve(std::size_t(stacks * slices * 6 * kFloatsPerVertex));
    for (int i = 0; i < stacks; ++i) {
        const float t0 = kPi * float(i) / float(stacks);
        const float t1 = kPi * float(i + 1) / float(stacks);
        for (int j = 0; j < slices; ++j) {
            const float p0 = 2.0f * kPi * float(j) / float(slices);
            const float p1 = 2.0f * kPi * float(j + 1) / float(slices);
            const float u0 = float(j) / float(slices), u1 = float(j + 1) / float(slices);
            const float v0 = float(i) / float(stacks), v1 = float(i + 1) / float(stacks);
            const V a = point(t0, p0, u0, v0);
            const V b = point(t1, p0, u0, v1);
            const V c = point(t1, p1, u1, v1);
            const V d = point(t0, p1, u1, v0);
            for (const V &q : {a, b, c, a, c, d})
                out.insert(out.end(), {q.x, q.y, q.z, q.x, q.y, q.z, q.u, q.v});
        }
    }
    return out;
}

std::vector<float> sound(Sound which)
{
    switch (which) {
    case Sound::Paddle:       return tone(Wave::Square, 440.0f, 520.0f, 0.07f, 0.25f);
    case Sound::Wall:         return tone(Wave::Square, 300.0f, 280.0f, 0.04f, 0.15f);
    case Sound::Brick:        return tone(Wave::Square, 880.0f, 990.0f, 0.06f, 0.25f);
    case Sound::Tough:        return tone(Wave::Square, 330.0f, 300.0f, 0.08f, 0.3f);
    case Sound::Unbreakable:  return tone(Wave::Noise, 0.0f, 0.0f, 0.06f, 0.3f);
    case Sound::PowerUp:      return tone(Wave::Sine, 500.0f, 1500.0f, 0.25f, 0.5f);
    case Sound::Laser:        return tone(Wave::Square, 1400.0f, 400.0f, 0.1f, 0.2f);
    case Sound::LifeLost:     return tone(Wave::Square, 400.0f, 80.0f, 0.6f, 0.35f);
    case Sound::LevelCleared: return tone(Wave::Sine, 400.0f, 1200.0f, 0.6f, 0.5f);
    }
    return {};
}

float soundVolume(Sound which)
{
    switch (which) {
    case Sound::Wall:
    case Sound::Laser:
        return 0.4f;
    case Sound::Unbreakable:
        return 0.5f;
    case Sound::PowerUp:
        return 0.7f;
    case Sound::LifeLost:
    case Sound::LevelCleared:
        return 0.8f;
    default:
        return 0.6f;
    }
}

} // namespace Assets
