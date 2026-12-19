// Draws Ultron's core in real 3D on the graphics card (WebGL 2): a molten ball with metal
// rings around it, dots that are little spheres lit by the core, threads, dust and a stage,
// all with perspective and depth, so what is behind is hidden, dimmer and smaller.
// One renderer serves every brain in the window: it draws a scene off screen and the caller
// copies the picture onto its own canvas. Without a graphics card UltronGL.ready() is false
// and brain.js and mind.js fall back to the flat drawing they had before.
(function () {
  'use strict';
  const S = window.UltronSpace;

  const HEAD = `#version 300 es
precision highp float;
uniform mat3 uTurn;   // the view's rotation (with a part's own spin)
uniform vec4 uCam;    // eye distance, x scale, y scale, device pixels per CSS pixel
uniform vec2 uMid;    // where the core sits on the picture
uniform float uTime;
vec4 place(vec3 v) {
  float w = uCam.x - v.z;
  return vec4(v.x * uCam.y + uMid.x * w, v.y * uCam.z + uMid.y * w, ((w - 0.2) / 11.8 * 2.0 - 1.0) * w, w);
}
float nearness(float z) { return smoothstep(-1.4, 1.2, z); }
`;

  // Soft points of light. Far ones are smaller, dimmer and darker in color.
  const DUST_V = `${HEAD}
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aColor;
layout(location=2) in vec4 aLook; // size, light, phase, drift
uniform float uSize;
out vec3 vLight;
void main() {
  float f = aLook.z * 6.2832;
  vec3 p = aPos + aLook.w * vec3(sin(uTime * 0.31 + f), sin(uTime * 0.27 + f * 1.7), cos(uTime * 0.23 + f * 2.3));
  vec3 v = uTurn * p;
  gl_Position = place(v);
  float n = nearness(v.z);
  float size = aLook.x * uCam.x / gl_Position.w * uSize * uCam.w;
  float shown = max(size, 0.9); // a point smaller than a pixel keeps its size and loses light, so it never flickers
  float thin = size / shown;
  gl_PointSize = shown * 2.6;
  float twinkle = 0.78 + 0.22 * sin(uTime * (0.6 + aLook.z * 1.6) + f);
  vLight = mix(aColor * vec3(0.6, 0.34, 0.5), aColor, n) * aLook.y * mix(0.13, 1.25, n) * thin * thin * twinkle;
}`;
  const DUST_F = `#version 300 es
precision highp float;
in vec3 vLight;
out vec4 o;
void main() {
  float a = max(0.0, 1.0 - length(gl_PointCoord * 2.0 - 1.0));
  o = vec4(vLight * a * a * 1.6, 0.0);
}`;

  // Dots of data: little spheres, lit from the core's side.
  const ORB_V = `${HEAD}
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aColor;
layout(location=2) in vec4 aLook;  // radius, glow, phase, whiteness
layout(location=3) in float aState; // 1 lit by a search, 0 as usual, -1 not a match
uniform float uSize;
uniform float uHalo;  // 0 draws the spheres, 1 their glow
out vec3 vColor;
out vec3 vView;
out vec4 vLook;
void main() {
  vec3 v = uTurn * aPos;
  gl_Position = place(v);
  float lit = max(aState, 0.0);
  float out_ = max(-aState, 0.0);
  float r = max(aLook.x * uCam.x / gl_Position.w * uSize * uCam.w * (1.0 + lit * 0.45), 0.8 * uCam.w);
  if (uHalo > 0.5) {
    if (aLook.y <= 0.0 && lit <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = r * 2.0 * 4.6;
  } else {
    gl_PointSize = r * 2.0 + 2.0;
  }
  vLook = vec4(r, (aLook.y + lit * 1.1) * mix(0.35, 1.1, nearness(v.z)) * (1.0 - out_ * 0.94), aLook.w, 1.0 - out_ * 0.86);
  vColor = aColor;
  vView = v;
}`;
  const ORB_F = `#version 300 es
precision highp float;
in vec3 vColor;
in vec3 vView;
in vec4 vLook;
uniform float uHalo;
uniform float uGlow;
out vec4 o;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float d = length(q);
  if (uHalo > 0.5) {
    float a = max(0.0, 1.0 - d);
    o = vec4(vColor * vLook.y * a * a * a * 0.9, 0.0);
    return;
  }
  float r = vLook.x;
  float edge = clamp((1.0 - d) * (r + 1.0) , 0.0, 1.0);
  if (edge <= 0.0) discard;
  vec2 s = q * (r + 1.0) / r;
  float z2 = max(0.0, 1.0 - dot(s, s));
  vec3 N = normalize(vec3(s.x, -s.y, sqrt(z2) + 0.001));
  vec3 L = normalize(-vView);
  float away = dot(vView, vView);
  float lamp = (dot(N, L) * 0.5 + 0.5);
  lamp = lamp * lamp * lamp * (2.3 + uGlow) / (0.5 + away * 0.8);
  vec3 K = normalize(vec3(-0.5, 0.75, 0.65));
  float key = max(dot(N, K), 0.0);
  float shine = pow(max(dot(N, normalize(K + vec3(0.0, 0.0, 1.0))), 0.0), 40.0);
  float rim = pow(1.0 - N.z, 3.0);
  vec3 body = mix(vColor, vec3(1.0, 0.9, 0.92), vLook.z);
  vec3 c = body * (0.09 + key * 0.42) + body * vec3(1.0, 0.8, 0.78) * lamp + vColor * rim * 0.3 + vec3(shine * 0.55);
  float near = smoothstep(-1.4, 1.2, vView.z);
  c *= mix(0.34, 1.08, near) * vLook.w;
  o = vec4(c, 1.0) * edge;
}`;

  // Threads: 1-pixel lines of light.
  const LINE_V = `${HEAD}
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 aColor;
out vec3 vLight;
void main() {
  vec3 v = uTurn * aPos;
  gl_Position = place(v);
  vLight = aColor.rgb * aColor.a * mix(0.14, 1.2, nearness(v.z));
}`;
  const LINE_F = `#version 300 es
precision highp float;
in vec3 vLight;
uniform float uGain;
out vec4 o;
void main() { o = vec4(vLight * uGain, 0.0); }`;

  // A square that faces sir, for the core and its glow.
  const FACE_V = `${HEAD}
layout(location=0) in vec2 aAt;
uniform float uReach;
out vec2 vRay;
void main() {
  vRay = aAt * uReach / uCam.x;
  gl_Position = vec4(aAt.x * uReach / uCam.x * uCam.y + uMid.x, aAt.y * uReach / uCam.x * uCam.z + uMid.y, 0.0, 1.0);
}`;
  const GLOW_F = `#version 300 es
precision highp float;
in vec2 vRay;
uniform vec4 uCam;
uniform float uRadius;
uniform float uPower;
out vec4 o;
void main() {
  float b = length(vRay) * uCam.x / uRadius; // how many core radiuses off centre
  float a = max(0.0, 1.0 - b / 5.2);
  vec3 c = vec3(1.0, 0.34, 0.36) * 0.34 * exp(-max(b - 1.0, 0.0) * 1.35) + vec3(0.9, 0.08, 0.2) * 0.12 * a * a;
  o = vec4(c * uPower, 0.0);
}`;

  // The core: a real ball (each pixel's line of sight is met with the sphere), its molten
  // surface turns with the view, with a hot heart, a dark crust, a glowing rim and a highlight.
  const CORE_F = `#version 300 es
precision highp float;
in vec2 vRay;
uniform mat3 uTurn;
uniform vec4 uCam;
uniform float uTime;
uniform float uRadius;
uniform float uHeat;
uniform float uPower;
out vec4 o;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float a = 0.5; float s = 0.0; for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s; }
void main() {
  vec3 eye = vec3(0.0, 0.0, uCam.x);
  vec3 dir = normalize(vec3(vRay, -1.0));
  float b = dot(eye, dir);
  float h = b * b - dot(eye, eye) + uRadius * uRadius;
  float soft = fwidth(h);
  if (h < 0.0) discard;
  float edge = clamp(h / max(soft * 1.5, 1e-5), 0.0, 1.0);
  vec3 P = eye + dir * (-b - sqrt(h));
  vec3 N = P / uRadius;
  vec3 E = -dir;
  vec3 Q = transpose(uTurn) * N; // the same spot on the turning ball
  float t = uTime * (0.05 + uHeat * 0.12);
  float swirl = fbm(Q * 2.1 + vec3(0.0, t, 0.0));
  float ridge = 1.0 - abs(2.0 * fbm(Q * 3.0 + swirl * 1.8 + vec3(t, 0.0, -t)) - 1.0);
  float vein = pow(clamp(ridge, 0.0, 1.0), 10.0 - uHeat * 4.5);
  float plate = smoothstep(0.28, 0.72, swirl);
  float face = max(dot(N, E), 0.0);
  vec3 crust = mix(vec3(0.085, 0.002, 0.012), vec3(0.6, 0.02, 0.05), plate);
  vec3 hot = mix(vec3(1.0, 0.16, 0.1), vec3(1.0, 0.72, 0.52), vein);
  vec3 c = crust * (0.4 + 0.8 * face) + hot * vein * (2.5 + uHeat * 2.2);
  c += vec3(1.0, 0.34, 0.26) * pow(face, 4.0) * (0.3 + uHeat * 0.5);          // light from inside
  c += vec3(1.0, 0.16, 0.24) * pow(1.0 - face, 2.8) * 1.35;                   // the rim
  vec3 K = normalize(vec3(-0.52, 0.72, 0.62));
  vec3 H = normalize(K + E);
  float g = max(dot(N, H), 0.0);
  c += vec3(1.0, 0.92, 0.92) * (pow(g, 260.0) * 1.6 + pow(g, 22.0) * 0.13);   // a glassy highlight
  c *= uPower;
  float w = uCam.x - P.z;
  gl_FragDepth = clamp((w - 0.2) / 11.8, 0.0, 1.0);
  o = vec4(c, 1.0) * edge;
}`;

  // The metal rings: solid bands, lit by the core from inside and a lamp from above.
  const BAND_V = `${HEAD}
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aAt; // angle 0..1, across -1..1, side
out vec3 vView;
out vec3 vNormal;
out vec3 vAt;
void main() {
  vView = uTurn * aPos;
  vNormal = uTurn * aNormal;
  vAt = aAt;
  gl_Position = place(vView);
}`;
  const BAND_F = `#version 300 es
precision highp float;
in vec3 vView;
in vec3 vNormal;
in vec3 vAt;
uniform vec4 uCam;
uniform float uTime;
uniform float uHeat;
uniform float uMarks;
uniform vec3 uTint;
out vec4 o;
void main() {
  vec3 N = normalize(vNormal);
  vec3 E = normalize(vec3(0.0, 0.0, uCam.x) - vView);
  vec3 L = normalize(-vView);
  float away = dot(vView, vView);
  float core = max(dot(N, L), 0.0) / (0.35 + away * 1.6);
  float gloss = pow(max(dot(N, normalize(L + E)), 0.0), 18.0);
  vec3 K = normalize(vec3(-0.52, 0.78, 0.5));
  float key = max(dot(N, K), 0.0);
  float keyGloss = pow(max(dot(N, normalize(K + E)), 0.0), 34.0);
  float grain = 0.9 + 0.1 * sin(vAt.y * 22.0);
  vec3 c = vec3(0.2, 0.15, 0.17) * (0.12 + key * 1.0) * grain;
  c += vec3(0.95, 0.16, 0.15) * core * (0.5 + uHeat * 0.6) * grain;
  c += vec3(1.0, 0.42, 0.34) * gloss * 0.6 + vec3(1.0, 0.94, 0.98) * keyGloss * 0.95;
  c += vec3(0.9, 0.16, 0.24) * pow(1.0 - max(dot(N, E), 0.0), 3.0) * 0.28;
  // lit marks cut into the band, and a light that runs along it while Ultron works
  float a = abs(fract(vAt.x * uMarks) - 0.5);
  float flat_ = step(vAt.z, 1.5); // the two broad faces, not the thin edges
  float mark = (1.0 - smoothstep(0.045, 0.045 + fwidth(vAt.x * uMarks) * 1.5, a)) * (1.0 - smoothstep(0.5, 0.62, abs(vAt.y))) * flat_;
  float groove = (1.0 - smoothstep(0.05, 0.05 + fwidth(vAt.y) * 1.5, abs(abs(vAt.y) - 0.8))) * flat_;
  float run = pow(1.0 - abs(fract(vAt.x * 2.0 - uTime * (0.08 + uHeat * 0.55)) * 2.0 - 1.0), 9.0);
  c += uTint * (mark * (0.35 + run * (1.6 + uHeat * 3.0)) + groove * (0.16 + run * (0.5 + uHeat * 1.6)));
  c *= mix(0.4, 1.1, smoothstep(-0.8, 0.7, vView.z));
  o = vec4(c, 1.0);
}`;

  // The stage under the core: rings and marks on a floor, seen in perspective.
  const STAGE_V = `${HEAD}
layout(location=0) in vec2 aAt;
uniform float uFloor;
uniform float uReach;
out vec2 vAt;
void main() {
  vAt = aAt * uReach;
  gl_Position = place(uTurn * vec3(vAt.x, uFloor, vAt.y));
}`;
  const STAGE_F = `#version 300 es
precision highp float;
in vec2 vAt;
uniform float uTime;
uniform float uReach;
uniform float uGain;
uniform float uListen;
uniform float uPower;
out vec4 o;
float line(float r, float at, float wide) { float f = fwidth(r); return 1.0 - smoothstep(wide, wide + f * 1.5, abs(r - at)); }
void main() {
  float r = length(vAt);
  float far = 1.0 - smoothstep(uReach * 0.55, uReach, r);
  float a = atan(vAt.y, vAt.x) / 6.28318;
  float rings = line(r, 0.48, 0.002) * 0.7 + line(r, 0.86, 0.003) + line(r, 1.2, 0.002) * 0.55;
  float m = abs(fract(a * 72.0 + uTime * 0.02) - 0.5);
  float marks = (1.0 - smoothstep(0.06, 0.06 + fwidth(a * 72.0) * 1.5, m)) * step(0.89, r) * step(r, 0.935 + 0.045 * step(0.5, fract(a * 12.0)));
  float arc = line(r, 1.05, 0.006) * step(0.62, fract(a * 3.0 - uTime * 0.03));
  vec3 c = vec3(1.0, 0.2, 0.29) * (rings * 0.4 + marks * 0.5 + arc * 0.7);
  c += vec3(1.0, 0.22, 0.28) * exp(-r * 2.4) * 0.5 * uPower; // the core's light on the floor
  for (int k = 0; k < 3; k++) {
    float p = fract(uTime * 0.6 + float(k) / 3.0);
    c += vec3(1.0, 0.5, 0.56) * line(r, 0.15 + p * 1.7, 0.012) * (1.0 - p) * uListen;
  }
  o = vec4(c * far * uGain, 0.0);
}`;

  // Glow: the bright parts are blurred at smaller and smaller sizes and added back.
  const QUAD_V = `#version 300 es
precision highp float;
layout(location=0) in vec2 aAt;
out vec2 vUv;
void main() { vUv = aAt * 0.5 + 0.5; gl_Position = vec4(aAt, 0.0, 1.0); }`;
  const DOWN_F = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uPic;
uniform vec2 uStep;
out vec4 o;
void main() {
  vec4 s = texture(uPic, vUv) * 4.0;
  s += texture(uPic, vUv + uStep * vec2(-1, -1)) + texture(uPic, vUv + uStep * vec2(1, -1)) + texture(uPic, vUv + uStep * vec2(-1, 1)) + texture(uPic, vUv + uStep * vec2(1, 1));
  o = min(s / 8.0, vec4(12.0));
}`;
  const UP_F = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uPic;
uniform vec2 uStep;
uniform float uGain;
out vec4 o;
void main() {
  vec4 s = (texture(uPic, vUv + uStep * vec2(-1, 0)) + texture(uPic, vUv + uStep * vec2(1, 0)) + texture(uPic, vUv + uStep * vec2(0, -1)) + texture(uPic, vUv + uStep * vec2(0, 1))) * 2.0;
  s += texture(uPic, vUv + uStep * vec2(-1, -1)) + texture(uPic, vUv + uStep * vec2(1, -1)) + texture(uPic, vUv + uStep * vec2(-1, 1)) + texture(uPic, vUv + uStep * vec2(1, 1));
  o = s / 12.0 * uGain;
}`;
  const LAST_F = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uPic;
uniform sampler2D uGlowPic;
uniform float uBloom;
uniform float uFade;
uniform float uRage;  // 0 as drawn, 1 HACK MODE: every color burns down to red
out vec4 o;
void main() {
  vec4 p = texture(uPic, vUv);
  vec3 c = p.rgb + texture(uGlowPic, vUv).rgb * uBloom;
  float m = max(c.r, max(c.g, c.b));
  float t = 1.0 - exp(-m * 1.25);
  c = mix(c / max(m, 1e-4) * t, vec3(t), smoothstep(1.1, 4.6, m) * 0.86); // keeps its color as it brightens; only the hottest parts go white
  float hot = max(c.r, max(c.g, c.b));
  c = mix(c, vec3(hot, min(c.r, c.g) * 0.42, min(c.r, c.b) * 0.34) * vec3(1.06, 1.0, 1.0), uRage);
  c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0; // hides banding in dark glows
  c = clamp(c, 0.0, 1.0);
  float a = clamp(max(p.a, max(c.r, max(c.g, c.b))), 0.0, 1.0);
  o = vec4(c, a) * uFade;
}`;

  // A ring with a square cross-section: radius a, t thick, h half as wide.
  function bandMesh(a, t, h, n = 112) {
    const v = [];
    const at = (i, r, y, nx, ny, across, side) => {
      const u = i / n; const c = Math.cos(u * Math.PI * 2); const s = Math.sin(u * Math.PI * 2);
      return [c * r, y, s * r, c * nx, ny, s * nx, u, across, side];
    };
    const face = (i, p, q) => {
      const A = at(i, ...p); const B = at(i + 1, ...p); const C = at(i, ...q); const D = at(i + 1, ...q);
      v.push(...A, ...C, ...B, ...B, ...C, ...D);
    };
    for (let i = 0; i < n; i += 1) {
      face(i, [a, -h, -1, 0, -1, 0], [a, h, -1, 0, 1, 0]); // inside
      face(i, [a + t, -h, 1, 0, -1, 1], [a + t, h, 1, 0, 1, 1]); // outside
      face(i, [a, h, 0, 1, 1, 2], [a + t, h, 0, 1, 1, 2]);
      face(i, [a, -h, 0, -1, -1, 2], [a + t, -h, 0, -1, -1, 2]);
    }
    return new Float32Array(v);
  }

  let gl = null;
  let dead = false; // tried and there is no usable graphics card
  let lost = false;
  let canvas = null;
  let P = null;
  let square = null;
  let maxSamples = 4;
  let making = null; // the programs the card is still compiling
  const bands = new Map();
  const targets = new Map(); // size -> its off-screen pictures
  const scenes = new Set();
  const listeners = new Set();

  // The card's programs. Compiling them takes it up to a second, so they are all handed over first
  // and nobody waits: meanwhile pending() is true, and onChange says when the card is ready.
  const SOURCES = {
    dust: [DUST_V, DUST_F], orb: [ORB_V, ORB_F], line: [LINE_V, LINE_F], glow: [FACE_V, GLOW_F], core: [FACE_V, CORE_F],
    band: [BAND_V, BAND_F], stage: [STAGE_V, STAGE_F], down: [QUAD_V, DOWN_F], up: [QUAD_V, UP_F], last: [QUAD_V, LAST_F],
  };
  function handOver() {
    return Object.entries(SOURCES).map(([name, sources]) => {
      const p = gl.createProgram();
      const shaders = sources.map((src, i) => {
        const s = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        gl.attachShader(p, s);
        return s;
      });
      gl.linkProgram(p);
      return { name, p, shaders };
    });
  }
  function collect(list) {
    const out = {};
    for (const { name, p, shaders } of list) {
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(shaders.map((s) => gl.getShaderInfoLog(s)).find(Boolean) || gl.getProgramInfoLog(p) || `no ${name} program`);
      const u = {};
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i += 1) {
        const { name: un } = gl.getActiveUniform(p, i);
        u[un] = gl.getUniformLocation(p, un);
      }
      out[name] = { p, u };
    }
    return out;
  }

  // A buffer with its layout: parts = [size, size, ...] floats per attribute.
  function mesh(data, parts, usage) {
    const vao = gl.createVertexArray();
    const buf = gl.createBuffer();
    const stride = parts.reduce((a, b) => a + b, 0);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage || gl.STATIC_DRAW);
    let off = 0;
    parts.forEach((n, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride * 4, off * 4);
      off += n;
    });
    gl.bindVertexArray(null);
    return { vao, buf, count: data.length / stride };
  }

  const tell = () => { for (const f of [...listeners]) f(); };
  function giveUp(e) {
    dead = true; gl = null; making = null; P = null; square = null;
    targets.clear(); bands.clear(); maxSamples = 4;
    console.info(`Ultron draws its core flat: ${e.message}`);
  }

  // Everything the card needs, then the scenes that were waiting for it.
  function setup() {
    gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('EXT_color_buffer_half_float');
    const side = gl.getExtension('KHR_parallel_shader_compile'); // without it the card is asked once, and waited for
    const mine = making = handOver();
    const look = () => {
      if (making !== mine) return; // lost meanwhile
      if (side && !gl.isContextLost() && !mine.every((m) => gl.getProgramParameter(m.p, side.COMPLETION_STATUS_KHR))) { setTimeout(look, 12); return; }
      try {
        P = collect(mine);
        for (const m of mine) for (const s of m.shaders) gl.deleteShader(s);
        maxSamples = Math.max(1, Math.min(4, Number(gl.getParameter(gl.MAX_SAMPLES)) || 1));
        square = mesh(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), [2]);
        bands.clear();
        targets.clear();
        making = null;
        for (const s of scenes) s.upload();
      } catch (e) { giveUp(e); }
      tell();
    };
    setTimeout(look, 0);
  }

  // Is the graphics card ready to draw? False with pending() true means "in a moment"; false
  // without it means there is none worth using, and the flat drawing stays.
  const ready = () => Boolean(gl) && !dead && !lost && !making;
  const pending = () => !dead && (!gl || Boolean(making)) && !lost;

  // Wakes the card up (brain.js calls this once, after the window has painted).
  function start() {
    if (gl || dead) return;
    try {
      canvas = document.createElement('canvas');
      canvas.width = 64; canvas.height = 64;
      gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: true });
      if (!gl) throw new Error('no WebGL 2');
      setup();
      canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; making = null; targets.clear(); tell(); });
      canvas.addEventListener('webglcontextrestored', () => {
        lost = false;
        try { setup(); } catch (e) { giveUp(e); tell(); }
      });
    } catch (e) { giveUp(e); tell(); }
  }

  function picture(w, h, filter) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, P.format, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h };
  }

  function dropTarget(T) {
    if (!T) return;
    for (const x of [T.main, ...(T.steps || [])]) if (x) { gl.deleteTexture(x.tex); gl.deleteFramebuffer(x.fb); }
    if (T.color) gl.deleteRenderbuffer(T.color);
    if (T.depth) gl.deleteRenderbuffer(T.depth);
    if (T.fb) gl.deleteFramebuffer(T.fb);
  }

  // Off-screen pictures for one size, kept while in use (the six newest sizes).
  function target(w, h) {
    const key = `${w}x${h}`;
    const have = targets.get(key);
    if (have) { targets.delete(key); targets.set(key, have); return have; }
    if (!P.format) {
      P.format = gl.RGBA16F; // bright parts keep their brightness, for the glow
      const t = picture(4, 4, gl.LINEAR);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) P.format = gl.RGBA8;
      gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb);
    }
    const samples = maxSamples;
    const T = { fb: gl.createFramebuffer(), color: gl.createRenderbuffer(), depth: gl.createRenderbuffer(), main: picture(w, h, gl.LINEAR), steps: [] };
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.fb);
    gl.bindRenderbuffer(gl.RENDERBUFFER, T.color);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, P.format, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, T.color);
    gl.bindRenderbuffer(gl.RENDERBUFFER, T.depth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, T.depth);
    for (let i = 1, x = w, y = h; i <= 5; i += 1) {
      x = Math.max(1, x >> 1); y = Math.max(1, y >> 1);
      if (Math.min(x, y) < 4 && i > 1) break;
      T.steps.push(picture(x, y, gl.LINEAR));
    }
    targets.set(key, T);
    for (const [k, old] of targets) {
      if (targets.size <= 6) break;
      dropTarget(old); targets.delete(k);
    }
    return T;
  }

  // What to draw, uploaded once. dust: x y z r g b size light phase drift; orbs: x y z r g b
  // radius glow phase whiteness; lines: x y z r g b alpha, two points each.
  class Scene {
    constructor(parts) { this.parts = parts; scenes.add(this); if (gl && !lost && !making) this.upload(); }

    upload() {
      const { dust, orbs, lines } = this.parts;
      this.dust = dust?.length ? mesh(dust, [3, 3, 4]) : null;
      this.lines = lines?.length ? mesh(lines, [3, 4]) : null;
      this.orbs = orbs?.length ? mesh(orbs, [3, 3, 4]) : null;
      if (this.orbs) {
        this.state ||= new Float32Array(this.orbs.count);
        this.orbs.state = gl.createBuffer();
        gl.bindVertexArray(this.orbs.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.orbs.state);
        gl.bufferData(gl.ARRAY_BUFFER, this.state, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 0, 0);
        gl.bindVertexArray(null);
      }
    }

    // Which orbs a search lights (1) or dims (-1).
    light(state) {
      this.state = state;
      if (!gl || lost || !this.orbs) return; // uploaded with the rest once the card is ready
      gl.bindBuffer(gl.ARRAY_BUFFER, this.orbs.state);
      gl.bufferData(gl.ARRAY_BUFFER, state, gl.DYNAMIC_DRAW);
    }

    destroy() {
      scenes.delete(this);
      if (gl && !lost) for (const m of [this.dust, this.lines, this.orbs]) {
        if (!m) continue;
        gl.deleteBuffer(m.buf); gl.deleteVertexArray(m.vao);
        if (m.state) gl.deleteBuffer(m.state);
      }
      this.dust = null; this.lines = null; this.orbs = null;
    }
  }

  function use(prog, cam, turn) {
    gl.useProgram(prog.p);
    const { u } = prog;
    if (u.uTurn) gl.uniformMatrix3fv(u.uTurn, false, turn || cam.m);
    if (u.uCam) gl.uniform4f(u.uCam, cam.dist, cam.fx, cam.fy, cam.dpr);
    if (u.uMid) gl.uniform2f(u.uMid, cam.mx, cam.my);
    if (u.uTime) gl.uniform1f(u.uTime, cam.time);
    return u;
  }

  // Draws a scene for a w x h (CSS pixel) canvas and copies it there.
  // look: time, heat 0..1 (working hard), power (the core's brightness), listen 0..1, size (dots),
  // core (its radius), bands [{ a, t, h, axis, angle, marks, tint }], stage { floor, reach, gain }, fade.
  function paint(ctx, scene, view, w, h, dpr, look = {}) {
    if (!ready() || !ctx || typeof ctx.drawImage !== 'function' || !(w > 0) || !(h > 0)) return false;
    const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const W = Math.max(1, Math.round(w * ratio));
    const H = Math.max(1, Math.round(h * ratio));
    if (canvas.width < W || canvas.height < H) { canvas.width = Math.max(canvas.width, W); canvas.height = Math.max(canvas.height, H); }
    const T = target(W, H);
    const cam = {
      m: view.m, dist: view.dist, dpr: ratio, time: look.time || 0,
      fx: (2 * view.R * view.dist) / w, fy: (2 * view.R * view.dist) / h,
      mx: (2 * view.cx) / w - 1, my: 1 - (2 * view.cy) / h,
    };
    const heat = look.heat || 0;
    const power = look.power ?? 1;
    const coreR = look.core ?? 0.27;
    const size = look.size ?? 1;

    gl.bindFramebuffer(gl.FRAMEBUFFER, T.fb);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.CULL_FACE);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);

    let u;
    if (coreR > 0) {
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.bindVertexArray(square.vao);
      u = use(P.glow, cam);
      gl.uniform1f(u.uReach, coreR * 5.4); gl.uniform1f(u.uRadius, coreR); gl.uniform1f(u.uPower, power);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    // solid things, nearest wins
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (coreR > 0) {
      u = use(P.core, cam, S.combine(view.m, S.around([0.2, 1, 0.1], cam.time * (0.1 + heat * 0.25))));
      gl.uniform1f(u.uReach, coreR * 1.12); gl.uniform1f(u.uRadius, coreR); gl.uniform1f(u.uPower, power); gl.uniform1f(u.uHeat, heat);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    for (const b of look.bands || []) {
      const key = `${b.a},${b.t},${b.h}`;
      if (!bands.has(key)) bands.set(key, mesh(bandMesh(b.a, b.t, b.h), [3, 3, 3]));
      const m = bands.get(key);
      u = use(P.band, cam, S.combine(view.m, b.turn));
      gl.uniform1f(u.uHeat, heat); gl.uniform1f(u.uMarks, b.marks || 36); gl.uniform3f(u.uTint, ...(b.tint || [1, 0.16, 0.26]));
      gl.bindVertexArray(m.vao);
      gl.drawArrays(gl.TRIANGLES, 0, m.count);
    }
    if (scene.orbs) {
      u = use(P.orb, cam);
      gl.uniform1f(u.uSize, size); gl.uniform1f(u.uHalo, 0); gl.uniform1f(u.uGlow, power - 1);
      gl.bindVertexArray(scene.orbs.vao);
      gl.drawArrays(gl.POINTS, 0, scene.orbs.count);
    }

    // light: adds up, hidden behind solid things
    gl.depthMask(false);
    gl.blendFunc(gl.ONE, gl.ONE);
    if (look.stage) {
      u = use(P.stage, cam);
      gl.uniform1f(u.uFloor, look.stage.floor); gl.uniform1f(u.uReach, look.stage.reach); gl.uniform1f(u.uGain, look.stage.gain ?? 1);
      gl.uniform1f(u.uListen, look.listen || 0); gl.uniform1f(u.uPower, power);
      gl.bindVertexArray(square.vao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    if (scene.lines) {
      u = use(P.line, cam);
      gl.uniform1f(u.uGain, look.lines ?? 1);
      gl.bindVertexArray(scene.lines.vao);
      gl.drawArrays(gl.LINES, 0, scene.lines.count);
    }
    if (scene.dust) {
      u = use(P.dust, cam);
      gl.uniform1f(u.uSize, size);
      gl.bindVertexArray(scene.dust.vao);
      gl.drawArrays(gl.POINTS, 0, scene.dust.count);
    }
    if (scene.orbs) {
      u = use(P.orb, cam);
      gl.uniform1f(u.uSize, size); gl.uniform1f(u.uHalo, 1); gl.uniform1f(u.uGlow, power - 1);
      gl.bindVertexArray(scene.orbs.vao);
      gl.drawArrays(gl.POINTS, 0, scene.orbs.count);
    }

    // smooth the edges into one picture, then blur its light down and back up
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, T.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, T.main.fb);
    gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(square.vao);
    gl.activeTexture(gl.TEXTURE0);
    const pass = (prog, from, to) => {
      gl.useProgram(prog.p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fb);
      gl.viewport(0, 0, to.w, to.h);
      gl.bindTexture(gl.TEXTURE_2D, from.tex);
      gl.uniform1i(prog.u.uPic, 0);
      gl.uniform2f(prog.u.uStep, 1 / from.w, 1 / from.h);
    };
    let from = T.main;
    for (const to of T.steps) { pass(P.down, from, to); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); from = to; }
    gl.enable(gl.BLEND);
    for (let i = T.steps.length - 1; i > 0; i -= 1) {
      pass(P.up, T.steps[i], T.steps[i - 1]);
      gl.uniform1f(P.up.u.uGain, 0.85);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(P.last.p);
    gl.bindTexture(gl.TEXTURE_2D, T.main.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, T.steps[0].tex);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(P.last.u.uPic, 0); gl.uniform1i(P.last.u.uGlowPic, 1);
    gl.uniform1f(P.last.u.uBloom, look.bloom ?? 0.2); gl.uniform1f(P.last.u.uFade, look.fade ?? 1);
    gl.uniform1f(P.last.u.uRage, look.rage || 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(canvas, 0, canvas.height - H, W, H, 0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
    return true;
  }

  // Gives back the memory of sizes not in use (the Mind is as big as the window).
  function trim(keep = []) {
    if (!gl || lost || !canvas) return;
    const want = new Set(keep);
    for (const [k, T] of targets) if (!want.has(k)) { dropTarget(T); targets.delete(k); }
    const sizes = [...want].map((k) => k.split('x').map(Number));
    canvas.width = Math.max(64, ...sizes.map((s) => s[0]));
    canvas.height = Math.max(64, ...sizes.map((s) => s[1]));
  }

  // "#ff2d45" as the three numbers the card wants.
  const color = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };

  window.UltronGL = {
    start, ready, pending, paint, trim, color, scene: (parts) => new Scene(parts),
    onChange: (f) => { listeners.add(f); return () => listeners.delete(f); },
  };
}());
