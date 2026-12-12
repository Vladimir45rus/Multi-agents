/**
 * Ambient declarations for the ported pixel-agents modules.
 *
 * The webview bundle declares these in `testHooks.ts` (an e2e harness we do not
 * ship). Only the surface the office touches is declared here.
 */

declare global {
  interface Window {
    __pixelAgentsTestHooks?: {
      playedSounds?: Array<{ kind: 'done' | 'permission'; at: number }>;
      [key: string]: unknown;
    };
  }
}

export {};
