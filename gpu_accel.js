/**
 * Shared Hardware GPU Acceleration Engine for Ores & Weathering Interactive Diagrams
 * Primary Backend: WebGPU (WGSL -> Vulkan SPIR-V on Linux / Metal / DX12)
 * Automatic Fallback 1: WebGL2 (GLSL ES 3.00 -> OpenGL ES 3.0 / ANGLE)
 * Automatic Fallback 2: CPU 2D Canvas
 */
(function () {
  const OresGPU = {
    pref: 'auto', // 'auto' | 'webgpu' | 'webgl2' | 'cpu'
    backend: 'cpu',
    wgpuReady: false,
    gl2Ready: false,
    adapterInfo: '',
    glRenderer: '',
    device: null,
    gl: null,
    wgpuCanvas: null,
    gl2Canvas: null,
    badgeEl: null,
    onBackendChange: null
  };

  function resolveBackend() {
    if (OresGPU.pref === 'webgpu' && OresGPU.wgpuReady) return 'webgpu';
    if (OresGPU.pref === 'webgl2' && OresGPU.gl2Ready) return 'webgl2';
    if (OresGPU.pref === 'cpu') return 'cpu';
    if (OresGPU.wgpuReady) return 'webgpu';
    if (OresGPU.gl2Ready) return 'webgl2';
    return 'cpu';
  }

  function updateBadge() {
    const el = OresGPU.badgeEl;
    if (!el) return;
    if (OresGPU.backend === 'webgpu') {
      el.textContent = '⚡ WebGPU';
      el.style.background = 'rgba(79, 70, 229, 0.90)';
      el.style.borderColor = '#4338ca';
      el.title = `GPU Backend: WebGPU (WGSL → Vulkan SPIR-V)${OresGPU.adapterInfo ? ' • ' + OresGPU.adapterInfo : ''}. Click to test WebGL2 / CPU fallback.`;
    } else if (OresGPU.backend === 'webgl2') {
      el.textContent = '⚡ WebGL2';
      el.style.background = 'rgba(2, 132, 199, 0.90)';
      el.style.borderColor = '#0369a1';
      el.title = `GPU Backend: WebGL2 Automatic Fallback (GLSL ES 3.00)${OresGPU.glRenderer ? ' • ' + OresGPU.glRenderer : ''}. Click to cycle backends.`;
    } else {
      el.textContent = 'CPU 2D';
      el.style.background = 'rgba(100, 116, 139, 0.88)';
      el.style.borderColor = '#475569';
      el.title = 'Backend: CPU 2D Canvas Fallback. Click to re-enable GPU acceleration.';
    }
  }

  OresGPU.cycleBackend = function () {
    const order = [];
    if (OresGPU.wgpuReady) order.push('webgpu');
    if (OresGPU.gl2Ready) order.push('webgl2');
    order.push('cpu');
    const idx = order.indexOf(OresGPU.backend);
    OresGPU.pref = order[(idx + 1) % order.length];
    OresGPU.backend = resolveBackend();
    updateBadge();
    if (typeof OresGPU.onBackendChange === 'function') {
      OresGPU.onBackendChange(OresGPU.backend);
    }
  };

  function initWebGL2() {
    try {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const gl = c.getContext('webgl2', {
        alpha: true,
        antialias: true,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance'
      });
      if (!gl) return false;

      const vsSrc = `#version 300 es
        const vec2 pos[6] = vec2[6](
          vec2(-1.0, -1.0), vec2( 1.0, -1.0), vec2(-1.0,  1.0),
          vec2(-1.0,  1.0), vec2( 1.0, -1.0), vec2( 1.0,  1.0)
        );
        out vec2 vUv;
        void main() {
          vUv = pos[gl_VertexID] * 0.5 + 0.5;
          gl_Position = vec4(pos[gl_VertexID], 0.0, 1.0);
        }
      `;
      const fsSrc = `#version 300 es
        precision highp float;
        in vec2 vUv;
        uniform vec4 uColA;
        uniform vec4 uColB;
        out vec4 outColor;
        void main() {
          outColor = mix(uColA, uColB, vUv.x);
        }
      `;
      const compile = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
      };
      const vs = compile(gl.VERTEX_SHADER, vsSrc);
      const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
      if (!vs || !fs) return false;
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;

      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        OresGPU.glRenderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '';
      }
      OresGPU.gl = gl;
      OresGPU.gl2Prog = prog;
      OresGPU.gl2Canvas = c;
      OresGPU.gl2Ready = true;
      OresGPU.backend = resolveBackend();
      updateBadge();
      return true;
    } catch (e) {
      return false;
    }
  }

  async function initWebGPU() {
    if (!navigator.gpu) return false;
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return false;
      if (adapter.info && (adapter.info.description || adapter.info.vendor)) {
        OresGPU.adapterInfo = `${adapter.info.vendor || ''} ${adapter.info.description || ''}`.trim();
      }
      const device = await adapter.requestDevice();
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('webgpu');
      if (!ctx) return false;
      const format = navigator.gpu.getPreferredCanvasFormat();
      ctx.configure({ device, format, alphaMode: 'premultiplied' });

      const wgsl = `
        struct Uniforms {
          colA: vec4<f32>,
          colB: vec4<f32>,
        };
        @group(0) @binding(0) var<uniform> u: Uniforms;
        struct VSOut {
          @builtin(position) pos: vec4<f32>,
          @location(0) uv: vec2<f32>,
        };
        @vertex
        fn vs_main(@builtin(vertex_index) vid: u32) -> VSOut {
          var p = array<vec2<f32>, 6>(
            vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0, -1.0), vec2<f32>(-1.0,  1.0),
            vec2<f32>(-1.0,  1.0), vec2<f32>( 1.0, -1.0), vec2<f32>( 1.0,  1.0)
          );
          var out: VSOut;
          out.pos = vec4<f32>(p[vid], 0.0, 1.0);
          out.uv = p[vid] * 0.5 + 0.5;
          return out;
        }
        @fragment
        fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
          return mix(u.colA, u.colB, in.uv.x);
        }
      `;
      const mod = device.createShaderModule({ code: wgsl });
      const pipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs_main' },
        fragment: { module: mod, entryPoint: 'fs_main', targets: [{ format }] },
        primitive: { topology: 'triangle-list' }
      });

      device.lost.then(() => {
        OresGPU.wgpuReady = false;
        OresGPU.backend = resolveBackend();
        updateBadge();
      });

      OresGPU.device = device;
      OresGPU.wgpuCtx = ctx;
      OresGPU.wgpuPipe = pipe;
      OresGPU.wgpuCanvas = c;
      OresGPU.wgpuReady = true;
      OresGPU.backend = resolveBackend();
      updateBadge();
      if (typeof OresGPU.onBackendChange === 'function') {
        OresGPU.onBackendChange(OresGPU.backend);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Generic full-quad shader pass (WebGPU → WebGL2; returns false so the page can use its CPU path).
   * opts: { nVec4, wgsl, glsl }
   *   uv is (0,0) at the top-left, (1,1) at the bottom-right in both languages.
   *   WGSL body sees: uP.v[i] (array<vec4<f32>, nVec4>), uData (array<f32>), VSOut {pos, uv}; it must
   *     define `@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32>`.
   *   GLSL body sees: uP[i] (vec4[nVec4]), float dataAt(int i), in vec2 vUv, out vec4 outColor; it must
   *     define `void main()`.
   * pass.render(ctx2d, x, y, w, h, dpr, uniforms: Float32Array(nVec4*4), data?: Float32Array, dataKey?)
   */
  OresGPU.createPass = function (opts) {
    const nVec4 = Math.max(1, opts.nVec4 | 0);
    const pass = { gl: null, wgpu: null, wgpuFailed: false, glFailed: false, dataKeyGL: null, dataKeyWG: null };

    function buildGL() {
      if (pass.gl || pass.glFailed || !OresGPU.gl2Ready) return pass.gl;
      try {
        const gl = OresGPU.gl;
        const vs = `#version 300 es
          const vec2 P[6] = vec2[6](vec2(-1.0,-1.0), vec2(1.0,-1.0), vec2(-1.0,1.0), vec2(-1.0,1.0), vec2(1.0,-1.0), vec2(1.0,1.0));
          out vec2 vUv;
          void main() { vec2 p = P[gl_VertexID]; vUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`;
        const fs = `#version 300 es
          precision highp float;
          precision highp int;
          precision highp sampler2D;
          in vec2 vUv;
          out vec4 outColor;
          uniform vec4 uP[${nVec4}];
          uniform sampler2D uData;
          float dataAt(int i) { return texelFetch(uData, ivec2(i % 1024, i / 1024), 0).r; }
          ${opts.glsl}`;
        const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return gl.getShaderParameter(o, gl.COMPILE_STATUS) ? o : null; };
        const v = sh(gl.VERTEX_SHADER, vs), f = sh(gl.FRAGMENT_SHADER, fs);
        if (!v || !f) { pass.glFailed = true; return null; }
        const prog = gl.createProgram();
        gl.attachShader(prog, v); gl.attachShader(prog, f); gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { pass.glFailed = true; return null; }
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 1, 1, 0, gl.RED, gl.FLOAT, new Float32Array(1));
        pass.gl = { prog, tex, vao: gl.createVertexArray(), uP: gl.getUniformLocation(prog, 'uP'), uData: gl.getUniformLocation(prog, 'uData') };
      } catch (e) { pass.glFailed = true; }
      return pass.gl;
    }

    function buildWGPU() {
      if (pass.wgpu || pass.wgpuFailed || !OresGPU.wgpuReady || !OresGPU.device) return pass.wgpu;
      try {
        const device = OresGPU.device;
        const code = `
          struct PArr { v: array<vec4<f32>, ${nVec4}> };
          @group(0) @binding(0) var<uniform> uP: PArr;
          @group(0) @binding(1) var<storage, read> uData: array<f32>;
          struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
          @vertex
          fn vs_main(@builtin(vertex_index) vid: u32) -> VSOut {
            var P = array<vec2<f32>, 6>(vec2<f32>(-1.0,-1.0), vec2<f32>(1.0,-1.0), vec2<f32>(-1.0,1.0), vec2<f32>(-1.0,1.0), vec2<f32>(1.0,-1.0), vec2<f32>(1.0,1.0));
            var o: VSOut;
            let p = P[vid];
            o.pos = vec4<f32>(p, 0.0, 1.0);
            o.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
            return o;
          }
          ${opts.wgsl}`;
        const mod = device.createShaderModule({ code });
        const format = navigator.gpu.getPreferredCanvasFormat();
        const canvas = document.createElement('canvas');
        canvas.width = 4; canvas.height = 4;
        const ctx = canvas.getContext('webgpu');
        if (!ctx) { pass.wgpuFailed = true; return null; }
        ctx.configure({ device, format, alphaMode: 'premultiplied' });
        const pipe = device.createRenderPipeline({
          layout: 'auto',
          vertex: { module: mod, entryPoint: 'vs_main' },
          fragment: { module: mod, entryPoint: 'fs_main', targets: [{ format }] },
          primitive: { topology: 'triangle-list' }
        });
        const uBuf = device.createBuffer({ size: nVec4 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        pass.wgpu = { device, format, canvas, ctx, pipe, uBuf, dBuf: null, dLen: 0, bind: null };
        if (mod.getCompilationInfo) {
          mod.getCompilationInfo().then(info => {
            if (info.messages.some(m => m.type === 'error')) {
              pass.wgpu = null; pass.wgpuFailed = true;
              if (typeof OresGPU.onBackendChange === 'function') OresGPU.onBackendChange(OresGPU.backend);
            }
          });
        }
      } catch (e) { pass.wgpuFailed = true; pass.wgpu = null; }
      return pass.wgpu;
    }

    pass.render = function (target, x, y, w, h, dpr, uniforms, data, dataKey) {
      const pw = Math.max(2, Math.round(w * dpr)), ph = Math.max(2, Math.round(h * dpr));
      const u = new Float32Array(nVec4 * 4);
      u.set(uniforms.subarray ? uniforms.subarray(0, nVec4 * 4) : uniforms);
      const d = data && data.length ? data : new Float32Array(1);
      const key = dataKey !== undefined ? dataKey : d;
      const backend = OresGPU.backend;
      if (backend === 'webgpu' && buildWGPU()) {
        try {
          const g = pass.wgpu;
          if (g.canvas.width !== pw || g.canvas.height !== ph) { g.canvas.width = pw; g.canvas.height = ph; g.ctx.configure({ device: g.device, format: g.format, alphaMode: 'premultiplied' }); }
          if (!g.dBuf || g.dLen < d.length) {
            if (g.dBuf) g.dBuf.destroy();
            g.dLen = Math.max(4, d.length);
            g.dBuf = g.device.createBuffer({ size: g.dLen * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
            g.bind = g.device.createBindGroup({ layout: g.pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: g.uBuf } }, { binding: 1, resource: { buffer: g.dBuf } }] });
            pass.dataKeyWG = null;
          }
          if (pass.dataKeyWG !== key || dataKey === undefined) { g.device.queue.writeBuffer(g.dBuf, 0, d); pass.dataKeyWG = key; }
          g.device.queue.writeBuffer(g.uBuf, 0, u);
          const enc = g.device.createCommandEncoder();
          const rp = enc.beginRenderPass({ colorAttachments: [{ view: g.ctx.getCurrentTexture().createView(), loadOp: 'clear', clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: 'store' }] });
          rp.setPipeline(g.pipe); rp.setBindGroup(0, g.bind); rp.draw(6); rp.end();
          g.device.queue.submit([enc.finish()]);
          target.drawImage(g.canvas, x, y, w, h);
          return true;
        } catch (e) { pass.wgpuFailed = true; pass.wgpu = null; }
      }
      if ((backend === 'webgpu' || backend === 'webgl2') && buildGL()) {
        try {
          const gl = OresGPU.gl, c = OresGPU.gl2Canvas, g = pass.gl;
          if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
          gl.viewport(0, 0, pw, ph);
          gl.useProgram(g.prog);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, g.tex);
          if (pass.dataKeyGL !== key || dataKey === undefined) {
            const tw = Math.min(1024, d.length), th = Math.ceil(d.length / 1024);
            const buf = new Float32Array(tw * th); buf.set(d);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, tw, th, 0, gl.RED, gl.FLOAT, buf);
            pass.dataKeyGL = key;
          }
          gl.uniform1i(g.uData, 0);
          gl.uniform4fv(g.uP, u);
          gl.bindVertexArray(g.vao);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
          target.drawImage(c, x, y, w, h);
          return true;
        } catch (e) { pass.glFailed = true; }
      }
      return false;
    };
    return pass;
  };

  function mountBadge() {
    if (document.getElementById('ores-gpu-badge')) return;
    const b = document.createElement('button');
    b.id = 'ores-gpu-badge';
    b.type = 'button';
    // Optional inline mount point: a page may provide a visible #ores-gpu-badge-slot
    // or .ores-gpu-badge-slot to place the badge in-flow (e.g. next to a toolbar
    // control) instead of the default fixed bottom-right corner.
    const slots = document.querySelectorAll('#ores-gpu-badge-slot, .ores-gpu-badge-slot');
    const isSlotDisplayed = (el) => {
      let cur = el;
      while (cur && cur !== document.documentElement) {
        if (window.getComputedStyle(cur).display === 'none') return false;
        cur = cur.parentElement;
      }
      return true;
    };
    const slot = Array.from(slots).find(isSlotDisplayed) || null;
    const useSlot = !!slot;
    const placement = useSlot
      ? ['position:static', 'flex-shrink:0', 'white-space:nowrap']
      : ['position:fixed', 'bottom:5px', 'right:6px', 'z-index:9999'];
    b.style.cssText = placement.concat([
      'padding:1.5px 5.5px',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
      'font-size:8.0px',
      'font-weight:800',
      'line-height:1.2',
      'color:#ffffff',
      'border:1px solid #0369a1',
      'border-radius:4px',
      'cursor:pointer',
      'box-shadow:0 1px 2px rgba(0,0,0,0.18)',
      'user-select:none',
      'opacity:0.86',
      'transition:opacity 0.15s,background 0.15s'
    ]).concat(useSlot ? ['padding:1px 3.5px', 'font-size:7.5px'] : []).join(';');
    b.addEventListener('mouseenter', () => { b.style.opacity = '1.0'; });
    b.addEventListener('mouseleave', () => { b.style.opacity = '0.86'; });
    b.addEventListener('click', () => OresGPU.cycleBackend());
    (useSlot ? slot : document.body).appendChild(b);
    OresGPU.badgeEl = b;
    updateBadge();
  }

  initWebGL2();
  initWebGPU();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountBadge);
  } else {
    mountBadge();
  }

  window.OresGPU = OresGPU;
})();
