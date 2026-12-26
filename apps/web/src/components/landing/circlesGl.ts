import { type Ring, STRANDS_EACH, type Strand } from './circlesLayout';

/** Points along one strand; each is drawn as a thin ribbon of twice as many corners. */
const POINTS = 161;
/** numbers kept for each strand */
const WIDTH = 16;

const VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec2 q;
layout(location=1) in vec4 A;layout(location=2) in vec4 F;layout(location=3) in vec4 G;layout(location=4) in vec4 C;
uniform vec2 size,mid;uniform vec3 ring[5];uniform float unit,phase,drawn,loose;
out vec4 ink;out vec2 edge;
vec2 at(float t){
 vec3 r=ring[int(A.x)];float s=t-phase,w=1.+loose*(F.w*sin(G.w*s+F.x)+C.w*sin((G.w+2.)*s+F.y));
 float a=r.x+A.y*r.y;return vec2(a*w*cos(t),-a*A.z*w*sin(t))+A.w*r.y*vec2(1.,.5);}
void main(){
 vec3 r=ring[int(A.x)];float from=G.x+r.z,k=q.x,len=G.y*drawn,t=from+k*len,e=.012;
 vec2 p=at(t),d=normalize(at(t+e)-at(t-e)),n=vec2(-d.y,d.x);
 float taper=min(1.,min(k,1.-k)*9.),half_=G.z*unit*(.62+.38*cos(t-phase+F.z))*(.88+.057*r.x/unit)*taper;
 float o=max(half_,.5)+.6;edge=vec2(q.y*o,o);
 vec2 c=(mid+p+n*q.y*o)/size*2.-1.;gl_Position=vec4(c.x,-c.y,0.,1.);
 ink=vec4(C.rgb,min(1.,half_/.5));}`;
const FRAGMENT = `#version 300 es
precision highp float;in vec4 ink;in vec2 edge;out vec4 o;
void main(){float a=ink.a*clamp(edge.y-abs(edge.x),0.,1.);o=vec4(ink.rgb*a,a);}`;

export interface Frame {
  /** the canvas in device pixels, and the point the circles go round */
  width: number;
  height: number;
  x: number;
  y: number;
  /** device pixels to one unit of the layout */
  unit: number;
  rings: Ring[];
  /** how far strings stray, 0 to 1 */
  loose: number;
  /** how far the ripple in the strings has travelled, in turns */
  ripple: number;
  /** 0 to 1: how much of each string is drawn */
  drawn: number;
}

/** The strings, drawn by the graphics card. Undefined when this browser cannot, and the hero then stays plain. */
export function openStrings(
  canvas: HTMLCanvasElement,
  strands: Strand[],
): { draw: (f: Frame) => void; close: () => void; slow: boolean } | undefined {
  const ask: WebGLContextAttributes = {
    alpha: true,
    antialias: false,
    depth: false,
    premultipliedAlpha: true,
  };
  // drawn by the processor, not a graphics card, this would keep a computer busy: it gets one still picture
  const fast = canvas.getContext('webgl2', { ...ask, failIfMajorPerformanceCaveat: true });
  const gl = fast ?? canvas.getContext('webgl2', ask);
  if (!gl) return undefined;
  const close = () => {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return undefined;
  };
  const program = gl.createProgram();
  for (const [kind, text] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const s = gl.createShader(kind);
    if (!s) return close();
    gl.shaderSource(s, text);
    gl.compileShader(s);
    gl.attachShader(program, s);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return close();
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's own name, not a React hook
  gl.useProgram(program);
  const at = (name: string) => gl.getUniformLocation(program, name);
  const u = {
    size: at('size'),
    mid: at('mid'),
    ring: at('ring'),
    unit: at('unit'),
    phase: at('phase'),
    drawn: at('drawn'),
    loose: at('loose'),
  };

  const ribbon = new Float32Array(POINTS * 4);
  for (let i = 0; i < POINTS; i++) ribbon.set([i / (POINTS - 1), -1, i / (POINTS - 1), 1], i * 4);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, ribbon, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  // the strands never change: only the rings they belong to do, so nothing is sent again for each picture
  const each = new Float32Array(strands.length * WIDTH);
  strands.forEach((s, i) => {
    each.set([s.ring, s.off, s.oval, s.aside, ...s.at, s.wave, s.from, s.length, s.half, s.waves], i * WIDTH);
    each.set([...s.color, s.wave2], i * WIDTH + 12);
  });
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, each, gl.STATIC_DRAW);
  for (let i = 0; i < 4; i++) {
    gl.enableVertexAttribArray(i + 1);
    gl.vertexAttribPointer(i + 1, 4, gl.FLOAT, false, WIDTH * 4, i * 16);
    gl.vertexAttribDivisor(i + 1, 1);
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);

  const draw = (f: Frame) => {
    if (canvas.width !== f.width || canvas.height !== f.height) {
      canvas.width = f.width;
      canvas.height = f.height;
    }
    gl.viewport(0, 0, f.width, f.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(u.size, f.width, f.height);
    gl.uniform2f(u.mid, f.x, f.y);
    gl.uniform3fv(
      u.ring,
      f.rings.flatMap((r) => [r.radius * f.unit, r.thick * f.unit, r.turned * Math.PI * 2]),
    );
    gl.uniform1f(u.unit, f.unit);
    gl.uniform1f(u.phase, f.ripple * Math.PI * 2);
    gl.uniform1f(u.drawn, f.drawn);
    gl.uniform1f(u.loose, f.loose);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, POINTS * 2, f.rings.length * STRANDS_EACH);
  };
  const card = gl.getExtension('WEBGL_debug_renderer_info');
  const by = card ? String(gl.getParameter(card.UNMASKED_RENDERER_WEBGL)) : '';
  return { draw, close, slow: !fast || /swiftshader|llvmpipe|softpipe|basic render/i.test(by) };
}
