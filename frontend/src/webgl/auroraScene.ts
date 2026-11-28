/**
 * 极光森林背景 —— 由 `reference/three/index.html` 的 Three.js 特效移植而来。
 *
 * ── 参考实现是什么 ───────────────────────────────────────────────
 * three.js r83 + 5 个物体分多次绘制：
 *   天空球   SphereGeometry(4000)  BackSide  + 噪声/星空/极光 fragment shader
 *   树林     PlaneGeometry(200,200) @ z=0.1   + 摆动的青色发光剪影
 *   三层山峦 PlaneGeometry(600,200) @ z=0 / -26(y=-2) / -35
 *   相机     PerspectiveCamera(70°, aspect, 1, 5000)，位置 z = 40
 *   雾       THREE.Fog(0xFF00FF, 40, 180)
 *
 * ── 这里怎么做的 ────────────────────────────────────────────────
 * 这些图层全都是「与屏幕平行」的矩形，uv 与屏幕坐标是线性关系：
 *     uv.x = ndc.x * (d·tan(fov/2)·aspect / W) + (0.5 - cx/W)
 *     uv.y = ndc.y * (d·tan(fov/2)       / H) + (0.5 - cy/H)
 * （d = 40 - z 为该平面到相机的距离）
 * 而天空的 fragment shader 本来就只用 gl_FragCoord（与球体几何无关）。
 * 所以可以合并成 **一次全屏三角形 + 单个 fragment shader**，
 * 在同一个 shader 里按「由远到近」的顺序做 alpha 合成，
 * 结果与原来的多 pass 混合一致 —— 而且完全不需要 three 依赖。
 *
 * 三个 shader 的 GLSL 主体保持逐行照抄，只做了 WebGL2 / GLSL ES 3.00 的语法转换：
 *   attribute/varying → in/out，gl_FragColor → out vec4，
 *   three 的 #include <fog_pars_fragment> 与 fogUniforms → 自行传入的 uniform。
 * 另外原实现里 `vec3 col = vec3(0.0)` 恒为黑（山峦是纯剪影），
 * 以及 `fogDepth`、`q` 等未使用变量，都按原样保留以便对照。
 */

/** 参考实现里的场景参数（改这里就能改构图） */
const CAMERA_Z = 40
const FOV_DEG = 70
const NEAR = 1
const FAR = 5000
const TAN_HALF_FOV = Math.tan(((FOV_DEG / 2) * Math.PI) / 180)

const FOG_COLOR: [number, number, number] = [1, 0, 1] // THREE.Fog(0xFF00FF, ...)
const FOG_NEAR = 40
const FOG_FAR = 180

interface Layer {
  /** 平面宽 / 高（世界单位） */
  w: number
  h: number
  /** 平面中心（世界坐标） */
  cx: number
  cy: number
  cz: number
}

/** 树林层：PlaneGeometry(200,200) @ z = 0.1 */
const LAYER_TREE: Layer = { w: 200, h: 200, cx: 0, cy: 0, cz: 0.1 }
/** 山峦层：PlaneGeometry(600,200) @ 三个不同位置 */
const LAYER_M1: Layer = { w: 600, h: 200, cx: 0, cy: 0, cz: 0 }
const LAYER_M2: Layer = { w: 600, h: 200, cx: 0, cy: -2, cz: -26 }
const LAYER_M3: Layer = { w: 600, h: 200, cx: 0, cy: 0, cz: -35 }

/**
 * 某个图层在屏幕空间里的 uv 映射：uv = vec2(ndc.x * kx * aspect + bx, ndc.y * ky + by)
 * 其中 kx 不含 aspect（aspect 在 shader 里乘）。
 */
function uvMapOf(layer: Layer) {
  const d = CAMERA_Z - layer.cz
  return {
    d,
    kx: (d * TAN_HALF_FOV) / layer.w,
    ky: (d * TAN_HALF_FOV) / layer.h,
    bx: 0.5 - layer.cx / layer.w,
    by: 0.5 - layer.cy / layer.h,
  }
}

/**
 * 复刻 three 的雾计算。
 * 原 shader 里是 `float depth = gl_FragCoord.z / gl_FragCoord.w;`
 * 对与屏幕平行的平面，这个值等于 (z_ndc + 1) / 2 * w_clip，且 w_clip = d，
 * 所以每个平面上的雾浓度是常量，可以在 CPU 端算好当 uniform 传进去。
 */
function fogFactorOf(d: number) {
  const a = (FAR + NEAR) / (NEAR - FAR)
  const b = (2 * FAR * NEAR) / (FAR - NEAR)
  const zClip = -d * a - b
  const zNdc = zClip / d
  const zWindow = (zNdc + 1) / 2
  const depth = zWindow * d
  const t = Math.min(Math.max((depth - FOG_NEAR) / (FOG_FAR - FOG_NEAR), 0), 1)
  return t * t * (3 - 2 * t) // smoothstep(FOG_NEAR, FOG_FAR, depth)
}

const VERTEX_SHADER = `#version 300 es
precision highp float;

// 不依赖任何顶点缓冲：用 gl_VertexID 直接生成一个覆盖全屏的大三角形
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

out vec4 fragColor;

uniform vec2  uResolution;   // 绘制缓冲区像素尺寸
uniform float uTime;         // 秒（对应原实现的 globalTime）
uniform float uAspect;       // width / height

uniform vec3  uFogColor;
uniform float uFogNear;
uniform float uFogFar;

// 四个图层的 uv 映射：uv = vec2(ndc.x * map.x * uAspect + map.z, ndc.y * map.y + map.w)
uniform vec4 uUvTree;
uniform vec4 uUvM1;
uniform vec4 uUvM2;
uniform vec4 uUvM3;

// 山峦图层参数： x = gl_FragCoord.w（=1/w_clip，用于生成每层固定的随机偏移），
//               y = 该图层的雾浓度（常量，见 fogFactorOf）
uniform vec2 uFogM1;
uniform vec2 uFogM2;
uniform vec2 uFogM3;

#define OCTAVES 2
#define RGB(r, g, b) vec3(float(r) / 255.0, float(g) / 255.0, float(b) / 255.0)

float random(vec2 co) {
    return fract(sin(dot(co.xy, vec2(12.9898,78.233))) * 43758.5453);
}

vec2 rand2(vec2 p) {
    p = vec2(dot(p, vec2(12.9898,78.233)), dot(p, vec2(26.65125, 83.054543)));
    return fract(sin(p) * 43758.5453);
}

float rand(vec2 p) {
    return fract(sin(dot(p.xy ,vec2(54.90898,18.233))) * 4337.5453);
}

//
// Description : Array and textureless GLSL 2D simplex noise function.
//      Author : Ian McEwan, Ashima Arts.
//  Maintainer : ijm
//     Lastmod : 20110822 (ijm)
//     License : Copyright (C) 2011 Ashima Arts. All rights reserved.
//               Distributed under the MIT License. See LICENSE file.
//               https://github.com/ashima/webgl-noise
//
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute(vec3 x) { return mod289(((x*34.0)+1.0)*x); }

float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i  = floor(v + dot(v, C.yy) );
  vec2 x0 = v -   i + dot(i, C.xx);

  vec2 i1;
  i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;

  i = mod289(i);
  vec3 p = permute( permute( i.y + vec3(0.0, i1.y, 1.0 ))
    + i.x + vec3(0.0, i1.x, 1.0 ));

  vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy), dot(x12.zw,x12.zw)), 0.0);
  m = m*m ;
  m = m*m ;

  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;

  m *= 1.79284291400159 - 0.85373472095314 * ( a0*a0 + h*h );

  vec3 g;
  g.x  = a0.x  * x0.x  + h.x  * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

// Thanks to andmar1x https://www.shadertoy.com/view/MtB3zW
float stars(in vec2 x, float numCells, float size, float br) {
  vec2 n = x * numCells;
  vec2 f = floor(n);

  float d = 1.0e10;
  for (int i = -1; i <= 1; ++i)
  {
    for (int j = -1; j <= 1; ++j)
    {
      vec2 g = f + vec2(float(i), float(j));
      g = n - g - rand2(mod(g, numCells)) + rand(g);
      g *= 1. / (numCells * size);
      d = min(d, dot(g, g));
    }
  }

  return br * (smoothstep(.95, 1., (1. - sqrt(d))));
}

float fractalNoise(in vec2 coord, in float persistence, in float lacunarity) {
    float n = 0.;
    float frequency = 3.;
    float amplitude = 2.;
    for (int o = 0; o < OCTAVES; ++o)
    {
        n += amplitude * snoise(coord * frequency);
        amplitude *= persistence;
        frequency *= lacunarity;
    }
    return n;
}

vec2 uvOf(vec2 ndc, vec4 map) {
  return vec2(ndc.x * map.x * uAspect + map.z, ndc.y * map.y + map.w);
}

// 手工做一次 "src over dst"（等价于 glBlendFunc(SRC_ALPHA, ONE_MINUS_SRC_ALPHA)）
vec3 over(vec3 dst, vec4 src) {
  return clamp(src.rgb * src.a + dst * (1.0 - src.a), 0.0, 1.0);
}

// ── 1. 天空：噪声背景 + 星空 + 极光 ─────────────────────────────────
vec3 skyLayer(vec2 fragCoord) {
  vec2 coord = fragCoord / uResolution.xy;
  vec2 starCoord = fragCoord / uResolution.yy - vec2(.5, 0);
  vec3 color1 = RGB(10, 70, 50) * 1.5;
  vec3 color2 = RGB(50, 0, 40) * 1.1;
  float dist = distance(coord, vec2(0.5, 0.3)) * 1.5;

  float time = -uTime / 100.;

  mat2 RotationMatrix = mat2(cos(time), sin(time), -sin(time), cos(time));
  vec3 starField = stars(starCoord * RotationMatrix, 16., 0.03, 0.8) * vec3(.9, .9, .95);
       starField += stars(starCoord * RotationMatrix, 40., 0.025, 1.0) * vec3(.9, .9, .95) * max(0.0, fractalNoise(starCoord * RotationMatrix, .5, .2));

  vec3 aurora = RGB(0,255,130) * max(snoise(vec2((coord.x + sin(time)) * 15., coord.x * 40.)) * max((sin(10.0 * (coord.x + 2. * time)) *.1 + 1.26) - 2. * coord.y, 0.), 0.);
  vec3 aurora2 = RGB(0,235,170) * max(snoise(vec2((.09 * coord.x + sin(time * .5)) * 15., coord.x * 1.)) * max((sin(5.0 * (coord.x + 1.5 * time)) *.1 + 1.28) - 2. * coord.y, 0.), 0.);

  vec3 result = starField + aurora * aurora2.g * 3.5 + aurora2;

  return mix(color1, color2, dist) + result;
}

// ── 2. 山峦：黑色剪影 + 远处被雾染成紫色 ───────────────────────────
vec4 mountainLayer(vec2 uv, float invWClip, float fogFactor) {
  // 原实现用 gl_FragCoord.w 当随机种子；同一平面内它是常量，
  // 所以每层山峦会得到固定的横向偏移（这就是三层山形不同的原因）
  float offset = random(vec2(invWClip));
  vec2 p = uv;
  p *= .3;
  p.y = p.y * 30. - 4.;
  p.x = p.x * (80. * offset) + 14.8 * offset;

  float h = max(
    .0,
    max(
      max(
        abs(fract(p.x)-.5)-.25,
        3.*(abs(fract(.7*p.x+.4)-.5)-.4)
      ),
      max(
        1.2*(abs(fract(.8*p.x+.6)-.5)-.2),
        .3*(abs(fract(.5*p.x+.2)-.5))
      )
    )
  );
  float fill = 1.0 - smoothstep(h, h+.001, p.y);

  vec3 col = vec3(0.);                       // 原实现里恒为黑 → 纯剪影
  vec3 rgb = col * min(fill, 2.0);
  rgb = mix(rgb, uFogColor, fogFactor);      // 对应 #ifdef USE_FOG 分支

  return vec4(rgb, fill);
}

// ── 3. 树林：会随风摆动的青色描边剪影 ──────────────────────────────
float treeFill(in float size, in vec2 offset, in vec2 uv) {
  vec2 p = uv;
  vec2 q = p - vec2(0.5,0.5);
  vec2 q1 = 100.0 / size * q - offset;
  float r = mod(-0.8*q1.y, 1.-0.06*q1.y) * -0.05*q1.y - .1*q1.y;
  float fill = (1.0 - smoothstep(r, r+0.001, abs(q1.x+0.5*sin(0.9 * uTime + p.x * 25.0)*(1.0 + q1.y/13.0)))) * smoothstep(0.0, 0.01, q1.y + 13.0);
  return fill;
}

vec4 tree(in float size, in vec2 offset, in vec2 uv) {
  float glowDist = 0.12;
  vec3 glowColor = RGB(11, 115, 95);
  float tree = treeFill(size, offset, uv);
  float treeGlow = treeFill(size, vec2(offset.x + glowDist, offset.y), uv);
  return max(vec4(glowColor * (treeGlow - tree), treeGlow), vec4(0.0));
}

vec4 treeLayer(vec2 uv) {
  vec4 col = tree(1.0, vec2(-30.0, 7.0), uv);
        col += tree(1.2, vec2(-15.0, 8.0), uv);
        col += tree(1.1, vec2(-12.0, 4.0), uv);
        col += tree(1.0, vec2(-9.0, 6.0), uv);
        col += tree(1.1, vec2(-10.0, 3.0), uv);
        col += tree(1.0, vec2(-3.0, 4.0), uv);
        col += tree(1.1, vec2(-1.5, 5.0), uv);
        col += tree(1.0, vec2(5.0, 3.0), uv);
        col += tree(1.3, vec2(12.0, 8.0), uv);
        col += tree(0.9, vec2(15.0, 7.0), uv);
        col += tree(1.0, vec2(18.0, 7.0), uv);
        col += tree(1.1, vec2(26.0, 7.0), uv);

  // 颜色随高度衰减：原实现的 p.y = vUv.y * 0.3 * 30 - 4
  return vec4(max(col.rgb * (uv.y * 9.0 - 4.0), vec3(0.0)), col.a);
}

void main() {
  vec2 fragCoord = gl_FragCoord.xy;
  vec2 ndc = fragCoord / uResolution * 2.0 - 1.0;

  // 天空先钳到 [0,1]：原实现里天空是单独渲染进 8 位帧缓冲的，
  // 超出的部分（极光最亮的芯部会超过 1）在叠加山峦/树林之前就被截断了
  vec3 color = clamp(skyLayer(fragCoord), 0.0, 1.0);

  // 由远到近合成（three 对透明物体也是按这个顺序画的）
  color = over(color, mountainLayer(uvOf(ndc, uUvM3), uFogM3.x, uFogM3.y));
  color = over(color, mountainLayer(uvOf(ndc, uUvM2), uFogM2.x, uFogM2.y));
  color = over(color, mountainLayer(uvOf(ndc, uUvM1), uFogM1.x, uFogM1.y));
  color = over(color, treeLayer(uvOf(ndc, uUvTree)));

  fragColor = vec4(color, 1.0);
}
`

export interface AuroraSceneOptions {
  /** 动画速度倍率，0 = 静止帧 */
  speed?: number
  /** 设备像素比上限（背景不需要满 DPR，省性能） */
  dprCap?: number
}

type UniformName =
  | 'uResolution' | 'uTime' | 'uAspect' | 'uFogColor' | 'uFogNear' | 'uFogFar'
  | 'uUvTree' | 'uUvM1' | 'uUvM2' | 'uUvM3' | 'uFogM1' | 'uFogM2' | 'uFogM3'

export class AuroraScene {
  private canvas: HTMLCanvasElement
  private gl: WebGL2RenderingContext
  private program: WebGLProgram | null = null
  private uniforms = {} as Record<UniformName, WebGLUniformLocation | null>
  private raf = 0
  private running = false
  private disposed = false
  private speed: number
  private dprCap: number
  private width = 1
  private height = 1

  constructor(canvas: HTMLCanvasElement, options: AuroraSceneOptions = {}) {
    this.canvas = canvas
    this.speed = options.speed ?? 1
    this.dprCap = options.dprCap ?? 1.5

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'low-power',
    })
    if (!gl) throw new Error('WebGL2 不可用')
    this.gl = gl

    this.buildProgram()
    this.uploadStaticUniforms()
  }

  private compile(type: number, source: string) {
    const { gl } = this
    const shader = gl.createShader(type)
    if (!shader) throw new Error('createShader 失败')
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? '(无日志)'
      gl.deleteShader(shader)
      throw new Error(`shader 编译失败: ${log}`)
    }
    return shader
  }

  private buildProgram() {
    const { gl } = this
    const vs = this.compile(gl.VERTEX_SHADER, VERTEX_SHADER)
    const fs = this.compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER)
    const program = gl.createProgram()
    if (!program) throw new Error('createProgram 失败')
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? '(无日志)'
      gl.deleteProgram(program)
      throw new Error(`program 链接失败: ${log}`)
    }
    if (this.program) gl.deleteProgram(this.program)
    this.program = program
    gl.useProgram(program)

    const names: UniformName[] = [
      'uResolution', 'uTime', 'uAspect', 'uFogColor', 'uFogNear', 'uFogFar',
      'uUvTree', 'uUvM1', 'uUvM2', 'uUvM3', 'uFogM1', 'uFogM2', 'uFogM3',
    ]
    for (const n of names) this.uniforms[n] = gl.getUniformLocation(program, n)

    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.BLEND) // 合成在 shader 里手动完成
    gl.disable(gl.CULL_FACE)
    gl.clearColor(0.02, 0.03, 0.05, 1)
  }

  /** 与分辨率无关的 uniform 只上传一次 */
  private uploadStaticUniforms() {
    const { gl, uniforms: u } = this
    const tree = uvMapOf(LAYER_TREE)
    const m1 = uvMapOf(LAYER_M1)
    const m2 = uvMapOf(LAYER_M2)
    const m3 = uvMapOf(LAYER_M3)

    gl.uniform4f(u.uUvTree, tree.kx, tree.ky, tree.bx, tree.by)
    gl.uniform4f(u.uUvM1, m1.kx, m1.ky, m1.bx, m1.by)
    gl.uniform4f(u.uUvM2, m2.kx, m2.ky, m2.bx, m2.by)
    gl.uniform4f(u.uUvM3, m3.kx, m3.ky, m3.bx, m3.by)

    gl.uniform2f(u.uFogM1, 1 / m1.d, fogFactorOf(m1.d))
    gl.uniform2f(u.uFogM2, 1 / m2.d, fogFactorOf(m2.d))
    gl.uniform2f(u.uFogM3, 1 / m3.d, fogFactorOf(m3.d))

    gl.uniform3f(u.uFogColor, FOG_COLOR[0], FOG_COLOR[1], FOG_COLOR[2])
    gl.uniform1f(u.uFogNear, FOG_NEAR)
    gl.uniform1f(u.uFogFar, FOG_FAR)
  }

  /** 按 CSS 尺寸 + DPR 上限设置绘制缓冲区 */
  resize(cssWidth: number, cssHeight: number) {
    if (this.disposed) return
    const { gl } = this
    const dpr = Math.min(window.devicePixelRatio || 1, this.dprCap)
    const width = Math.max(1, Math.round(cssWidth * dpr))
    const height = Math.max(1, Math.round(cssHeight * dpr))
    if (width === this.width && height === this.height) return
    this.width = width
    this.height = height
    this.canvas.width = width
    this.canvas.height = height
    gl.viewport(0, 0, width, height)
    gl.uniform2f(this.uniforms.uResolution, width, height)
    gl.uniform1f(this.uniforms.uAspect, width / height)
    this.render(performance.now())
  }

  setSpeed(speed: number) {
    this.speed = speed
  }

  /** 画一帧（time 为毫秒，与原实现的 requestAnimationFrame 时间戳一致） */
  render(timeMs: number) {
    if (this.disposed || !this.program) return
    const { gl } = this
    gl.useProgram(this.program)
    gl.uniform1f(this.uniforms.uTime, (timeMs / 1000) * this.speed)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  start() {
    if (this.running || this.disposed) return
    this.running = true
    const loop = (t: number) => {
      if (!this.running) return
      this.raf = requestAnimationFrame(loop)
      this.render(t)
    }
    this.raf = requestAnimationFrame(loop)
  }

  stop() {
    this.running = false
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  dispose() {
    this.stop()
    this.disposed = true
    const { gl } = this
    if (this.program) gl.deleteProgram(this.program)
    this.program = null
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
