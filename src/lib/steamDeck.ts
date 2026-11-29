/**
 * The Steam Deck's built-in controls, read straight from the device over
 * WebHID, for browsers that don't see them as a gamepad (Desktop Mode, where
 * Steam turns them into a mouse and keyboard).
 *
 * WebHID is Chromium-only and needs a click: `connectSteamDeck()` opens the
 * browser's device picker filtered to the Deck's controller, and a device the
 * player picked once is reopened on later visits through `getDevices()`
 * without asking again. Each input report is decoded into a standard-mapping
 * `GamepadLike`, which `browserGamepads` in gamepad.ts merges with the
 * browser's own pads, so the games, remapping and legends need no changes.
 *
 * Read-only on purpose: nothing is ever written to the device. SDL's driver
 * also switches off "lizard mode" (the trackpads acting as a mouse) with
 * feature reports, but Steam manages that itself in Desktop Mode and a page
 * shouldn't fight it, so Steam's own mouse and keyboard mapping keeps running
 * alongside.
 *
 * The report layout is `SteamDeckStatePacket_t` from SDL's HIDAPI Steam Deck
 * driver (src/joystick/hidapi/SDL_hidapi_steamdeck.c and
 * steam/controller_structs.h, both packed little-endian).
 */
import type { GamepadLike } from './gamepad';

export const DECK_VENDOR_ID = 0x28de;
export const DECK_PRODUCT_ID = 0x1205;
/** Fired on window when a connected Deck sends its first report, so idle pad loops start polling. */
export const DECK_CONNECTED_EVENT = 'kk-deckconnected';

const REPORT_VERSION = 0x01;
const REPORT_TYPE_DECK_STATE = 9;
const REPORT_LENGTH = 64;

// ulButtonsL bits (STEAMDECK_LBUTTON_* in SDL).
const L = {
  R2: 0x1, L2: 0x2, R: 0x4, L: 0x8, Y: 0x10, B: 0x20, X: 0x40, A: 0x80,
  UP: 0x100, RIGHT: 0x200, LEFT: 0x400, DOWN: 0x800,
  VIEW: 0x1000, STEAM: 0x2000, MENU: 0x4000, L3: 0x400000, R3: 0x4000000,
} as const;

/** Standard-mapping index for each Deck button bit. */
const BUTTON_MAP: [number, number][] = [
  [L.A, 0], [L.B, 1], [L.X, 2], [L.Y, 3], [L.L, 4], [L.R, 5],
  [L.VIEW, 8], [L.MENU, 9], [L.L3, 10], [L.R3, 11],
  [L.UP, 12], [L.DOWN, 13], [L.LEFT, 14], [L.RIGHT, 15], [L.STEAM, 16],
];
const BUTTON_COUNT = 17;
const AXIS_MAX = 32767;
const TRIGGER_MAX = 32767;

/**
 * One Deck input report as a standard-mapping pad, or null if it isn't a
 * controller-state report (the Deck's other interfaces and report types are
 * ignored). `view` starts at the report header; the Deck uses no report IDs.
 */
export function parseDeckReport(view: DataView): GamepadLike | null {
  if (view.byteLength < 56) return null;
  if (view.getUint16(0, true) !== REPORT_VERSION
    || view.getUint8(2) !== REPORT_TYPE_DECK_STATE
    || view.getUint8(3) !== REPORT_LENGTH) return null;

  const low = view.getUint32(8, true);
  const buttons = Array.from({ length: BUTTON_COUNT }, () => ({ pressed: false, value: 0 }));
  for (const [bit, index] of BUTTON_MAP) {
    if (low & bit) buttons[index] = { pressed: true, value: 1 };
  }
  // The triggers are analogue; the digital bit is a full pull.
  const trigger = (offset: number, bit: number) => {
    const value = Math.min(1, view.getUint16(offset, true) / TRIGGER_MAX);
    return { pressed: (low & bit) !== 0, value: (low & bit) !== 0 ? Math.max(value, 1) : value };
  };
  buttons[6] = trigger(44, L.L2);
  buttons[7] = trigger(46, L.R2);

  // Raw stick Y is positive upward; the standard mapping is positive downward.
  const axis = (offset: number, flip = false) => {
    const value = Math.max(-1, Math.min(1, view.getInt16(offset, true) / AXIS_MAX));
    return flip ? -value : value;
  };
  return {
    connected: true,
    buttons,
    axes: [axis(48), axis(50, true), axis(52), axis(54, true)],
  };
}

// ---- WebHID ---------------------------------------------------------------

/** The slice of WebHID used here (not in TypeScript's DOM lib). */
interface HidCollection { usagePage: number; usage: number }
export interface HidDeviceLike extends EventTarget {
  opened: boolean;
  vendorId: number;
  productId: number;
  productName: string;
  collections: HidCollection[];
  open(): Promise<void>;
  close(): Promise<void>;
  forget?(): Promise<void>;
}
interface HidInputReportEvent extends Event { device: HidDeviceLike; reportId: number; data: DataView }
export interface HidLike extends EventTarget {
  getDevices(): Promise<HidDeviceLike[]>;
  requestDevice(options: { filters: { vendorId: number; productId: number }[] }): Promise<HidDeviceLike[]>;
}

export type DeckStatus = 'unsupported' | 'idle' | 'connecting' | 'connected' | 'error';
export interface DeckState { status: DeckStatus; error: string | null }

let state: DeckState = { status: 'idle', error: null };
let device: HidDeviceLike | null = null;
let latest: GamepadLike | null = null;
const listeners = new Set<() => void>();
let watching = false;

export function hidApi(): HidLike | null {
  if (typeof navigator === 'undefined') return null;
  return (navigator as Navigator & { hid?: HidLike }).hid ?? null;
}

function setState(next: DeckState) {
  state = next;
  listeners.forEach(listener => listener());
}

// One object, so useSyncExternalStore sees a stable snapshot.
const UNSUPPORTED: DeckState = { status: 'unsupported', error: null };

export function deckState(): DeckState {
  return hidApi() ? state : UNSUPPORTED;
}

export function subscribeDeck(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The Deck's controls as a pad, while connected and reporting. */
export function deckPad(): GamepadLike | null {
  return device ? latest : null;
}

const isDeck = (d: HidDeviceLike) => d.vendorId === DECK_VENDOR_ID && d.productId === DECK_PRODUCT_ID;
/** The Deck shows up as keyboard, mouse and controller; only the controller uses a vendor page. */
const isControllerInterface = (d: HidDeviceLike) =>
  d.collections.length === 0 || d.collections.some(c => c.usagePage >= 0xff00);

function onReport(event: Event) {
  const { data } = event as HidInputReportEvent;
  const pad = parseDeckReport(data);
  if (!pad) return;
  const first = latest === null;
  latest = pad;
  // Wake idle pad loops only now: one that polled between the device opening
  // and its first report saw no pad and went back to sleep.
  if (first && typeof window !== 'undefined') window.dispatchEvent(new window.Event(DECK_CONNECTED_EVENT));
}

function onDisconnect(event: Event) {
  const gone = (event as Event & { device?: HidDeviceLike }).device;
  if (gone && gone === device) drop();
}

function drop() {
  device?.removeEventListener('inputreport', onReport);
  device = null;
  latest = null;
  setState({ status: 'idle', error: null });
}

function watchDisconnects(hid: HidLike) {
  if (watching) return;
  watching = true;
  hid.addEventListener('disconnect', onDisconnect);
}

/** Opens the first Deck controller interface among `devices`. */
async function openFrom(devices: HidDeviceLike[]): Promise<boolean> {
  const candidates = devices.filter(isDeck).filter(isControllerInterface);
  for (const candidate of candidates) {
    try {
      if (!candidate.opened) await candidate.open();
    } catch {
      continue; // Another interface, or one the browser may not open; try the next.
    }
    device?.removeEventListener('inputreport', onReport);
    device = candidate;
    latest = null;
    candidate.addEventListener('inputreport', onReport);
    setState({ status: 'connected', error: null });
    return true;
  }
  return false;
}

const OPEN_FAILED = "Couldn't open the Deck's controls. On a Flatpak browser, give it device access and restart it.";

/**
 * Asks the player to pick the Deck's controller in the browser's device
 * picker, then starts reading it. Must run from a click.
 */
export async function connectSteamDeck(): Promise<boolean> {
  const hid = hidApi();
  if (!hid) return false;
  watchDisconnects(hid);
  setState({ status: 'connecting', error: null });
  try {
    const picked = await hid.requestDevice({ filters: [{ vendorId: DECK_VENDOR_ID, productId: DECK_PRODUCT_ID }] });
    if (!picked.length) { setState({ status: 'idle', error: null }); return false; }
    if (await openFrom(picked)) return true;
    // The picker may grant one interface; the controller can be another.
    if (await openFrom(await hid.getDevices())) return true;
    setState({ status: 'error', error: OPEN_FAILED });
  } catch {
    setState({ status: 'error', error: OPEN_FAILED });
  }
  return false;
}

/** Reopens a Deck the player already picked on an earlier visit, without a prompt. */
export async function resumeSteamDeck(): Promise<boolean> {
  const hid = hidApi();
  if (!hid || device) return !!device;
  watchDisconnects(hid);
  try {
    return await openFrom(await hid.getDevices());
  } catch {
    return false;
  }
}

/** Stops reading and forgets the permission, so later visits don't reconnect. */
export async function disconnectSteamDeck(): Promise<void> {
  const current = device;
  drop();
  if (!current) return;
  try { await current.close(); } catch { /* already closed */ }
  try { await current.forget?.(); } catch { /* older browsers keep the grant */ }
}

/** Test hook: back to a fresh, disconnected state. */
export function resetSteamDeckForTests() {
  device = null;
  latest = null;
  watching = false;
  state = { status: 'idle', error: null };
  listeners.clear();
}
