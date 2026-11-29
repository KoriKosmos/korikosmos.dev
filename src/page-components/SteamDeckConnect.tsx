import { useEffect, useState, useSyncExternalStore } from "react";
import {
  connectSteamDeck, deckPad, deckState, disconnectSteamDeck, resumeSteamDeck, subscribeDeck, type DeckState,
} from "../lib/steamDeck";
import { readPad } from "../lib/gamepad";
import { PAD_BUTTONS, padLabel } from "../lib/controls";

const SERVER_STATE: DeckState = { status: "unsupported", error: null };

/**
 * "Connect Steam Deck controls": reads the Deck's built-in controller over
 * WebHID when the browser doesn't see it as a gamepad (Desktop Mode). Only
 * rendered where WebHID exists (Chromium), after mount. A Deck picked before
 * is reopened on mount without a prompt.
 */
export function SteamDeckConnect() {
  const [mounted, setMounted] = useState(false);
  const state = useSyncExternalStore(subscribeDeck, deckState, () => SERVER_STATE);

  useEffect(() => {
    setMounted(true);
    void resumeSteamDeck();
  }, []);

  // A live "pressing" readout while connected, so it's obvious the Deck is
  // being read (or isn't). Updates only when the held set changes.
  const [held, setHeld] = useState("");
  const connected = state.status === "connected";
  useEffect(() => {
    if (!connected) { setHeld(""); return; }
    let frame = 0;
    let last = "";
    const tick = () => {
      const pad = deckPad();
      const names = pad ? readPad(pad) : new Set();
      const text = PAD_BUTTONS.filter(b => names.has(b)).map(padLabel).join(" ");
      if (text !== last) { last = text; setHeld(text); }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [connected]);

  if (!mounted || state.status === "unsupported") return null;
  const busy = state.status === "connecting";
  return (
    <span className="kk-deck inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      {state.status === "connected" ? (
        <>
          <span role="status">Steam Deck controls connected.</span>
          <span className="kk-deck-held tabular-nums opacity-70" aria-hidden="true">
            {held ? `Pressing: ${held}` : "Press a button to test."}
          </span>
          <button type="button" className="underline" onClick={() => void disconnectSteamDeck()}>
            Disconnect
          </button>
        </>
      ) : (
        <button
          type="button"
          className="kk-deck-connect underline disabled:opacity-60"
          disabled={busy}
          onClick={() => void connectSteamDeck()}
          title="For a Steam Deck in Desktop Mode, where the browser doesn't see its controls as a gamepad"
        >
          {busy ? "Choose the Deck's controller…" : "Connect Steam Deck controls"}
        </button>
      )}
      {state.error && <span role="alert" className="text-error">{state.error}</span>}
    </span>
  );
}

export default SteamDeckConnect;
