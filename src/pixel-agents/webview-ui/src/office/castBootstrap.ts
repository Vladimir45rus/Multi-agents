/**
 * Give the office its cast.
 *
 * The engine draws characters from `office/sprites/spriteData.ts`, which starts
 * empty and only becomes visible once `setCharacterTemplates` receives the
 * rendered sheets. In the extension a cast store (cast.ts + castStore.ts) owns
 * that: it keeps the character profiles, rebuilds the `CharacterRenderer` when
 * the wardrobe is decoded and pushes the result through `officeSprites.ts`.
 *
 * We only need the default cast — the app has no character editor yet — so this
 * module does the minimal version of that wiring: decode the wardrobe once, draw
 * `DEFAULT_CHARACTER_PROFILES`, and hand the sheets to the engine through the
 * same `startOfficeSync` synchroniser the extension uses (it also covers repeats
 * and blinking).
 */

import { DEFAULT_CHARACTER_PROFILES } from '../../../core/src/defaultCharacterProfiles';
import type { CastState } from '../characters/cast';
import { loadWardrobe } from '../characters/loadWardrobe';
import { startOfficeSync } from '../characters/officeSprites';
import { CharacterRenderer } from '../characters/renderer';
import { withItems } from '../characters/wardrobe';

let bootstrapped: Promise<void> | null = null;

/**
 * Decode the wardrobe and install the default cast into the office sprite cache.
 * Safe to call more than once: the work is shared through a module-level promise.
 */
export function prepareOfficeCast(): Promise<void> {
  bootstrapped ??= (async () => {
    const wardrobe = await loadWardrobe();
    const renderer = new CharacterRenderer(withItems(wardrobe, []));

    // A frozen snapshot is enough: this app never edits the cast, so the
    // synchroniser draws once and then never hears of a change.
    const state: CastState = {
      profiles: DEFAULT_CHARACTER_PROFILES,
      draft: null,
      items: [],
      draftItems: null,
      dirty: false,
      current: 0,
      renderer,
      recent: [],
      canUndo: false,
      canRedo: false,
    };

    startOfficeSync({
      subscribe: () => () => {},
      getState: () => state,
    });
  })();

  return bootstrapped;
}
