/**
 * Local transport.
 *
 * The original canvas talks to the extension host over `postMessage` / WebSocket
 * (see `transport/index.ts` in pixel-agents). In this app the office is embedded
 * straight into our React shell, so almost nothing has to leave the browser: the
 * engine is driven by props and the only outbound message the canvas sends is
 * `saveAgentSeats` after the user drags an agent to another chair.
 *
 * Seats are persisted by the wrapper component (see `pixel-office.tsx`), which
 * subscribes here, so the canvas stays untouched and we keep the original
 * component behaviour.
 */

export type OutgoingMessage = { type: string; [key: string]: unknown };

type Listener = (message: OutgoingMessage) => void;

const listeners = new Set<Listener>();

export const transport = {
  /** Fire an outgoing message to every subscriber (no-op when nobody listens). */
  send(message: OutgoingMessage): void {
    for (const listener of listeners) {
      try {
        listener(message);
      } catch (error) {
        console.error("[pixel-office] transport listener failed", error);
      }
    }
  },
  /** Subscribe to outgoing messages. Returns the unsubscribe function. */
  onMessage(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export type MessageTransport = typeof transport;
