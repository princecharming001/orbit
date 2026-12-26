/**
 * Draws the onboarding star: 720 strings that are closed loops, each a formula of an angle, worked out on the graphics
 * card for the state of the moment (star/motion.ts). It is the approved Blender scene's own arithmetic (`orbit`, the
 * way in, the squeeze and the rings), its own strands (star/strands.ts) and its own flat colours, so the two look alike.
 */
import { COLORS, finaleParts, type StarState } from './motion';
import { BALL, STRANDS } from './strands';

/** Points along one string (the ball's threads are short and take fewer). */
const POINTS = 192;
const BALL_POINTS = 72;
/** the camera's distance, and half the height it sees: a view of height h is h / 2 = scale * HALF / DIST */
const DIST = 17;
const HALF = 5.3;
/** the most pixels drawn: past this a sharper picture is not seen, only paid for */
const MOST_PIXELS = 3_400_000;

/** Where the scene's middle is on the canvas, and how tall its designed picture would be there (CSS pixels). */
export interface StarView {
  x: number;
  y: number;
  height: number;
}

/** each colour's orbit round the ball: angle, lean, offset along the axis, half length (the strands vary round it) */
const ORBITS = [
  [137, 62, 0.62, 2.62],
  [47, -60, 0.1, 2.8],
  [27, 61, 0.95, 2.62],
  [207, 60, 0.95, 2.62],
  [-47, -61, 0.85, 2.5],
  [-97, 63, 0.55, 2.72],
] as const;

const TURN = Math.PI * 2;
const DEG = Math.PI / 180;

const COMMON = `#version 300 es
precision highp float;
uniform vec4 uView;   // scale x, scale y, centre x, centre y (clip space)
uniform float uLift;  // the whole scene goes up a little as it opens into rings
const float T = 6.283185307179586;
vec4 project(vec3 v) {
  float w = -v.z;
  return vec4(v.x * uView.x + uView.z * w, v.y * uView.y + uView.w * w, w * 1.004 - 2.0, w);
}
// a thread is a flat ribbon that always faces the eye
vec4 ribbon(vec3 p, vec3 q, float r, float side) {
  vec3 v = p + vec3(0.0, uLift, -${DIST}.0);
  vec3 across = cross(q - p, -v);
  return project(v + across / max(length(across), 1e-7) * r * side);
}
`;

const STRING_VS = `${COMMON}
layout(location=0) in vec4 a0; // angle, lean, half length, half width
layout(location=1) in vec4 a1; // offset, offset, wound radius, ring radius
layout(location=2) in vec4 a2; // ring radius 2, ring offset, ring tilts
layout(location=3) in vec4 a3; // how it is wound when squeezed
layout(location=4) in vec4 a4; // ripples, ripple count, lift
layout(location=5) in vec4 a5; // ripple starts, how late it opens
layout(location=6) in vec4 a6; // how late it flies, thickness, spread on the way in
layout(location=7) in vec4 a7; // colour, which one
uniform float uPhase, uSqueeze, uBurst;
uniform float uFly[${COLORS}];
uniform float uJoin[${COLORS}];
out vec3 vColor;
const float D = 0.017453292519943295;
const float LA = 5.2;
float s01(float x) { x = clamp(x, 0.0, 1.0); return x * x * (3.0 - 2.0 * x); }
vec4 turn(vec3 ax, float deg) { float h = deg * D * 0.5; return vec4(cos(h), ax * sin(h)); }
vec4 mul(vec4 a, vec4 b) { return vec4(a.x * b.x - dot(a.yzw, b.yzw), a.x * b.yzw + b.x * a.yzw + cross(a.yzw, b.yzw)); }
vec4 slerp(vec4 a, vec4 b, float k) {
  float d = dot(a, b);
  if (d < 0.0) { b = -b; d = -d; }
  float o = acos(min(d, 0.99999));
  return (sin((1.0 - k) * o) * a + sin(k * o) * b) / sin(o);
}
float dir, e, ca, cb, cx, cy, w0, w1, lift, ph;
vec3 U, V, N;
void place(float squeeze, float burst) {
  float K = a7.w;
  e = s01((burst - a5.w) / 0.84);
  vec4 qs = mul(turn(vec3(0, 0, 1), a0.x + 2.5 * sin(T * ph + K * 1.05)), turn(vec3(1, 0, 0), a0.y + 3.5 * cos(T * ph + K * 2.1)));
  vec4 q = qs;
  if (squeeze > 0.0) q = slerp(q, a3, squeeze);
  if (e > 0.0) {
    vec4 qr = mul(mul(turn(vec3(0, 0, 1), 8.0), turn(vec3(1, 0, 0), a2.z + 0.9 * sin(T * ph + K * 2.3))), turn(vec3(0, 1, 0), a2.w + 0.9 * cos(T * ph + K * 1.3)));
    q = slerp(q, qr, e);
  }
  float w = q.x, x = q.y, y = q.z, z = q.w;
  U = vec3(1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + w * z), 2.0 * (x * z - w * y));
  V = vec3(2.0 * (x * y - w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + w * x));
  N = cross(U, V);
  ca = mix(mix(a0.z, a1.z, squeeze), a1.w, e);
  cb = mix(mix(a0.w, a1.z, squeeze), a2.x, e);
  cx = mix(mix(a1.x, 0.0, squeeze), a2.y, e);
  cy = mix(mix(a1.y, 0.0, squeeze), a2.y * 0.5, e);
  float calm = (1.0 - 0.75 * squeeze * (1.0 - e)) * (1.0 - 0.45 * e);
  w0 = calm * a4.x; w1 = calm * a4.y;
  lift = a4.w * (1.0 - squeeze * (1.0 - e)) * ca * 0.45;
}
vec3 orbit(float t) {
  float s = t - dir * T * ph;
  float w = 1.0 + w0 * sin(a4.z * s + a5.x) + w1 * sin((a4.z + 2.0) * s + a5.y);
  return (ca * w * cos(t) + cx) * U + (cb * w * sin(t) + cy) * V + lift * sin(2.0 * s + a5.z) * N;
}
// the road in: from off the screen on the right, along a curve that meets the orbit the way the orbit runs
vec3 on(float u, float t0, vec3 st, vec3 c1, vec3 c2, vec3 p) {
  if (u >= 0.0) return orbit(t0 + dir * u);
  float v = clamp(1.0 + u / LA, 0.0, 1.0), i = 1.0 - v;
  return i * i * i * st + 3.0 * i * i * v * c1 + 3.0 * i * v * v * c2 + v * v * v * p;
}
void main() {
  int c = int(a7.w + 0.5);
  ph = uPhase;
  dir = c % 2 == 0 ? 1.0 : -1.0;
  float k = clamp((uFly[c] - a6.x) / 0.9, 0.0, 1.0);
  if (k <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  place(uSqueeze, uBurst);
  float w = float(gl_VertexID >> 1) / ${POINTS - 1}.0;
  float side = (gl_VertexID & 1) == 0 ? -1.0 : 1.0;
  float t0 = uJoin[c];
  float head = -LA + (LA + T) * (1.0 - pow(1.0 - k, 1.75));
  float tail = max(-LA, head - T);
  float u = tail + w * (head - tail);
  vec3 st = vec3(0.0), c1 = st, c2 = st, p = st;
  if (k < 1.0) {
    p = orbit(t0);
    vec3 d = normalize(orbit(t0 + dir * 0.01) - p);
    st = vec3(7.5, p.y * 0.75 + sign(p.y) * 0.6 + a6.z * 0.35, 3.2 + a6.w * 0.4);
    c2 = p - d * 2.5;
    c1 = st * 0.55 + c2 * 0.45 + vec3(0.0, 0.0, 0.8);
  }
  float h = 0.004;
  vec3 P = on(u, t0, st, c1, c2, p), Q = on(u + h, t0, st, c1, c2, p);
  if (u + h > 0.0 && u < 0.0) Q = orbit(t0 + dir * h);
  float s = t0 + dir * max(u, 0.0) - dir * T * ph;
  float thick = a6.y * (0.62 + 0.38 * cos(s + a5.z)) * (1.0 + e * ca * 0.065) * (1.0 - 0.12 * e);
  // the ends are drawn thin until they meet
  float open = 1.0 - s01((k - 0.93) / 0.07);
  thick *= 1.0 - open * (1.0 - min(1.0, min(w, 1.0 - w) * 9.0));
  // the nearest ring melts into the white page
  float z = ${DIST}.0 - P.z;
  vColor = mix(a7.rgb, vec3(1.0), 0.7 * (1.0 - clamp((z - 4.0) / 7.5, 0.0, 1.0)));
  gl_Position = ribbon(P, Q, thick, side);
}`;

const BALL_VS = `${COMMON}
layout(location=0) in vec4 a0; // one side of the circle, its radius
layout(location=1) in vec4 a1; // the other side, its thickness
layout(location=2) in vec4 a2; // colour
uniform mat3 uSpin;
uniform float uSize;
out vec3 vColor;
void main() {
  float t = float(gl_VertexID >> 1) / ${BALL_POINTS - 1}.0 * T;
  float side = (gl_VertexID & 1) == 0 ? -1.0 : 1.0;
  float r = a0.w * uSize;
  vec3 P = uSpin * ((cos(t) * a0.xyz + sin(t) * a1.xyz) * r);
  vec3 d = uSpin * (cos(t) * a1.xyz - sin(t) * a0.xyz);
  vColor = mix(a2.rgb, vec3(1.0), 0.7 * (1.0 - clamp((${DIST}.0 - P.z - 4.0) / 7.5, 0.0, 1.0)));
  gl_Position = ribbon(P, P + d * 0.01, a1.w * uSize, side);
}`;

const FLAT_FS = `#version 300 es
precision mediump float;
in vec3 vColor;
out vec4 color;
void main() { color = vec4(vColor, 1.0); }`;

/** The warm core inside the threads (a round face) and the light round it (a soft disc): one square each. */
const DISC_VS = `${COMMON}
uniform vec4 uDisc; // half size, depth, _, _
out vec2 vAt;
void main() {
  vAt = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  gl_Position = project(vec3(vAt * uDisc.x, uDisc.y) + vec3(0.0, uLift, -${DIST}.0));
}`;
const CORE_FS = `#version 300 es
precision mediump float;
in vec2 vAt;
out vec4 color;
void main() {
  float r = dot(vAt, vAt);
  if (r > 1.0) discard;
  float edge = clamp((1.0 - sqrt(1.0 - r)) / 0.95, 0.0, 1.0);
  color = vec4(mix(vec3(1.0, 0.93, 0.7), vec3(0.9, 0.62, 0.27), edge), 1.0);
}`;
const GLOW_FS = `#version 300 es
precision mediump float;
in vec2 vAt;
uniform float uGlow;
out vec4 color;
void main() {
  float r = clamp(length(vAt), 0.0, 1.0);
  color = vec4(1.0, 0.8, 0.42, uGlow * (1.0 - r * r * r * (r * (r * 6.0 - 15.0) + 10.0)));
}`;

/** The picture is mixed as light and written as the screen wants it. */
const SCREEN_VS = `#version 300 es
out vec2 vAt;
void main() {
  vAt = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(vAt * 2.0 - 1.0, 0.0, 1.0);
}`;
const SCREEN_FS = `#version 300 es
precision highp float;
uniform sampler2D uPicture;
in vec2 vAt;
out vec4 color;
void main() {
  vec3 c = texture(uPicture, vAt).rgb;
  color = vec4(mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)), 1.0);
}`;

function unpack(t: { count: number; width: number; lo: number[]; hi: number[]; data: string }): Float32Array {
  const raw = atob(t.data);
  const out = new Float32Array(t.count * t.width);
  for (let i = 0; i < out.length; i++) {
    const v = raw.charCodeAt(i * 2) | (raw.charCodeAt(i * 2 + 1) << 8);
    const c = i % t.width;
    out[i] = t.lo[c]! + ((t.hi[c]! - t.lo[c]!) * v) / 65535;
  }
  return out;
}

/** Where on its orbit a colour's strings join: where the orbit is heading in from the right. */
function joinAngle(color: number, phase: number): number {
  const [angle, lean, , half] = ORBITS[color]!;
  const z = (angle + 2.5 * Math.sin(TURN * phase + color * 1.05)) * DEG;
  const x = (lean + 3.5 * Math.cos(TURN * phase + color * 2.1)) * DEG;
  const u = [Math.cos(z), Math.sin(z), 0];
  const v = [-Math.sin(z) * Math.cos(x), Math.cos(z) * Math.cos(x), Math.sin(x)];
  const dir = color % 2 === 0 ? 1 : -1;
  let best = Number.POSITIVE_INFINITY;
  let at = 0;
  for (let i = 0; i < 360; i++) {
    const t = (i / 360) * TURN;
    const d = [0, 1, 2].map(
      (n) => dir * half * (-Math.sin(t) * u[n]! + 0.97 * Math.cos(t) * v[n]!),
    ) as number[];
    const score = (d[0]! + 0.25 * d[2]!) / Math.hypot(d[0]!, d[1]!, d[2]!);
    if (score < best) {
      best = score;
      at = t;
    }
  }
  return at;
}

export interface StarEngine {
  /** the canvas is this many CSS pixels now */
  resize(width: number, height: number): void;
  /** draws one frame: `star` is the star's own place on the page, `end` where the rings open */
  draw(state: StarState, star: StarView, end: StarView): void;
  /** fewer pixels, for a machine that cannot keep up; false once there is nothing left to give up */
  easier(): boolean;
  destroy(): void;
}

/** Starts drawing on `canvas`; undefined where the browser cannot, or would have to do it without a graphics card. */
export function createStar(canvas: HTMLCanvasElement): StarEngine | undefined {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: 'high-performance',
    failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return undefined;

  const compile = (type: number, text: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, text);
    gl.compileShader(s);
    return s;
  };
  const program = (vs: string, fs: string) => {
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    return p;
  };
  const strings = program(STRING_VS, FLAT_FS);
  const ball = program(BALL_VS, FLAT_FS);
  const core = program(DISC_VS, CORE_FS);
  const glow = program(DISC_VS, GLOW_FS);
  const screen = program(SCREEN_VS, SCREEN_FS);
  const bad = [strings, ball, core, glow, screen].find((p) => !gl.getProgramParameter(p, gl.LINK_STATUS));
  if (bad) {
    const shaders = gl.getAttachedShaders(bad) ?? [];
    console.warn('star', gl.getProgramInfoLog(bad), ...shaders.map((s) => gl.getShaderInfoLog(s)));
    return undefined;
  }
  const names = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  const at = (p: WebGLProgram, name: string) => {
    let m = names.get(p);
    if (!m) names.set(p, (m = new Map()));
    if (!m.has(name)) m.set(name, gl.getUniformLocation(p, name));
    return m.get(name)!;
  };

  /** one row of numbers a strand, four to an attribute */
  const rows = (data: Float32Array, width: number) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    for (let i = 0; i < width / 4; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, width * 4, i * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    return vao;
  };
  const stringRows = rows(unpack(STRANDS), STRANDS.width);
  const ballRows = rows(unpack(BALL), BALL.width);
  const none = gl.createVertexArray();

  // drawn with several samples a pixel, brought together as light, then written to the page
  const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) as number);
  const many = gl.createFramebuffer();
  const one = gl.createFramebuffer();
  const picture = gl.createTexture();
  const colors = gl.createRenderbuffer();
  const depths = gl.createRenderbuffer();
  let css = { w: 1, h: 1 };
  let give = 1;
  const size = () => {
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    // a screen with few pixels gets twice as many samples: the strings are finer than one of its pixels
    const fine = dpr < 1.5 ? 2 : dpr;
    const most = Math.sqrt(MOST_PIXELS / (css.w * css.h));
    const ratio = Math.min(fine, most) * give;
    const w = Math.max(1, Math.round(css.w * ratio));
    const h = Math.max(1, Math.round(css.h * ratio));
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    gl.bindRenderbuffer(gl.RENDERBUFFER, colors);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.SRGB8_ALPHA8, w, h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depths);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, many);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colors);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depths);
    gl.bindTexture(gl.TEXTURE_2D, picture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, one);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, picture, 0);
  };

  const mix = (a: number, b: number, k: number) => a + (b - a) * k;
  const draw: StarEngine['draw'] = (s, star, end) => {
    if (gl.isContextLost()) return;
    size();
    const { squeeze, burst, pop, travel } = finaleParts(s.finale);
    const height = mix(star.height, end.height, travel);
    // pixels for one unit of slope, as a share of half the canvas
    const scale = ((height / 2) * DIST) / HALF;
    const view = [
      scale / (css.w / 2),
      scale / (css.h / 2),
      mix(star.x, end.x, travel) / (css.w / 2) - 1,
      1 - mix(star.y, end.y, travel) / (css.h / 2),
    ] as const;
    const up = 2.45 * Math.min(1, burst * 1.05) ** 2 * (3 - 2 * Math.min(1, burst * 1.05));
    const use = (p: WebGLProgram) => {
      // biome-ignore lint/correctness/useHookAtTopLevel: a graphics call, not a React hook
      gl.useProgram(p);
      gl.uniform4f(at(p, 'uView'), ...view);
      gl.uniform1f(at(p, 'uLift'), up);
    };

    gl.bindFramebuffer(gl.FRAMEBUFFER, many);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(1, 1, 1, 1);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const small = 1 - 0.12 * squeeze * (1 - burst) - 0.42 * burst;
    // the core: seen from here a ball is a disc, set back so the threads in front of it stay in front
    use(core);
    gl.bindVertexArray(none);
    gl.uniform4f(at(core, 'uDisc'), 0.885 * small, 0, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    use(ball);
    const a = TURN * s.phase;
    const n = Math.hypot(0.25, 0.95, 0.18);
    const [x, y, z] = [0.25 / n, 0.95 / n, 0.18 / n];
    const [c, si, i] = [Math.cos(a), Math.sin(a), 1 - Math.cos(a)];
    gl.uniformMatrix3fv(at(ball, 'uSpin'), false, [
      c + x * x * i,
      y * x * i + z * si,
      z * x * i - y * si,
      x * y * i - z * si,
      c + y * y * i,
      z * y * i + x * si,
      x * z * i + y * si,
      y * z * i - x * si,
      c + z * z * i,
    ]);
    gl.uniform1f(at(ball, 'uSize'), small);
    gl.bindVertexArray(ballRows);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, BALL_POINTS * 2, BALL.count);

    if (s.fly.some((f) => f > 0)) {
      use(strings);
      gl.uniform1f(at(strings, 'uPhase'), s.phase);
      gl.uniform1f(at(strings, 'uSqueeze'), squeeze);
      gl.uniform1f(at(strings, 'uBurst'), burst);
      gl.uniform1fv(at(strings, 'uFly'), s.fly);
      gl.uniform1fv(
        at(strings, 'uJoin'),
        s.fly.map((f, k) => (f > 0 && f < 1 ? joinAngle(k, s.phase) : 0)),
      );
      gl.bindVertexArray(stringRows);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, POINTS * 2, STRANDS.count);
    }

    use(glow);
    gl.bindVertexArray(none);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.uniform4f(at(glow, 'uDisc'), 1.55 + 0.55 * burst + 3.2 * pop, -1.1 * (1 - burst) + 2.6 * burst, 0, 0);
    gl.uniform1f(at(glow, 'uGlow'), 0.62 + 0.28 * burst + 0.18 * pop);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, many);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, one);
    const [w, h] = [canvas.width, canvas.height];
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    // biome-ignore lint/correctness/useHookAtTopLevel: a graphics call, not a React hook
    gl.useProgram(screen);
    gl.bindTexture(gl.TEXTURE_2D, picture);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  return {
    draw,
    resize: (w, h) => {
      css = { w: Math.max(1, w), h: Math.max(1, h) };
    },
    easier: () => {
      if (give < 0.45) return false;
      give *= 0.8;
      return true;
    },
    // the canvas goes with the page: letting go of the context at once frees its memory
    destroy: () => gl.getExtension('WEBGL_lose_context')?.loseContext(),
  };
}
