/**
 * Génère les icônes PNG de la PWA sans dépendance externe.
 * Rendu en supersampling ×4 puis moyenne, encodage PNG via zlib natif.
 */
import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";

const INK = [0x12, 0x24, 0x1d];
const GROWTH = [0x0e, 0x7c, 0x6b];
const GOLD = [0xc0, 0x87, 0x2b];
const PAPER = [0xf2, 0xf5, 0xf3];

/* ---------- encodage PNG ---------- */
const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = ~0;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function encodePNG(rgb, w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let o = 0;
  for (let y = 0; y < h; y++) {
    raw[o++] = 0; // filtre None
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      raw[o++] = rgb[i];
      raw[o++] = rgb[i + 1];
      raw[o++] = rgb[i + 2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;   // profondeur
  ihdr[9] = 2;   // truecolor RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/* ---------- rendu ---------- */
/**
 * @param size    côté de l'icône en px
 * @param inset   marge du motif en fraction (0.10 = plein cadre, 0.26 = zone sûre maskable)
 */
function render(size, inset) {
  const SS = 4;                 // supersampling
  const S = size * SS;
  const acc = new Float64Array(S * S * 3);

  const put = (x, y, c) => {
    const i = (y * S + x) * 3;
    acc[i] = c[0]; acc[i + 1] = c[1]; acc[i + 2] = c[2];
  };

  // fond plein (indispensable pour maskable : pas de transparence)
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) put(x, y, INK);

  // repère du motif
  const m = inset * S;
  const x0 = m, x1 = S - m, y0 = m, y1 = S - m;
  const W = x1 - x0, H = y1 - y0;

  // courbe exponentielle : capital composé, normalisée sur [0,1]
  const K = 3.2;
  const curve = (t) => (Math.exp(K * t) - 1) / (Math.exp(K) - 1);

  // aire sous la courbe + trait supérieur
  const stroke = Math.max(2, S * 0.055);
  for (let px = Math.floor(x0); px < x1; px++) {
    const t = (px - x0) / W;
    const yTop = y1 - curve(t) * H;
    for (let py = Math.floor(yTop); py < y1; py++) {
      if (py < 0 || py >= S) continue;
      // dégradé vertical subtil growth -> plus sombre vers le bas
      const f = (py - yTop) / Math.max(1, y1 - yTop);
      const c = [
        GROWTH[0] + (INK[0] - GROWTH[0]) * f * 0.72,
        GROWTH[1] + (INK[1] - GROWTH[1]) * f * 0.72,
        GROWTH[2] + (INK[2] - GROWTH[2]) * f * 0.72,
      ];
      put(px, py, c);
    }
    for (let py = Math.floor(yTop - stroke); py < yTop; py++) {
      if (py < 0 || py >= S) continue;
      put(px, py, GOLD);
    }
  }

  // ligne de base
  const base = Math.max(2, S * 0.028);
  for (let py = Math.floor(y1); py < y1 + base && py < S; py++)
    for (let px = Math.floor(x0); px < x1; px++) put(px, py, PAPER);

  // downsample (anti-aliasing)
  const out = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = ((y * SS + dy) * S + (x * SS + dx)) * 3;
          r += acc[i]; g += acc[i + 1]; b += acc[i + 2];
        }
      }
      const n = SS * SS, o = (y * size + x) * 3;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
    }
  }
  return encodePNG(out, size, size);
}

const dir = path.resolve("public/icons");
fs.mkdirSync(dir, { recursive: true });

const files = [
  ["icon-192.png", 192, 0.17],
  ["icon-512.png", 512, 0.17],
  // maskable : motif confiné dans la zone sûre (cercle de 80%)
  ["icon-maskable-192.png", 192, 0.27],
  ["icon-maskable-512.png", 512, 0.27],
  ["apple-touch-icon.png", 180, 0.17],
];
for (const [name, size, inset] of files) {
  const buf = render(size, inset);
  fs.writeFileSync(path.join(dir, name), buf);
  console.log(`  ${name.padEnd(26)} ${size}×${size}  ${(buf.length / 1024).toFixed(1)} Ko`);
}
