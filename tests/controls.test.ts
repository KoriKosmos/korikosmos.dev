import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import {
  RPS_CONTROLS, STAR_PAIRS_CONTROLS, TETRIS_CONTROLS, actionForKey, defaultBindings, keyLabel,
  padActions, parseBindings, rebind, saveBindings, serializeBindings, storageKey, unbind,
} from '../src/lib/controls';
import { ControlsEditor, useControls } from '../src/page-components/ControlsEditor';
import { RockPaperScissors } from '../src/page-components/RockPaperScissors';
import { StarPairs } from '../src/page-components/StarPairs';
import type { GamepadLike, PadButton } from '../src/lib/gamepad';
import { setupDom } from './dom';

test('every game\'s defaults give each input to one action only', () => {
  for (const controls of [TETRIS_CONTROLS, STAR_PAIRS_CONTROLS, RPS_CONTROLS]) {
    for (const device of ['keys', 'pad'] as const) {
      const all = controls.actions.flatMap(action => action[device]);
      assert.equal(new Set(all).size, all.length, `${controls.game} ${device} defaults overlap`);
    }
  }
});

test('the Tetris defaults keep the keys the game always had', () => {
  const bindings = defaultBindings(TETRIS_CONTROLS);
  assert.equal(actionForKey(bindings, 'ArrowUp'), 'cw');
  assert.equal(actionForKey(bindings, 'X'), 'cw', 'Shift or Caps Lock still counts');
  assert.equal(actionForKey(bindings, ' '), 'hard');
  assert.equal(actionForKey(bindings, 'Shift'), 'hold');
  assert.equal(actionForKey(bindings, 'Escape'), 'pause');
  assert.equal(actionForKey(bindings, 'q'), null);
  assert.deepEqual([...padActions(bindings, new Set<PadButton>(['lb', 'up']))].sort(), ['hard', 'hold']);
});

test('rebinding takes the input from whichever action had it', () => {
  const start = defaultBindings(TETRIS_CONTROLS);
  const { bindings, takenFrom } = rebind(start, 'keys', 'hard', 0, 'z');
  assert.equal(takenFrom, 'ccw');
  assert.deepEqual(bindings.keys.hard, ['z']);
  assert.deepEqual(bindings.keys.ccw, []);
  assert.equal(actionForKey(bindings, 'z'), 'hard');
  assert.equal(actionForKey(bindings, ' '), null, 'the replaced key is free again');
  assert.deepEqual(start.keys.hard, [' '], 'the old bindings are untouched');

  const added = rebind(bindings, 'keys', 'hard', 1, 'w').bindings;
  assert.deepEqual(added.keys.hard, ['z', 'w'], 'a second slot appends');
  assert.deepEqual(rebind(added, 'keys', 'hard', 5, 'q').bindings.keys.hard, ['z', 'q'], 'a slot past the cap replaces the last');
  assert.deepEqual(rebind(added, 'keys', 'hard', 0, 'w').bindings.keys.hard, ['z', 'w'], 're-picking a key the action has keeps both');

  assert.deepEqual(unbind(added, 'keys', 'hard', 0).keys.hard, ['w']);
  const pad = rebind(start, 'pad', 'cw', 0, 'y').bindings;
  assert.deepEqual([...padActions(pad, new Set<PadButton>(['y']))], ['cw']);
  assert.equal(padActions(pad, new Set<PadButton>(['a'])).size, 0);
});

test('stored bindings are validated, and gaps fall back to defaults', () => {
  const controls = TETRIS_CONTROLS;
  const defaults = defaultBindings(controls);
  assert.deepEqual(parseBindings(controls, null), defaults);
  assert.deepEqual(parseBindings(controls, '{not json'), defaults);
  assert.deepEqual(parseBindings(controls, '"string"'), defaults);

  const parsed = parseBindings(controls, JSON.stringify({
    keys: { hard: ['ArrowLeft', 'Tab', 7, 'q', 'w'], nonsense: ['k'], cw: 'x' },
    pad: { hold: ['a', 'turbo'], cw: ['a'] },
  }));
  assert.deepEqual(parsed.keys.hard, ['ArrowLeft', 'q'], 'reserved, non-string, and extra keys are dropped');
  assert.deepEqual(parsed.keys.left, [], 'a default the stored map took over is removed');
  assert.deepEqual(parsed.keys.cw, defaults.keys.cw, 'a malformed list keeps the defaults');
  assert.equal('nonsense' in parsed.keys, false);
  assert.deepEqual(parsed.pad.cw, ['a'], 'an input claimed twice stays with the earlier action');
  assert.deepEqual(parsed.pad.hold, [], 'and unknown buttons are dropped');
  assert.deepEqual(parsed.pad.soft, ['down']);

  const round = rebind(defaults, 'keys', 'pause', 0, 'q').bindings;
  assert.deepEqual(parseBindings(controls, serializeBindings(round)), round);
});

test('keys read naturally in legends', () => {
  assert.equal(keyLabel(' '), 'Space');
  assert.equal(keyLabel('ArrowLeft'), '←');
  assert.equal(keyLabel('z'), 'Z');
  assert.equal(keyLabel('Shift'), 'Shift');
});

/** JSDOM has no showModal; give dialogs the bit of it the editor uses. */
function patchDialogs() {
  const proto = window.HTMLDialogElement.prototype as HTMLDialogElement;
  proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  proto.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); this.dispatchEvent(new window.Event('close')); };
}

const key = (k: string) => new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });

test('the editor captures a key, saves it, and Esc cancels without closing', async () => {
  const env = setupDom();
  patchDialogs();
  function Harness() {
    const { bindings, setBindings } = useControls(RPS_CONTROLS);
    return createElement(ControlsEditor, { controls: RPS_CONTROLS, bindings, onChange: setBindings });
  }
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => { root.render(createElement(Harness)); });
    const openButton = document.querySelector<HTMLButtonElement>('.kk-controls-open')!;
    await act(async () => { openButton.click(); });
    const dialog = document.querySelector('dialog')!;
    assert.ok(dialog.open);

    const slot = () => document.querySelector<HTMLButtonElement>('button[aria-label^="Throw rock: R"]');
    await act(async () => { slot()!.click(); });
    assert.match(document.querySelector('[role="status"]')!.textContent!, /Press a key/);
    await act(async () => { window.dispatchEvent(key('Escape')); });
    assert.ok(dialog.open, 'Esc cancels the capture, not the dialog');
    assert.ok(slot(), 'the old key stays');

    await act(async () => { slot()!.click(); });
    await act(async () => { window.dispatchEvent(key('P')); });
    assert.match(document.querySelector('[role="status"]')!.textContent!, /P now does Throw rock, and no longer does Throw paper/);
    const saved = JSON.parse(localStorage.getItem(storageKey('rps'))!);
    assert.deepEqual(saved.keys.rock, ['p', '1']);
    assert.deepEqual(saved.keys.paper, ['2']);

    const reset = [...document.querySelectorAll('button')].find(b => b.textContent === 'Reset to defaults')!;
    await act(async () => { reset.click(); });
    assert.equal(localStorage.getItem(storageKey('rps')), null, 'defaults are forgotten, not stored');
  } finally {
    await act(async () => { root.unmount(); });
    env.cleanup();
  }
});

/** A standard-mapping pad with the given button indices held. */
function pad(held: number[] = []): GamepadLike {
  return {
    connected: true,
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: held.includes(i), value: held.includes(i) ? 1 : 0 })),
    axes: [0, 0, 0, 0],
  };
}

test('Rock Paper Scissors throws from remapped keys and buttons', async () => {
  const env = setupDom();
  localStorage.setItem('rps_username', 'tester');
  let pads: (GamepadLike | null)[] = [];
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => pads });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('[]', { status: 200 })) as typeof fetch;
  const stored = rebind(defaultBindings(RPS_CONTROLS), 'keys', 'scissors', 0, 'k').bindings;
  saveBindings(RPS_CONTROLS, rebind(stored, 'pad', 'rock', 0, 'a').bindings);
  const root = createRoot(document.getElementById('root')!);
  const clicks: string[] = [];
  try {
    await act(async () => { root.render(createElement(RockPaperScissors)); });
    document.querySelectorAll<HTMLButtonElement>('.throw').forEach(button =>
      button.addEventListener('click', () => clicks.push(button.dataset.throw!)));

    await act(async () => { window.dispatchEvent(key('k')); });
    await act(async () => { window.dispatchEvent(key('s')); });
    assert.deepEqual(clicks, ['scissors'], 'the new key throws and the old one is free');

    pads = [pad()];
    await act(async () => { window.dispatchEvent(new window.Event('gamepadconnected')); });
    pads = [pad([0])];
    await act(async () => { env.flushFrames(); });
    assert.deepEqual(clicks, ['scissors', 'rock'], 'A now throws rock');
    pads = [];
    await act(async () => { env.flushFrames(); });
  } finally {
    await act(async () => { root.unmount(); });
    globalThis.fetch = realFetch;
    env.cleanup();
  }
});

test('a Star Pairs action bound to Home beats the built-in jump', async () => {
  const env = setupDom();
  Object.defineProperty(document, 'hidden', { configurable: true, writable: true, value: false });
  saveBindings(STAR_PAIRS_CONTROLS, rebind(defaultBindings(STAR_PAIRS_CONTROLS), 'keys', 'flip', 0, 'Home').bindings);
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => { root.render(createElement(StarPairs)); });
    await act(async () => { window.dispatchEvent(key('p')); });
    const cards = [...document.querySelectorAll<HTMLButtonElement>('.star-pairs-card')];
    assert.equal(cards.length, 12, 'P deals a board');
    cards[3].focus();
    await act(async () => { cards[3].dispatchEvent(key('Home')); });
    assert.equal(cards[3].dataset.revealed, 'true', 'Home flips the focused card');
    assert.equal(document.activeElement, cards[3], 'and does not jump to the first card');
    await act(async () => { cards[3].dispatchEvent(key('End')); });
    assert.equal(document.activeElement, cards[11], 'an unbound End still jumps to the end');
  } finally {
    await act(async () => { root.unmount(); });
    env.cleanup();
  }
});
