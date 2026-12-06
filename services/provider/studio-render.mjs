// An orthographic CPU renderer. Triangles use an interpolated depth buffer and
// studio lighting; spheres use the near ray intersection for each covered pixel.
export const STUDIO_SCENES = Object.freeze(['orbit', 'prism', 'dune']);
const TAU = Math.PI * 2;
const palettes = {
  orbit: { sky: [10, 24, 26], haze: [41, 72, 69], ground: [15, 34, 34], light: [105, 141, 113] },
  prism: { sky: [15, 18, 42], haze: [45, 46, 79], ground: [22, 25, 48], light: [118, 102, 164] },
  dune: { sky: [43, 27, 28], haze: [119, 66, 49], ground: [67, 41, 36], light: [211, 141, 92] },
};
const clay = {
  jade: { color: [59, 168, 137], metal: 0.7, gloss: 1, rough: 0.3 },
  brass: { color: [214, 158, 83], metal: 0.8, gloss: 0.95, rough: 0.24 },
  bead: { color: [243, 124, 65], metal: 0.4, gloss: 0.85, rough: 0.48 },
  cobalt: { color: [87, 125, 216], metal: 0.7, gloss: 1, rough: 0.22 },
  amber: { color: [222, 139, 75], metal: 0.45, gloss: 0.9, rough: 0.36 },
  pearl: { color: [249, 184, 125], metal: 0.32, gloss: 0.75, rough: 0.4 },
};
const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));

// Roll/pitch/yaw are compiled to a matrix once per object.
function rotation(pitch, yaw, roll) {
  const a = Math.cos(pitch),
    b = Math.sin(pitch),
    c = Math.cos(yaw),
    d = Math.sin(yaw),
    e = Math.cos(roll),
    f = Math.sin(roll);
  return [
    c * e,
    b * d * e - a * f,
    a * d * e + b * f,
    c * f,
    b * d * f + a * e,
    a * d * f - b * e,
    -d,
    b * c,
    a * c,
  ];
}
function rotate(m, x, y, z) {
  return [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
}

// Turn the whole sculpture about its origin, first around its upright axis
// and then around the horizontal screen axis. The camera and lights stay put.
function viewRotation(view) {
  if (view === undefined) return null;
  if (!Number.isFinite(view?.yaw) || !Number.isFinite(view?.pitch))
    throw new RangeError('View angles must be finite degrees');
  const radians = (degrees) => {
    const turn = degrees % 360;
    return (turn < 0 ? turn + 360 : turn) * Math.PI / 180;
  };
  const yaw = radians(view.yaw), pitch = radians(view.pitch);
  if (!yaw && !pitch) return null;
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  return [cy, 0, sy, sp * sy, cp, -sp * cy, -cp * sy, sp, cp * cy];
}

function lighting(x, y, z, m, pigment = 1) {
  const inv = 1 / (Math.hypot(x, y, z) || 1);
  x *= inv;
  y *= inv;
  z *= inv;
  const diffuse = clamp(-0.5 * x + 0.73 * y + 0.46 * z);
  const fill = clamp(0.82 * x + 0.23 * y - 0.3 * z);
  const rim = Math.pow(1 - clamp(z), 2.7);
  // Reflected soft boxes and a dark flag give polished surfaces distinct
  // sculptural highlights even where their base pigment is very dark.
  const rx = 2 * z * x,
    ry = 2 * z * y,
    rz = 2 * z * z - 1;
  const strip = (cx, cy, cz, px, py) => {
    const dot = rx * cx + ry * cy + rz * cz;
    return Math.exp(-(Math.pow(rx - cx, 2) * px + Math.pow(ry - cy, 2) * py)) * clamp((dot - 0.1) * 2);
  };
  const softbox = strip(-0.46, 0.65, 0.6, 7, 36) + 0.75 * strip(0.82, 0.22, 0.51, 36, 4);
  const glint = Math.pow(clamp(-0.32 * x + 0.38 * y + 0.86 * z), 40 - 0.5 * m.rough);
  const flag = clamp((rx + 0.2) * 3) * clamp((-ry + 0.16) * 4) * clamp((rz + 0.3) * 3);
  const tone =
    (0.24 + 0.74 * diffuse + 0.31 * fill + 0.12 * clamp(y)) * (1 - 0.25 * m.metal * flag) * pigment;
  const white = (softbox * 64 + glint * 76) * m.gloss;
  const edge = rim * (18 + 35 * m.metal);
  return [
    clamp(tone * m.color[0] + white * 1.08 + edge * 0.88 + fill * 13, 0, 255),
    clamp(tone * m.color[1] + white * 1.07 + edge * 1.04 + fill * 9, 0, 255),
    clamp(tone * m.color[2] + white * 1.02 + edge * 1.1 + fill * 8, 0, 255),
  ];
}

function framebuffer(width, height, scene, seed, turn) {
  const rgb = new Uint8Array(width * height * 3),
    depth = new Float32Array(width * height).fill(-Infinity);
  const scale = height / 3.52,
    pitch = 0.16,
    cp = Math.cos(pitch),
    sp = Math.sin(pitch);
  const originX = width * 0.5,
    originY = height * 0.505,
    p = palettes[scene];
  // The studio cyclorama and broad reflected pools are smooth separable
  // Gaussians. Calculate their horizontal components only once per column.
  const columns = Array.from({ length: width }, (_, i) => {
    const x = (i + 0.5) / width,
      px = (i - originX) / scale;
    return {
      glow: Math.exp(-7.65 * (x - 0.44) ** 2),
      light: Math.exp(-8 * (x - 0.16) ** 2),
      warm: Math.exp(-13 * (x - 0.85) ** 2),
      shadow: Math.exp(-1.05 * (px - 0.18) ** 2),
      contact: Math.exp(-4 * (px - 0.04) ** 2),
      floorLight: Math.exp(-2.7 * (px + 0.83) ** 2),
      edge: (x - 0.5) ** 2 * 2,
    };
  });
  const warmColor = scene === 'orbit' ? [39, 21, 8] : scene === 'prism' ? [30, 16, 45] : [56, 26, 8];
  const dither = [
    0, 0.5, 0.125, 0.625, 0.75, 0.25, 0.875, 0.375, 0.1875, 0.6875, 0.0625, 0.5625, 0.9375, 0.4375,
    0.8125, 0.3125,
  ];
  for (let j = 0; j < height; j++) {
    const y = (j + 0.5) / height,
      py = (j - originY) / scale,
      floor = clamp((y - 0.5) * 3);
    const rowGlow = Math.exp(-6 * (y - 0.5) ** 2),
      rowLight = Math.exp(-14 * (y - 0.53) ** 2) * 0.21;
    const rowWarm = Math.exp(-6.5 * (y - 0.49) ** 2),
      rowShadow = Math.exp(-33 * (py - 1.29) ** 2) * 0.55;
    const rowContact = Math.exp(-220 * (py - 1.28) ** 2) * 0.31,
      rowEdge = (y - 0.5) ** 2 * 2;
    const floorLight = Math.exp(-35 * (py - 1.35) ** 2) * 0.12;
    for (let i = 0; i < width; i++) {
      const c = columns[i],
        glow = c.glow * rowGlow,
        light = c.light * rowLight + c.floorLight * floorLight;
      const shadow = c.shadow * rowShadow + c.contact * rowContact;
      const vignette = 1 - 0.25 * (c.edge + rowEdge),
        grain = dither[((i + seed) & 3) + (j & 3) * 4] - 0.5;
      const idx = (j * width + i) * 3;
      for (let k = 0; k < 3; k++) {
        const bg =
          (p.sky[k] * (1 - floor) + p.ground[k] * floor) * (1 - 0.55 * glow) +
          p.haze[k] * glow * 0.57 +
          p.light[k] * light +
          warmColor[k] * c.warm * rowWarm;
        rgb[idx + k] = clamp(bg * vignette * (1 - shadow) + grain, 0, 255);
      }
    }
  }
  const projectWorld = (x, y, z, color) => [
    originX + x * scale,
    originY - (cp * y - sp * z) * scale,
    sp * y + cp * z,
    ...color,
  ];
  const project = turn ? (x, y, z, color) => projectWorld(...rotate(turn, x, y, z), color) : projectWorld;
  const shade = turn ? (x, y, z, material, pigment) => lighting(...rotate(turn, x, y, z), material, pigment) : lighting;
  function triangle(a, b, c) {
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      vx = c[0] - a[0],
      vy = c[1] - a[1],
      area = ux * vy - uy * vx;
    if (Math.abs(area) < 0.0001) return;
    const minX = Math.max(0, Math.ceil(Math.min(a[0], b[0], c[0]) - 0.5)),
      maxX = Math.min(width - 1, Math.floor(Math.max(a[0], b[0], c[0]) - 0.5));
    const minY = Math.max(0, Math.ceil(Math.min(a[1], b[1], c[1]) - 0.5)),
      maxY = Math.min(height - 1, Math.floor(Math.max(a[1], b[1], c[1]) - 0.5));
    const inv = 1 / area;
    for (let j = minY; j <= maxY; j++) {
      const dy = j + 0.5 - a[1];
      let w = ((minX + 0.5 - a[0]) * vy - dy * vx) * inv,
        v = (ux * dy - uy * (minX + 0.5 - a[0])) * inv;
      for (let i = minX; i <= maxX; i++, w += vy * inv, v -= uy * inv) {
        if (w < -0.00001 || v < -0.00001 || w + v > 1.00001) continue;
        const pos = j * width + i,
          z = a[2] + w * (b[2] - a[2]) + v * (c[2] - a[2]);
        if (z <= depth[pos]) continue;
        depth[pos] = z;
        for (let k = 0; k < 3; k++)
          rgb[pos * 3 + k] = a[k + 3] + w * (b[k + 3] - a[k + 3]) + v * (c[k + 3] - a[k + 3]);
      }
    }
  }
  function sphere(center, radius, material, texture = 0) {
    const [cx, cy, cz] = project(...center, []),
      r = radius * scale;
    for (let j = Math.max(0, Math.ceil(cy - r)); j < Math.min(height, cy + r); j++) {
      const y = (cy - j - 0.5) / r;
      for (let i = Math.max(0, Math.ceil(cx - r)); i < Math.min(width, cx + r); i++) {
        const x = (i + 0.5 - cx) / r,
          p = 1 - x * x - y * y;
        if (p <= 0) continue;
        const nz = Math.sqrt(p),
          z = cz + nz * radius,
          index = j * width + i;
        if (z <= depth[index]) continue;
        const wy = cp * y + sp * nz,
          wz = -sp * y + cp * nz;
        // The ray normal is already in world space. Its inverse rotation
        // locates the painted stripe on the sphere as the sculpture turns.
        const tx = turn ? turn[0] * x + turn[3] * wy + turn[6] * wz : x;
        const ty = turn ? turn[1] * x + turn[4] * wy + turn[7] * wz : wy;
        const pigment =
          1 + texture * (Math.sin(ty * 144 + tx * 2) * 0.03 + Math.sin(ty * 21 + tx * 2) * 0.05);
        const color = lighting(x, wy, wz, material, pigment);
        depth[index] = z;
        rgb.set(color, index * 3);
      }
    }
  }
  return { rgb, project, shade, triangle, sphere };
}
function torus(frame, center, major, minor, angles, material, segments = 92, sides = 26) {
  const m = rotation(...angles),
    rows = [];
  for (let j = 0; j < segments; j++) {
    const u = (j * TAU) / segments,
      cu = Math.cos(u),
      su = Math.sin(u),
      row = [];
    for (let i = 0; i < sides; i++) {
      const v = (i * TAU) / sides,
        cv = Math.cos(v),
        sv = Math.sin(v),
        r = major + minor * cv;
      const [x, y, z] = rotate(m, cu * r, su * r, minor * sv);
      let tangent = 0,
        pigment = 1;
      if (material === clay.jade) {
        // The outside shoulder is fluted. A quieter mottled glaze continues
        // around the inner curve of the cast jade band.
        const shoulder = clamp((cv - 0.55) * 4);
        tangent = 0.19 * shoulder * Math.sin(48 * u);
        pigment =
          0.96 +
          0.045 * Math.sin(5 * u + 2 * v + 0.8 * Math.sin(3 * v - u)) +
          0.035 * Math.cos(3 * u - v) -
          0.06 * shoulder * (1 + Math.cos(48 * u)) * 0.5;
      }
      const n = rotate(m, cu * cv - su * tangent, su * cv + cu * tangent, sv);
      row.push(
        frame.project(center[0] + x, center[1] + y, center[2] + z, frame.shade(...n, material, pigment)),
      );
    }
    rows.push(row);
  }
  for (let j = 0; j < segments; j++) {
    const a = rows[j],
      b = rows[(j + 1) % segments];
    for (let i = 0; i < sides; i++) {
      const k = (i + 1) % sides;
      frame.triangle(a[i], b[i], b[k]);
      frame.triangle(a[i], b[k], a[k]);
    }
  }
}
function orbit(frame, t) {
  const pose = [-0.16 + 0.21 * Math.sin(t), -0.83 + 0.15 * Math.cos(t), -0.45 + 0.13 * Math.sin(t * 0.9)];
  const center = [-0.24, 0.04, 0];
  torus(frame, center, 1.06, 0.265, pose, clay.jade, 144, 30);
  // Parallel brass inlays follow the cross-section of the larger cast torus.
  const m = rotation(...pose);
  for (const v of [0.65, 0.91]) {
    const offset = rotate(m, 0, 0, 0.262 * Math.sin(v));
    torus(
      frame,
      center.map((n, i) => n + offset[i]),
      1.06 + 0.262 * Math.cos(v),
      0.007,
      pose,
      clay.brass,
      96,
      6,
    );
  }
  frame.sphere([-0.12 + 0.12 * Math.sin(t), 0.11 + 0.11 * Math.cos(t), 0.22], 0.43, clay.bead, 0.8);
  torus(
    frame,
    [-0.05, -0.04, 0.05],
    1.52,
    0.019,
    [1.19, -0.08, 0.34 + 0.12 * Math.sin(t)],
    clay.brass,
    112,
    7,
  );
  const theta = -0.46 + 0.21 * Math.cos(t),
    p = rotate(
      rotation(1.19, -0.08, 0.34 + 0.12 * Math.sin(t)),
      1.52 * Math.cos(theta),
      1.52 * Math.sin(theta),
      0,
    );
  frame.sphere([p[0] - 0.05, p[1] - 0.04, p[2] + 0.05], 0.078, clay.pearl);
}
const facetColors = [
  [166, 169, 255],
  [96, 149, 238],
  [154, 130, 231],
  [137, 190, 252],
  [166, 218, 252],
  [109, 127, 211],
  [174, 145, 241],
  [187, 195, 255],
];
function crystal(frame, center, scale, angle) {
  const transform = rotation(0.12, angle, -0.28),
    ring = [];
  for (const [radius, y, phase] of [
    [0.49, 1.12, 0.1],
    [1, 0.42, 0],
    [0.79, -0.29, 0.25],
    [0.1, -1.32, 0.12],
  ]) {
    ring.push(
      Array.from({ length: 7 }, (_, i) => {
        const a = (i * TAU) / 7 + phase;
        const v = rotate(
          transform,
          radius * Math.cos(a) * scale,
          y * scale,
          radius * Math.sin(a) * scale,
        );
        return v.map((n, k) => center[k] + n);
      }),
    );
  }
  function facet(a, b, c, index) {
    const u = b.map((v, i) => v - a[i]),
      v = c.map((w, i) => w - a[i]);
    let x = u[1] * v[2] - u[2] * v[1],
      y = u[2] * v[0] - u[0] * v[2],
      z = u[0] * v[1] - u[1] * v[0];
    if (x * (a[0] - center[0]) + y * (a[1] - center[1]) + z * (a[2] - center[2]) < 0) {
      x = -x;
      y = -y;
      z = -z;
    }
    const color = frame.shade(x, y, z, { ...clay.cobalt, color: facetColors[index % facetColors.length] });
    const vertices = [a, b, c].map((p, k) =>
      frame.project(
        ...p,
        color.map((n) => clamp(n * (k === 1 ? 1.17 : 0.93) + 4, 0, 255)),
      ),
    );
    const inside = a.map((n, k) => n * 0.52 + b[k] * 0.19 + c[k] * 0.29);
    // Two offset facets beneath the polished face give the cut stone its
    // internal reflections. All subdivisions retain the original face depth.
    const tint = index % 3 === 1 ? [14, 27, 34] : [21, 12, 28];
    for (let k = 0; k < 3; k++) {
      const reflection = frame.project(
        ...inside,
        color.map((n, ch) => clamp(n * (0.75 + k * 0.09) + tint[ch], 0, 255)),
      );
      frame.triangle(vertices[k], vertices[(k + 1) % 3], reflection);
    }
  }
  for (let i = 0; i < 7; i++) {
    const k = (i + 1) % 7;
    for (let j = 0; j < 3; j++) {
      facet(ring[j][i], ring[j + 1][i], ring[j][k], j * 7 + i);
      facet(ring[j][k], ring[j + 1][i], ring[j + 1][k], j * 7 + i + 3);
    }
    if (i > 0 && i < 6) {
      facet(ring[0][0], ring[0][i], ring[0][k], i + 1);
      facet(ring[3][0], ring[3][k], ring[3][i], i);
    }
  }
}
function prism(frame, t) {
  crystal(frame, [0.06, 0.05, -0.05], 1.03, 0.2 + 0.55 * Math.sin(t));
  crystal(frame, [0.92, -0.43, -0.25], 0.46, 1.1 - 0.35 * Math.sin(t));
  frame.sphere([-0.83, -0.54, 0.12], 0.4, { ...clay.cobalt, color: [108, 194, 214] }, 0.8);
  torus(
    frame,
    [-0.04, 0.0, 0.02],
    1.42,
    0.015,
    [1.18, -0.23, -0.32 + 0.12 * Math.sin(t)],
    { ...clay.brass, color: [194, 202, 242] },
    100,
    7,
  );
}
function dune(frame, t) {
  // Each cross-section is a closed rib of a twisted elliptical shell.
  const transform = rotation(-0.22, -0.18, -0.42 + 0.17 * Math.sin(t));
  const tube = (x, a) => {
    const h = Math.sqrt(Math.max(0.012, 1 - x * x)),
      angle = a + 1.12 * x + 0.2 * Math.sin(t);
    const r = h * (0.99 + 0.14 * Math.sin(3 * a + 0.68 * x));
    return [x * 1.37, r * Math.cos(angle), 0.69 * r * Math.sin(angle)];
  };
  for (let j = 0; j < 37; j++) {
    const x = -0.984 + j * (1.968 / 36),
      rows = [];
    for (const [offset, bevel] of [
      [-0.024, 0.92],
      [-0.01, 1],
      [0.016, 1],
      [0.027, 0.92],
      [-0.024, 0.92],
    ]) {
      const row = [];
      for (let i = 0; i < 56; i++) {
        const a = (TAU * i) / 56,
          p = tube(clamp(x + offset, -0.998, 0.998), a),
          cp = Math.cos(a),
          sp = Math.sin(a);
        const n = rotate(transform, (offset < 0 ? -1 : 1) * (1 - bevel) * 8 + x * 0.43, cp, sp * 1.4);
        const q = rotate(transform, p[0], p[1] * bevel, p[2] * bevel);
        row.push(
          frame.project(
            q[0] - 0.12,
            q[1] - 0.17,
            q[2],
            frame.shade(...n, clay.amber, 0.9 + 0.12 * (j / 36)),
          ),
        );
      }
      rows.push(row);
    }
    for (let k = 0; k < 4; k++)
      for (let i = 0; i < 56; i++) {
        const n = (i + 1) % 56;
        frame.triangle(rows[k][i], rows[k + 1][i], rows[k][n]);
        frame.triangle(rows[k][n], rows[k + 1][i], rows[k + 1][n]);
      }
  }
  frame.sphere([0.73 + 0.14 * Math.cos(t), 0.7 + 0.1 * Math.sin(t), -0.45], 0.51, clay.pearl, 0.85);
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n >>> 0;
});
function chunk(type, data) {
  const result = new Uint8Array(data.length + 12),
    dv = new DataView(result.buffer);
  dv.setUint32(0, data.length);
  for (let j = 0; j < 4; j++) result[4 + j] = type.charCodeAt(j);
  result.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < result.length - 4; i++) crc = crcTable[(crc ^ result[i]) & 255] ^ (crc >>> 8);
  dv.setUint32(result.length - 4, (crc ^ 0xffffffff) >>> 0);
  return result;
}
async function encodePng(width, height, rgb) {
  const head = new Uint8Array(13),
    dv = new DataView(head.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  head[8] = 8;
  head[9] = 2;
  const stride = width * 3,
    scan = new Uint8Array((stride + 1) * height);
  for (let j = 0; j < height; j++) {
    const start = j * (stride + 1),
      originalStart = j * stride;
    scan[start] = 1; // Sub filter stores local differences for DEFLATE.
    for (let k = 0; k < stride; k++)
      scan[start + 1 + k] = rgb[originalStart + k] - (k >= 3 ? rgb[originalStart + k - 3] : 0);
  }
  const stream = new Blob([scan]).stream().pipeThrough(new CompressionStream('deflate'));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  const blocks = [
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    chunk('IHDR', head),
    chunk('IDAT', compressed),
    chunk('IEND', new Uint8Array()),
  ];
  const png = new Uint8Array(blocks.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const block of blocks) {
    png.set(block, offset);
    offset += block.length;
  }
  return png;
}

export async function renderStudioFrame({ scene = 'orbit', seed = 0, width = 256, height = 160, view } = {}) {
  if (
    !STUDIO_SCENES.includes(scene) ||
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed > 65535 ||
    !Number.isInteger(width) ||
    width < 64 ||
    width > 640 ||
    !Number.isInteger(height) ||
    height < 40 ||
    height > 400
  )
    throw new RangeError('Choose a supported scene, variation and image size');
  const frame = framebuffer(width, height, scene, seed, viewRotation(view));
  // Consecutive seeds animate the sculpture independently of its viewing angle.
  const t = ((seed * 0.07310175) % 1) * TAU;
  if (scene === 'orbit') orbit(frame, t);
  else if (scene === 'prism') prism(frame, t);
  else dune(frame, t);
  return encodePng(width, height, frame.rgb);
}
