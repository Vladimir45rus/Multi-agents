/**
 * Browser asset pipeline for the embedded pixel office.
 *
 * In the original extension the asset folder was scanned by Node
 * (`server/src/assetLoader.ts`) and the result — a furniture catalog, tile
 * sprites and the decoded wardrobes — was pushed into the webview as messages.
 * We have neither a Node host nor a message bus here, so this module does the
 * same job in the browser: fetch the manifests from `public/pixel-agents`,
 * rasterise the PNGs through a canvas and hand the engine exactly the structures
 * it expects (`buildDynamicCatalog`, `setFloorSprites`, ...).
 *
 * Everything is loaded once, in `prepareOfficeAssets`, before the first
 * `OfficeState` is built: `OfficeState`'s constructor resolves furniture through
 * the catalog, so an empty catalog would produce a bare room.
 */

import {
  CARPET_GRID_COLS,
  CARPET_MARCHING_SQUARES_COUNT,
  CARPET_TILE_SIZE,
  FLOOR_TILE_SIZE,
  WALL_BITMASK_COUNT,
  WALL_GRID_COLS,
  WALL_PIECE_HEIGHT,
  WALL_PIECE_WIDTH,
} from '../../../core/src/assets/constants';
import { rgbaToHex } from '../../../core/src/assets/colorUtils';
import {
  flattenManifest,
  type FurnitureAsset,
  type FurnitureManifest,
  type InheritedProps,
  type ManifestGroup,
} from '../../../core/src/assets/manifestUtils';
import { CARPET_FILES, FLOOR_FILES, FURNITURE_FOLDERS, WALL_FILES } from './assetsIndex';
import { setFloorSprites } from './floorTiles';
import { loadSavedLayout } from './layoutStorage';
import { buildDynamicCatalog } from './layout/furnitureCatalog';
import { migrateLayoutColors } from './layout/layoutSerializer';
import { setCarpetSprites } from './sprites/carpetTiles';
import type { OfficeLayout, SpriteData } from './types';
import { setWallSprites } from './wallTiles';

const BASE = '/pixel-agents';
const ASSETS = `${BASE}/assets`;

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch (error) {
    console.warn(`[pixel-office] failed to read ${url}`, error);
    return null;
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`failed to load ${url}`));
    image.src = url;
  });
}

/**
 * Cut a rectangle out of an already decoded image as pixel colours.
 * `ox`/`oy` address a sub-rectangle of the sheet (wall, carpet and pet sheets
 * pack several sprites into one PNG).
 */
function spriteFromPixels(
  pixels: ImageData,
  width: number,
  height: number,
  ox = 0,
  oy = 0,
): SpriteData {
  const sprite: SpriteData = [];
  for (let y = 0; y < height; y++) {
    const row: string[] = [];
    for (let x = 0; x < width; x++) {
      const index = ((oy + y) * pixels.width + (ox + x)) * 4;
      row.push(
        rgbaToHex(
          pixels.data[index],
          pixels.data[index + 1],
          pixels.data[index + 2],
          pixels.data[index + 3],
        ),
      );
    }
    sprite.push(row);
  }
  return sprite;
}

async function decodePixels(url: string): Promise<ImageData> {
  const image = await loadImage(url);
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('canvas 2d context is unavailable');
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, image.width, image.height);
}

async function loadSprite(url: string, width: number, height: number): Promise<SpriteData> {
  return spriteFromPixels(await decodePixels(url), width, height);
}

/** One furniture folder's manifest turned into flat assets, like `assetLoader.ts` does. */
function assetsFromManifest(manifest: FurnitureManifest): FurnitureAsset[] {
  const inherited: InheritedProps = {
    groupId: manifest.id,
    name: manifest.name,
    category: manifest.category,
    canPlaceOnWalls: manifest.canPlaceOnWalls,
    canPlaceOnSurfaces: manifest.canPlaceOnSurfaces,
    backgroundTiles: manifest.backgroundTiles,
  };

  if (manifest.type === 'asset') {
    return [
      {
        id: manifest.id,
        name: manifest.name,
        label: manifest.name,
        category: manifest.category,
        file: manifest.file ?? `${manifest.id}.png`,
        width: manifest.width ?? 0,
        height: manifest.height ?? 0,
        footprintW: manifest.footprintW ?? 1,
        footprintH: manifest.footprintH ?? 1,
        isDesk: manifest.category === 'desks',
        canPlaceOnWalls: manifest.canPlaceOnWalls,
        canPlaceOnSurfaces: manifest.canPlaceOnSurfaces,
        backgroundTiles: manifest.backgroundTiles,
        groupId: manifest.id,
      },
    ];
  }

  if (manifest.rotationScheme) inherited.rotationScheme = manifest.rotationScheme;

  const rootGroup: ManifestGroup = {
    type: 'group',
    groupType: (manifest.groupType as ManifestGroup['groupType']) ?? 'rotation',
    rotationScheme: manifest.rotationScheme,
    members: manifest.members ?? [],
  };

  return flattenManifest(rootGroup, inherited);
}

async function loadFurniture(): Promise<void> {
  const catalog: FurnitureAsset[] = [];
  const sprites: Record<string, SpriteData> = {};

  for (const folder of FURNITURE_FOLDERS) {
    const manifest = await getJson<FurnitureManifest>(
      `${ASSETS}/furniture/${folder}/manifest.json`,
    );
    if (!manifest) {
      console.warn(`[pixel-office] no manifest for furniture folder ${folder}`);
      continue;
    }

    const assets = assetsFromManifest(manifest);
    for (const asset of assets) {
      try {
        sprites[asset.id] = await loadSprite(
          `${ASSETS}/furniture/${folder}/${asset.file}`,
          asset.width,
          asset.height,
        );
      } catch (error) {
        console.warn(`[pixel-office] failed to load furniture sprite ${asset.id}`, error);
      }
    }
    catalog.push(...assets);
  }

  const built = buildDynamicCatalog({ catalog, sprites });
  if (!built) console.warn('[pixel-office] furniture catalog is empty — the room will be bare');
}

async function loadFloors(): Promise<void> {
  const sprites: SpriteData[] = [];
  for (const file of FLOOR_FILES) {
    try {
      sprites.push(await loadSprite(`${ASSETS}/floors/${file}`, FLOOR_TILE_SIZE, FLOOR_TILE_SIZE));
    } catch (error) {
      console.warn(`[pixel-office] failed to load floor tile ${file}`, error);
    }
  }
  setFloorSprites(sprites);
}

/** `wall_0.png` packs 16 pieces (one per neighbour bitmask) in a 4×4 grid of 16×32. */
async function loadWalls(): Promise<void> {
  const sets: SpriteData[][] = [];
  for (const file of WALL_FILES) {
    try {
      const pixels = await decodePixels(`${ASSETS}/walls/${file}`);
      const pieceSet: SpriteData[] = [];
      for (let mask = 0; mask < WALL_BITMASK_COUNT; mask++) {
        const ox = (mask % WALL_GRID_COLS) * WALL_PIECE_WIDTH;
        const oy = Math.floor(mask / WALL_GRID_COLS) * WALL_PIECE_HEIGHT;
        pieceSet.push(spriteFromPixels(pixels, WALL_PIECE_WIDTH, WALL_PIECE_HEIGHT, ox, oy));
      }
      sets.push(pieceSet);
    } catch (error) {
      console.warn(`[pixel-office] failed to load wall sheet ${file}`, error);
    }
  }
  setWallSprites(sets);
}

/** `carpet_N.png` packs 16 marching-squares pieces in a 4×4 grid of 16×16. */
async function loadCarpets(): Promise<void> {
  const sets: SpriteData[][] = [];
  for (const file of CARPET_FILES) {
    try {
      const pixels = await decodePixels(`${ASSETS}/carpets/${file}`);
      const pieceSet: SpriteData[] = [];
      for (let step = 0; step < CARPET_MARCHING_SQUARES_COUNT; step++) {
        const ox = (step % CARPET_GRID_COLS) * CARPET_TILE_SIZE;
        const oy = Math.floor(step / CARPET_GRID_COLS) * CARPET_TILE_SIZE;
        pieceSet.push(spriteFromPixels(pixels, CARPET_TILE_SIZE, CARPET_TILE_SIZE, ox, oy));
      }
      sets.push(pieceSet);
    } catch (error) {
      console.warn(`[pixel-office] failed to load carpet sheet ${file}`, error);
    }
  }
  setCarpetSprites(sets);
}

async function loadLayout(): Promise<OfficeLayout | null> {
  // The user's edits win over the bundled file; "Сбросить" clears this copy.
  const saved = loadSavedLayout();
  if (saved) return saved;

  const layout = await getJson<OfficeLayout>(`${ASSETS}/default-layout-1.json`);
  if (!layout || layout.version !== 1) {
    console.warn('[pixel-office] default layout is missing or has an unknown version');
    return null;
  }
  return migrateLayoutColors(layout);
}

let prepared: Promise<OfficeLayout | null> | null = null;

/**
 * Load every static asset the office needs, once per page. Resolves to the
 * bundled VIP office layout (or null when it could not be read, in which case
 * the caller falls back to `createDefaultLayout()`).
 */
export function prepareOfficeAssets(): Promise<OfficeLayout | null> {
  prepared ??= (async () => {
    // Furniture first: the catalog must exist before any layout is resolved.
    await loadFurniture();
    await Promise.all([loadFloors(), loadWalls(), loadCarpets()]);
    return loadLayout();
  })();
  return prepared;
}
