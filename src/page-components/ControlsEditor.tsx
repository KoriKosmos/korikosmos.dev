import { useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_BINDINGS, RESERVED_KEYS, defaultBindings, inputLabel, loadBindings, normalizeKey, rebind,
  sameBindings, saveBindings, unbind, type Bindings, type Device, type GameControls,
} from "../lib/controls";
import { watchGamepads } from "../lib/gamepad";

/**
 * A game's bindings: the defaults on the server and first render (so
 * hydration matches), then the player's saved ones once mounted. A ref
 * mirrors the latest value for input handlers that live outside React.
 */
export function useControls(controls: GameControls) {
  const [bindings, setBindings] = useState<Bindings>(() => defaultBindings(controls));
  const ref = useRef(bindings);
  useEffect(() => {
    const stored = loadBindings(controls);
    ref.current = stored;
    setBindings(stored);
  }, [controls]);
  const update = useCallback((next: Bindings) => {
    ref.current = next;
    setBindings(next);
    saveBindings(controls, next);
  }, [controls]);
  return { bindings, bindingsRef: ref, setBindings: update };
}

interface Capture { device: Device; action: string; slot: number }

interface Props {
  controls: GameControls;
  bindings: Bindings;
  onChange: (bindings: Bindings) => void;
  /** Called as the dialog opens, e.g. so a running game can pause. */
  onOpen?: () => void;
}

const DEVICE_NAME: Record<Device, string> = { keys: "Keyboard", pad: "Controller" };

/**
 * "Remap controls": a button and a <dialog> listing every action with its
 * keyboard keys and controller buttons. Choosing a slot listens for the next
 * key (or controller button); Esc cancels, Backspace or Delete clears the
 * slot. A key already used by another action moves here and the dialog says
 * which action lost it. The games ignore input while any dialog is open, so
 * nothing fires while a key is being chosen.
 */
export function ControlsEditor({ controls, bindings, onChange, onOpen }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [capture, setCapture] = useState<Capture | null>(null);
  const [notice, setNotice] = useState("");
  const latest = useRef({ bindings, onChange });
  latest.current = { bindings, onChange };

  const label = (id: string) => controls.actions.find(a => a.id === id)?.label ?? id;

  const commit = useCallback((target: Capture, input: string) => {
    const { bindings, onChange } = latest.current;
    const { bindings: next, takenFrom } = rebind(bindings, target.device, target.action, target.slot, input);
    onChange(next);
    setCapture(null);
    const name = inputLabel(target.device, input);
    setNotice(takenFrom
      ? `${name} now does ${label(target.action)}, and no longer does ${label(takenFrom)}.`
      : `${name} now does ${label(target.action)}.`);
  }, [controls]);

  const clear = useCallback((target: Capture) => {
    const { bindings, onChange } = latest.current;
    if ((bindings[target.device][target.action] ?? [])[target.slot] !== undefined) {
      onChange(unbind(bindings, target.device, target.action, target.slot));
      setNotice(`Cleared a ${DEVICE_NAME[target.device].toLowerCase()} binding from ${label(target.action)}.`);
    }
    setCapture(null);
  }, [controls]);

  // Keyboard capture runs in the capture phase so the key never reaches the
  // game or the dialog (Esc would otherwise close it).
  useEffect(() => {
    if (!capture) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") { setCapture(null); setNotice("Kept the old binding."); return; }
      if (e.key === "Backspace" || e.key === "Delete") { clear(capture); return; }
      if (capture.device !== "keys") return;
      if (RESERVED_KEYS.has(e.key)) { setNotice(`${e.key} can't be bound. Try another key.`); return; }
      commit(capture, normalizeKey(e.key));
    };
    window.addEventListener("keydown", onKey, true);
    if (capture.device !== "pad") return () => window.removeEventListener("keydown", onKey, true);
    const stopPads = watchGamepads((frame) => {
      const [button] = frame.pressed;
      if (button) commit(capture, button);
    });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      stopPads();
    };
  }, [capture, commit, clear]);

  const open = () => {
    onOpen?.();
    setNotice("");
    setCapture(null);
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal?.();
  };
  const close = () => {
    setCapture(null);
    dialogRef.current?.close?.();
  };
  const reset = () => {
    onChange(defaultBindings(controls));
    setCapture(null);
    setNotice("Controls are back to the defaults.");
  };

  const isDefault = sameBindings(bindings, defaultBindings(controls));
  const slotButton = "kk-controls-slot min-w-[3.25rem] px-2 py-1 rounded border text-sm font-mono";

  const slots = (device: Device, action: string) => {
    const list = bindings[device][action] ?? [];
    const count = Math.min(list.length + 1, MAX_BINDINGS);
    return Array.from({ length: count }, (_, slot) => {
      const input = list[slot];
      const listening = capture?.device === device && capture.action === action && capture.slot === slot;
      const what = input ? inputLabel(device, input) : null;
      return (
        <button
          key={slot}
          type="button"
          className={`${slotButton} ${listening ? "border-primary bg-primary text-primary-content" : input ? "border-base-content/30 bg-base-100" : "border-dashed border-base-content/30 bg-transparent text-base-content/60"}`}
          aria-pressed={listening}
          aria-label={listening
            ? `Listening for a ${device === "keys" ? "key" : "controller button"} for ${label(action)}`
            : what ? `${label(action)}: ${what}. Change` : `Add a ${DEVICE_NAME[device].toLowerCase()} binding for ${label(action)}`}
          onClick={() => { setNotice(""); setCapture(listening ? null : { device, action, slot }); }}
        >
          {listening ? "…" : what ?? "+"}
        </button>
      );
    });
  };

  return (
    <>
      <button type="button" className="kk-controls-open underline text-sm" onClick={open}>
        Remap controls
      </button>
      <dialog
        ref={dialogRef}
        aria-labelledby={`${controls.game}-controls-title`}
        className="kk-controls-dialog rounded-xl bg-base-200 text-base-content shadow-xl backdrop:bg-black/50 p-0 w-[min(32rem,calc(100vw-2rem))]"
        onCancel={(e) => { if (capture) e.preventDefault(); }}
        onClose={() => setCapture(null)}
      >
        <div className="p-5 sm:p-6 space-y-4">
          <h2 id={`${controls.game}-controls-title`} className="text-xl font-bold">Remap controls</h2>
          <p className="text-sm text-base-content/70">
            Choose a slot, then press the key or controller button you want. Esc cancels,
            Backspace clears. Changes save on this device.
          </p>
          <table className="kk-controls-table w-full text-sm border-separate border-spacing-y-1">
            <thead>
              <tr className="text-left text-base-content/70">
                <th scope="col" className="font-semibold pr-2">Action</th>
                <th scope="col" className="font-semibold pr-2">{DEVICE_NAME.keys}</th>
                <th scope="col" className="font-semibold">{DEVICE_NAME.pad}</th>
              </tr>
            </thead>
            <tbody>
              {controls.actions.map((action) => (
                <tr key={action.id}>
                  <th scope="row" className="text-left font-normal pr-2">{action.label}</th>
                  <td className="pr-2"><div className="flex flex-wrap gap-1">{slots("keys", action.id)}</div></td>
                  <td><div className="flex flex-wrap gap-1">{slots("pad", action.id)}</div></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="min-h-5 text-sm" role="status" aria-live="polite">
            {capture
              ? capture.device === "keys" ? "Press a key…" : "Press a button on your controller…"
              : notice}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="px-4 py-2 bg-neutral text-neutral-content rounded disabled:opacity-50" onClick={reset} disabled={isDefault}>
              Reset to defaults
            </button>
            <button type="button" className="px-4 py-2 bg-primary text-primary-content rounded" onClick={close}>
              Done
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}

export default ControlsEditor;
