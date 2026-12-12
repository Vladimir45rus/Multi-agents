/**
 * Decode the wardrobe in the browser.
 *
 * The original extension inlined every art/ PNG as a data URI because its webview
 * loaded images from another origin and `getImageData` would taint the canvas.
 * Here the art lives under `public/pixel-agents/characters/art`, i.e. same
 * origin, so plain URLs work: the canvas stays readable. The file list is
 * generated into artFiles.ts instead of Vite's `import.meta.glob`.
 */

import manifest from './art/wardrobe.json';
import { ART_FILES } from './artFiles';
import { decodeSheet } from './sheet';
import { EYE_FOLDERS } from './slots';
import { decodeWardrobe, parseWardrobeManifest, type Rgba, type Wardrobe } from './wardrobe';

export async function decodePng(url: string): Promise<Rgba> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, img.width, img.height);
}

let loading: Promise<Wardrobe> | null = null;

/** The wardrobe, decoded once. */
export function loadWardrobe(): Promise<Wardrobe> {
  loading ??= Promise.all(
    Object.entries(ART_FILES).map(
      async ([key, url]) => [key, await decodePng(url)] as const,
    ),
  ).then((files) => decodeWardrobe(parseWardrobeManifest(manifest), new Map(files), EYE_FOLDERS));
  return loading;
}

/** A custom item's base64 PNG as sheet pixels; null when it doesn't decode to a sheet (decodeSheet). */
export async function decodeItemPng(png: string): Promise<Uint8ClampedArray | null> {
  try {
    return decodeSheet(await decodePng(`data:image/png;base64,${png}`));
  } catch {
    return null;
  }
}
