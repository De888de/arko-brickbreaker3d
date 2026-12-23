#pragma once

#include <cmath>

// Minimal 2D/3D vectors, standing in for QVector2D/QVector3D so the core
// builds with nothing but the C++ standard library (and so with Emscripten).

struct Vec2
{
    float x = 0.0f, y = 0.0f;

    constexpr Vec2() = default;
    constexpr Vec2(float x_, float y_) : x(x_), y(y_) {}

    constexpr Vec2 operator+(Vec2 o) const { return {x + o.x, y + o.y}; }
    constexpr Vec2 operator-(Vec2 o) const { return {x - o.x, y - o.y}; }
    constexpr Vec2 operator*(float s) const { return {x * s, y * s}; }
    constexpr Vec2 operator/(float s) const { return {x / s, y / s}; }
    Vec2 &operator+=(Vec2 o) { x += o.x; y += o.y; return *this; }
    Vec2 &operator-=(Vec2 o) { x -= o.x; y -= o.y; return *this; }

    constexpr float lengthSquared() const { return x * x + y * y; }
    float length() const { return std::sqrt(lengthSquared()); }
    bool isNull() const { return x == 0.0f && y == 0.0f; }
    Vec2 normalized() const
    {
        const float l = length();
        return l > 0.0f ? *this / l : Vec2();
    }
    static constexpr float dot(Vec2 a, Vec2 b) { return a.x * b.x + a.y * b.y; }
};

constexpr Vec2 operator*(float s, Vec2 v) { return v * s; }

struct Vec3
{
    float x = 0.0f, y = 0.0f, z = 0.0f;

    constexpr Vec3() = default;
    constexpr Vec3(float x_, float y_, float z_) : x(x_), y(y_), z(z_) {}

    constexpr Vec3 operator*(float s) const { return {x * s, y * s, z * s}; }
    Vec3 &operator*=(float s) { x *= s; y *= s; z *= s; return *this; }
};
