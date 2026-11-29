import { useEffect, useState } from "react";
import { initRockPaperScissors, type RoundOutcome } from "../lib/rockPaperScissors";
import { otherDialogOpen, watchGamepads } from "../lib/gamepad";
import { RPS_CONTROLS, actionForKey, keyLabel, padActions, padLabel, type Bindings } from "../lib/controls";
import { ControlsEditor, useControls } from "./ControlsEditor";
import { SteamDeckConnect } from "./SteamDeckConnect";
import { haptic, trackInputSource, type HapticKind } from "../lib/haptics";
import { HapticsToggle } from "./HapticsToggle";
import { RpsDailyDuel } from "./RpsDailyDuel";

const OUTCOME_HAPTIC: Record<RoundOutcome, HapticKind> = { win: "match", lose: "miss", tie: "tap" };

/** Clicks an on-screen throw button, the single path for every throw. */
const clickThrow = (throwName: string) =>
  document.querySelector<HTMLButtonElement>(`.throw[data-throw="${throwName}"]`)?.click();

/** "R or 1 for rock, …" for one device's bindings. */
function hint(bindings: Bindings, device: "keys" | "pad") {
  return RPS_CONTROLS.actions.map(({ id }) => {
    const labels = device === "keys" ? (bindings.keys[id] ?? []).map(keyLabel) : (bindings.pad[id] ?? []).map(padLabel);
    return `${labels.length ? labels.join(" or ") : "nothing"} for ${id}`;
  }).join(", ");
}

function isEditable(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

export function RockPaperScissors() {
  const [padConnected, setPadConnected] = useState(false);
  const { bindings, bindingsRef, setBindings } = useControls(RPS_CONTROLS);

  useEffect(() => {
    const stopTracking = trackInputSource();
    initRockPaperScissors({ onResult: (outcome) => haptic(OUTCOME_HAPTIC[outcome]) });
    return stopTracking;
  }, []);

  // A key or controller press clicks the matching on-screen button, so the
  // game logic in rockPaperScissors.ts stays the single path for every throw.
  // One throw per frame: the first bound action wins.
  useEffect(() => watchGamepads((frame) => {
    if (!frame.pressed.size || otherDialogOpen()) return;
    const [hit] = padActions(bindingsRef.current, frame.pressed);
    if (hit) clickThrow(hit);
  }, setPadConnected), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || isEditable(e.target) || otherDialogOpen()) return;
      const action = actionForKey(bindingsRef.current, e.key);
      if (!action) return;
      e.preventDefault();
      clickThrow(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <h1 className="text-3xl font-bold my-6">Rock Paper Scissors</h1>
      <div className="space-y-4">
        <div className="flex gap-4">
          <button className="throw px-4 py-2 bg-neutral text-neutral-content rounded" data-throw="rock">
            Rock
          </button>
          <button className="throw px-4 py-2 bg-neutral text-neutral-content rounded" data-throw="paper">
            Paper
          </button>
          <button className="throw px-4 py-2 bg-neutral text-neutral-content rounded" data-throw="scissors">
            Scissors
          </button>
        </div>
        <div className="text-sm opacity-70">
          Keyboard: {hint(bindings, "keys")}.
          {padConnected && <> Controller: {hint(bindings, "pad")}.</>}
          {" "}<ControlsEditor controls={RPS_CONTROLS} bindings={bindings} onChange={setBindings} />
          {" "}<SteamDeckConnect />
        </div>
        <p id="computerChoice"></p>
        <p id="result"></p>
        <div className="space-y-1">
          <p>
            Player Wins: <span id="playerWins">0</span>
          </p>
          <p>
            CPU Wins: <span id="cpuWins">0</span>
          </p>
          <p>
            Ties: <span id="ties">0</span>
          </p>
          <p className="font-bold">
            Net Score: <span id="netScore">0</span>
          </p>
          <p>
            High Score (Net): <span id="highscore">0</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <button id="resetScores" className="px-4 py-2 bg-neutral text-neutral-content rounded">
            Reset Scores
          </button>
          <HapticsToggle padConnected={padConnected} />
        </div>
      </div>

      <RpsDailyDuel />

      <div className="mt-8">
        <h2 className="text-xl font-bold mb-2">Global Leaderboard</h2>
        <ol id="leaderboard" className="list-decimal ml-6 space-y-1"></ol>
      </div>
    </>
  );
}
