// WebGL2 port of the desktop Renderer (src/Renderer.cpp): shadow-map pass,
// then background + lit scene into a multisampled HDR buffer, then bloom
// (bright pass + blur), then the composite pass onto the canvas.

import * as S from './shaders.js';
import { lookAt, ortho, multiply, normalize, normalMatrix } from './math.js';

export const MAX_POINT_LIGHTS = 8;
export const MAX_SHOCKWAVES = 4;
export const Material = {
  Plain: 0, Block: 1, Floor: 2, Metal: 3,
  // Brick faces, in MaterialAssets::Texture order.
  BrickGlass: 4, BrickWood: 5, BrickStone: 6, BrickMetal: 7, BrickIce: 8, BrickExplosive: 9, BrickGold: 10,
};
export const Shape = { Cube: 0, Sphere: 1 };

const SHADOW_MAP_SIZE = 2048;
const BLOOM_BLUR_PASSES = 2;  // each pass = horizontal + vertical
const SUN_DIRECTION = normalize([-0.35, -0.45, -0.82]);
const SUN_COLOR = [1.15, 1.05, 0.95];

function compile(gl, type, source, name) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
    throw new Error(`${name} shader error: ${gl.getShaderInfoLog(shader)}`);
  return shader;
}

function program(gl, vertex, fragment, name) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vertex, name));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fragment, name));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS))
    throw new Error(`${name} link error: ${gl.getProgramInfoLog(p)}`);
  // Look up every active uniform once.
  const u = {};
  const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; ++i) {
    const info = gl.getActiveUniform(p, i);
    const key = info.name.replace(/\[0\]$/, '');
    u[key] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}

export class Renderer {
  // assets: { textures: {brick, floor, metal, bricks[]} as {size, data}, meshes: {cube, sphere} Float32Arrays }
  constructor(canvas, assets) {
    const gl = canvas.getContext('webgl2', {
      antialias: false, alpha: false, depth: false, stencil: false,
      preserveDrawingBuffer: false, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL 2 is not available in this browser.');
    this.gl = gl;

    // Float render targets give real HDR (bright values bloom). Without the
    // extension fall back to 8-bit buffers: it still runs, just flatter.
    this.hdr = !!gl.getExtension('EXT_color_buffer_float');
    this.hdrFormat = this.hdr ? gl.RGBA16F : gl.RGBA8;
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.samples = this.hdr ? Math.min(4, gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES)?.[0] ?? 0)
                            : Math.min(4, gl.getParameter(gl.MAX_SAMPLES));

    this.scene = program(gl, S.sceneVertex, S.sceneFragment, 'Scene');
    this.depth = program(gl, S.depthVertex, S.depthFragment, 'Depth');
    this.background = program(gl, S.backgroundVertex, S.backgroundFragment, 'Background');
    this.bright = program(gl, S.fullscreenVertex, S.brightPassFragment, 'Bright pass');
    this.blur = program(gl, S.fullscreenVertex, S.blurFragment, 'Blur');
    this.composite = program(gl, S.fullscreenVertex, S.compositeFragment, 'Composite');

    this.emptyVao = gl.createVertexArray();
    this.meshes = [this.uploadMesh(assets.meshes.cube), this.uploadMesh(assets.meshes.sphere)];

    const white = { size: 4, data: new Uint8Array(4 * 4 * 4).fill(255) };
    this.textures = [white, assets.textures.brick, assets.textures.floor, assets.textures.metal, ...assets.textures.bricks]
      .map((t) => this.makeTexture(t));

    this.createShadowMap();
    this.bufferW = 0;
    this.bufferH = 0;

    // Scratch arrays for uniform uploads.
    this.lightPos = new Float32Array(MAX_POINT_LIGHTS * 3);
    this.lightColor = new Float32Array(MAX_POINT_LIGHTS * 3);
    this.lightRadius = new Float32Array(MAX_POINT_LIGHTS);
    this.waves = new Float32Array(MAX_SHOCKWAVES * 4);
  }

  uploadMesh(vertices) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    const stride = 8 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 24);
    gl.bindVertexArray(null);
    return { vao, count: vertices.length / 8 };
  }

  makeTexture({ size, data }) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (this.aniso)
      gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    return tex;
  }

  createShadowMap() {
    const gl = this.gl;
    this.shadowTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    // Hardware depth comparison, so sampler2DShadow returns filtered visibility.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);

    this.shadowFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      console.warn('Shadow framebuffer is incomplete; shadows will be missing');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  colorTarget(w, h) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, this.hdrFormat, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { fbo, tex, w, h };
  }

  ensureBuffers(w, h) {
    if (this.bufferW === w && this.bufferH === h) return;
    const gl = this.gl;
    this.releaseBuffers();
    this.bufferW = w;
    this.bufferH = h;

    // Multisampled scene buffer: color + depth renderbuffers.
    this.msaaFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.msaaFbo);
    this.msaaColor = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.msaaColor);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, this.hdrFormat, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.msaaColor);
    this.msaaDepth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.msaaDepth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.DEPTH_COMPONENT24, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.msaaDepth);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      console.warn('Scene framebuffer is incomplete');

    this.hdrTarget = this.colorTarget(w, h);
    const hw = Math.max(1, w >> 1), hh = Math.max(1, h >> 1);
    this.bloom = [this.colorTarget(hw, hh), this.colorTarget(hw, hh)];
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  releaseBuffers() {
    const gl = this.gl;
    if (!this.msaaFbo) return;
    gl.deleteFramebuffer(this.msaaFbo);
    gl.deleteRenderbuffer(this.msaaColor);
    gl.deleteRenderbuffer(this.msaaDepth);
    for (const t of [this.hdrTarget, ...this.bloom]) {
      gl.deleteFramebuffer(t.fbo);
      gl.deleteTexture(t.tex);
    }
    this.msaaFbo = null;
  }

  drawFullscreen() {
    const gl = this.gl;
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // frame: { view, projection, cameraPosition, time, items, lights, post }
  render(frame, width, height) {
    if (width <= 0 || height <= 0) return;
    const gl = this.gl;

    // The sun looks at the middle of the field from far away; an orthographic
    // box just big enough for the field keeps shadow texels small.
    const lightView = lookAt(SUN_DIRECTION.map((v) => -v * 30), [0, 0, 0], [0, 1, 0]);
    const lightViewProj = multiply(ortho(-11, 11, -11, 11, 1, 60), lightView);

    this.renderShadowPass(frame, lightViewProj);

    this.ensureBuffers(width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.msaaFbo);
    gl.viewport(0, 0, width, height);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.renderBackground(frame);
    this.renderScene(frame, lightViewProj);

    // Resolve the multisampled scene into a texture the post passes can read.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.msaaFbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.hdrTarget.fbo);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);

    this.renderBloom(frame);
    this.renderComposite(frame, width, height);
  }

  renderShadowPass(frame, lightViewProj) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
    gl.viewport(0, 0, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.CULL_FACE);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(2, 4);

    const { p, u } = this.depth;
    gl.useProgram(p);
    for (const item of frame.items) {
      if (item.castsShadow === false) continue;
      gl.uniformMatrix4fv(u.uLightMvp, false, multiply(lightViewProj, item.model));
      const mesh = this.meshes[item.shape];
      gl.bindVertexArray(mesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);
  }

  renderBackground(frame) {
    const gl = this.gl;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(this.background.p);
    gl.uniform1f(this.background.u.uTime, frame.time);
    this.drawFullscreen();
  }

  renderScene(frame, lightViewProj) {
    const gl = this.gl;
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);

    const { p, u } = this.scene;
    gl.useProgram(p);
    gl.uniformMatrix4fv(u.uView, false, frame.view);
    gl.uniformMatrix4fv(u.uProj, false, frame.projection);
    gl.uniform3fv(u.uCameraPos, frame.cameraPosition);
    gl.uniformMatrix4fv(u.uLightViewProj, false, lightViewProj);
    gl.uniform3fv(u.uLightDir, SUN_DIRECTION);
    gl.uniform3fv(u.uLightColor, SUN_COLOR);
    gl.uniform1i(u.uAlbedo, 0);
    gl.uniform1i(u.uShadowMap, 1);
    gl.uniform1f(u.uTime, frame.time);

    const lightCount = Math.min(frame.lights.length, MAX_POINT_LIGHTS);
    for (let i = 0; i < lightCount; ++i) {
      const l = frame.lights[i];
      this.lightPos.set(l.position, i * 3);
      this.lightColor.set(l.color, i * 3);
      this.lightRadius[i] = l.radius;
    }
    gl.uniform1i(u.uPointCount, lightCount);
    gl.uniform3fv(u.uPointPos, this.lightPos);
    gl.uniform3fv(u.uPointColor, this.lightColor);
    gl.uniform1fv(u.uPointRadius, this.lightRadius);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.activeTexture(gl.TEXTURE0);

    this.drawItems(frame, false);

    // See-through items go last, over everything solid. They don't write
    // depth, so overlapping smoke and shards don't cut holes in each other.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    this.drawItems(frame, true);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.DEPTH_TEST);
  }

  drawItems(frame, blended) {
    const gl = this.gl;
    const { u } = this.scene;
    let bound = -1;
    let boundShape = -1;
    for (const item of frame.items) {
      if ((item.opacity < 1) !== blended) continue;
      if (item.material !== bound) {
        gl.bindTexture(gl.TEXTURE_2D, this.textures[item.material]);
        bound = item.material;
      }
      gl.uniformMatrix4fv(u.uModel, false, item.model);
      gl.uniformMatrix3fv(u.uNormalMat, false, normalMatrix(item.model));
      gl.uniform3fv(u.uColor, item.color);
      gl.uniform1f(u.uShininess, item.shininess);
      gl.uniform1f(u.uEmissive, item.emissive);
      gl.uniform2fv(u.uUvScale, item.uvScale);
      gl.uniform1i(u.uEffect, item.energy ? 1 : 0);
      gl.uniform1f(u.uFlash, item.flash);
      gl.uniform1f(u.uOpacity, item.opacity);
      gl.uniform1f(u.uReflect, item.reflect);
      gl.uniform1f(u.uMetallic, item.metallic);
      gl.uniform1f(u.uDamage, item.damage);
      gl.uniform1f(u.uBurn, item.burn);
      gl.uniform1f(u.uSoft, item.soft ? 1 : 0);
      gl.uniform1f(u.uSeed, item.seed);
      const mesh = this.meshes[item.shape];
      if (item.shape !== boundShape) {
        gl.bindVertexArray(mesh.vao);
        boundShape = item.shape;
      }
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    }
  }

  renderBloom(frame) {
    const gl = this.gl;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    const [b0, b1] = this.bloom;
    gl.viewport(0, 0, b0.w, b0.h);
    gl.activeTexture(gl.TEXTURE0);

    // Bright pass, downsampled to half size.
    gl.bindFramebuffer(gl.FRAMEBUFFER, b0.fbo);
    gl.useProgram(this.bright.p);
    gl.uniform1i(this.bright.u.uSource, 0);
    gl.uniform1f(this.bright.u.uThreshold, frame.post.bloomThreshold);
    gl.bindTexture(gl.TEXTURE_2D, this.hdrTarget.tex);
    this.drawFullscreen();

    // Ping-pong blur: 0 -> 1 horizontally, 1 -> 0 vertically.
    gl.useProgram(this.blur.p);
    gl.uniform1i(this.blur.u.uSource, 0);
    for (let pass = 0; pass < BLOOM_BLUR_PASSES; ++pass) {
      const spread = 1 + pass;
      gl.bindFramebuffer(gl.FRAMEBUFFER, b1.fbo);
      gl.uniform2f(this.blur.u.uDirection, spread, 0);
      gl.bindTexture(gl.TEXTURE_2D, b0.tex);
      this.drawFullscreen();

      gl.bindFramebuffer(gl.FRAMEBUFFER, b0.fbo);
      gl.uniform2f(this.blur.u.uDirection, 0, spread);
      gl.bindTexture(gl.TEXTURE_2D, b1.tex);
      this.drawFullscreen();
    }
  }

  renderComposite(frame, width, height) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);

    const { p, u } = this.composite;
    gl.useProgram(p);
    gl.uniform1i(u.uScene, 0);
    gl.uniform1i(u.uBloom, 1);
    gl.uniform1f(u.uTime, frame.time);
    gl.uniform1f(u.uAberration, frame.post.aberration);
    gl.uniform1f(u.uFlash, frame.post.flash);
    gl.uniform2f(u.uAspect, width / Math.max(1, height), 1);

    const waves = frame.post.shockwaves;
    const waveCount = Math.min(waves.length, MAX_SHOCKWAVES);
    this.waves.fill(0);
    for (let i = 0; i < waveCount; ++i) {
      const w = waves[i];
      this.waves.set([w.center[0], w.center[1], w.radius, w.strength], i * 4);
    }
    gl.uniform1i(u.uWaveCount, waveCount);
    gl.uniform4fv(u.uWaves, this.waves);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bloom[0].tex);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.hdrTarget.tex);
    this.drawFullscreen();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
  }
}
