"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { WebSocketServer } = require("ws");
const sharp = require("sharp");

// --- Constants ---
const WIDTH = 1000;
const HEIGHT = 1000;
const COOLDOWN_MS = 250;
const BATCH_INTERVAL_MS = 100;
const TOTAL_PIXELS = WIDTH * HEIGHT;
const PALETTE_SIZE = 256;
const MAPS_ENABLED = true;
const DATA_DIR = path.join(__dirname, "data");
const WORLD_FILE = path.join(DATA_DIR, "world.bin");
const HEATMAP_FILE = path.join(DATA_DIR, "heatmap.bin");
const WAL_FILE = path.join(DATA_DIR, "wal.log");
const MAPS_DIR = path.join(DATA_DIR, "maps");
const SNAPSHOT_INTERVAL_MS = 30000;
const PORT = 3000;

// --- Data Structures ---
const world = new Uint8Array(TOTAL_PIXELS);
const heatmap = new Uint32Array(TOTAL_PIXELS);
let dirty = [];

function generatePalette() {
  const colors = [];
  colors.push([255, 255, 255]);
  colors.push([0, 0, 0]);
  colors.push([230, 30, 30]);
  colors.push([30, 180, 30]);
  colors.push([30, 30, 230]);
  colors.push([230, 230, 30]);

  for (let i = 0; i < 10; i++) {
    const v = Math.round(24 + (i * (206 / 9)));
    colors.push([v, v, v]);
  }

  for (let hueIdx = 0; hueIdx < 15; hueIdx++) {
    const hue = hueIdx * 24;
    for (let litIdx = 0; litIdx < 16; litIdx++) {
      const lit = 10 + litIdx * (80 / 15);
      const sat = 90;
      colors.push(hslToRgb(hue, sat, lit));
    }
  }

  return colors;
}

function hslToRgb(h, s, l) {
  s /= 100;
  l /= 100;
  const k = n => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

const palette = generatePalette();

// --- Client tracking ---
const clients = new Set();
const cooldowns = new Map();

// --- Persistence Helpers ---
function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadWorld() {
  if (!fs.existsSync(WORLD_FILE)) return;
  const buf = fs.readFileSync(WORLD_FILE);
  const loaded = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const oldWidth = Math.round(Math.sqrt(loaded.length));
  if (oldWidth === WIDTH) {
    world.set(loaded.subarray(0, TOTAL_PIXELS));
  } else {
    console.log(`Resizing world from ${oldWidth}x${oldWidth} to ${WIDTH}x${HEIGHT}`);
    const copyRows = Math.min(oldWidth, HEIGHT);
    const copyCols = Math.min(oldWidth, WIDTH);
    for (let y = 0; y < copyRows; y++) {
      for (let x = 0; x < copyCols; x++) {
        world[y * WIDTH + x] = loaded[y * oldWidth + x];
      }
    }
  }
}

function loadHeatmap() {
  if (!fs.existsSync(HEATMAP_FILE)) return;
  const buf = fs.readFileSync(HEATMAP_FILE);
  const loaded = new Uint32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
  const oldWidth = Math.round(Math.sqrt(loaded.length));
  if (oldWidth === WIDTH) {
    heatmap.set(loaded.subarray(0, TOTAL_PIXELS));
  } else {
    console.log(`Resizing heatmap from ${oldWidth}x${oldWidth} to ${WIDTH}x${HEIGHT}`);
    const copyRows = Math.min(oldWidth, HEIGHT);
    const copyCols = Math.min(oldWidth, WIDTH);
    for (let y = 0; y < copyRows; y++) {
      for (let x = 0; x < copyCols; x++) {
        heatmap[y * WIDTH + x] = loaded[y * oldWidth + x];
      }
    }
  }
}

function replayWal() {
  if (!fs.existsSync(WAL_FILE)) return;
  const lines = fs.readFileSync(WAL_FILE, "utf-8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(",");
    if (parts.length !== 4) continue;
    const [, xs, ys, cs] = parts;
    const x = Number(xs);
    const y = Number(ys);
    const c = Number(cs);
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(c)) continue;
    if (x < 0 || x >= WIDTH || y < 0 || y >= HEIGHT || c < 0 || c >= PALETTE_SIZE) continue;
    const i = y * WIDTH + x;
    world[i] = c;
    heatmap[i]++;
  }
}

function appendWal(x, y, c) {
  fs.appendFile(WAL_FILE, `${Date.now()},${x},${y},${c}\n`, (err) => {
    if (err) console.error("WAL append error", err);
  });
}

function snapshot() {
  // Archive WAL before clearing (if non-empty)
  try {
    const stat = fs.statSync(WAL_FILE);
    if (stat.size > 0) {
      const archiveDir = path.join(DATA_DIR, "archive");
      if (!fs.existsSync(archiveDir)) {
        fs.mkdirSync(archiveDir, { recursive: true });
      }
      fs.copyFileSync(WAL_FILE, path.join(archiveDir, `wal-${Date.now()}.log`));
    }
  } catch {
    // WAL file doesn't exist yet — nothing to archive
  }

  fs.writeFileSync(WORLD_FILE, Buffer.from(world.buffer, world.byteOffset, world.byteLength));
  fs.writeFileSync(HEATMAP_FILE, Buffer.from(heatmap.buffer, heatmap.byteOffset, heatmap.byteLength));
  fs.writeFileSync(WAL_FILE, "");
}

// --- Boot ---
ensureDataDir();
loadWorld();
loadHeatmap();
replayWal();

// --- Express App ---
const app = express();
app.use(express.static(path.join(__dirname, "public")));
app.use("/maps", express.static(MAPS_DIR));

// --- HTTP Server ---
const server = app.listen(PORT, () => {
  console.log(`Listening on port ${PORT}`);
});

// --- WebSocket Server ---
const wss = new WebSocketServer({ server });

wss.on("connection", (ws) => {
  const id = crypto.randomUUID();
  ws._clientId = id;
  clients.add(ws);

  const worldBuf = Buffer.from(world.buffer, world.byteOffset, world.byteLength);
  ws.send(JSON.stringify({
    t: "init",
    world: worldBuf.toString("base64"),
    width: WIDTH,
    height: HEIGHT,
    paletteSize: PALETTE_SIZE,
    palette,
    cooldown: COOLDOWN_MS,
    batch: BATCH_INTERVAL_MS,
  }));

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.t === "draw") {
      const { x, y, c } = msg;

      // Validate
      if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(c)) return;
      if (x < 0 || x >= WIDTH || y < 0 || y >= HEIGHT || c < 0 || c >= PALETTE_SIZE) return;

      const i = y * WIDTH + x;
      if (world[i] === c) return;

      // Cooldown check
      const now = Date.now();
      const lastDraw = cooldowns.get(id) || 0;
      const elapsed = now - lastDraw;
      if (elapsed < COOLDOWN_MS) return;
      cooldowns.set(id, now);

      // Apply
      world[i] = c;
      heatmap[i]++;
      dirty.push([x, y, c]);

      // WAL
      appendWal(x, y, c);
    }
  });

  ws.on("close", () => {
    clients.delete(ws);
    cooldowns.delete(id);
  });
});

// --- Batching ---
setInterval(() => {
  if (dirty.length === 0) return;
  const batch = dirty;
  dirty = [];
  const payload = JSON.stringify({ t: "batch", updates: batch });
  for (const ws of clients) {
    if (ws.readyState === 1) {
      ws.send(payload);
    }
  }
}, BATCH_INTERVAL_MS);

// --- Daily Map Generation (12:00 Europe/Oslo) ---
function scheduleDailyMaps() {
  if (!MAPS_ENABLED) return;

  const CHECK_MS = 60000; // check every minute
  const TIME_ZONE = "Europe/Oslo";
  const RUN_HOUR = 12;
  let lastRunDate = null;

  setInterval(() => {
    const now = new Date();
    const local = new Date(now.toLocaleString("en-US", { timeZone: TIME_ZONE }));
    const hour = local.getHours();

    const dateId = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, "0")}-${String(local.getDate()).padStart(2, "0")}`;

    if (hour === RUN_HOUR && dateId !== lastRunDate) {
      lastRunDate = dateId;
      generateDailyMaps(local);
    }
  }, CHECK_MS);
}

function buildHeatmapPixels() {
  const heatColors = [
    [20, 20, 20],
    [0, 0, 64],
    [0, 0, 128],
    [0, 0, 192],
    [0, 64, 255],
    [0, 128, 255],
    [0, 192, 255],
    [0, 224, 160],
    [0, 192, 80],
    [80, 220, 0],
    [160, 240, 0],
    [240, 240, 0],
    [255, 180, 0],
    [255, 96, 0],
    [255, 0, 0],
  ];

  let maxVal = 0;
  for (let i = 0; i < TOTAL_PIXELS; i++) {
    if (heatmap[i] > maxVal) maxVal = heatmap[i];
  }
  if (maxVal === 0) maxVal = 1;

  const pixels = Buffer.alloc(TOTAL_PIXELS * 4);
  for (let i = 0; i < TOTAL_PIXELS; i++) {
    const raw = heatmap[i];
    const j = i * 4;

    if (raw === 0) {
      pixels[j] = 30; pixels[j + 1] = 30; pixels[j + 2] = 30; pixels[j + 3] = 255;
    } else {
      const t = Math.log(raw + 1) / Math.log(maxVal + 1);
      const idx = Math.min(14, Math.floor(t * heatColors.length));
      const [r, g, b] = heatColors[idx];
      pixels[j] = r; pixels[j + 1] = g; pixels[j + 2] = b; pixels[j + 3] = 255;
    }
  }

  return pixels;
}

function buildNormalMapPixels() {
  const pixels = Buffer.alloc(TOTAL_PIXELS * 4);
  for (let i = 0; i < TOTAL_PIXELS; i++) {
    const [r, g, b] = palette[world[i]];
    const j = i * 4;
    pixels[j] = r;
    pixels[j + 1] = g;
    pixels[j + 2] = b;
    pixels[j + 3] = 255;
  }
  return pixels;
}

async function writePng(pixels, outPath, colors) {
  await sharp(pixels, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } })
    .png({ palette: true, colors, dither: 0 })
    .toFile(outPath);
}

async function generateDailyMaps(dateObj) {
  try {
    if (!fs.existsSync(MAPS_DIR)) {
      fs.mkdirSync(MAPS_DIR, { recursive: true });
    }

    const dateStr = dateObj.toISOString().slice(0, 10); // YYYY-MM-DD
    const heatmapPath = path.join(MAPS_DIR, `heatmap-${dateStr}.png`);
    const normalmapPath = path.join(MAPS_DIR, `normalmap-${dateStr}.png`);

    await writePng(buildHeatmapPixels(), heatmapPath, 16);
    await writePng(buildNormalMapPixels(), normalmapPath, 256);

    console.log(`Daily heatmap saved: ${heatmapPath}`);
    console.log(`Daily normalmap saved: ${normalmapPath}`);
  } catch (err) {
    console.error("Failed to generate daily maps:", err);
  }
}

scheduleDailyMaps();

// --- CLI: one-off map generation ---
if (process.argv.includes("--generate-heatmap") || process.argv.includes("--generate-normalmap") || process.argv.includes("--generate-maps")) {
  (async () => {
    if (!MAPS_ENABLED) {
      console.log("Map generation is disabled.");
      process.exit(0);
    }

    console.log("Generating maps from current data…");
    await generateDailyMaps(new Date());
    console.log("Done. Exiting.");
    process.exit(0);
  })();
}

// --- Snapshot ---
setInterval(() => {
  snapshot();
}, SNAPSHOT_INTERVAL_MS);
