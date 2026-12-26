// Loom: the machine is a projection of the mission snapshot. Only the camera and
// mechanical transitions have a local clock; they never advance mission state.
import * as THREE from './vendor/three/three.module.js';

const PORTS = [
  'cliproxy',
  'ccr',
  'claude_cli',
  'opencode_go',
  'nvidia',
  'github_models',
  'cerebras',
  'mistral',
  'openrouter',
  'groq',
  'ai_studio',
  'modal_vllm',
];
const TOOLS = ['Read', 'Edit', 'Bash', 'Grep', 'Write', 'Dispatch'];
const MAX = 12;
const normalized = (name) =>
  String(name || '')
    .toLowerCase()
    .replace(/ #\d+$/, '')
    .replace(/[^a-z0-9]/g, '');

// A configured route is not proof of traffic. Do not guess from the model name,
// or light a fallback as active when the server only lists it as a candidate.
function routes(agent, ports) {
  const chain = [];
  for (const field of ['route_primary', 'route_fallback_1', 'route_fallback_2', 'route_fallback_3']) {
    const route = agent[field];
    const name = normalized(route ? String(route).split(',')[0] : field === 'route_primary' ? agent.provider : '');
    const prov = ports.findIndex((p) => p.aliases.includes(name));
    if (prov < 0 && field === 'route_primary') break;
    if (prov >= 0 && !chain.some((c) => c.prov === prov)) chain.push({ prov });
  }
  return chain;
}

export function mount(stage, { selectAgent, t, onError }) {
  const canvas = document.createElement('canvas');
  canvas.className = 'loom-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  const PROV = PORTS.map((key) => {
    const label = document.createElement('span');
    label.className = 'loom-port';
    return { key, label };
  });
  let agents = [],
    selected = null,
    reduced = false,
    T = 0;
  const by = (id) => agents.find((a) => a.id === id);
  const subs = () => agents.filter((a) => a.id !== 'pm');
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL 2 is not available');
  if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('Floating-point render targets unavailable');
  const renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: false });
  renderer.debug.onShaderError = () => {
    throw new Error('Loom shader compilation failed');
  };
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.info.autoReset = false;

  const XP = -8.95,
    ZP = 0.1,
    SP = 1.55,
    XH = -3.4,
    XS = -1.42,
    XC = -0.95,
    BX0 = -0.6,
    BX1 = 4.0,
    XC2 = 4.24,
    XPORT = 5.4,
    ZT = -5.95,
    YS = 0.82,
    YF = 0.52;
  const portZ = (i) => -5.1 + i * 0.93;
  const ROWS = MAX * 6,
    COLS = 128,
    SEG = 72,
    RAD = 8;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v)),
    mix = (a, b, k) => a + (b - a) * k,
    ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
  const GOLD = [1, 0.52, 0.045],
    GREEN = [0.03, 0.86, 0.4],
    RED = [1, 0.07, 0.02],
    LINE = [0.55, 0.8, 0.5];
  const C = (h) => new THREE.Color(h);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(20, 1, 2, 600);

  /* ---------- studio: soft boxes and black flags, seen only as reflections ---------- */
  {
    const env = new THREE.Scene(),
      add = (w, h, x, y, z, v, tint) => {
        const m = new THREE.Mesh(
          new THREE.PlaneGeometry(w, h),
          new THREE.MeshBasicMaterial({ color: C(tint || '#ffffff').multiplyScalar(v), side: THREE.DoubleSide }),
        );
        m.position.set(x, y, z);
        m.lookAt(0, 0, 0);
        env.add(m);
      };
    env.add(
      new THREE.Mesh(
        new THREE.SphereGeometry(40, 32, 16),
        new THREE.MeshBasicMaterial({ color: C('#989d9c').multiplyScalar(1.25), side: THREE.BackSide }),
      ),
    );
    add(20, 10, -6, 17, -12, 4.8, '#fffaf4');
    add(7, 20, -22, 9, 5, 4.2, '#fffdf8');
    add(9, 7, 20, 13, -6, 3.2, '#f3fbff');
    add(26, 3, 0, 9, 22, 2.2);
    add(16, 5, 4, 16, 11, 0.35);
    add(5, 14, 21, 8, 10, 0.3);
    add(60, 60, 0, -9, 0, 1.15, '#c0c4c3');
    const pm = new THREE.PMREMGenerator(renderer);
    scene.environment = pm.fromScene(env, 0.018).texture;
    pm.dispose();
    env.children.forEach((m) => {
      m.geometry.dispose();
      m.material.dispose();
    });
  }
  scene.environmentIntensity = 0.7;
  const sun = new THREE.SpotLight('#fff1dc', 2600, 0, 0.52, 0.9, 2);
  sun.position.set(-11, 23, -10);
  sun.target.position.set(-1.2, 0, -0.4);
  scene.add(sun, sun.target);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { near: 12, far: 50 });
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 5;
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.035;

  /* ---------- light spill: fibre light painted into a map of the deck, read by every material ---------- */
  const spillRT = new THREE.WebGLRenderTarget(384, 288, { type: THREE.HalfFloatType, depthBuffer: false });
  const spill = { uSpill: { value: spillRT.texture } };
  function lit(m, k = 1) {
    m.onBeforeCompile = (s) => {
      s.uniforms.uSpill = spill.uSpill;
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vGW; varying vec3 vGN;')
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\n vec4 gw=vec4(transformed,1.); vec3 gn=objectNormal;\n#ifdef USE_INSTANCING\n gw=instanceMatrix*gw; gn=mat3(instanceMatrix)*gn;\n#endif\n vGW=(modelMatrix*gw).xyz; vGN=normalize(mat3(modelMatrix)*gn);',
        );
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec3 vGW; varying vec3 vGN; uniform sampler2D uSpill;',
        )
        .replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\n vec2 gu=vec2(vGW.x/20.+.5,vGW.z/15.+.5); vec3 gs=texture2D(uSpill,gu).rgb; float gy=exp(-abs(vGW.y-.35)*1.1)*(.45+.55*max(vGN.y,0.)); totalEmissiveRadiance+=mix(diffuseColor.rgb,vec3(dot(diffuseColor.rgb,vec3(.333))),.3)*gs*gy*' +
            k.toFixed(2) +
            ';',
        );
    };
    return m;
  }

  /* ---------- materials ---------- */
  function canvasTex(w, h, draw, srgb = true) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  const brushed = canvasTex(
    512,
    512,
    (g, w, h) => {
      g.fillStyle = '#808080';
      g.fillRect(0, 0, w, h);
      let s = 3;
      const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
      for (let i = 0; i < 2600; i++) {
        const v = (90 + r() * 120) | 0;
        g.fillStyle = `rgba(${v},${v},${v},.35)`;
        g.fillRect(r() * w - 100, r() * h, 60 + r() * 320, 1);
      }
    },
    false,
  );
  brushed.wrapS = brushed.wrapT = THREE.RepeatWrapping;
  const M = {
    deck: lit(
      new THREE.MeshPhysicalMaterial({ color: '#a9b0af', roughness: 0.46, clearcoat: 0.25, clearcoatRoughness: 0.35 }),
      1.25,
    ),
    ceramic: lit(
      new THREE.MeshPhysicalMaterial({ color: '#d8dad9', roughness: 0.4, clearcoat: 0.55, clearcoatRoughness: 0.22 }),
    ),
    shell: lit(
      new THREE.MeshStandardMaterial({ color: '#b97f48', metalness: 1, roughness: 0.38, roughnessMap: brushed }),
    ),
    alu: lit(
      new THREE.MeshStandardMaterial({ color: '#c8cbca', metalness: 1, roughness: 0.62, roughnessMap: brushed }),
    ),
    steel: lit(new THREE.MeshStandardMaterial({ color: '#dfe3e1', metalness: 1, roughness: 0.2 })),
    brass: lit(new THREE.MeshStandardMaterial({ color: '#d6a650', metalness: 1, roughness: 0.27 })),
    graphite: lit(new THREE.MeshStandardMaterial({ color: '#59625c', metalness: 0.75, roughness: 0.5 }), 1.5),
    bed: lit(new THREE.MeshStandardMaterial({ color: '#4d5650', metalness: 0.55, roughness: 0.62 }), 2),
    black: lit(new THREE.MeshStandardMaterial({ color: '#1b211e', metalness: 0.2, roughness: 0.55 })),
    enamel: lit(
      new THREE.MeshPhysicalMaterial({ color: '#c2200c', roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.08 }),
    ),
    white: lit(new THREE.MeshStandardMaterial({ color: '#f4f5f0', roughness: 0.4 })),
    lamp: new THREE.MeshBasicMaterial({ color: '#ffffff' }),
  };

  /* ---------- geometry helpers ---------- */
  function rbox(w, h, d, r = 0.05, s = 2) {
    const n = s * 2 + 1,
      g = new THREE.BoxGeometry(1, 1, 1, n, n, n),
      p = g.attributes.position,
      nn = g.attributes.normal,
      v = new THREE.Vector3(),
      q = new THREE.Vector3(),
      hs = 0.5 / n;
    r = Math.min(r, w / 2, h / 2, d / 2);
    const bx = [w / 2 - r, h / 2 - r, d / 2 - r];
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const sg = [Math.sign(v.x), Math.sign(v.y), Math.sign(v.z)];
      q.set(v.x - sg[0] * hs, v.y - sg[1] * hs, v.z - sg[2] * hs);
      /* the outermost segment of every edge is the bevel; inner vertices collapse onto the flat faces */
      const f = (c) => (Math.abs(c) < 1e-6 ? 0 : c);
      const e = ['x', 'y', 'z'].map((k) => {
        const a = Math.abs(v[k]);
        return clamp((a - (0.5 - s / n)) / (s / n), 0, 1) * Math.sign(v[k]);
      });
      const m = Math.max(Math.abs(e[0]), Math.abs(e[1]), Math.abs(e[2])) || 1;
      q.set(f(e[0]), f(e[1]), f(e[2]));
      const nx = nn.getX(i),
        ny = nn.getY(i),
        nz = nn.getZ(i);
      if (nx) q.x = nx * m;
      if (ny) q.y = ny * m;
      if (nz) q.z = nz * m;
      const t = new THREE.Vector3(
        nx ? nx : Math.tan((q.x * Math.PI) / 4),
        ny ? ny : Math.tan((q.y * Math.PI) / 4),
        nz ? nz : Math.tan((q.z * Math.PI) / 4),
      ).normalize();
      p.setXYZ(
        i,
        (Math.abs(v.x) > 1e-6 ? sg[0] : 0) * bx[0] + t.x * r,
        (Math.abs(v.y) > 1e-6 ? sg[1] : 0) * bx[1] + t.y * r,
        (Math.abs(v.z) > 1e-6 ? sg[2] : 0) * bx[2] + t.z * r,
      );
      nn.setXYZ(i, t.x, t.y, t.z);
    }
    return g;
  }
  const cyl = (r, h, n = 32, ax) => {
    const g = new THREE.CylinderGeometry(r, r, h, n);
    if (ax === 'x') g.rotateZ(Math.PI / 2);
    if (ax === 'z') g.rotateX(Math.PI / 2);
    return g;
  };
  const lathe = (pts, n = 56) => {
    const g = new THREE.LatheGeometry(
      pts.map((p) => new THREE.Vector2(p[0], p[1])),
      n,
    );
    return g;
  };
  function knurl(r, h, teeth, depth = 0.025) {
    const s = new THREE.Shape();
    for (let i = 0; i <= teeth * 2; i++) {
      const a = (i / (teeth * 2)) * Math.PI * 2,
        q = i % 2 ? r : r - depth;
      i ? s.lineTo(Math.cos(a) * q, Math.sin(a) * q) : s.moveTo(Math.cos(a) * q, Math.sin(a) * q);
    }
    const g = new THREE.ExtrudeGeometry(s, {
      depth: h - 0.03,
      bevelEnabled: true,
      bevelSize: 0.015,
      bevelThickness: 0.015,
      bevelSegments: 1,
      curveSegments: 1,
    });
    g.translate(0, 0, -h / 2 + 0.015);
    g.rotateX(-Math.PI / 2);
    return g;
  }
  const O = new THREE.Object3D();
  function inst(geo, mat, n, o = {}) {
    const m = new THREE.InstancedMesh(geo, mat, n);
    m.frustumCulled = false;
    m.castShadow = o.cast !== false;
    m.receiveShadow = true;
    if (o.color) for (let i = 0; i < n; i++) m.setColorAt(i, C('#000000'));
    scene.add(m);
    O.scale.setScalar(0);
    O.updateMatrix();
    for (let i = 0; i < n; i++) m.setMatrixAt(i, O.matrix);
    return m;
  }
  function put(m, i, x, y, z, sx = 1, sy = sx, sz = sx, rx = 0, ry = 0, rz = 0) {
    O.position.set(x, y, z);
    O.rotation.set(rx, ry, rz);
    O.scale.set(sx, sy, sz);
    O.updateMatrix();
    m.setMatrixAt(i, O.matrix);
    m.instanceMatrix.needsUpdate = true;
  }
  const hide = (m, i) => put(m, i, 0, -50, 0, 0);
  const TMP = new THREE.Color();
  function tint(m, i, c, k = 1) {
    TMP.setRGB(c[0] * k, c[1] * k, c[2] * k);
    m.setColorAt(i, TMP);
    m.instanceColor.needsUpdate = true;
  }
  function solid(geo, mat, x, y, z, cast = true) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = cast;
    m.receiveShadow = true;
    scene.add(m);
    return m;
  }

  /* ---------- body: deck with the router bay cut open ---------- */
  const DX0 = -11.0,
    DX1 = 10.3,
    DZ0 = -7.2,
    DZ1 = 7.05,
    DCX = (DX0 + DX1) / 2,
    DCZ = (DZ0 + DZ1) / 2;
  function rrect(s, x0, y0, x1, y1, r) {
    s.moveTo(x0 + r, y0);
    s.lineTo(x1 - r, y0);
    s.absarc(x1 - r, y0 + r, r, -Math.PI / 2, 0);
    s.lineTo(x1, y1 - r);
    s.absarc(x1 - r, y1 - r, r, 0, Math.PI / 2);
    s.lineTo(x0 + r, y1);
    s.absarc(x0 + r, y1 - r, r, Math.PI / 2, Math.PI);
    s.lineTo(x0, y0 + r);
    s.absarc(x0 + r, y0 + r, r, Math.PI, Math.PI * 1.5);
    return s;
  }
  function slab(x0, z0, x1, z1, r, h, bev, hole) {
    const s = rrect(new THREE.Shape(), x0 + bev, -z1 + bev, x1 - bev, -z0 - bev, r);
    if (hole)
      s.holes.push(rrect(new THREE.Path(), hole[0] - bev, -hole[3] - bev, hole[2] + bev, -hole[1] + bev, hole[4]));
    const g = new THREE.ExtrudeGeometry(s, {
      depth: h - 2 * bev,
      bevelEnabled: true,
      bevelSize: bev,
      bevelThickness: bev,
      bevelSegments: 4,
      curveSegments: 14,
    });
    g.rotateX(-Math.PI / 2);
    g.translate(0, -h + bev, 0);
    return g;
  }
  const BAY = [BX0, -6.55, BX1, 6.05, 0.16];
  solid(slab(DX0, DZ0, DX1, DZ1, 0.7, 0.34, 0.06, BAY), M.deck, 0, 0, 0);
  solid(slab(DX0 + 0.16, DZ0 + 0.16, DX1 - 0.16, DZ1 - 0.16, 0.58, 0.16, 0.02), M.brass, 0, -0.34, 0);
  solid(slab(DX0, DZ0, DX1, DZ1, 0.7, 1.05, 0.09), M.shell, 0, -0.46, 0);
  solid(slab(BX0 - 0.1, -6.6, BX1 + 0.1, 6.1, 0.1, 0.1, 0.01), M.bed, 0, -0.24, 0, false);
  solid(slab(DX0 + 0.7, DZ0 + 0.7, DX1 - 0.7, DZ1 - 0.7, 0.4, 0.3, 0.02), M.black, 0, -1.5, 0);
  const floorTex = canvasTex(1024, 1024, (g, w, h) => {
    const r = g.createRadialGradient(w * 0.47, h * 0.47, 0, w * 0.5, h * 0.5, w * 0.5);
    r.addColorStop(0, '#b7c6bd');
    r.addColorStop(0.35, '#93a49c');
    r.addColorStop(1, '#6f827a');
    g.fillStyle = r;
    g.fillRect(0, 0, w, h);
  });
  const floor = solid(
    new THREE.PlaneGeometry(64, 64),
    new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.95 }),
    0,
    -1.8,
    0,
    false,
  );
  floor.rotation.x = -Math.PI / 2;
  scene.background = C('#6f827a').multiplyScalar(0.8);

  /* printed and engraved marks */
  const INK = 'rgba(24,32,28,.86)';
  function decal(x0, z0, x1, z1, y, ppu, draw) {
    const t = canvasTex(Math.round((x1 - x0) * ppu), Math.round((z1 - z0) * ppu), (g, w, h) => {
      g.scale(ppu, ppu);
      g.translate(-x0, -z0);
      draw(g);
    });
    const m = solid(
      new THREE.PlaneGeometry(x1 - x0, z1 - z0),
      new THREE.MeshBasicMaterial({
        map: t,
        transparent: true,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        depthWrite: false,
      }),
      (x0 + x1) / 2,
      y,
      (z0 + z1) / 2,
      false,
    );
    m.rotation.x = -Math.PI / 2;
    m.renderOrder = 1;
    return m;
  }
  decal(DX0, DZ0, DX1, DZ1, 0.004, 110, (g) => {
    g.fillStyle = INK;
    g.strokeStyle = INK;
    g.textBaseline = 'middle';
    g.lineWidth = 0.018;
    g.globalAlpha = 0.55;
    for (let i = 0; i <= 126; i++) {
      const z = -6.5 + i * 0.1,
        L = i % 5 ? 0.07 : 0.14;
      g.beginPath();
      g.moveTo(BX0 - 0.06, z);
      g.lineTo(BX0 - 0.06 - L, z);
      g.moveTo(BX1 + 0.06, z);
      g.lineTo(BX1 + 0.06 + L, z);
      g.stroke();
    }
    for (let i = 0; i < 12; i++) {
      g.beginPath();
      g.moveTo(5.98, portZ(i) + 0.465);
      g.lineTo(9.9, portZ(i) + 0.465);
      g.stroke();
    }
    g.beginPath();
    g.moveTo(5.98, portZ(0) - 0.465);
    g.lineTo(9.9, portZ(0) - 0.465);
    g.stroke();
  });
  /* the wordmark on the front edge */
  {
    const t = canvasTex(1024, 160, (g) => {
      g.fillStyle = INK;
      g.font = '600 104px Bahnschrift';
      g.textBaseline = 'middle';
      g.fillText('Agentorium', 8, 84);
    });
    const m = solid(
      new THREE.PlaneGeometry(3.6, 0.5625),
      new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false }),
      -7.1,
      -1.0,
      DZ1 + 0.004,
      false,
    );
    m.renderOrder = 1;
  }

  /* bolts */
  {
    const p = [];
    for (const x of [DX0 + 0.42, DX1 - 0.42]) for (const z of [DZ0 + 0.42, 0, DZ1 - 0.42]) p.push([x, 0, z]);
    for (const z of [-5, -2.5, 0, 2.5, 5]) p.push([BX0 - 0.62 + 0.28, 0, z + 0.23]);
    for (const x of [BX0 + 0.25, BX1 - 0.25]) for (const z of [-6.32, 5.86]) p.push([x, 0.4, z]);
    const hex = lathe(
        [
          [0.105, -0.02],
          [0.105, 0.02],
          [0.095, 0.035],
          [0.05, 0.035],
          [0.045, 0.0],
          [0, 0.0],
        ],
        24,
      ),
      b = inst(hex, M.steel, p.length, { cast: false });
    p.forEach((q, i) => put(b, i, q[0], q[1] + 0.012, q[2]));
  }

  /* ---------- router: cheeks, rods, lead screws, combs ---------- */
  for (const z of [-6.32, 5.86]) solid(rbox(BX1 - BX0 - 0.1, 0.74, 0.34, 0.06), M.alu, (BX0 + BX1) / 2, 0.03, z);
  const teethZ = 60,
    comb = inst(rbox(0.09, 0.62, 0.035, 0.012, 1), M.steel, teethZ * 2),
    COMBZ = [];
  for (let k = 0; k < teethZ; k++) COMBZ.push(-6.35 + k * 0.2);
  COMBZ.forEach((z, k) => {
    put(comb, k, XC, 0.37, z);
    put(comb, k + teethZ, XC2, 0.37, z);
  });
  for (const x of [XC, XC2]) solid(rbox(0.2, 0.16, 12.3, 0.04), M.alu, x, 0.08, -0.4);
  const rods = inst(cyl(0.035, 12.1, 12, 'z'), M.steel, MAX * 2);
  const screwTex = canvasTex(
    64,
    64,
    (g, w) => {
      for (let i = 0; i < w; i++) {
        const v = (128 + 118 * Math.sin((i / w) * Math.PI * 2)) | 0;
        g.fillStyle = `rgb(${v},${v},${v})`;
        g.fillRect(i, 0, 1, 64);
      }
    },
    false,
  );
  screwTex.wrapS = screwTex.wrapT = THREE.RepeatWrapping;
  const screwGeo = (() => {
    const g = cyl(0.055, 12.1, 14, 'z'),
      uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) + uv.getY(i) * 220, 0);
    return g;
  })();
  const screw = inst(
    screwGeo,
    lit(
      new THREE.MeshStandardMaterial({
        color: '#878d86',
        metalness: 1,
        roughness: 0.4,
        bumpMap: screwTex,
        bumpScale: 1.2,
      }),
    ),
    MAX,
  );
  const knobs = inst(knurl(0.15, 0.22, 18).rotateX(Math.PI / 2), M.steel, MAX);

  /* the clear cover over the back half of the router, cut open so the front stays visible */
  {
    const cover = new THREE.MeshPhysicalMaterial({
      color: '#d5ebe0',
      roughness: 0.04,
      transparent: true,
      depthWrite: false,
      envMapIntensity: 1.5,
      side: THREE.DoubleSide,
    });
    cover.onBeforeCompile = (s) => {
      s.fragmentShader = s.fragmentShader.replace(
        '#include <opaque_fragment>',
        'float gf=pow(1.-abs(dot(normalize(vViewPosition),normal)),2.); vec3 gd=normalize(cross(dFdx(vViewPosition),dFdy(vViewPosition))); diffuseColor.a=clamp(.05+.75*gf+dot(totalSpecular,vec3(.22)),0.,.92);\n#include <opaque_fragment>',
      );
    };
    const s = new THREE.Shape(),
      zb = 6.62,
      zf = 1.55,
      y1 = 1.75,
      t = 0.13,
      r = 0.55;
    s.moveTo(-zb, 0.02);
    s.lineTo(-zb, y1 - r);
    s.absarc(-zb + r, y1 - r, r, Math.PI, Math.PI / 2, true);
    s.lineTo(-zf, y1);
    s.lineTo(-zf - 0.06, y1 - t);
    s.lineTo(-zb + r, y1 - t);
    s.absarc(-zb + r, y1 - r, r - t, Math.PI / 2, Math.PI, false);
    s.lineTo(-zb + t, 0.02);
    const g = new THREE.ExtrudeGeometry(s, {
      depth: BX1 - BX0 + 0.3,
      bevelEnabled: true,
      bevelSize: 0.03,
      bevelThickness: 0.03,
      bevelSegments: 3,
      curveSegments: 16,
    });
    g.rotateY(-Math.PI / 2);
    g.translate(BX1 + 0.15, 0, 0);
    const m = new THREE.Mesh(g, cover);
    m.renderOrder = 4;
    m.castShadow = false;
    scene.add(m);
    const posts = inst(cyl(0.06, 1.6, 16), M.steel, 2),
      nuts = inst(cyl(0.12, 0.08, 6), M.brass, 2, { cast: false });
    [BX0 + 0.02, BX1 - 0.02].forEach((x, i) => {
      put(posts, i, x, 0.82, -zf - 0.35);
      put(nuts, i, x, 1.79, -zf - 0.35);
    });
  }

  /* shuttles and docks */
  const sBody = inst(rbox(0.62, 0.3, 0.72, 0.06), M.alu, MAX),
    sClamp = inst(rbox(0.42, 0.2, 0.34, 0.04), M.brass, MAX),
    sNose = inst(cyl(0.1, 0.66, 20, 'x'), M.steel, MAX),
    sLamp = inst(rbox(0.16, 0.05, 0.16, 0.02, 1), M.lamp, MAX, { color: true, cast: false }),
    sWheel = inst(cyl(0.09, 0.1, 16, 'x'), M.black, MAX * 4);
  const dPost = inst(rbox(0.1, 0.86, 0.1, 0.02, 1), M.graphite, MAX * 4),
    dCup = inst(rbox(0.24, 0.1, 0.22, 0.03, 1), M.brass, MAX * 4),
    dPip = inst(cyl(0.035, 0.03, 10), M.white, MAX * 10, { cast: false });

  /* ---------- agent heads ---------- */
  const hBase = inst(
      lathe([
        [0, 0],
        [0.8, 0],
        [0.82, 0.02],
        [0.82, 0.05],
        [0.79, 0.07],
        [0.6, 0.07],
      ]),
      M.steel,
      MAX,
    ),
    hBody = inst(
      lathe([
        [0.6, 0.06],
        [0.655, 0.09],
        [0.66, 0.16],
        [0.66, 0.3],
        [0.655, 0.42],
        [0.625, 0.53],
        [0.565, 0.6],
        [0.5, 0.62],
        [0.475, 0.605],
        [0.46, 0.565],
        [0, 0.565],
      ]),
      M.ceramic,
      MAX,
    ),
    hRing = inst(knurl(0.69, 0.13, 72, 0.03), M.alu, MAX),
    hLamp = inst(new THREE.TorusGeometry(0.505, 0.034, 12, 72).rotateX(Math.PI / 2), M.lamp, MAX, {
      color: true,
      cast: false,
    }),
    hNoz = inst(cyl(0.12, 0.3, 24, 'x'), M.brass, MAX * 2),
    hArm = inst(rbox(0.5, 0.07, 0.16, 0.03), M.steel, MAX),
    hSect = inst(
      (() => {
        const s = new THREE.Shape(),
          a = 0.5;
        s.absarc(0, 0, 0.438, -a, a, false);
        s.absarc(0, 0, 0.14, a, -a, true);
        const h = new THREE.Path(),
          b = 0.45;
        h.absarc(0, 0, 0.418, -b, b, false);
        h.absarc(0, 0, 0.165, b * 0.9, -b * 0.9, true);
        s.holes.push(h);
        return new THREE.ShapeGeometry(s, 16).rotateX(-Math.PI / 2);
      })(),
      M.lamp,
      MAX,
      { color: true, cast: false },
    ),
    hPin = inst(
      lathe(
        [
          [0, 0],
          [0.05, 0.0],
          [0.1, 0.1],
          [0.1, 0.3],
          [0.07, 0.34],
          [0, 0.34],
        ],
        24,
      ),
      M.brass,
      MAX,
    ),
    hCap = inst(
      lathe([
        [0, 0],
        [0.54, 0],
        [0.54, 0.08],
        [0.5, 0.13],
        [0.3, 0.16],
        [0, 0.16],
      ]),
      M.graphite,
      MAX,
    );
  function toolIcon(g, k) {
    g.lineWidth = 0.075;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    const L = (...p) => {
      g.beginPath();
      p.forEach((q, i) => (i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])));
      g.stroke();
    };
    if (k === 0) {
      L([0, -0.22], [0, 0.22]);
      L([0, -0.22], [-0.3, -0.28], [-0.3, 0.16], [0, 0.22], [0.3, 0.16], [0.3, -0.28], [0, -0.22]);
    }
    if (k === 1) {
      L([-0.26, 0.26], [-0.2, 0.05], [0.18, -0.33], [0.32, -0.19], [-0.06, 0.19], [-0.26, 0.26]);
    }
    if (k === 2) {
      L([-0.28, -0.22], [-0.04, 0], [-0.28, 0.22]);
      L([0.05, 0.24], [0.3, 0.24]);
    }
    if (k === 3) {
      g.beginPath();
      g.arc(-0.06, -0.06, 0.2, 0, 7);
      g.stroke();
      L([0.1, 0.1], [0.3, 0.3]);
    }
    if (k === 4) {
      L([-0.24, -0.3], [0.1, -0.3], [0.24, -0.14], [0.24, 0.3], [-0.24, 0.3], [-0.24, -0.3]);
      L([-0.08, 0.0], [0.1, 0.0]);
      L([-0.08, 0.14], [0.1, 0.14]);
    }
    if (k === 5) {
      L([-0.3, 0], [0.28, 0]);
      L([0.08, -0.2], [0.28, 0], [0.08, 0.2]);
    }
  }
  const turretTex = canvasTex(768, 768, (g, w) => {
    g.fillStyle = '#3a433e';
    g.fillRect(0, 0, w, w);
    g.translate(w / 2, w / 2);
    g.scale(w / 2, w / 2);
    g.strokeStyle = '#8d988f';
    g.lineWidth = 0.012;
    for (const r of [0.28, 0.95]) {
      g.beginPath();
      g.arc(0, 0, r, 0, 7);
      g.stroke();
    }
    for (let i = 0; i < 6; i++) {
      g.save();
      g.rotate((i * Math.PI) / 3);
      g.beginPath();
      g.moveTo(0.3 * Math.cos(0.5236), 0.3 * Math.sin(0.5236));
      g.lineTo(0.93 * Math.cos(0.5236), 0.93 * Math.sin(0.5236));
      g.lineWidth = 0.012;
      g.strokeStyle = '#8d988f';
      g.stroke();
      g.translate(0.63, 0);
      g.rotate((-i * Math.PI) / 3);
      g.scale(0.56, 0.56);
      g.strokeStyle = '#f1f3ee';
      toolIcon(g, i);
      g.restore();
    }
  });
  const discGeo = new THREE.CircleGeometry(0.455, 56).rotateX(-Math.PI / 2);
  const hTurret = inst(
    discGeo,
    lit(new THREE.MeshStandardMaterial({ map: turretTex, roughness: 0.42, metalness: 0.25 })),
    MAX,
    { cast: false },
  );

  /* shutters: two enamelled jaws with half a white bar each. Closed, they form the no-entry sign */
  const shPost = inst(rbox(0.56, 0.72, 0.4, 0.06), M.graphite, MAX * 2),
    shPlate = inst(rbox(0.44, 0.05, 0.3, 0.02), M.alu, MAX * 2),
    shScrew = inst(cyl(0.04, 0.03, 14), M.brass, MAX * 4, { cast: false }),
    shJaw = inst(rbox(0.4, 0.44, 0.3, 0.03), M.enamel, MAX * 2),
    shBar = inst(rbox(0.11, 0.03, 0.2, 0.01, 1), M.white, MAX * 2, { cast: false }),
    shRail = inst(rbox(0.56, 0.08, 1.3, 0.03), M.steel, MAX);

  /* ---------- provider ports ---------- */
  const pBlock = inst(rbox(1.06, 0.62, 0.74, 0.07), M.alu, 12),
    pFace = inst(rbox(0.84, 0.04, 0.56, 0.015, 1), M.graphite, 12),
    pNoz = inst(
      lathe(
        [
          [0.1, -0.3],
          [0.17, -0.3],
          [0.19, -0.26],
          [0.19, 0.1],
          [0.23, 0.12],
          [0.23, 0.26],
          [0.12, 0.28],
        ],
        28,
      ).rotateZ(Math.PI / 2),
      M.brass,
      12,
    ),
    pLamp = inst(cyl(0.085, 0.05, 24), M.lamp, 12, { color: true, cast: false }),
    pKey = inst(rbox(0.2, 0.2, 0.07, 0.02, 1), M.brass, 12),
    pSlot = inst(rbox(0.28, 0.02, 0.13, 0.005, 1), M.black, 12, { cast: false }),
    pCap = inst(cyl(0.25, 0.16, 24, 'x'), M.enamel, 12),
    pBore = inst(cyl(0.11, 0.02, 20, 'x'), M.black, 12, { cast: false });
  PROV.forEach((p, i) => {
    const z = portZ(i);
    put(pBlock, i, XPORT, 0.31, z);
    put(pFace, i, XPORT, 0.625, z);
    put(pSlot, i, XPORT + 0.28, 0.65, z);
    put(pBore, i, XPORT - 0.82, YF, z);
    put(pNoz, i, XPORT - 0.56, YF, z);
  });
  decal(XPORT - 0.42, portZ(0) - 0.3, XPORT + 0.1, portZ(11) + 0.3, 0.649, 170, (g) => {
    g.fillStyle = '#eef1ea';
    g.font = '600 .27px Bahnschrift';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    PROV.forEach((p, i) => g.fillText(String(i + 1), XPORT - 0.03, portZ(i) + 0.01));
  });

  // Project activity blades, one per visible agent.
  solid(rbox(2.7, 0.2, 1.3, 0.06), M.graphite, XP, 0.1, 4.55);
  const blades = inst(rbox(0.11, 0.84, 1.02, 0.03), M.ceramic, MAX),
    bladeEdge = inst(rbox(0.115, 0.05, 0.5, 0.01, 1), M.lamp, MAX, { color: true, cast: false });

  /* =====================================================================
   Fibres: one mesh, one row of light per fibre
   ===================================================================== */
  const VR = (SEG + 1) * RAD,
    fpos = new Float32Array(ROWS * VR * 3),
    fnor = new Float32Array(ROWS * VR * 3),
    fuv = new Float32Array(ROWS * VR * 2);
  const fidx = new Uint32Array(ROWS * SEG * RAD * 6);
  let w = 0;
  for (let r = 0; r < ROWS; r++)
    for (let s = 0; s <= SEG; s++)
      for (let k = 0; k < RAD; k++) {
        const v = (r * (SEG + 1) + s) * RAD + k;
        fuv[v * 2] = ((s / SEG) * (COLS - 1) + 0.5) / COLS;
        fuv[v * 2 + 1] = (r + 0.5) / ROWS;
        if (s < SEG) {
          const a = v,
            b = (r * (SEG + 1) + s) * RAD + ((k + 1) % RAD),
            c = a + RAD,
            d = b + RAD;
          fidx.set([a, b, c, b, d, c], w);
          w += 6;
        }
      }
  const fgeo = new THREE.BufferGeometry();
  fgeo.setAttribute('position', new THREE.BufferAttribute(fpos, 3).setUsage(THREE.DynamicDrawUsage));
  fgeo.setAttribute('normal', new THREE.BufferAttribute(fnor, 3).setUsage(THREE.DynamicDrawUsage));
  fgeo.setAttribute('aL', new THREE.BufferAttribute(fuv, 2));
  fgeo.setIndex(new THREE.BufferAttribute(fidx, 1));
  const glow = new Float32Array(ROWS * COLS * 3),
    glow8 = new Uint8Array(ROWS * COLS * 4).fill(255),
    glowTex = new THREE.DataTexture(glow8, COLS, ROWS, THREE.RGBAFormat);
  glowTex.magFilter = glowTex.minFilter = THREE.LinearFilter;
  const fmat = new THREE.MeshPhysicalMaterial({
    color: '#e4ebe8',
    roughness: 0.1,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    envMapIntensity: 1.1,
  });
  fmat.onBeforeCompile = (s) => {
    s.uniforms.uGlow = { value: glowTex };
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aL; varying vec2 vL;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n vL=aL;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vL; uniform sampler2D uGlow;')
      .replace(
        '#include <color_fragment>',
        '#include <color_fragment>\n vec4 g4=texture2D(uGlow,vL); vec3 gq=g4.rgb; vec3 gg=gq*gq*8.; float gm=max(gg.r,max(gg.g,gg.b)); float nv=abs(dot(normalize(vViewPosition),normalize(vNormal))); diffuseColor.rgb*=(.1+.5*smoothstep(.2,.6,nv)+.5*smoothstep(.84,.97,nv))*mix(1.,.5,min(gm,1.))*mix(.16,1.,g4.a);',
      )
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n float core=pow(nv,1.6); totalEmissiveRadiance+=gg*(.35+1.25*core)+vec3(1.,.93,.8)*pow(core,5.)*smoothstep(1.2,4.,gm)*1.1;',
      );
  };
  const fibres = new THREE.Mesh(fgeo, fmat);
  fibres.frustumCulled = false;
  fibres.castShadow = fibres.receiveShadow = true;
  scene.add(fibres);
  const flen = new Float32Array(ROWS),
    cent = new Float32Array(ROWS * (SEG + 1) * 3),
    cut = new Float32Array(ROWS).fill(1);
  const RAW = new Float32Array(3 * 400),
    ACC = new Float32Array(400);
  function lay(row, curves, rad) {
    /* curves: cubic Beziers [p0,p1,p2,p3]; result is resampled to even arc length */
    let n = 0;
    const N = 26;
    curves.forEach((c, ci) => {
      for (let i = ci ? 1 : 0; i <= N; i++) {
        const t = i / N,
          u = 1 - t,
          a = u * u * u,
          b = 3 * u * u * t,
          d = 3 * u * t * t,
          e = t * t * t;
        for (let k = 0; k < 3; k++) RAW[n * 3 + k] = a * c[0][k] + b * c[1][k] + d * c[2][k] + e * c[3][k];
        n++;
      }
    });
    ACC[0] = 0;
    for (let i = 1; i < n; i++)
      ACC[i] =
        ACC[i - 1] +
        Math.hypot(RAW[i * 3] - RAW[i * 3 - 3], RAW[i * 3 + 1] - RAW[i * 3 - 2], RAW[i * 3 + 2] - RAW[i * 3 - 1]);
    const L = (flen[row] = ACC[n - 1]),
      o = row * (SEG + 1) * 3;
    cut[row] = 1;
    let j = 0;
    for (let s = 0; s <= SEG; s++) {
      const d = (L * s) / SEG;
      while (j < n - 2 && ACC[j + 1] < d) j++;
      const k = (d - ACC[j]) / Math.max(1e-6, ACC[j + 1] - ACC[j]);
      for (let q = 0; q < 3; q++) cent[o + s * 3 + q] = mix(RAW[j * 3 + q], RAW[j * 3 + 3 + q], k);
      if (cut[row] === 1 && cent[o + s * 3] >= XS - 0.22) cut[row] = s / SEG;
    }
    let ux = 0,
      uy = 1,
      uz = 0;
    for (let s = 0; s <= SEG; s++) {
      const a = o + Math.max(0, s - 1) * 3,
        b = o + Math.min(SEG, s + 1) * 3;
      let tx = cent[b] - cent[a],
        ty = cent[b + 1] - cent[a + 1],
        tz = cent[b + 2] - cent[a + 2];
      const l = Math.hypot(tx, ty, tz) || 1;
      tx /= l;
      ty /= l;
      tz /= l;
      const dt = ux * tx + uy * ty + uz * tz;
      ux -= dt * tx;
      uy -= dt * ty;
      uz -= dt * tz;
      const m = Math.hypot(ux, uy, uz) || 1;
      ux /= m;
      uy /= m;
      uz /= m;
      const vx = ty * uz - tz * uy,
        vy = tz * ux - tx * uz,
        vz = tx * uy - ty * ux;
      for (let k = 0; k < RAD; k++) {
        const g = (k / RAD) * Math.PI * 2,
          c = Math.cos(g),
          q = Math.sin(g),
          i = ((row * (SEG + 1) + s) * RAD + k) * 3,
          nx = ux * c + vx * q,
          ny = uy * c + vy * q,
          nz = uz * c + vz * q;
        fpos[i] = cent[o + s * 3] + nx * rad;
        fpos[i + 1] = cent[o + s * 3 + 1] + ny * rad;
        fpos[i + 2] = cent[o + s * 3 + 2] + nz * rad;
        fnor[i] = nx;
        fnor[i + 1] = ny;
        fnor[i + 2] = nz;
      }
    }
    fdirty = true;
  }

  let fdirty = true;

  /* spill points */
  const NP = ROWS * 24,
    sp = new Float32Array(NP * 3),
    sc = new Float32Array(NP * 3),
    sgeo = new THREE.BufferGeometry();
  sgeo.setAttribute('position', new THREE.BufferAttribute(sp, 3).setUsage(THREE.DynamicDrawUsage));
  sgeo.setAttribute('color', new THREE.BufferAttribute(sc, 3).setUsage(THREE.DynamicDrawUsage));
  const spillScene = new THREE.Scene(),
    spillCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const spts = new THREE.Points(
    sgeo,
    new THREE.ShaderMaterial({
      vertexShader:
        'attribute vec3 color; varying vec3 vC; void main(){vC=color; gl_Position=vec4(position.x/10.,position.z/7.5,0.,1.); gl_PointSize=44.;}',
      fragmentShader:
        'varying vec3 vC; void main(){vec2 p=(gl_PointCoord-.5)*2.; float d=dot(p,p); if(d>1.)discard; float f=pow(.05/(.05+d),1.25)*(1.-d); gl_FragColor=vec4(vC*f,1.);}',
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    }),
  );
  spts.frustumCulled = false;
  spillScene.add(spts);

  /* =====================================================================
   Per-agent mechanics */
  const vis = new Map();
  let shadowDirty = true;
  const row = (a, k) => vis.get(a.id).slot * 6 + k;
  const dockZ = (a, k) => (a.chain[k] ? portZ(a.chain[k].prov) + vis.get(a.id).off[k] : 5.25);

  function layout() {
    const s = subs(),
      n = s.length,
      room = Math.max(4, n),
      gap = Math.min(2.45, 10.6 / room),
      size = n <= 4 ? 0.98 : n <= 6 ? 0.82 : 0.62;
    for (const [id, v] of vis)
      if (!by(id)) {
        v.label.remove();
        vis.delete(id);
      }
    // Compact indices on removal, preserving per-agent motion and keyboard focus.
    fpos.fill(0);
    flen.fill(0);
    fdirty = shadowDirty = true;
    agents.forEach((a, slot) => {
      if (!vis.has(a.id)) {
        const label = document.createElement('button');
        label.type = 'button';
        label.className = 'loom-label';
        label.dataset.agentId = a.id;
        label.addEventListener('click', () => focus(a.id));
        stage.append(label);
        vis.set(a.id, {
          label,
          z: null,
          sz: null,
          sh: a.state === 'blocked' ? 1 : 0,
          tur: 0,
          press: 0,
          cap: a.state === 'stopped' ? 1 : 0,
          lamp: [0, 0, 0],
          yaw: 0,
          yawT: 0,
          lift: 0,
          blade: 0,
        });
      }
      const v = vis.get(a.id);
      v.slot = slot;
      v.key = '';
      v.off = [];
    });
    const reach = (a) => {
      const z = a.id === 'pm' ? ZT : vis.get(a.id).zT;
      return Math.max(0, ...a.chain.map((c) => Math.abs(portZ(c.prov) - z)));
    };
    s.forEach((a, i) => {
      const v = vis.get(a.id);
      v.zT = -0.15 + (i - (room - 1) / 2) * gap;
      v.sT = size;
    });
    const pm = vis.get('pm');
    if (pm) {
      pm.zT = ZP;
      pm.sT = SP;
    }
    const order = agents.slice().sort((a, b) => reach(a) - reach(b)),
      cnt = Math.max(agents.length, 5),
      pitch = 3.7 / (cnt - 1);
    order.forEach((a, i) => {
      const v = vis.get(a.id);
      v.xT = -0.12 + i * pitch;
      v.wT = Math.min(1, pitch / 0.82);
    });
    const lanes = {};
    order.forEach((a) => a.chain.forEach((c, k) => (lanes[c.prov] ||= []).push([a, k])));

    for (const p in lanes)
      lanes[p].forEach(([a, k], j, l) => {
        vis.get(a.id).off[k] = (j - (l.length - 1) / 2) * Math.min(0.17, 0.56 / l.length);
      });

    for (const a of agents) {
      const v = vis.get(a.id),
        home = dockZ(a, 0);
      if (v.z === null) {
        v.z = v.zT;
        v.s = v.sT;
        v.x = v.xT;
        v.w = v.wT;
        v.sz = home;
      }
      v.move = v.sz !== home && !reduced ? { z0: v.sz, z1: home, t: 0, d: 0.55 + Math.abs(v.sz - home) * 0.08 } : null;
    }
    fgeo.setDrawRange(0, agents.length * 6 * SEG * RAD * 6);
  }
  function layAgent(a, v) {
    const pm = a.id === 'pm',
      s = v.s,
      thin = agents.length > 7 ? 0.042 : 0.062,
      sz = v.sz;
    const key = [v.z, v.x, v.w, s, sz, v.lift, agents.length].map((n) => n.toFixed(3)).join();
    if (key === v.key) return;
    v.key = key;
    shadowDirty = true;
    const zl = pm ? ZT : v.z,
      y0 = YF * s,
      B = [];
    if (pm) {
      const ang = -1.15,
        r = 0.78 * s,
        ox = XP + Math.cos(ang) * r,
        oz = ZP + Math.sin(ang) * r;
      B.push(
        [
          [ox, 0.7, oz],
          [ox + Math.cos(ang) * 2.2, 0.7, oz + Math.sin(ang) * 2.2],
          [XH - 2.2, YF, zl],
          [XH, YF, zl],
        ],
        [
          [XH, YF, zl],
          [XH + 0.5, YF, zl],
          [XC - 0.5, YF, zl],
          [XC, YF, zl],
        ],
      );
    } else
      B.push([
        [XH + 0.8 * s, y0, zl],
        [XH + 1.05 * s, y0, zl],
        [XC - 0.5, YF, zl],
        [XC, YF, zl],
      ]);
    const xe = v.x - 0.3 * v.w,
      dx = xe - XC,
      dz = Math.abs(sz - zl),
      h = Math.max(0.35, dx * 0.55 + Math.min(1.1, dz * 0.16)),
      arch = 0.25 + Math.min(0.9, dz * 0.16);
    B.push([
      [XC, YF, zl],
      [XC + h, YF + arch, zl],
      [xe - h, YS + v.lift + arch, sz],
      [xe, YS + v.lift, sz],
    ]);
    lay(v.slot * 6 + 1, B, thin);
    a.chain.forEach((c, k) => {
      const z = dockZ(a, k),
        pz = portZ(c.prov),
        x = v.x + 0.3 * v.w;
      lay(
        v.slot * 6 + 2 + k,
        [
          [
            [x, YS, z],
            [x + 0.6, YS + 0.1, z],
            [XC2 - 0.6, 0.66, z],
            [XC2, 0.6, z],
          ],
          [
            [XC2, 0.6, z],
            [XC2 + 0.15, 0.58, z],
            [XPORT - 1.1, YF, pz],
            [XPORT - 0.72, YF, pz],
          ],
        ],
        k === 0 ? thin : thin * 0.7,
      );
    });
    if (!pm && !vis.has('pm')) return;
    if (!pm) {
      const n = Math.atan2(v.z - ZP, XH - XP) * 1.25,
        r = 0.63 * SP,
        ox = XP + Math.cos(n) * r,
        oz = ZP + Math.sin(n) * r,
        xi = XH - 0.8 * s,
        d = 1.5;
      lay(
        v.slot * 6,
        [
          [
            [ox, YF * SP * 0.86, oz],
            [ox + Math.cos(n) * 1.3, YF * SP * 0.86, oz + Math.sin(n) * 1.3],
            [xi - d, y0, v.z],
            [xi, y0, v.z],
          ],
        ],
        thin * 0.8,
      );
    } else
      lay(
        v.slot * 6,
        [
          [
            [XP, 0.5, 3.9],
            [XP, 0.5, 2.9],
            [XP, 0.75, 2.4],
            [XP, 0.75, ZP + 0.8 * SP],
          ],
        ],
        0.05,
      );
  }
  const addGlow = (r, col, c, k) => {
    const i = (r * COLS + col) * 3;
    glow[i] += c[0] * k;
    glow[i + 1] += c[1] * k;
    glow[i + 2] += c[2] * k;
  };

  function light() {
    glow.fill(0);
    for (const a of agents) {
      const v = vis.get(a.id),
        r1 = row(a, 1),
        r2 = row(a, 2),
        c1 = cut[r1];
      const base = a.id === selected ? 0.95 : a.state === 'run' ? 0.3 : 0.045;
      const closed = a.state === 'blocked';
      const head = ((T * 0.48 + v.slot * 0.17) % 1) * 2.4;
      for (let i = 0; i < COLS; i++) {
        const t = i / (COLS - 1);
        if (a.id === selected) addGlow(row(a, 0), i, LINE, 0.62);
        if (!closed || t < c1) addGlow(r1, i, LINE, base);
        if (!closed) addGlow(r2, i, LINE, base);
        if (closed && t <= c1) {
          const q = (c1 - t) * flen[r1],
            k = clamp(1 - q / 1.6, 0, 1);
          const band = reduced ? 0.7 : 0.55 + 0.45 * Math.sin(Math.log(q + 0.12) * 7.5 + T * 4.2);
          addGlow(r1, i, RED, (3.2 * k * k + 0.35 * k) * band + 0.5 * Math.exp(-q * 9));
        }
        // A travelling highlight indicates running status, not progress or a response.
        if (!reduced && a.state === 'run') {
          const q = head - t;
          if (q >= 0 && q < 0.4) addGlow(r1, i, GOLD, 4 * (1 - q / 0.4) ** 2);
          if (q >= 1 && q < 1.4) addGlow(r2, i, GOLD, 4 * (1 - (q - 1) / 0.4) ** 2);
        }
      }
    }
    for (let i = 0, j = 0; i < glow.length; i += 3, j += 4) {
      glow8[j] = Math.min(255, Math.sqrt(glow[i] / 8) * 255);
      glow8[j + 1] = Math.min(255, Math.sqrt(glow[i + 1] / 8) * 255);
      glow8[j + 2] = Math.min(255, Math.sqrt(glow[i + 2] / 8) * 255);
    }
    for (const a of agents)
      for (let k = 0; k < 6; k++) {
        const on = (a.id === selected || a.state !== 'stopped') && k <= 2,
          r = row(a, k);
        for (let c = 0; c < COLS; c++) glow8[(r * COLS + c) * 4 + 3] = on ? 255 : 0;
      }
    glowTex.needsUpdate = true;
    let n = 0;
    for (let r = 0; r < ROWS; r++) {
      if (!flen[r]) continue;
      const step = flen[r] / 24;
      for (let s = 0; s < 24; s++) {
        const c0 = Math.round(((s + 0.5) / 24) * (COLS - 1));
        let R = 0,
          G = 0,
          B = 0;
        for (let q = -2; q <= 2; q++) {
          const i = (r * COLS + clamp(c0 + q, 0, COLS - 1)) * 3;
          R += glow[i];
          G += glow[i + 1];
          B += glow[i + 2];
        }
        if (R + G + B < 0.05) continue;
        const i = (r * (SEG + 1) + s * 3 + 1) * 3,
          k = step * 0.2;
        sp[n * 3] = cent[i];
        sp[n * 3 + 2] = cent[i + 2];
        sc[n * 3] = R * k;
        sc[n * 3 + 1] = G * k;
        sc[n * 3 + 2] = B * k;
        n++;
      }
    }
    sgeo.setDrawRange(0, n);
    sgeo.attributes.position.needsUpdate = sgeo.attributes.color.needsUpdate = true;
  }
  /* ---------- mechanics: every moving part follows the model ---------- */
  const appr = (v, t, r, dt) => {
    const n = t + (v - t) * Math.exp(-r * dt);
    return Math.abs(n - t) < 0.0004 ? t : n;
  };
  const LAMP = {
    run: [GREEN, 1.8],
    blocked: [RED, 2.8],
    waiting: [GOLD, 1.5],
    idle: [[0.5, 0.55, 0.5], 0.35],
    stopped: [[0.1, 0.1, 0.1], 0.2],
  };
  function mechanics(dt) {
    const F = reduced ? 1e6 : 1;
    let pip = 0;
    dPip.count = 0;
    for (let i = 0; i < MAX; i++) {
      const used = i < agents.length;
      if (!used)
        for (const m of [
          hBase,
          hBody,
          hRing,
          hLamp,
          hArm,
          hSect,
          hPin,
          hCap,
          hTurret,
          shRail,
          sBody,
          sClamp,
          sNose,
          sLamp,
          screw,
          knobs,
          blades,
          bladeEdge,
        ])
          hide(m, i);
      if (!used) {
        for (const m of [hNoz, shPost, shPlate, shJaw, shBar, rods]) {
          hide(m, i * 2);
          hide(m, i * 2 + 1);
        }
        for (let k = 0; k < 4; k++) {
          hide(sWheel, i * 4 + k);
          hide(shScrew, i * 4 + k);
        }
        for (let k = 0; k < 4; k++) {
          hide(dPost, i * 4 + k);
          hide(dCup, i * 4 + k);
        }
      }
    }
    /* free capacity stays visible: empty rails in the router, covered sockets on the deck */
    {
      const free = [];
      for (let i = 0; i < MAX; i++) if (i >= agents.length) free.push(i);
      const cnt = Math.max(agents.length, 5),
        pitch = 3.7 / (cnt - 1),
        n = subs().length;
      for (let j = agents.length; j < cnt; j++) {
        const i = free[j - agents.length],
          x = -0.12 + j * pitch;
        for (const q of [0, 1]) put(rods, i * 2 + q, x + (q ? 0.2 : -0.2), 0.1, -0.23, 1);
        put(screw, i, x, 0.02, -0.23, 1);
        put(knobs, i, x, 0.06, 6.16, 1);
      }
      for (let j = n; j < 4; j++) {
        const i = free[j - n],
          z = -0.15 + (j - 1.5) * 2.45;
        put(hBase, i, XH, 0, z, 0.98);
        put(hCap, i, XH, 0.05, z, 1.02);
      }
    }
    agents.forEach((a, ai) => {
      const v = vis.get(a.id),
        i = v.slot,
        pm = a.id === 'pm',
        old = v.x + v.z + v.s + v.cap + v.sh + v.tur + v.press + v.yaw + v.blade;
      for (const [k, t] of [
        ['z', 'zT'],
        ['x', 'xT'],
        ['w', 'wT'],
        ['s', 'sT'],
      ])
        v[k] = appr(v[k], v[t], 7 * F, dt);
      v.cap = appr(v.cap, a.state === 'stopped' ? 1 : 0, 6 * F, dt);
      v.tur = appr(v.tur, v.turT ?? v.tur, 9 * F, dt);
      v.yaw = appr(v.yaw, v.yawT, 9 * F, dt);
      if (v.pressAt && T >= v.pressAt) {
        v.pressAt = 0;
        if (!reduced) v.hit = 0.32;
      }
      v.hit = Math.max(0, (v.hit || 0) - dt);
      v.press = v.hit ? Math.sin((1 - v.hit / 0.32) * Math.PI) : 0;
      if (v.bladeAt && T >= v.bladeAt) {
        v.bladeAt = 0;
        v.bl = 1.1;
      }
      v.bl = Math.max(0, (v.bl || 0) - dt);
      v.blade = appr(v.blade, v.bl > 0 ? 1 : 0, 10 * F, dt);

      v.sh = appr(v.sh, a.state === 'blocked' ? 1 : 0, 18 * F, dt);
      const home = dockZ(a, 0);
      if (v.move && !reduced) {
        const m = v.move;
        m.t += dt;
        const k = clamp(m.t / m.d, 0, 1),
          go = ease(clamp((k - 0.16) / 0.68, 0, 1));
        v.sz = mix(m.z0, m.z1, go);
        v.lift = 0.3 * Math.min(1, k / 0.14, (1 - k) / 0.12);
        if (k >= 1) {
          v.move = null;
          v.sz = home;
          v.lift = 0;
          v.click = 1;
        }
      } else {
        v.move = null;
        v.sz = home;
        v.lift = 0;
      }
      v.click = Math.max(0, (v.click || 0) - dt * 2.5);
      layAgent(a, v);
      if (Math.abs(old - (v.x + v.z + v.s + v.cap + v.sh + v.tur + v.press + v.yaw + v.blade)) > 1e-5)
        shadowDirty = true;

      const s = v.s,
        x = pm ? XP : XH,
        z = v.z,
        y = 0;
      put(hBase, i, x, 0, z, s);
      put(hBody, i, x, y, z, s);
      put(hRing, i, x, y + 0.24 * s, z, s, s, s, 0, v.tur * 0.25);
      put(hLamp, i, x, y + 0.618 * s, z, s);
      put(hTurret, i, x, y + 0.572 * s, z, s, s, s, 0, v.tur + (pm ? -v.yaw : 0));
      const aa = pm ? -v.yaw : 0,
        ca = Math.cos(aa),
        sa = -Math.sin(aa);
      put(hArm, i, x + ca * 0.74 * s, y + (0.8 - 0.05 * v.press) * s, z + sa * 0.74 * s, s, s, s, 0, aa);
      put(hPin, i, x + ca * 0.5 * s, y + (0.69 - 0.075 * v.press) * s, z + sa * 0.5 * s, s * 0.8);
      put(hSect, i, x, y + 0.578 * s, z, s, s, s, 0, aa);
      tint(
        hSect,
        i,
        a.state === 'run' || a.state === 'blocked' ? GOLD : [0.5, 0.55, 0.5],
        (a.state === 'run' || a.state === 'blocked' ? 1.1 : 0.5) + 3 * v.press,
      );
      if (pm) {
        put(
          hNoz,
          i * 2,
          x + Math.cos(-1.15) * 0.76 * s,
          0.7,
          z + Math.sin(-1.15) * 0.76 * s,
          s * 0.8,
          s * 0.8,
          s * 0.8,
          0,
          1.15,
        );
        put(hNoz, i * 2 + 1, x, 0.75, z + 0.76 * s, s * 0.8, s * 0.8, s * 0.8, 0, Math.PI / 2);
      } else {
        put(hNoz, i * 2, x + 0.72 * s, y + YF * s * 0.98, z, s);
        put(hNoz, i * 2 + 1, x - 0.72 * s, y + YF * s * 0.98, z, s);
      }
      v.cap > 0.01 ? put(hCap, i, x, y + (0.62 + (1 - v.cap) * 1.6) * s, z, s * Math.min(1, v.cap * 3)) : hide(hCap, i);
      const [lc, lk] = LAMP[a.state],
        beat = a.state === 'blocked' && !reduced ? 0.62 + 0.38 * Math.cos(T * 5.2) : 1,
        bump = 1 + (v.press || 0) * 0.9;
      for (let q = 0; q < 3; q++) v.lamp[q] = appr(v.lamp[q], lc[q] * lk, 9 * F, dt);
      tint(hLamp, i, v.lamp, beat * bump);
      /* shutter */
      const zs = pm ? ZT : z,
        ss = pm ? 0.9 : Math.min(1, s * 1.02),
        jz = mix(0.55, 0.148, v.sh) * ss;
      put(shRail, i, XS, 0.04 * ss, zs, ss);
      for (const q of [0, 1]) {
        const g = q ? 1 : -1;
        put(shPost, i * 2 + q, XS, 0.36 * ss, zs + g * 0.56 * ss, ss);
        put(shPlate, i * 2 + q, XS, 0.74 * ss, zs + g * 0.56 * ss, ss);
        for (const e of [0, 1])
          put(shScrew, i * 4 + q * 2 + e, XS + (e ? 0.14 : -0.14) * ss, 0.77 * ss, zs + g * 0.56 * ss, ss);
        put(shJaw, i * 2 + q, XS, 0.49 * ss, zs + g * jz, ss * 0.98, ss * 0.98, ss * 0.98);
        put(shBar, i * 2 + q, XS, 0.712 * ss, zs + g * (jz - 0.035 * ss), ss);
      }
      /* rail and shuttle */
      const rx = v.x,
        wd = v.w;
      for (const q of [0, 1])
        put(rods, i * 2 + q, rx + (q ? 0.2 : -0.2) * wd, 0.1, -0.23, Math.max(0.6, wd), Math.max(0.6, wd), 1);
      const roll = v.sz * 6;
      put(screw, i, rx, 0.02, -0.23, Math.max(0.6, wd), Math.max(0.6, wd), 1, 0, 0, roll);
      put(knobs, i, rx, 0.06, 6.16, Math.min(1, wd * 1.15), Math.min(1, wd * 1.15), 1, 0, 0, roll);
      const l = v.lift;
      put(sBody, i, rx, 0.2, v.sz, wd, 1, Math.max(0.55, wd));
      put(sClamp, i, rx, 0.5 + l * 0.9, v.sz, wd, 1.5, Math.max(0.5, wd));
      put(sNose, i, rx, YS + l, v.sz, wd, Math.max(0.55, wd), Math.max(0.55, wd));
      put(sLamp, i, rx, 0.93 + l, v.sz, wd, 1, wd);
      const lk2 = a.state === 'run' ? [GREEN, 1.6] : [[0.35, 0.4, 0.36], 0.35];
      tint(sLamp, i, lk2[0], lk2[1] * (1 + 2 * v.click));
      for (let q = 0; q < 4; q++)
        put(
          sWheel,
          i * 4 + q,
          rx + (q % 2 ? 0.2 : -0.2) * wd,
          0.1,
          v.sz + (q < 2 ? -0.4 : 0.4) * Math.max(0.55, wd),
          wd,
          Math.max(0.6, wd),
          Math.max(0.6, wd),
          roll,
        );
      for (let k = 0; k < 4; k++) {
        if (k >= a.chain.length) {
          hide(dPost, i * 4 + k);
          hide(dCup, i * 4 + k);
          continue;
        }
        const dz = dockZ(a, k),
          dx = rx + 0.44 * wd;
        put(dPost, i * 4 + k, dx, 0.2, dz, Math.max(0.6, wd), 1, Math.max(0.6, wd));
        put(dCup, i * 4 + k, dx, 0.71, dz, Math.max(0.5, wd), 1, Math.max(0.6, wd));
        if (agents.length <= 7) for (let q = 0; q <= k; q++) put(dPip, pip++, dx + 0.0, 0.77, dz + (q - k / 2) * 0.075);
      }
      const bx = XP + (ai - (agents.length - 1) / 2) * 0.205;
      put(blades, i, bx, 0.62 + v.blade * 0.3, 4.55);
      put(bladeEdge, i, bx, 1.05 + v.blade * 0.3, 4.55);
      tint(bladeEdge, i, v.blade > 0.1 ? GOLD : [0.25, 0.3, 0.27], v.blade > 0.1 ? 2.2 * v.blade : 0.5);
    });
    dPip.count = pip;

    PROV.forEach((p, i) => {
      const z = portZ(i),
        active = p.status === 'online' || p.status === 'configured';
      if (active) put(pKey, i, XPORT + 0.28, 0.73, z);
      else hide(pKey, i);
      if (p.status === 'offline') put(pCap, i, XPORT - 0.82, YF, z);
      else hide(pCap, i);
      put(pLamp, i, XPORT - 0.29, 0.655, z);
      tint(pLamp, i, p.status === 'offline' ? RED : active ? GREEN : [0.12, 0.13, 0.12]);
    });
    if (fdirty) {
      fgeo.attributes.position.needsUpdate = fgeo.attributes.normal.needsUpdate = true;
      fdirty = false;
      shadowDirty = true;
    }
  }

  /* =====================================================================
   Camera: a long lens, fitted to what has to be visible
   ===================================================================== */
  let W = 1,
    H = 1,
    camMode = null;
  const orbit = { y: 0, p: 0, z: 1 },
    cam = { x: 0, y: 0, z: 0, d: 50, yaw: -0.24, pitch: 0.94 },
    goal = { ...cam };
  const V = new THREE.Vector3(),
    R = new THREE.Vector3(),
    U = new THREE.Vector3(),
    D = new THREE.Vector3();
  function aimAt(c, yaw, pitch) {
    D.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    camera.position.set(c.x + D.x * c.d, c.y + D.y * c.d, c.z + D.z * c.d);
    camera.up.set(0, 1, 0);
    camera.lookAt(c.x, c.y, c.z);
    camera.updateMatrixWorld();
  }
  function fit(pts, box, yaw, pitch) {
    const c = { x: 0, y: 0, z: 0, d: 50, yaw, pitch };
    for (const p of pts) {
      c.x += p[0] / pts.length;
      c.y += p[1] / pts.length;
      c.z += p[2] / pts.length;
    }
    const t = Math.tan((camera.fov * Math.PI) / 360);
    for (let k = 0; k < 14; k++) {
      aimAt(c, yaw, pitch);
      let x0 = 9,
        x1 = -9,
        y0 = 9,
        y1 = -9;
      for (const p of pts) {
        V.set(p[0], p[1], p[2]).project(camera);
        x0 = Math.min(x0, V.x);
        x1 = Math.max(x1, V.x);
        y0 = Math.min(y0, V.y);
        y1 = Math.max(y1, V.y);
      }
      c.d *= Math.max((x1 - x0) / (box[2] - box[0]), (y1 - y0) / (box[3] - box[1]));
      aimAt(c, yaw, pitch);
      R.setFromMatrixColumn(camera.matrixWorld, 0);
      U.setFromMatrixColumn(camera.matrixWorld, 1);
      x0 = 9;
      x1 = -9;
      y0 = 9;
      y1 = -9;
      for (const p of pts) {
        V.set(p[0], p[1], p[2]).project(camera);
        x0 = Math.min(x0, V.x);
        x1 = Math.max(x1, V.x);
        y0 = Math.min(y0, V.y);
        y1 = Math.max(y1, V.y);
      }
      const ex = ((x0 + x1 - (box[0] + box[2])) / 2) * c.d * t * camera.aspect,
        ey = ((y0 + y1 - (box[1] + box[3])) / 2) * c.d * t;
      c.x += R.x * ex + U.x * ey;
      c.y += R.y * ex + U.y * ey;
      c.z += R.z * ex + U.z * ey;
    }
    return c;
  }
  function boxPts(x0, y0, z0, x1, y1, z1) {
    const o = [];
    for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) o.push([x, y, z]);
    return o;
  }
  function aimCam() {
    const narrow = W < 800,
      px = (l, b, r, t) => [(l / W) * 2 - 1, (b / H) * 2 - 1, ((W - r) / W) * 2 - 1, ((H - t) / H) * 2 - 1];
    const a = camMode && by(camMode),
      yaw = -0.13,
      pitch = narrow ? 0.98 : 0.82;
    if (a && vis.get(a.id)) {
      const v = vis.get(a.id),
        z = v.zT,
        sz = dockZ(a, 0),
        pm = a.id === 'pm';
      const pts = pm
        ? boxPts(XP - 1.4, 0, ZP - 2.6, XH + 0.4, 0.9, 3.6)
        : boxPts(XH - 2.6, 0, z - 1.3, XS + 0.4, 0.9, z + 1.5).concat([
            [v.xT + 0.5, 0.8, sz],
            [v.xT + 0.5, 0.8, z],
          ]);
      Object.assign(goal, fit(pts, px(28, 22, 28, 66), yaw - 0.14, pitch - 0.16));
      goal.d = Math.max(goal.d, 21);
    } else
      Object.assign(
        goal,
        fit(boxPts(DX0, -1.4, DZ0, DX1, 0, DZ1), px(narrow ? 8 : 16, 12, narrow ? 8 : 14, 16), yaw, pitch),
      );
  }
  function moveCam(dt) {
    const r = reduced ? 1e6 : 4.2;
    for (const k in goal) cam[k] = appr(cam[k], goal[k], r, dt);
    const yaw = cam.yaw + orbit.y,
      pitch = clamp(cam.pitch + orbit.p, 0.5, 1.35);
    const d = cam.d;
    cam.d = d / orbit.z;
    aimAt(cam, yaw, pitch);
    cam.d = d;
  }
  /* =====================================================================
   Lens: ambient occlusion, bloom, tone curve. Written for this page.
   ===================================================================== */
  const VS = 'varying vec2 vUv; void main(){vUv=uv; gl_Position=vec4(position.xy,0.,1.);}';
  const fsq = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)),
    fsScene = new THREE.Scene(),
    fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  fsq.frustumCulled = false;
  fsScene.add(fsq);
  const sm = (fs, u) =>
    new THREE.ShaderMaterial({
      vertexShader: VS,
      fragmentShader: fs,
      uniforms: u,
      depthTest: false,
      depthWrite: false,
    });
  const mAO = sm(
    `varying vec2 vUv; uniform sampler2D tD; uniform mat4 iP; uniform vec2 px; uniform float ps;
vec3 vp(vec2 u){vec4 p=iP*vec4(u*2.-1.,texture2D(tD,u).r*2.-1.,1.);return p.xyz/p.w;}
void main(){vec3 P=vp(vUv);vec3 a=vp(vUv+vec2(px.x,0.))-P,b=P-vp(vUv-vec2(px.x,0.)),c=vp(vUv+vec2(0.,px.y))-P,d=P-vp(vUv-vec2(0.,px.y));
vec3 N=normalize(cross(abs(a.z)<abs(b.z)?a:b,abs(c.z)<abs(d.z)?c:d));
float n=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));float s=0.;
for(int k=0;k<2;k++){float R=k==0?.4:1.3,R2=R*R,rs=R*ps/-P.z,q=0.;for(int i=0;i<12;i++){float f=(float(i)+.5+n*.5)/12.5,g=float(i)*2.399963+n*6.2831853+float(k);vec3 v=vp(vUv+vec2(cos(g),sin(g))*f*rs*px)-P;float vv=dot(v,v),vn=max(dot(v,N)-.02,0.),w=max(R2-vv,0.);q+=w*w*w*vn/(vv+.004);}s+=q/(R2*R2*R2)*R*(k==0?1.:.85);}
gl_FragColor=vec4(clamp(1.-s*.3,0.,1.));}`,
    { tD: { value: null }, iP: { value: new THREE.Matrix4() }, px: { value: new THREE.Vector2() }, ps: { value: 1 } },
  );
  const mBlur = sm(
    `varying vec2 vUv; uniform sampler2D t,tD; uniform vec2 px; uniform mat4 iP; float lz(vec2 u){vec4 p=iP*vec4(0.,0.,texture2D(tD,u).r*2.-1.,1.);return p.z/p.w;} void main(){float d0=lz(vUv),s=0.,w=0.;for(int x=-3;x<=3;x++)for(int y=-3;y<=3;y++){vec2 u=vUv+vec2(x,y)*px;float k=exp(-abs(lz(u)-d0)*5.);s+=texture2D(t,u).r*k;w+=k;}gl_FragColor=vec4(s/w);}`,
    { t: { value: null }, tD: { value: null }, iP: { value: new THREE.Matrix4() }, px: { value: new THREE.Vector2() } },
  );
  const mDown = sm(
    `varying vec2 vUv; uniform sampler2D t; uniform vec2 px; uniform float first; vec3 g(vec2 o){vec3 c=min(texture2D(t,vUv+o*px).rgb,vec3(14.));if(first>.5){float m=max(c.r,max(c.g,c.b)),s=m-min(c.r,min(c.g,c.b));c*=smoothstep(1.02,2.2,m)*(.06+.94*smoothstep(.25,1.2,s));}return c;}
void main(){gl_FragColor=vec4(g(vec2(0.))*.25+(g(vec2(-1.,-1.))+g(vec2(1.,-1.))+g(vec2(-1.,1.))+g(vec2(1.)))*.125+(g(vec2(-2.,0.))+g(vec2(2.,0.))+g(vec2(0.,2.))+g(vec2(0.,-2.)))*.0625,1.);}`,
    { t: { value: null }, px: { value: new THREE.Vector2() }, first: { value: 0 } },
  );
  const mUp = sm(
    `varying vec2 vUv; uniform sampler2D t,b; uniform vec2 px; void main(){vec3 s=vec3(0.);for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++)s+=texture2D(t,vUv+vec2(x,y)*px).rgb*(x==0?2.:1.)*(y==0?2.:1.);gl_FragColor=vec4(texture2D(b,vUv).rgb+s/16.*.85,1.);}`,
    { t: { value: null }, b: { value: null }, px: { value: new THREE.Vector2() } },
  );
  const mOut = sm(
    `varying vec2 vUv; uniform sampler2D t,ao,bl; uniform sampler2D tD,tB; uniform mat4 iP; uniform float zf,kF; uniform float kAO,kB; 
vec3 neutral(vec3 c){float x=min(c.r,min(c.g,c.b)),o=x<.08?x-6.25*x*x:.04;c-=o;float p=max(c.r,max(c.g,c.b));if(p<.76)return c;float n=1.-.0576/(p+.24-.76);c*=n/p;return mix(c,vec3(n),1.-1./(.13*(p-n)+1.));}
void main(){vec3 c=texture2D(t,vUv).rgb;if(kF>0.){vec4 p=iP*vec4(0.,0.,texture2D(tD,vUv).r*2.-1.,1.);float q=abs(-p.z/p.w-zf)/zf;c=mix(c,texture2D(tB,vUv).rgb,smoothstep(.1,.34,q)*kF);}float l=max(c.r,max(c.g,c.b));if(kAO>0.){float a=mix(1.,texture2D(ao,vUv).r,kAO*(1.-smoothstep(1.,2.2,l)));c*=mix(vec3(a),vec3(1.),0.)*mix(vec3(.95,.985,1.),vec3(1.),a);}
c+=texture2D(bl,vUv).rgb*kB;vec2 q=vUv-vec2(.5,.52);c*=1.-dot(q,q)*.28;c=neutral(c*1.04);c=mix(c*12.92,1.055*pow(max(c,vec3(0.)),vec3(1./2.4))-.055,step(.0031308,c));
gl_FragColor=vec4(c+(fract(52.98*fract(dot(gl_FragCoord.xy,vec2(.0671,.00583))))-.5)/255.,1.);}`,
    {
      t: { value: null },
      ao: { value: null },
      bl: { value: null },
      tD: { value: null },
      tB: { value: null },
      iP: { value: new THREE.Matrix4() },
      zf: { value: 50 },
      kF: { value: 0 },
      kAO: { value: 0.95 },
      kB: { value: 0.5 },
    },
  );
  let rt,
    rtAO,
    rtAO2,
    blurA,
    blurB,
    blurC,
    mips = [],
    ups = [];
  function pass(m, target) {
    fsq.material = m;
    renderer.setRenderTarget(target);
    renderer.render(fsScene, fsCam);
  }
  let high = true;
  function resize() {
    W = stage.clientWidth;
    H = stage.clientHeight;
    if (!W || !H) return;
    const dpr = high ? Math.min(1.5, devicePixelRatio || 1) : 1;
    renderer.setPixelRatio(dpr);
    renderer.setSize(W, H, false);
    const w = Math.round(W * dpr),
      h = Math.round(H * dpr);
    [rt, rtAO, rtAO2, blurA, blurB, blurC, ...mips, ...ups].forEach((r) => r && r.dispose());
    rt = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      samples: high ? Math.min(4, gl.getParameter(gl.MAX_SAMPLES)) : 0,
    });
    rt.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    const q = (k, type) =>
      new THREE.WebGLRenderTarget(Math.max(1, w >> k), Math.max(1, h >> k), { type, depthBuffer: false });
    rtAO = q(1, THREE.UnsignedByteType);
    rtAO2 = q(1, THREE.UnsignedByteType);
    blurA = q(1, THREE.HalfFloatType);
    blurB = q(2, THREE.HalfFloatType);
    blurC = q(1, THREE.HalfFloatType);
    mips = [];
    ups = [];
    const n = high ? 6 : 4;
    for (let i = 1; i <= n; i++) {
      mips.push(q(i, THREE.HalfFloatType));
      if (i < n) ups.push(q(i, THREE.HalfFloatType));
    }
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    aimCam();
    Object.assign(cam, goal);
  }
  function setQuality(v) {
    high = v === 'high';
    const s = high ? 2048 : 1024;
    sun.shadow.mapSize.set(s, s);
    if (sun.shadow.map) {
      sun.shadow.map.dispose();
      sun.shadow.map = null;
    }
    mOut.uniforms.kAO.value = high ? 0.95 : 0;
    shadowDirty = true;
    needsResize = true;
  }
  let lens = 0;
  function draw() {
    renderer.info.reset();
    camera.updateMatrixWorld();
    renderer.setRenderTarget(spillRT);
    renderer.setClearColor(0, 1);
    renderer.clear();
    renderer.render(spillScene, spillCam);
    if (shadowDirty) {
      renderer.shadowMap.needsUpdate = true;
      shadowDirty = false;
    }
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera);
    if (high) {
      const u = mAO.uniforms;
      u.tD.value = rt.depthTexture;
      u.iP.value.copy(camera.projectionMatrixInverse);
      u.px.value.set(1 / rtAO.width, 1 / rtAO.height);
      u.ps.value = rtAO.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
      pass(mAO, rtAO);
      const b = mBlur.uniforms;
      b.t.value = rtAO.texture;
      b.tD.value = rt.depthTexture;
      b.iP.value.copy(camera.projectionMatrixInverse);
      b.px.value.set(1 / rtAO.width, 1 / rtAO.height);
      pass(mBlur, rtAO2);
    }
    let src = rt;
    mips.forEach((m, i) => {
      mDown.uniforms.t.value = src.texture;
      mDown.uniforms.px.value.set(1 / src.width, 1 / src.height);
      mDown.uniforms.first.value = i ? 0 : 1;
      pass(mDown, m);
      src = m;
    });
    for (let i = ups.length - 1; i >= 0; i--) {
      mUp.uniforms.t.value = src.texture;
      mUp.uniforms.b.value = mips[i].texture;
      mUp.uniforms.px.value.set(1 / src.width, 1 / src.height);
      pass(mUp, ups[i]);
      src = ups[i];
    }
    if (reduced) lens = 0;
    else lens += ((camMode && high ? 0.9 : 0) - lens) * 0.08;
    const o = mOut.uniforms;
    o.kF.value = lens > 0.02 ? lens : 0;
    if (o.kF.value) {
      const d = (a, b) => {
        mDown.uniforms.first.value = 0;
        mDown.uniforms.t.value = a.texture;
        mDown.uniforms.px.value.set(1 / a.width, 1 / a.height);
        pass(mDown, b);
      };
      d(rt, blurA);
      d(blurA, blurB);
      d(blurB, blurC);
      o.tB.value = blurC.texture;
      o.tD.value = rt.depthTexture;
      o.iP.value.copy(camera.projectionMatrixInverse);
      o.zf.value = cam.d / orbit.z;
    }
    mOut.uniforms.t.value = rt.texture;
    mOut.uniforms.ao.value = rtAO2.texture;
    mOut.uniforms.bl.value = src.texture;
    pass(mOut, null);
  }

  function project(x, y, z) {
    V.set(x, y, z).project(camera);
    return [((1 + V.x) * W) / 2, ((1 - V.y) * H) / 2];
  }
  const screenOf = new Map();
  function labels() {
    screenOf.clear();
    let prev = -Infinity;
    for (const a of agents) {
      const v = vis.get(a.id),
        pm = a.id === 'pm',
        x = pm ? XP : XH;
      const [px, py] = project(x, 0.55 * v.s, v.z);
      const radius = Math.abs(project(x + 0.85 * v.s, 0.55 * v.s, v.z)[0] - px);
      screenOf.set(a.id, [px, py, radius]);
      const b = v.label;
      // Keep the worker captions beside the heads, with separate lines even in
      // a dense view. Offscreen heads should not leave stray keyboard targets.
      b.hidden = px < 0 || px > W || py < 0 || py > H;
      if (b.hidden) continue;
      const compact = agents.length > 7;
      const width = Math.min(110, Math.max(58, W * 0.14));
      // Worker captions share a right edge next to their head.
      const left = pm ? px : px - radius - 4;
      const maxWidth = pm ? 130 : width;
      let y = pm ? Math.max(24, py - radius * 0.8) : py + (compact ? 9 : 12);
      if (!pm) {
        y = Math.max(prev + (compact ? 20 : 25), y);
        prev = y;
      }
      b.classList.toggle('is-side', !pm);
      b.style.maxWidth = maxWidth + 'px';
      b.style.left = Math.round(pm ? clamp(left, maxWidth / 2, W - maxWidth / 2) : clamp(left, maxWidth, W)) + 'px';
      b.style.top = Math.round(y) + 'px';
      if (y > H) b.hidden = true;
    }
    liftPmLabel();
    let lastY = -Infinity;
    PROV.forEach((p, i) => {
      const [x, y] = project(XPORT + 0.74, 0.28, portZ(i));
      p.label.hidden = x < 0 || x > W - 45 || y < 7 || y > H - 7 || y - lastY < 18;
      if (p.label.hidden) return;
      lastY = y;
      p.label.style.left = Math.round(x) + 'px';
      p.label.style.top = Math.round(y) + 'px';
      p.label.style.maxWidth = W - x - 3 + 'px';
    });
  }
  // A short or narrow stage can push the worker captions into the PM caption.
  // Move the PM caption above the column then, so neither name is covered.
  function liftPmLabel() {
    const pm = vis.get('pm')?.label;
    if (!pm || pm.hidden) return;
    const own = pm.getBoundingClientRect();
    const others = agents
      .filter((a) => a.id !== 'pm')
      .map((a) => vis.get(a.id).label)
      .filter((b) => !b.hidden)
      .map((b) => b.getBoundingClientRect());
    if (!others.some((r) => r.left < own.right && own.left < r.right && r.top < own.bottom && own.top < r.bottom)) return;
    const top = Math.min(...others.map((r) => r.top)) - stage.getBoundingClientRect().top;
    pm.style.top = Math.max(own.height, Math.round(top) - 3) + 'px';
  }
  const hit = (e) => {
    const b = canvas.getBoundingClientRect(),
      x = e.clientX - b.left,
      y = e.clientY - b.top;
    let best = null,
      bd = 1;
    for (const a of agents) {
      const s = screenOf.get(a.id);
      if (!s) continue;
      const d = Math.hypot(x - s[0], (y - s[1]) * 1.15) / Math.max(16, s[2]);
      if (d < bd) {
        bd = d;
        best = a.id;
      }
    }
    return best;
  };
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, oy: orbit.y, op: orbit.p, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!e.isPrimary) return;
    if (!drag) {
      canvas.style.cursor = hit(e) ? 'pointer' : 'grab';
      return;
    }
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 5) drag.moved = true;
    if (drag.moved) {
      canvas.style.cursor = 'grabbing';
      orbit.y = clamp(drag.oy - dx * 0.004, -0.7, 0.8);
      orbit.p = clamp(drag.op + dy * 0.003, -0.4, 0.35);
      invalidate();
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!e.isPrimary) return;
    const click = drag && !drag.moved;
    drag = null;
    canvas.style.cursor = 'grab';
    if (click) {
      const id = hit(e);
      if (id) focus(id);
    }
  });
  canvas.addEventListener('lostpointercapture', () => {
    drag = null;
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey) return;
      e.preventDefault();
      orbit.z = clamp(orbit.z * Math.exp(-e.deltaY * 0.001), 0.75, 2.4);
      invalidate();
    },
    { passive: false },
  );
  function resetCamera() {
    camMode = null;
    orbit.y = orbit.p = 0;
    orbit.z = 1;
    if (W > 60 && H > 90) aimCam();
    invalidate();
  }
  function focus(id) {
    if (!by(id)) return;
    if (selected !== id) selectAgent(id);
    camMode = id;
    orbit.y = orbit.p = 0;
    orbit.z = 1;
    aimCam();
    invalidate();
  }

  let visualKey,
    layoutKey = '',
    lastActivity,
    visible = false,
    failed = false,
    needsResize = true,
    raf = 0,
    last = 0,
    settling = 0;
  function updateState({
    agents: all = [],
    permissions = [],
    selectedAgentId,
    pool = {},
    activities = [],
  }) {
    if (failed) return;
    // The approval panel also uses the first pending request, not the selected agent.
    const pending = permissions[0];
    const blocked = new Set(permissions.map((req) => req.agent_id));
    selected = selectedAgentId;
    for (const p of PROV) {
      const entry = pool[p.key];
      const name = entry?.label || p.key;
      const alias = { claude_cli: 'claudecode', ai_studio: 'gemini', cliproxy: 'cliproxyapi' }[p.key];
      p.aliases = [normalized(p.key), normalized(name), alias].filter(Boolean);
      p.status = entry?.status;
      if (p.label.textContent !== name) p.label.textContent = name;
      p.label.dataset.status = p.status || 'unknown';
    }
    let shown = all;
    if (all.length > MAX) {
      const priority = new Set([pending?.agent_id, selected, 'pm']);
      shown = all.filter((a) => priority.has(a.id));
      shown.push(...all.filter((a) => !priority.has(a.id)).slice(0, MAX - shown.length));
    }
    agents = shown.map((raw) => {
      const requestId = pending?.agent_id === raw.id ? pending.request_id : null;
      const state = blocked.has(raw.id) || raw.status === 'Blocked'
        ? 'blocked'
        : raw.status === 'Running'
          ? 'run'
          : raw.status === 'Completed'
            ? 'stopped'
            : 'waiting';
      return {
        id: raw.id,
        name: raw.name || raw.id,
        tool: raw.last_tool,
        status: raw.status,
        state,
        requestId,
        chain: routes(raw, PROV),
      };
    });
    const nextVisual = JSON.stringify([
      agents, selected, activities[0]?.id, PROV.map((p) => [p.status, p.label.textContent]),
      window.I18N.locale,
    ]);
    if (visualKey === nextVisual) return;
    visualKey = nextVisual;
    const key = JSON.stringify(agents.map((a) => [a.id, a.chain]));
    const changed = layoutKey !== key;
    if (changed) {
      layoutKey = key;
      layout();
    }
    if (camMode && (selected !== camMode || !by(camMode))) resetCamera();
    else if (camMode && changed && W > 60 && H > 90) aimCam();
    const recent = activities[0];
    for (const a of agents) {
      const v = vis.get(a.id),
        b = v.label;
      const status = t('status.' + (a.state === 'blocked' ? 'blocked' : a.status?.toLowerCase() || 'waiting'));
      if (b.textContent !== a.name) b.textContent = a.name;
      b.title = a.name + ' · ' + status;
      b.setAttribute('aria-label', b.title);
      b.setAttribute('aria-pressed', String(selected === a.id));
      b.classList.toggle('is-selected', selected === a.id);
      b.classList.toggle('is-pending', a.state === 'blocked');
      b.classList.toggle('is-compact', agents.length > 7);
      if (a.requestId) b.dataset.requestId = a.requestId;
      else delete b.dataset.requestId;
      if (
        !reduced &&
        visible &&
        !document.hidden &&
        lastActivity &&
        recent?.id &&
        recent.id !== lastActivity &&
        recent.agent_id === a.id
      ) {
        v.pressAt = T + 0.15;
        if (a.tool === 'Edit' || a.tool === 'Write') v.bladeAt = T + 0.2;
        const pm = vis.get('pm');
        if (pm && a.id !== 'pm') pm.yawT = Math.atan2(v.zT - ZP, XH - XP);
      }
      const k = TOOLS.indexOf(a.tool);
      if (k >= 0) v.turT = (k * Math.PI) / 3;
    }
    lastActivity = recent?.id;
    shadowDirty = true;
    invalidate();
  }
  function setOptions({ reduced: motion = reduced, low = !high }) {
    reduced = motion;
    if (reduced) for (const v of vis.values()) v.pressAt = v.bladeAt = v.hit = v.bl = 0;
    if (high === !!low) setQuality(low ? 'low' : 'high');
    invalidate();
  }
  function schedule() {
    if (!raf && visible && !document.hidden && !failed) raf = requestAnimationFrame(frame);
  }
  function invalidate() {
    settling = 2.6;
    schedule();
  }
  function pause() {
    cancelAnimationFrame(raf);
    raf = 0;
    last = 0;
  }
  function setVisible(value) {
    visible = value;
    if (!visible || document.hidden) pause();
    else invalidate();
  }
  function handleVisibility() {
    setVisible(visible);
  }
  const observer = new ResizeObserver(() => {
    needsResize = true;
    invalidate();
  });
  function fail(err) {
    if (failed) return;
    failed = true;
    pause();
    observer.disconnect();
    document.removeEventListener('visibilitychange', handleVisibility);
    renderer.dispose();
    canvas.remove();
    for (const p of PROV) p.label.remove();
    for (const v of vis.values()) v.label.remove();
    onError(err);
  }
  function frame(now) {
    raf = 0;
    if (!visible || document.hidden || failed) return;
    try {
      if (needsResize) {
        if (stage.clientWidth <= 60 || stage.clientHeight <= 90) return;
        needsResize = false;
        resize();
      }
      if (!reduced && last && now - last < (high ? 15 : 60)) {
        schedule();
        return;
      }
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 30;
      last = now;
      T += dt;
      settling -= dt;
      mechanics(dt);
      moveCam(dt);
      light();
      draw();
      labels();
      if (!reduced && (settling > 0 || agents.some((a) => a.state === 'run' || a.state === 'blocked'))) schedule();
    } catch (err) {
      fail(err);
    }
  }
  canvas.addEventListener('webglcontextlost', () => fail(new Error('WebGL context lost')));
  stage.append(canvas, ...PROV.map((p) => p.label));
  observer.observe(stage);
  document.addEventListener('visibilitychange', handleVisibility);
  return { updateState, setVisible, setOptions, resetCamera, focus };
}
