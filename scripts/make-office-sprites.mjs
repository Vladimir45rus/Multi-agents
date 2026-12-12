// Рисует недостающие спрайты мебели (унитаз, раковина, серверная стойка,
// ведро со шваброй) и пишет для них manifest.json.
//
// Стиль: 16 px сетка, как у остальных ассетов pixel-agents. Палитра подобрана
// под оригинальный офис (тёплое дерево + синие стены + серый металл).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const furnitureRoot = path.join(here, '..', 'public', 'pixel-agents', 'assets', 'furniture');

const PALETTE = {
  '.': null,
  w: '#f4f1e8', // керамика
  g: '#cfcabe',
  d: '#9d9a91',
  m: '#b8bfc9', // металл
  k: '#3a3f4b', // корпус
  K: '#242833',
  b: '#7fb2d8', // вода
  r: '#d65a5a',
  y: '#e8c34a',
  l: '#7fd67f',
  c: '#8b5a2b', // дерево
};

const SPRITES = {
  TOILET: {
    name: 'Toilet',
    category: 'misc',
    width: 16,
    height: 16,
    art: [
      '................',
      '....kkkkkkkk....',
      '....kwwwwwwk....',
      '....kwwwwwwk....',
      '....kkkkkkkk....',
      '.....kwwwwk.....',
      '...kkkkkkkkkk...',
      '...kwwwwwwwwk...',
      '...kwwwwwwwwk...',
      '...kwwwwwwwwk...',
      '...kkwwwwwwkk...',
      '.....kwwwwk.....',
      '.....kwwwwk.....',
      '.....kwwwwk.....',
      '....kkkkkkkk....',
      '................',
    ],
  },
  SINK: {
    name: 'Sink',
    category: 'misc',
    width: 16,
    height: 16,
    art: [
      '................',
      '.....mmmmmm.....',
      '....m......m....',
      '....m.bbbb.m....',
      '...m.bwwwwb.m...',
      '...m.bwwwwb.m...',
      '....m.bbbb.m....',
      '.....m....m.....',
      '.....m....m.....',
      '......m..m......',
      '......m..m......',
      '.....mm..mm.....',
      '.....mmmmmm.....',
      '................',
      '................',
      '................',
    ],
  },
  SERVER_RACK: {
    name: 'Server rack',
    category: 'electronics',
    width: 16,
    height: 32,
    art: [
      'KKKKKKKKKKKKKKKK',
      'KkkkkkkkkkkkkkkK',
      'KkKKKKKKKKKKKKkK',
      'KkKllllllllllKkK',
      'KkKKKKKKKKKKKKkK',
      'KkKyyyyyyyyyyKkK',
      'KkKKKKKKKKKKKKkK',
      'KkKllllllllllKkK',
      'KkKKKKKKKKKKKKkK',
      'KkKrrrrrrrrrrKkK',
      'KkKKKKKKKKKKKKkK',
      'KkKggggggggggKkK',
      'KkKKKKKKKKKKKKkK',
      'KkKllllllllllKkK',
      'KkKKKKKKKKKKKKkK',
      'KkKyyyyyyyyyyKkK',
      'KkKKKKKKKKKKKKkK',
      'KkKllllllllllKkK',
      'KkKKKKKKKKKKKKkK',
      'KkKggggggggggKkK',
      'KkKKKKKKKKKKKKkK',
      'KkKllllllllllKkK',
      'KkKKKKKKKKKKKKkK',
      'KkKggggggggggKkK',
      'KkKKKKKKKKKKKKkK',
      'KkKddddddddddKkK',
      'KkKKKKKKKKKKKKkK',
      'KkkkkkkkkkkkkkkK',
      'KKKKKKKKKKKKKKKK',
      '..KKKKKKKKKKKK..',
      '..KKKKKKKKKKKK..',
      '................',
    ],
  },
  MOP_BUCKET: {
    name: 'Mop and bucket',
    category: 'misc',
    width: 16,
    height: 16,
    art: [
      '..........c.....',
      '.........c......',
      '........c.......',
      '.......c........',
      '......c.........',
      '.....c..........',
      '....c...........',
      '..mmmmmmmm......',
      '..mbbbbbbm......',
      '..mbbbbbbm......',
      '..mbbbbbbm......',
      '..mmbbbbmm......',
      '...mmmmmm.......',
      '................',
      '................',
      '................',
    ],
  },
};

function toPixels(art, width, height) {
  const buffer = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = art[y] ?? '';
    for (let x = 0; x < width; x++) {
      const symbol = row[x] ?? '.';
      const hex = PALETTE[symbol];
      const index = (y * width + x) * 4;
      if (!hex) {
        buffer[index + 3] = 0;
        continue;
      }
      buffer[index] = parseInt(hex.slice(1, 3), 16);
      buffer[index + 1] = parseInt(hex.slice(3, 5), 16);
      buffer[index + 2] = parseInt(hex.slice(5, 7), 16);
      buffer[index + 3] = 255;
    }
  }
  return buffer;
}

let written = 0;
for (const [id, sprite] of Object.entries(SPRITES)) {
  const dir = path.join(furnitureRoot, id);
  fs.mkdirSync(dir, { recursive: true });

  const pixels = toPixels(sprite.art, sprite.width, sprite.height);
  await sharp(pixels, { raw: { width: sprite.width, height: sprite.height, channels: 4 } })
    .png()
    .toFile(path.join(dir, `${id}.png`));

  const manifest = {
    id,
    name: sprite.name,
    category: sprite.category,
    type: 'asset',
    file: `${id}.png`,
    width: sprite.width,
    height: sprite.height,
    footprintW: sprite.category === 'electronics' ? 1 : 1,
    footprintH: sprite.height > sprite.width ? 2 : 1,
    canPlaceOnWalls: false,
    canPlaceOnSurfaces: false,
    backgroundTiles: 0,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  written++;
}

console.log(`sprites written: ${written} (${Object.keys(SPRITES).join(', ')})`);
