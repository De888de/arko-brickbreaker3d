#pragma once

#include <cstdint>
#include <vector>

// Procedural assets, ported from the desktop Textures/Mesh/SoundBank code so
// the web version ships no image or audio files either.
namespace Assets {

// Textures, RGBA8, size x size pixels, grayscale detail maps that the
// shader multiplies by each object's color.
std::vector<std::uint8_t> brickTexture(int size = 128);
std::vector<std::uint8_t> floorTexture(int size = 256);
std::vector<std::uint8_t> metalTexture(int size = 256);

// Interleaved position (3), normal (3), uv (2) triangles.
constexpr int kFloatsPerVertex = 8;
std::vector<float> cubeVertices();
std::vector<float> sphereVertices(int stacks = 24, int slices = 32);

// Mono float samples at kSampleRate.
constexpr int kSampleRate = 22050;
enum class Sound {
    Paddle,
    Wall,
    Brick,
    Tough,
    Unbreakable,
    PowerUp,
    Laser,
    LifeLost,
    LevelCleared,
};
constexpr int kSoundCount = 9;
std::vector<float> sound(Sound which);
// Playback volume the desktop SoundBank used for each sound.
float soundVolume(Sound which);

} // namespace Assets
