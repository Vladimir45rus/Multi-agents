/**
 * Editing and persistence of the office layout.
 *
 * The bundled layout stays untouched on disk: the user's edits live in
 * localStorage and are applied on top of it, so "РЎР±СЂРѕСЃРёС‚СЊ" is just "forget the
 * saved copy". Only the tile grid is editable for now (walls, floors, doors),
 * which is exactly what changing room sizes and doorways needs.
 */

import { migrateLayoutColors } from './layout/layoutSerializer';
import type { OfficeLayout, TileType } from './types';

const STORAGE_KEY = 'pixel-office:layout';

const WALL: TileType = 0;
const WALL_COLOR = { h: 214, s: 30, b: -100, c: -55 };
const FLOOR_TILE: TileType = 2;
const FLOOR_COLOR = { h: 205, s: 12, b: -14, c: -20 };
const DOOR_TILE: TileType = 1;
const DOOR_COLOR = { h: 209, s: 0, b: -8, c: -5 };

export type TileBrush = 'wall' | 'floor' | 'door';

/** Trim a layout to what is safe to store (no functions, no huge numbers). */
function serialisable(layout: OfficeLayout): OfficeLayout {
  return {
    ...layout,
    tiles: [...layout.tiles],
    tileColors: [...(layout.tileColors ?? [])],
    furniture: layout.furniture.map((item) => ({ ...item })),
  };
}

export function loadSavedLayout(): OfficeLayout | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OfficeLayout;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.tiles)) return null;
    return migrateLayoutColors(parsed);
  } catch {
    return null;
  }
}

export function saveLayout(layout: OfficeLayout): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(serialisable(layout)));
  } catch {
    // Private mode or quota: edits still work for this session.
  }
}

export function clearSavedLayout(): void {
  try {
    globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Ignore.
  }
}

/**
 * Paint one tile. Returns a new layout (the engine treats layouts as values) or
 * null when nothing changed.
 */
export function paintTile(
  layout: OfficeLayout,
  col: number,
  row: number,
  brush: TileBrush,
): OfficeLayout | null {
  if (col < 0 || row < 0 || col >= layout.cols || row >= layout.rows) return null;
  const index = row * layout.cols + col;

  const next =
    brush === 'wall'
      ? { tile: WALL, color: WALL_COLOR }
      : brush === 'door'
        ? { tile: DOOR_TILE, color: DOOR_COLOR }
        : { tile: FLOOR_TILE, color: FLOOR_COLOR };

  const tiles = [...layout.tiles];
  const tileColors = [...(layout.tileColors ?? [])];
  if (tiles[index] === next.tile) return null;
  tiles[index] = next.tile;
  tileColors[index] = next.color;

  return { ...layout, tiles, tileColors };
}

/** The bundled layout, fetched fresh (used by "РЎР±СЂРѕСЃРёС‚СЊ"). */
export async function fetchBundledLayout(): Promise<OfficeLayout | null> {
  try {
    const response = await fetch(`/pixel-agents/assets/default-layout-1.json?ts=${Date.now()}`);
    if (!response.ok) return null;
    const layout = (await response.json()) as OfficeLayout;
    if (!layout || layout.version !== 1) return null;
    return migrateLayoutColors(layout);
  } catch {
    return null;
  }
}
