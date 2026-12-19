// Optional WebGL post-processing and 2D lights for Kino canvas games (MIT). The game keeps drawing on its 2D canvas; this
// uploads that canvas to one reused WebGL 1 texture every render() and runs the chosen effects as chained shader passes
// (ping-pong framebuffers, all GL objects created once), the last pass drawing to a canvas stacked over the 2D one.
// Opt-in: import it as "./kit/postfx.mjs" (index.mjs never does). Without WebGL (or after a shader failure) `available`
// is false and everything is a no-op: the 2D canvas simply stays visible. On context loss the overlay is hidden (the 2D
// canvas shows) and rebuilt when the context returns.
//   const fx = postfx(canvas, { effects: ["bloom", "lights", "crt"], layout, vignette: { strength: 0.5 } });
//   fx.lights.add({ x: 100, y: 80, radius: 90, color: "#ffcc88" });   // logical units when `layout` (fitScreen's result) is given
//   loop.draw = () => { ...draw on canvas...; fx.render(); };
// Effects run in the order listed: crt, scanlines, vignette, blur (2 passes), bloom, grade, lights (additive over `ambient`).
// The overlay ignores pointer events, so input keeps hitting the 2D canvas.
// Cost: every render() uploads the whole 2D canvas to the GPU, and each pass is one full-screen fill (blur is two): on weak
// TV boxes keep the list short and prefer fewer, cheaper effects over many. The overlay style is re-synced every render.

export const MAX_LIGHTS = 8;

// name -> [default, min, max]
const LIMITS = {
  crt: { curvature: [0.25, 0, 1], aberration: [0.0015, 0, 0.02] },
  scanlines: { intensity: [0.35, 0, 1], spacing: [3, 1, 16] },
  vignette: { strength: [0.5, 0, 1], radius: [0.55, 0, 1.5], softness: [0.45, 0.01, 1.5] },
  blur: { radius: [2, 0, 16] },
  bloom: { threshold: [0.6, 0, 1], intensity: [0.6, 0, 3], radius: [4, 0, 16] },
  grade: { brightness: [0, -1, 1], contrast: [1, 0, 3], saturation: [1, 0, 3] },
  lights: { ambient: [0.25, 0, 1] },
};
export const EFFECTS = Object.keys(LIMITS);

const clampTo = (spec, v) => { const n = Number(v); return Number.isFinite(n) ? Math.min(spec[2], Math.max(spec[1], n)) : spec[0]; };

const VERT = "attribute vec2 aPos;varying vec2 vUv;void main(){vUv=aPos*0.5+0.5;gl_Position=vec4(aPos,0.0,1.0);}";
const HEAD = "#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\nvarying vec2 vUv;uniform sampler2D uTex;uniform vec2 uRes;";
const FRAG = {
  copy: "void main(){gl_FragColor=texture2D(uTex,vUv);}",
  crt: "uniform float uCurve,uAber;void main(){vec2 c=vUv*2.0-1.0;c*=1.0+uCurve*0.25*dot(c,c);vec2 u=c*0.5+0.5;" +
    "if(u.x<0.0||u.x>1.0||u.y<0.0||u.y>1.0){gl_FragColor=vec4(0.0,0.0,0.0,1.0);return;}" +
    "float r=texture2D(uTex,u+vec2(uAber,0.0)).r,g=texture2D(uTex,u).g,b=texture2D(uTex,u-vec2(uAber,0.0)).b;" +
    "gl_FragColor=vec4(r,g,b,1.0);}",
  scanlines: "uniform float uInt,uSpace;void main(){vec4 c=texture2D(uTex,vUv);float l=0.5+0.5*sin(6.2831853*mod(gl_FragCoord.y,uSpace)/uSpace);" +
    "gl_FragColor=vec4(c.rgb*(1.0-uInt*(1.0-l)),1.0);}",
  vignette: "uniform float uStr,uRad,uSoft;void main(){vec4 c=texture2D(uTex,vUv);float d=length(vUv-0.5)*1.4142;" +
    "gl_FragColor=vec4(c.rgb*(1.0-uStr*smoothstep(uRad,uRad+uSoft,d)),1.0);}",
  // 9-tap gaussian along uDir (run twice: horizontal then vertical)
  blur: "uniform vec2 uDir;uniform float uRadius;void main(){vec2 s=uDir*uRadius/uRes*0.25;" +
    "vec3 a=texture2D(uTex,vUv).rgb*0.227027;" +
    "a+=(texture2D(uTex,vUv+s).rgb+texture2D(uTex,vUv-s).rgb)*0.194594;" +
    "a+=(texture2D(uTex,vUv+s*2.0).rgb+texture2D(uTex,vUv-s*2.0).rgb)*0.121621;" +
    "a+=(texture2D(uTex,vUv+s*3.0).rgb+texture2D(uTex,vUv-s*3.0).rgb)*0.054054;" +
    "a+=(texture2D(uTex,vUv+s*4.0).rgb+texture2D(uTex,vUv-s*4.0).rgb)*0.016216;gl_FragColor=vec4(a,1.0);}",
  // shortcut: one ring of 8 taps, not a mip chain; upgrade to a downsampled blur chain if the halo looks blocky
  bloom: "uniform float uThr,uInt,uRadius;void main(){vec4 c=texture2D(uTex,vUv);vec2 s=uRadius/uRes;vec3 g=vec3(0.0);" +
    "for(int i=0;i<8;i++){float a=float(i)*0.7853982;g+=max(texture2D(uTex,vUv+vec2(cos(a),sin(a))*s).rgb-uThr,0.0);}" +
    "gl_FragColor=vec4(c.rgb+g*0.125*uInt*4.0,1.0);}",
  grade: "uniform float uBri,uCon,uSat;void main(){vec3 c=texture2D(uTex,vUv).rgb;float l=dot(c,vec3(0.299,0.587,0.114));" +
    "c=mix(vec3(l),c,uSat);c=(c-0.5)*uCon+0.5+uBri;gl_FragColor=vec4(clamp(c,0.0,1.0),1.0);}",
  lights: `uniform float uAmb,uCount;uniform vec4 uLP[${MAX_LIGHTS}];uniform vec3 uLC[${MAX_LIGHTS}];` +
    "void main(){vec4 c=texture2D(uTex,vUv);vec3 lit=vec3(uAmb);vec2 p=vUv*uRes;" +
    `for(int i=0;i<${MAX_LIGHTS};i++){if(float(i)>=uCount)break;float d=distance(p,uLP[i].xy)/uLP[i].z;` +
    "float f=clamp(1.0-d,0.0,1.0);lit+=uLC[i]*uLP[i].w*f*f;}gl_FragColor=vec4(c.rgb*lit,1.0);}",
};

const BOX = ["position", "width", "height", "left", "top", "imageRendering"];
const parseColor = (c) => {
  if (Array.isArray(c)) return [c[0] ?? 1, c[1] ?? 1, c[2] ?? 1].map((n) => Math.min(1, Math.max(0, Number(n) || 0)));
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c ?? ""));
  if (!m) return [1, 1, 1];
  const h = m[1].length === 3 ? [...m[1]].map((x) => x + x).join("") : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
};

/** Wrap `source` (a 2D canvas) in WebGL post-processing. Returns { available, canvas, render, set, resize, lights, destroy }. */
export function postfx(source, o = {}) {
  const doc = o.document ?? globalThis.document;
  const layout = o.layout ?? null;
  const names = [...new Set(o.effects ?? [])].filter((n) => FRAG[n] && n !== "copy");
  const params = {};
  for (const n of EFFECTS) { params[n] = {}; for (const k in LIMITS[n]) params[n][k] = clampTo(LIMITS[n][k], o[n]?.[k] ?? LIMITS[n][k][0]); }
  const set = (effect, values) => {
    const lim = LIMITS[effect];
    if (!lim) return;
    for (const k in values) if (lim[k]) params[effect][k] = clampTo(lim[k], values[k]);
  };

  // Lights live in logical units; the shader gets device px (x * scale), y flipped to GL's bottom-up fragment coordinates.
  const list = [];
  const lightPos = new Float32Array(MAX_LIGHTS * 4), lightCol = new Float32Array(MAX_LIGHTS * 3);
  const lights = {
    list,
    add({ x = 0, y = 0, radius = 100, color = "#ffffff", intensity = 1 } = {}) {
      if (list.length >= MAX_LIGHTS) return null;
      const l = { x, y, radius, rgb: parseColor(color), intensity };
      Object.defineProperty(l, "color", { get() { return l.rgb; }, set(v) { l.rgb = parseColor(v); }, enumerable: true });
      list.push(l);
      return l;
    },
    remove(l) { const i = list.indexOf(l); if (i >= 0) list.splice(i, 1); },
    clear() { list.length = 0; },
  };

  const out = { available: false, canvas: null, lights, set, params, render() {}, resize() {}, destroy() {} };
  const own = !o.canvas;
  const glCanvas = o.canvas ?? doc?.createElement?.("canvas") ?? null;
  if (!glCanvas || !source) return out;
  const ctxOpts = { alpha: false, antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: false, depth: false, stencil: false };

  let gl = null, lost = false, fail = false;
  let tex = null, buf = null, programs = [], targets = [], tw = 0, th = 0, passes = [];

  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { const log = gl.getShaderInfoLog(s); gl.deleteShader(s); throw new Error("shader: " + log); }
    return s;
  };
  const program = (name) => {
    const vs = compile(gl.VERTEX_SHADER, VERT);
    let fs;
    try { fs = compile(gl.FRAGMENT_SHADER, HEAD + FRAG[name]); } catch (e) { gl.deleteShader(vs); throw e; }
    const p = gl.createProgram();
    gl.attachShader(p, vs); gl.attachShader(p, fs);
    gl.bindAttribLocation(p, 0, "aPos");
    gl.linkProgram(p);
    programs.push({ p, vs, fs });
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("link: " + gl.getProgramInfoLog(p));
    const u = {};
    for (const n of ["uTex", "uRes", "uCurve", "uAber", "uInt", "uSpace", "uStr", "uRad", "uSoft", "uDir", "uRadius", "uThr", "uBri", "uCon", "uSat", "uAmb", "uCount", "uLP", "uLC"]) u[n] = gl.getUniformLocation(p, n);
    return { name, p, u };
  };

  const makeTarget = (w, h) => {
    const t = gl.createTexture(), fb = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    setTexParams();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { t, fb };
  };
  const setTexParams = () => {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };
  const dropTargets = () => { for (const t of targets) { gl.deleteTexture(t.t); gl.deleteFramebuffer(t.fb); } targets = []; };
  const sizeTargets = (w, h) => {
    dropTargets();
    tw = w; th = h;
    if (passes.length > 1) targets = [makeTarget(w, h), makeTarget(w, h)];
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  const build = () => {
    programs = []; targets = [];
    tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    setTexParams();
    buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    passes = [];
    const cache = {};
    const get = (n) => cache[n] ?? (cache[n] = program(n));
    for (const n of names) {
      if (n === "blur") { passes.push({ fx: "blur", prog: get("blur"), dx: 1, dy: 0 }, { fx: "blur", prog: get("blur"), dx: 0, dy: 1 }); }
      else passes.push({ fx: n, prog: get(n) });
    }
    if (!passes.length) passes.push({ fx: "copy", prog: get("copy") });
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    tw = th = 0; // forces the targets to be sized on the next render
  };

  const teardown = () => {
    if (!gl) return;
    dropTargets();
    for (const q of programs) { gl.deleteShader(q.vs); gl.deleteShader(q.fs); gl.deleteProgram(q.p); }
    programs = [];
    gl.deleteTexture(tex); gl.deleteBuffer(buf);
    tex = buf = null;
  };
  // Free what exists and hand the context back: old WebViews cap the number of live contexts.
  const release = () => { try { teardown(); } catch { /* the context is already gone */ } gl.getExtension?.("WEBGL_lose_context")?.loseContext(); };

  const syncStyle = () => {
    const s = glCanvas.style, f = source.style;
    if (!s) return;
    if (f) for (const k of BOX) if (s[k] !== (f[k] ?? "")) s[k] = f[k] ?? "";
    s.pointerEvents = "none";
    const d = lost ? "none" : "";
    if (s.display !== d) s.display = d;
  };

  const uniforms = (pass) => {
    const u = pass.prog.u, w = source.width, h = source.height;
    gl.uniform1i(u.uTex, 0);
    gl.uniform2f(u.uRes, w, h);
    const q = params[pass.fx];
    switch (pass.fx) {
      case "crt": gl.uniform1f(u.uCurve, q.curvature); gl.uniform1f(u.uAber, q.aberration); break;
      case "scanlines": gl.uniform1f(u.uInt, q.intensity); gl.uniform1f(u.uSpace, q.spacing); break;
      case "vignette": gl.uniform1f(u.uStr, q.strength); gl.uniform1f(u.uRad, q.radius); gl.uniform1f(u.uSoft, q.softness); break;
      case "blur": gl.uniform2f(u.uDir, pass.dx, pass.dy); gl.uniform1f(u.uRadius, q.radius); break;
      case "bloom": gl.uniform1f(u.uThr, q.threshold); gl.uniform1f(u.uInt, q.intensity); gl.uniform1f(u.uRadius, q.radius); break;
      case "grade": gl.uniform1f(u.uBri, q.brightness); gl.uniform1f(u.uCon, q.contrast); gl.uniform1f(u.uSat, q.saturation); break;
      case "lights": {
        const sc = layout?.scale || 1;
        for (let i = 0; i < list.length; i++) {
          const l = list[i];
          lightPos[i * 4] = l.x * sc; lightPos[i * 4 + 1] = h - l.y * sc; lightPos[i * 4 + 2] = Math.max(1e-3, l.radius * sc); lightPos[i * 4 + 3] = Math.max(0, l.intensity);
          lightCol[i * 3] = l.rgb[0]; lightCol[i * 3 + 1] = l.rgb[1]; lightCol[i * 3 + 2] = l.rgb[2];
        }
        gl.uniform1f(u.uAmb, q.ambient); gl.uniform1f(u.uCount, list.length);
        gl.uniform4fv(u.uLP, lightPos); gl.uniform3fv(u.uLC, lightCol);
        break;
      }
    }
  };

  const render = () => {
    if (!out.available || lost) return;
    const w = source.width, h = source.height;
    if (!(w > 0 && h > 0)) return;
    if (glCanvas.width !== w || glCanvas.height !== h) { glCanvas.width = w; glCanvas.height = h; }
    syncStyle();
    if (w !== tw || h !== th) sizeTargets(w, h);
    gl.viewport(0, 0, w, h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    let input = tex;
    const last = passes.length - 1;
    for (let i = 0; i <= last; i++) {
      const pass = passes[i], tgt = i === last ? null : targets[i & 1];
      gl.bindFramebuffer(gl.FRAMEBUFFER, tgt ? tgt.fb : null);
      gl.useProgram(pass.prog.p);
      gl.bindTexture(gl.TEXTURE_2D, input);
      uniforms(pass);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (tgt) input = tgt.t;
    }
  };

  const onLost = (e) => { e?.preventDefault?.(); lost = true; syncStyle(); };
  const onRestored = () => {
    lost = false;
    try { build(); } catch (err) { fail = true; out.available = false; out.error = String(err.message ?? err); release(); }
    syncStyle();
  };

  try {
    gl = glCanvas.getContext?.("webgl", ctxOpts) ?? glCanvas.getContext?.("experimental-webgl", ctxOpts) ?? null;
    if (!gl) return out;
    build();
  } catch (err) {
    out.error = String(err.message ?? err);
    if (gl) release();
    return out;
  }
  glCanvas.addEventListener?.("webglcontextlost", onLost);
  glCanvas.addEventListener?.("webglcontextrestored", onRestored);
  if (own && source.parentNode?.insertBefore) source.parentNode.insertBefore(glCanvas, source.nextSibling);
  out.available = true;
  out.canvas = glCanvas;
  out.render = render;
  out.resize = () => { glCanvas.width = source.width; glCanvas.height = source.height; syncStyle(); };
  out.destroy = () => {
    if (!out.available && !fail) return;
    out.available = false;
    glCanvas.removeEventListener?.("webglcontextlost", onLost);
    glCanvas.removeEventListener?.("webglcontextrestored", onRestored);
    if (!fail) release();
    if (own) glCanvas.remove?.();
  };
  syncStyle();
  return out;
}
