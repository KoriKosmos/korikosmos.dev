/**
 * Remappable controls for the game islands: which keyboard keys and which
 * controller buttons trigger each game's actions.
 *
 * Every game declares its actions with default bindings. A player's changes
 * are stored per game in `localStorage` (`kk-controls-v1:<game>`) and read
 * back through `parseBindings`, which drops anything it doesn't recognise, so
 * a hand-edited or stale entry can never break a game: missing actions fall
 * back to their defaults. An input belongs to at most one action per game,
 * so binding a key that is already in use takes it from the other action.
 *
 * Keys are `KeyboardEvent.key` values with single characters lower-cased
 * (`normalizeKey`), which is what the games always matched on. Pure apart
 * from the storage helpers.
 */
import type { PadButton } from './gamepad';

export type Device = 'keys' | 'pad';

export interface ActionSpec {
  id: string;
  label: string;
  keys: string[];
  pad: PadButton[];
}

export interface GameControls {
  game: string;
  actions: ActionSpec[];
}

/** Each action's inputs, per device. */
export interface Bindings {
  keys: Record<string, string[]>;
  pad: Record<string, PadButton[]>;
}

/** Most inputs one action holds on one device. */
export const MAX_BINDINGS = 2;

export const PAD_BUTTONS: readonly PadButton[] = [
  'a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'select', 'start', 'up', 'down', 'left', 'right',
];

/**
 * Keys a player can't bind: Tab moves focus, and the modifiers only ever
 * arrive as part of a shortcut. Shift is the one modifier Tetris binds by
 * default, so it stays bindable. Escape is valid in a binding (it is Tetris's
 * default pause) but can't be captured, because it cancels the capture.
 */
export const RESERVED_KEYS = new Set(['Tab', 'Control', 'Meta', 'Alt', 'AltGraph', 'CapsLock', 'Fn', 'OS', 'Dead', 'Unidentified', 'Process']);

export const TETRIS_CONTROLS: GameControls = {
  game: 'tetris',
  actions: [
    { id: 'left', label: 'Move left', keys: ['ArrowLeft'], pad: ['left'] },
    { id: 'right', label: 'Move right', keys: ['ArrowRight'], pad: ['right'] },
    { id: 'soft', label: 'Soft drop', keys: ['ArrowDown'], pad: ['down'] },
    { id: 'hard', label: 'Hard drop', keys: [' '], pad: ['up'] },
    { id: 'cw', label: 'Rotate clockwise', keys: ['ArrowUp', 'x'], pad: ['a'] },
    { id: 'ccw', label: 'Rotate anticlockwise', keys: ['z'], pad: ['b'] },
    { id: 'hold', label: 'Hold piece', keys: ['c', 'Shift'], pad: ['lb', 'rb'] },
    { id: 'pause', label: 'Start / pause / resume', keys: ['p', 'Escape'], pad: ['start'] },
  ],
};

export const STAR_PAIRS_CONTROLS: GameControls = {
  game: 'star-pairs',
  actions: [
    { id: 'up', label: 'Move up', keys: ['ArrowUp'], pad: ['up'] },
    { id: 'down', label: 'Move down', keys: ['ArrowDown'], pad: ['down'] },
    { id: 'left', label: 'Move left', keys: ['ArrowLeft'], pad: ['left'] },
    { id: 'right', label: 'Move right', keys: ['ArrowRight'], pad: ['right'] },
    { id: 'flip', label: 'Flip card', keys: ['Enter', ' '], pad: ['a'] },
    { id: 'pause', label: 'Start / pause / resume', keys: ['p'], pad: ['start'] },
    { id: 'new', label: 'Deal a new sky', keys: ['n'], pad: ['select'] },
  ],
};

export const RPS_CONTROLS: GameControls = {
  game: 'rps',
  actions: [
    { id: 'rock', label: 'Throw rock', keys: ['r', '1'], pad: ['x', 'left'] },
    { id: 'paper', label: 'Throw paper', keys: ['p', '2'], pad: ['y', 'up'] },
    { id: 'scissors', label: 'Throw scissors', keys: ['s', '3'], pad: ['b', 'right'] },
  ],
};

/** `KeyboardEvent.key`, with single characters lower-cased so Shift+Z is still Z. */
export function normalizeKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key;
}

const KEY_NAMES: Record<string, string> = {
  ' ': 'Space', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  Escape: 'Esc', Backspace: '⌫', Delete: 'Del', PageUp: 'PgUp', PageDown: 'PgDn',
};

/** How a key appears in a legend. */
export function keyLabel(key: string): string {
  return KEY_NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key);
}

const PAD_NAMES: Record<PadButton, string> = {
  a: 'A', b: 'B', x: 'X', y: 'Y', lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT',
  select: 'Select', start: 'Start', up: '▲', down: '▼', left: '◀', right: '▶',
};

/** How a controller button appears in a legend (standard / Xbox names). */
export function padLabel(button: PadButton): string {
  return PAD_NAMES[button];
}

export function inputLabel(device: Device, input: string): string {
  return device === 'keys' ? keyLabel(input) : padLabel(input as PadButton);
}

export function defaultBindings(controls: GameControls): Bindings {
  const bindings: Bindings = { keys: {}, pad: {} };
  for (const action of controls.actions) {
    bindings.keys[action.id] = [...action.keys];
    bindings.pad[action.id] = [...action.pad];
  }
  return bindings;
}

export function isBindableKey(key: string): boolean {
  return typeof key === 'string' && key.length > 0 && key.length <= 24 && !RESERVED_KEYS.has(key);
}

function isPadButton(value: unknown): value is PadButton {
  return typeof value === 'string' && (PAD_BUTTONS as readonly string[]).includes(value);
}

/**
 * Stored bindings, validated against the game's actions. Unknown actions and
 * inputs are dropped, an input claimed twice keeps its first action, and an
 * action the entry doesn't mention keeps its defaults. An empty list is a
 * deliberate unbinding and is kept.
 */
export function parseBindings(controls: GameControls, raw: string | null): Bindings {
  const bindings = defaultBindings(controls);
  if (!raw) return bindings;
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return bindings; }
  if (!data || typeof data !== 'object') return bindings;
  const stored = data as Partial<Record<Device, unknown>>;

  for (const device of ['keys', 'pad'] as const) {
    const map = stored[device];
    if (!map || typeof map !== 'object') continue;
    const valid = device === 'keys' ? isBindableKey : isPadButton;
    const stolen = new Set<string>();
    const lists: Record<string, string[]> = {};
    for (const action of controls.actions) {
      const list = (map as Record<string, unknown>)[action.id];
      if (!Array.isArray(list)) continue;
      const clean: string[] = [];
      for (const input of list) {
        if (typeof input !== 'string' || !valid(input as never) || stolen.has(input)) continue;
        if (clean.length >= MAX_BINDINGS) break;
        stolen.add(input);
        clean.push(input);
      }
      lists[action.id] = clean;
    }
    // Defaults kept for unmentioned actions must not collide with stored ones.
    for (const action of controls.actions) {
      const target = bindings[device] as Record<string, string[]>;
      if (lists[action.id]) target[action.id] = lists[action.id];
      else target[action.id] = target[action.id].filter(input => !stolen.has(input));
    }
  }
  return bindings;
}

export function serializeBindings(bindings: Bindings): string {
  return JSON.stringify(bindings);
}

export function sameBindings(a: Bindings, b: Bindings): boolean {
  return serializeBindings(a) === serializeBindings(b);
}

export interface RebindResult {
  bindings: Bindings;
  /** The action the input was taken from, if it was already in use. */
  takenFrom: string | null;
}

/**
 * Puts `input` in `slot` of `action` (appending when the slot is past the
 * end), taking it away from any other action that had it. A slot past
 * `MAX_BINDINGS` replaces the last one.
 */
export function rebind(bindings: Bindings, device: Device, action: string, slot: number, input: string): RebindResult {
  const source = bindings[device] as Record<string, string[]>;
  // Already on this action: nothing to move, and the other slot stays.
  if (source[action]?.includes(input)) return { bindings, takenFrom: null };
  const next: Record<string, string[]> = {};
  let takenFrom: string | null = null;
  for (const [id, list] of Object.entries(source)) {
    if (id !== action && list.includes(input)) takenFrom = id;
    next[id] = list.filter(item => item !== input || id === action);
  }
  const own = (next[action] ?? []).filter(item => item !== input);
  const at = Math.min(Math.max(0, slot), Math.min(own.length, MAX_BINDINGS - 1));
  own.splice(at, own[at] === undefined ? 0 : 1, input);
  next[action] = own.slice(0, MAX_BINDINGS);
  return { bindings: { ...bindings, [device]: next }, takenFrom };
}

/** Removes the input in `slot` of `action`. */
export function unbind(bindings: Bindings, device: Device, action: string, slot: number): Bindings {
  const source = bindings[device] as Record<string, string[]>;
  const list = [...(source[action] ?? [])];
  list.splice(slot, 1);
  return { ...bindings, [device]: { ...source, [action]: list } };
}

/** The action a key triggers, if any. */
export function actionForKey(bindings: Bindings, key: string): string | null {
  const normal = normalizeKey(key);
  for (const [id, list] of Object.entries(bindings.keys)) if (list.includes(normal)) return id;
  return null;
}

/** Every action bound to at least one of `buttons` (a frame's presses or releases). */
export function padActions(bindings: Bindings, buttons: ReadonlySet<PadButton>): Set<string> {
  const actions = new Set<string>();
  if (!buttons.size) return actions;
  for (const [id, list] of Object.entries(bindings.pad)) {
    if (list.some(button => buttons.has(button))) actions.add(id);
  }
  return actions;
}

export const storageKey = (game: string) => `kk-controls-v1:${game}`;

export function loadBindings(controls: GameControls): Bindings {
  try {
    return parseBindings(controls, localStorage.getItem(storageKey(controls.game)));
  } catch {
    return defaultBindings(controls);
  }
}

/** Saves the bindings, or forgets them when they are the defaults. */
export function saveBindings(controls: GameControls, bindings: Bindings): void {
  try {
    if (sameBindings(bindings, defaultBindings(controls))) localStorage.removeItem(storageKey(controls.game));
    else localStorage.setItem(storageKey(controls.game), serializeBindings(bindings));
  } catch { /* Private mode: the remap lasts until the page closes. */ }
}
