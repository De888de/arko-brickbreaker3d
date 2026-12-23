// GLSL ES 3.00 (WebGL2) ports of the desktop game's GLSL 3.30 shaders
// (src/Shaders.h). The only changes are the version line and precision.

const head = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DShadow;
`;

// Main scene: textured Blinn-Phong in linear space with a soft shadow from
// the sun, hemisphere ambient, colored point lights (balls, lasers), rim
// light and emissive glow. Writes linear HDR color; tone mapping happens in
// the composite pass.
export const sceneVertex = head + `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;

uniform mat4 uModel;
uniform mat4 uView;
uniform mat4 uProj;
uniform mat3 uNormalMat;
uniform mat4 uLightViewProj;

out vec3 vWorldPos;
out vec3 vNormal;
out vec2 vUv;
out vec4 vLightSpace;

void main()
{
    vec4 world = uModel * vec4(aPos, 1.0);
    vWorldPos = world.xyz;
    vNormal = normalize(uNormalMat * aNormal);
    vUv = aUv;
    vLightSpace = uLightViewProj * world;
    gl_Position = uProj * uView * world;
}
`;

export const sceneFragment = head + `
const int MAX_POINT_LIGHTS = 8;

in vec3 vWorldPos;
in vec3 vNormal;
in vec2 vUv;
in vec4 vLightSpace;

uniform sampler2D uAlbedo;
uniform sampler2DShadow uShadowMap;
uniform vec2 uUvScale;
uniform vec3 uColor;        // sRGB
uniform float uShininess;
uniform float uEmissive;
uniform vec3 uLightDir;     // direction the sunlight travels, world space
uniform vec3 uLightColor;
uniform vec3 uCameraPos;
uniform int uPointCount;
uniform vec3 uPointPos[MAX_POINT_LIGHTS];
uniform vec3 uPointColor[MAX_POINT_LIGHTS];
uniform float uPointRadius[MAX_POINT_LIGHTS];
uniform float uTime;
uniform int uEffect;        // 0 none, 1 animated energy stripes
uniform float uFlash;       // 0..1 white hit flash

out vec4 fragColor;

vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }

float sunVisibility(vec3 n, vec3 l)
{
    vec3 p = vLightSpace.xyz / vLightSpace.w * 0.5 + 0.5;
    if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0 || p.z > 1.0)
        return 1.0;
    float bias = max(0.002 * (1.0 - dot(n, l)), 0.0005);
    vec2 texel = 1.0 / vec2(textureSize(uShadowMap, 0));
    float sum = 0.0;
    for (int x = -1; x <= 1; ++x)
        for (int y = -1; y <= 1; ++y)
            sum += texture(uShadowMap, vec3(p.xy + vec2(x, y) * texel * 1.5, p.z - bias));
    return sum / 9.0;
}

void main()
{
    vec3 n = normalize(vNormal);
    vec3 v = normalize(uCameraPos - vWorldPos);
    vec3 l = normalize(-uLightDir);
    vec3 albedo = toLinear(uColor) * toLinear(texture(uAlbedo, vUv * uUvScale).rgb);

    // Hemisphere ambient: cool sky from above (+z), dark bounce from below.
    vec3 ambient = mix(vec3(0.03, 0.03, 0.05), vec3(0.16, 0.18, 0.28), n.z * 0.5 + 0.5) * albedo;

    float diff = max(dot(n, l), 0.0);
    vec3 h = normalize(l + v);
    float spec = diff > 0.0 ? pow(max(dot(n, h), 0.0), uShininess) * (uShininess + 8.0) / 25.0 : 0.0;
    float sun = sunVisibility(n, l);
    vec3 color = ambient + (albedo * diff + vec3(0.04 * spec)) * uLightColor * sun;

    for (int i = 0; i < MAX_POINT_LIGHTS; ++i) {
        if (i >= uPointCount)
            break;
        vec3 d = uPointPos[i] - vWorldPos;
        float dist = max(length(d), 1e-4);
        vec3 pl = d / dist;
        float att = pow(clamp(1.0 - dist / uPointRadius[i], 0.0, 1.0), 2.0);
        float pd = max(dot(n, pl), 0.0);
        float ps = pow(max(dot(n, normalize(pl + v)), 0.0), uShininess);
        color += (albedo * pd + vec3(0.3 * ps)) * uPointColor[i] * att;
    }

    float rim = pow(1.0 - max(dot(n, v), 0.0), 3.0);
    color += rim * (0.25 * albedo + vec3(0.02));
    color += albedo * uEmissive;

    if (uEffect == 1) {
        // Energy capsule: bright diagonal bands sweep across the surface,
        // plus a pulsing glow on the silhouette.
        float band = fract((vUv.x + vUv.y) * 2.0 - uTime * 1.5);
        float stripe = smoothstep(0.0, 0.15, band) * (1.0 - smoothstep(0.25, 0.4, band));
        float pulse = 0.6 + 0.4 * sin(uTime * 6.0);
        color += albedo * (2.5 * stripe + 1.5 * rim * pulse);
    }

    color = mix(color, vec3(3.0), uFlash);
    fragColor = vec4(color, 1.0);
}
`;

// Shadow pass: depth only, from the sun's point of view.
export const depthVertex = head + `
layout(location = 0) in vec3 aPos;
uniform mat4 uLightMvp;
void main()
{
    gl_Position = uLightMvp * vec4(aPos, 1.0);
}
`;

export const depthFragment = head + `
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
`;

// Shared full-screen triangle vertex shader for the post-processing passes.
export const fullscreenVertex = head + `
out vec2 vUv;
void main()
{
    vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    vUv = p;
    gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

// Bloom step 1: keep only the bright parts of the HDR image (soft knee).
export const brightPassFragment = head + `
in vec2 vUv;
uniform sampler2D uSource;
uniform float uThreshold;
out vec4 fragColor;
void main()
{
    vec3 c = texture(uSource, vUv).rgb;
    float l = max(c.r, max(c.g, c.b));
    fragColor = vec4(c * smoothstep(uThreshold, uThreshold + 0.6, l), 1.0);
}
`;

// Bloom step 2: separable 9-tap Gaussian blur along uDirection (in texels).
export const blurFragment = head + `
in vec2 vUv;
uniform sampler2D uSource;
uniform vec2 uDirection;
out vec4 fragColor;
void main()
{
    vec2 texel = uDirection / vec2(textureSize(uSource, 0));
    const float w[5] = float[](0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);
    vec3 c = texture(uSource, vUv).rgb * w[0];
    for (int i = 1; i < 5; ++i) {
        c += texture(uSource, vUv + texel * float(i)).rgb * w[i];
        c += texture(uSource, vUv - texel * float(i)).rgb * w[i];
    }
    fragColor = vec4(c, 1.0);
}
`;

// Final composite: shockwave distortion, chromatic aberration, bloom, a red
// flash, ACES tone mapping, gamma, vignette and a touch of film grain.
export const compositeFragment = head + `
const int MAX_WAVES = 4;
in vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uTime;
uniform float uAberration;  // 0 = off
uniform float uFlash;       // 0..1 red flash
uniform vec2 uAspect;       // (width/height, 1)
uniform int uWaveCount;
uniform vec4 uWaves[MAX_WAVES];  // xy center (uv), z radius (height units), w strength
out vec4 fragColor;

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

vec3 aces(vec3 x)
{
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main()
{
    vec2 uv = vUv;

    // Shockwaves push pixels outward along a thin expanding ring.
    for (int i = 0; i < MAX_WAVES; ++i) {
        if (i >= uWaveCount)
            break;
        vec2 d = (uv - uWaves[i].xy) * uAspect;
        float dist = length(d);
        float ring = exp(-pow((dist - uWaves[i].z) * 40.0, 2.0));
        if (dist > 1e-4)
            uv -= (d / dist) / uAspect * ring * uWaves[i].w * 0.018;
    }

    // Chromatic aberration grows toward the screen edges.
    vec2 offset = (uv - 0.5) * uAberration;
    vec3 c;
    c.r = texture(uScene, uv + offset).r;
    c.g = texture(uScene, uv).g;
    c.b = texture(uScene, uv - offset).b;

    c += texture(uBloom, uv).rgb * 0.9;
    c += uFlash * vec3(1.2, 0.15, 0.1);

    c = aces(c * 1.2);
    c = pow(c, vec3(1.0 / 2.2));

    float vignette = smoothstep(0.35, 1.0, length((vUv - 0.5) * vec2(1.0, 0.85)) * 1.45);
    c *= 1.0 - 0.45 * vignette;
    c += (hash(gl_FragCoord.xy + fract(uTime) * 100.0) - 0.5) * 0.025;

    fragColor = vec4(c, 1.0);
}
`;

// Background: a full-screen triangle with a vertical gradient and a few
// twinkling stars. Needs no vertex data.
export const backgroundVertex = head + `
out vec2 vUv;
void main()
{
    vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    vUv = p;
    gl_Position = vec4(p * 2.0 - 1.0, 1.0, 1.0);
}
`;

export const backgroundFragment = head + `
in vec2 vUv;
uniform float uTime;
out vec4 fragColor;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

void main()
{
    vec3 top = vec3(0.02, 0.03, 0.08);
    vec3 bottom = vec3(0.10, 0.06, 0.16);
    vec3 c = pow(mix(bottom, top, clamp(vUv.y, 0.0, 1.0)), vec3(2.2));  // to linear

    vec2 cell = floor(gl_FragCoord.xy / 3.0);
    float h = hash(cell);
    float twinkle = 0.5 + 0.5 * sin(uTime * 2.0 + h * 100.0);
    c += vec3(step(0.997, h) * twinkle * 2.5);  // HDR, so stars bloom
    fragColor = vec4(c, 1.0);
}
`;
