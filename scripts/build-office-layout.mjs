// Собирает раскладку офиса из комнат: сетка, стены, двери, полы и мебель.
//
// Запуск: npm run office:layout
// Результат: public/pixel-agents/assets/default-layout-1.json
//
// Главная комната (21×11) берётся как есть из scripts/office/base-room.json —
// это исходный дизайн pixel-agents. Новые комнаты описаны ниже: чтобы добавить
// ещё одну, достаточно дописать объект в ROOMS и мебель в FURNITURE.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const baseRoom = JSON.parse(fs.readFileSync(path.join(here, 'office', 'base-room.json'), 'utf8'));

const COLS = 44;
const ROWS = 21;
const OVERHANG = 1;

const WALL = 0;
const VOID = 255;
const WALL_COLOR = { h: 214, s: 30, b: -100, c: -55 };

/**
 * Комнаты (координаты в «дизайн-пространстве»: верхняя стена офиса — ряд 0,
 * к каждому y при генерации добавляется OVERHANG).
 */
const ROOMS = [
  // правый верх: переговорка и серверная
  { id: 'meeting', x: 22, y: 1, w: 10, h: 6, floor: 3, color: { h: 206, s: 28, b: -22, c: -75 } },
  { id: 'server', x: 22, y: 8, w: 10, h: 3, floor: 4, color: { h: 215, s: 16, b: -30, c: -60 } },
  // правый край: кабинет начальника и столовая
  { id: 'boss', x: 33, y: 1, w: 10, h: 6, floor: 7, color: { h: 25, s: 48, b: -43, c: -88 } },
  { id: 'dining', x: 33, y: 8, w: 10, h: 3, floor: 5, color: { h: 32, s: 40, b: -38, c: -82 } },
  // коридор на всю ширину
  { id: 'corridor', x: 1, y: 12, w: 42, h: 2, floor: 2, color: { h: 205, s: 12, b: -14, c: -20 } },
  // нижний ряд
  { id: 'utility', x: 1, y: 15, w: 10, h: 4, floor: 6, color: { h: 190, s: 14, b: -26, c: -30 } },
  { id: 'toilet', x: 12, y: 15, w: 6, h: 4, floor: 1, color: { h: 205, s: 8, b: -6, c: -5 } },
  { id: 'library', x: 19, y: 15, w: 11, h: 4, floor: 7, color: { h: 30, s: 44, b: -41, c: -84 } },
  { id: 'lounge', x: 31, y: 15, w: 6, h: 4, floor: 9, color: { h: 209, s: 20, b: -20, c: -40 } },
  // курилка: холодный кафель, лавки, пепельница
  { id: 'smoking', x: 38, y: 15, w: 5, h: 4, floor: 8, color: { h: 214, s: 8, b: -28, c: -40 } },
];

/** Двери: пробиваем стену в этих клетках. */
const DOORS = [
  // вход с улицы (левая стена) — через него ходят курьер и сотрудники
  { x: 0, y: 12 }, { x: 0, y: 13 },
  // главная комната → коридор
  { x: 5, y: 11 }, { x: 6, y: 11 },
  { x: 15, y: 11 }, { x: 16, y: 11 },
  // переговорка / серверная / столовая → коридор
  { x: 26, y: 11 }, { x: 27, y: 11 },
  { x: 30, y: 11 },
  { x: 38, y: 11 }, { x: 39, y: 11 },
  // главная комната → переговорка (две стены подряд: своя и перегородка)
  { x: 19, y: 3 }, { x: 19, y: 4 },
  { x: 20, y: 3 }, { x: 20, y: 4 },
  { x: 21, y: 3 }, { x: 21, y: 4 },
  // переговорка → кабинет начальника
  { x: 32, y: 3 }, { x: 32, y: 4 },
  // переговорка → серверная
  { x: 26, y: 7 }, { x: 27, y: 7 },
  // кабинет начальника → столовая
  { x: 38, y: 7 },
  // коридор → нижние комнаты
  { x: 5, y: 14 }, { x: 15, y: 14 }, { x: 24, y: 14 }, { x: 33, y: 14 }, { x: 40, y: 14 },
];

/** Мебель (координаты в дизайн-пространстве, если не указан absoluteRow). */
const FURNITURE = [
  // ── декор главной комнаты (висит над стеной, ряд 0 финальной сетки) ──
  { type: 'HANGING_PLANT', col: 1, row: 0, absoluteRow: true },
  { type: 'DOUBLE_BOOKSHELF', col: 2, row: 0, absoluteRow: true },
  { type: 'CLOCK', col: 5, row: 0, absoluteRow: true },
  { type: 'DOUBLE_BOOKSHELF', col: 7, row: 0, absoluteRow: true },
  { type: 'HANGING_PLANT', col: 9, row: 0, absoluteRow: true },
  { type: 'SMALL_PAINTING', col: 12, row: 0, absoluteRow: true },
  { type: 'LARGE_PAINTING', col: 14, row: 0, absoluteRow: true },
  { type: 'SMALL_PAINTING_2', col: 17, row: 0, absoluteRow: true },
  { type: 'PLANT_2', col: 11, row: 2, absoluteRow: true },
  { type: 'PLANT', col: 18, row: 2, absoluteRow: true },

  // ── переговорка ──
  { type: 'WHITEBOARD', col: 26, row: 0, absoluteRow: true },
  { type: 'LARGE_PAINTING', col: 30, row: 0, absoluteRow: true },
  { type: 'CLOCK', col: 22, row: 0, absoluteRow: true },
  { type: 'TABLE_FRONT', col: 25, row: 2 },
  { type: 'WOODEN_CHAIR_SIDE', col: 24, row: 3 },
  { type: 'WOODEN_CHAIR_SIDE:left', col: 28, row: 3 },
  { type: 'CUSHIONED_BENCH', col: 25, row: 6 },
  { type: 'CUSHIONED_BENCH', col: 27, row: 6 },
  { type: 'PLANT', col: 22, row: 5 },
  { type: 'BIN', col: 31, row: 6 },

  // ── серверная ──
  { type: 'SERVER_RACK', col: 23, row: 8 },
  { type: 'SERVER_RACK', col: 25, row: 8 },
  { type: 'SERVER_RACK', col: 27, row: 8 },
  { type: 'SERVER_RACK', col: 29, row: 8 },
  { type: 'POT', col: 22, row: 10 },
  { type: 'BIN', col: 31, row: 10 },

  // ── кабинет начальника ──
  { type: 'LARGE_PAINTING', col: 39, row: 0, absoluteRow: true },
  { type: 'CLOCK', col: 34, row: 0, absoluteRow: true },
  { type: 'DESK_FRONT', col: 36, row: 3 },
  { type: 'PC_FRONT_OFF', col: 37, row: 3 },
  { type: 'CUSHIONED_BENCH', col: 37, row: 5 },
  { type: 'DOUBLE_BOOKSHELF', col: 33, row: 2 },
  { type: 'LARGE_PLANT', col: 41, row: 4 },
  { type: 'BIN', col: 42, row: 2 },

  // ── столовая ──
  { type: 'COFFEE', col: 34, row: 8 },
  { type: 'COFFEE', col: 35, row: 8 },
  { type: 'SMALL_TABLE_FRONT', col: 38, row: 8 },
  { type: 'CUSHIONED_BENCH', col: 37, row: 8 },
  { type: 'CUSHIONED_BENCH', col: 40, row: 8 },
  { type: 'POT', col: 42, row: 10 },
  { type: 'PLANT_2', col: 33, row: 9 },

  // ── кладовка ──
  { type: 'MOP_BUCKET', col: 2, row: 16 },
  { type: 'BIN', col: 8, row: 16 },
  { type: 'BOOKSHELF', col: 1, row: 15 },
  { type: 'POT', col: 9, row: 18 },

  // ── санузел ──
  { type: 'TOILET', col: 14, row: 16 },
  { type: 'SINK', col: 16, row: 16 },
  { type: 'POT', col: 12, row: 18 },

  // ── библиотека ──
  { type: 'DOUBLE_BOOKSHELF', col: 20, row: 15 },
  { type: 'DOUBLE_BOOKSHELF', col: 23, row: 15 },
  { type: 'DOUBLE_BOOKSHELF', col: 26, row: 15 },
  { type: 'CUSHIONED_BENCH', col: 21, row: 18 },
  { type: 'SMALL_TABLE_SIDE', col: 28, row: 16 },
  { type: 'WOODEN_CHAIR_SIDE', col: 27, row: 17 },
  { type: 'PLANT', col: 19, row: 17 },

  // ── лаунж ──
  { type: 'SOFA_FRONT', col: 32, row: 16 },
  { type: 'COFFEE_TABLE', col: 34, row: 17 },
  { type: 'POT', col: 36, row: 18 },
  { type: 'SMALL_PAINTING', col: 31, row: 14, absoluteRow: true },

  // ── курилка ──
  { type: 'CUSHIONED_BENCH', col: 39, row: 17 },
  { type: 'CUSHIONED_BENCH', col: 41, row: 17 },
  { type: 'POT', col: 40, row: 18 },
  { type: 'BIN', col: 42, row: 16 },
  { type: 'SMALL_PAINTING_2', col: 38, row: 14, absoluteRow: true },
  { type: 'PLANT', col: 38, row: 16 },

  // ── коридор ──
  { type: 'SMALL_PAINTING', col: 8, row: 11, absoluteRow: true },
  { type: 'SMALL_PAINTING_2', col: 20, row: 11, absoluteRow: true },
  { type: 'POT', col: 2, row: 12 },
  { type: 'BIN', col: 41, row: 13 },
];

const FOOTPRINTS = {
  WHITEBOARD: [2, 2],
  TABLE_FRONT: [3, 4],
  WOODEN_CHAIR_SIDE: [1, 1],
  'WOODEN_CHAIR_SIDE:left': [1, 1],
  LARGE_PAINTING: [2, 2],
  CLOCK: [1, 2],
  PLANT: [1, 2],
  PLANT_2: [1, 2],
  LARGE_PLANT: [2, 3],
  BIN: [1, 1],
  COFFEE: [1, 1],
  SMALL_TABLE_FRONT: [2, 2],
  SMALL_TABLE_SIDE: [1, 3],
  CUSHIONED_BENCH: [1, 1],
  BOOKSHELF: [2, 1],
  DOUBLE_BOOKSHELF: [2, 2],
  SMALL_PAINTING: [1, 2],
  SMALL_PAINTING_2: [1, 2],
  DESK_FRONT: [3, 2],
  PC_FRONT_OFF: [1, 1],
  SERVER_RACK: [1, 2],
  TOILET: [1, 1],
  SINK: [1, 1],
  MOP_BUCKET: [1, 1],
  SOFA_FRONT: [2, 1],
  COFFEE_TABLE: [2, 2],
  HANGING_PLANT: [1, 2],
  POT: [1, 1],
};

const WALL_MOUNTED = new Set([
  'WHITEBOARD',
  'LARGE_PAINTING',
  'SMALL_PAINTING',
  'SMALL_PAINTING_2',
  'CLOCK',
  'BOOKSHELF',
  'DOUBLE_BOOKSHELF',
  'HANGING_PLANT',
]);

// ── Сетка ─────────────────────────────────────────────────────────

const tiles = new Array(COLS * ROWS).fill(VOID);
const tileColors = new Array(COLS * ROWS).fill(null);
const furniture = [];

const setTile = (x, y, value, color) => {
  if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return;
  const index = y * COLS + x;
  tiles[index] = value;
  tileColors[index] = color ?? null;
};

// Всё поле — стены; верхний ряд пустой (на нём висят картины над стеной).
for (let y = 0; y < ROWS; y++) {
  for (let x = 0; x < COLS; x++) {
    if (y === 0) setTile(x, y, VOID, null);
    else setTile(x, y, WALL, WALL_COLOR);
  }
}

// Главная комната: исходный блок (вместе с его стенами и полами).
for (let y = 0; y < baseRoom.rows; y++) {
  for (let x = 0; x < baseRoom.cols; x++) {
    const index = y * baseRoom.cols + x;
    setTile(x, y + OVERHANG, baseRoom.tiles[index], baseRoom.tileColors[index]);
  }
}
for (const item of baseRoom.furniture) {
  furniture.push({ ...item, row: item.row + OVERHANG });
}

// Последний столбец исходного блока — пустота; превращаем её в стену,
// иначе в главной комнате остаётся дыра на правом краю.
for (let y = 1; y < ROWS - 1; y++) {
  if (tiles[y * COLS + 20] === VOID) setTile(20, y, WALL, WALL_COLOR);
}

// Новые комнаты.
for (const room of ROOMS) {
  for (let y = room.y; y < room.y + room.h; y++) {
    for (let x = room.x; x < room.x + room.w; x++) setTile(x, y + OVERHANG, room.floor, room.color);
  }
}

// Двери: светлый порог.
for (const door of DOORS) {
  setTile(door.x, door.y + OVERHANG, 1, { h: 209, s: 0, b: -8, c: -5 });
}

// Проходы нельзя заставлять мебелью: шкаф, поставленный под дверью, запирает
// комнату целиком, и до неё не дошлёт ни уборщица, ни курьер.
const reserved = new Set();
for (const door of DOORS) {
  const y = door.y + OVERHANG;
  for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
    reserved.add(`${door.x + dx},${y + dy}`);
  }
}

// ── Мебель: границы, стены, пересечения ──────────────────────────

const occupied = new Set();
let uid = 0;
let warnings = 0;

for (const item of FURNITURE) {
  const [width, height] = FOOTPRINTS[item.type] ?? [1, 1];
  const mounted = WALL_MOUNTED.has(item.type);
  const col = item.col;
  const row = item.row + (item.absoluteRow ? 0 : OVERHANG);
  let blockedByDoor = false;

  if (col < 0 || row < 0 || col + width > COLS || row + height > ROWS) {
    console.warn(`  ⚠ ${item.type} (${col},${row}) выходит за границы карты`);
    warnings++;
  }

  for (let y = row; y < row + height && !blockedByDoor; y++) {
    for (let x = col; x < col + width; x++) {
      if (!mounted && tiles[y * COLS + x] === WALL) {
        console.warn(`  ⚠ ${item.type} (${col},${row}) стоит на стене (${x},${y})`);
        warnings++;
        blockedByDoor = true;
        break;
      }
      if (!mounted && reserved.has(`${x},${y}`)) {
        console.warn(`  ⚠ ${item.type} (${col},${row}) загораживает проход (${x},${y}) — пропускаю`);
        warnings++;
        blockedByDoor = true;
        break;
      }
      if (!mounted) {
        const key = `${x},${y}`;
        if (occupied.has(key) && item.type !== 'PC_FRONT_OFF') {
          console.warn(`  ⚠ ${item.type} (${col},${row}) пересекается с мебелью в (${x},${y})`);
          warnings++;
        }
        occupied.add(key);
      }
    }
  }

  if (blockedByDoor) continue;

  furniture.push({
    uid: `f-${Date.now()}-${(uid++).toString(36)}`,
    type: item.type,
    col,
    row,
  });
}

const layout = {
  version: 1,
  cols: COLS,
  rows: ROWS,
  layoutRevision: 5,
  tiles,
  tileColors,
  furniture,
  pets: [],
  // Опорные точки для сценок: вход, пост охраны, база уборщицы, курилка.
  landmarks: {
    entrance: { col: 1, row: 12 + OVERHANG },
    guardPost: { col: 3, row: 13 + OVERHANG },
    cleanerBase: { col: 4, row: 17 + OVERHANG },
    smoking: { col: 40, row: 17 + OVERHANG },
  },
};

const out = path.join(root, 'public', 'pixel-agents', 'assets', 'default-layout-1.json');
fs.writeFileSync(out, JSON.stringify(layout, null, 2) + '\n');
console.log(`written ${out}: ${COLS}×${ROWS}, furniture ${furniture.length}, warnings ${warnings}`);

// Карта для глаз.
const CHARS = { 0: '#', 1: '.', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 255: ' ' };
let map = '';
for (let y = 0; y < ROWS; y++) {
  let line = '';
  for (let x = 0; x < COLS; x++) line += CHARS[tiles[y * COLS + x]] ?? '?';
  map += `${String(y).padStart(2)} ${line}\n`;
}
console.log(map);
