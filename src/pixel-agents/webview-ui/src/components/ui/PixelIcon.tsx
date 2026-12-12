import type { CSSProperties } from 'react';

import { PIXEL_ICON_SCALE } from '../../constants';
import { useDevicePixelRatio } from '../../hooks/useDevicePixelRatio';
import { gridRuns } from './pixelGrid';
import type { PixelIconName } from './pixelIcons';
import { ICONS } from './pixelIcons';
import { devicePixelsPerArtPixel } from './pixelSnap';
import { PixelSvg } from './PixelSvg';

export type { PixelIconName } from './pixelIcons';

/**
 * A pixel-art icon in the text colour. Each icon pixel covers a whole number
 * of device pixels (`scale` CSS px, rounded down when the display or browser
 * zoom makes that fractional), so its rows and columns all come out equal
 * (pixelSnap.ts).
 */
export function PixelIcon({
  name,
  scale = PIXEL_ICON_SCALE,
  className = '',
  style,
}: {
  name: PixelIconName;
  /** CSS pixels per icon pixel. Whole numbers only: 1 is one step smaller. */
  scale?: number;
  className?: string;
  /** Whole-pixel transforms only (a nudge), so the icon stays crisp. */
  style?: CSSProperties;
}) {
  const grid = ICONS[name];
  const cols = Math.max(...grid.map((row) => row.length));
  const dpr = useDevicePixelRatio();
  const unit = devicePixelsPerArtPixel(scale, dpr) / dpr;

  return (
    <PixelSvg
      rects={gridRuns(grid)}
      width={cols}
      height={grid.length}
      unit={unit}
      className={className}
      style={style}
    />
  );
}
