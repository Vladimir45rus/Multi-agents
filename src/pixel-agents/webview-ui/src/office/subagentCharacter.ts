/**
 * Shape of a sub-agent "character" the office draws next to its parent agent.
 *
 * In pixel-agents this lives in `hooks/useExtensionMessages.ts` because the
 * webview receives the list from the extension host. We keep our own copy so the
 * canvas does not drag the whole VS Code message hook (and its transport) along
 * with it.
 */
export interface SubagentCharacter {
  id: number;
  parentAgentId: number;
  parentToolId: string;
  label: string;
}
