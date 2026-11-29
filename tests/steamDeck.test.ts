import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { GamepadReader, readPad, watchGamepads } from '../src/lib/gamepad';
import {
  DECK_PRODUCT_ID, DECK_VENDOR_ID, connectSteamDeck, deckPad, deckState, disconnectSteamDeck,
  parseDeckReport, resetSteamDeckForTests, resumeSteamDeck, type HidDeviceLike,
} from '../src/lib/steamDeck';
import { SteamDeckConnect } from '../src/page-components/SteamDeckConnect';
import { setupDom } from './dom';

const A = 0x80, UP = 0x100, MENU = 0x4000, L = 0x8, R2 = 0x1;

/** A Deck controller-state report, laid out as SDL's SteamDeckStatePacket_t. */
function report({ buttons = 0, lx = 0, ly = 0, rx = 0, ry = 0, lt = 0, rt = 0 } = {}): DataView {
  const view = new DataView(new ArrayBuffer(64));
  view.setUint16(0, 1, true);  // report version
  view.setUint8(2, 9);         // ID_CONTROLLER_DECK_STATE
  view.setUint8(3, 64);        // length
  view.setUint32(8, buttons, true);
  view.setUint16(44, lt, true);
  view.setUint16(46, rt, true);
  view.setInt16(48, lx, true);
  view.setInt16(50, ly, true);
  view.setInt16(52, rx, true);
  view.setInt16(54, ry, true);
  return view;
}

test('a Deck report decodes into standard-mapping buttons and axes', () => {
  const pad = parseDeckReport(report({ buttons: A | UP | MENU | L }))!;
  assert.ok(pad);
  assert.deepEqual([...readPad(pad)].sort(), ['a', 'lb', 'start', 'up']);

  const stick = parseDeckReport(report({ lx: -30000, ly: 30000 }))!;
  assert.ok(stick.axes[0] < -0.9);
  assert.ok(stick.axes[1] < -0.9, 'raw Y up is negative (up) in the standard mapping');
  assert.deepEqual([...readPad(stick)].sort(), ['left', 'up']);

  const triggers = parseDeckReport(report({ lt: 30000, rt: 4000 }))!;
  assert.ok(readPad(triggers).has('lt'), 'an analogue pull past half counts');
  assert.ok(!readPad(triggers).has('rt'));
  assert.ok(readPad(parseDeckReport(report({ buttons: R2 }))!).has('rt'), 'the digital full-pull bit counts');
});

test('reports that are not controller state are ignored', () => {
  const wrongType = report();
  wrongType.setUint8(2, 1);
  assert.equal(parseDeckReport(wrongType), null);
  const wrongVersion = report();
  wrongVersion.setUint16(0, 2, true);
  assert.equal(parseDeckReport(wrongVersion), null);
  assert.equal(parseDeckReport(new DataView(new ArrayBuffer(8))), null, 'too short');
});

/** A fake WebHID device: the Deck exposes keyboard, mouse and controller interfaces. */
function fakeDevice(usagePage: number): HidDeviceLike & { sendReport(view: DataView): void } {
  const target = new window.EventTarget() as HidDeviceLike & { sendReport(view: DataView): void };
  Object.assign(target, {
    opened: false, vendorId: DECK_VENDOR_ID, productId: DECK_PRODUCT_ID, productName: 'Steam Deck Controller',
    collections: [{ usagePage, usage: 1 }],
    async open() { target.opened = true; },
    async close() { target.opened = false; },
    async forget() { granted.delete(target); },
    sendReport(view: DataView) {
      const event = new window.Event('inputreport');
      Object.assign(event, { data: view, reportId: 0, device: target });
      target.dispatchEvent(event);
    },
  });
  return target;
}
const granted = new Set<HidDeviceLike>();

function installHid(picked: HidDeviceLike[]) {
  const hid = new window.EventTarget();
  const requests: unknown[] = [];
  Object.assign(hid, {
    async getDevices() { return [...granted]; },
    async requestDevice(options: unknown) { requests.push(options); picked.forEach(d => granted.add(d)); return picked; },
  });
  Object.defineProperty(navigator, 'hid', { configurable: true, value: hid });
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [] });
  return { hid, requests };
}

test('connecting reads the controller interface into the shared pad source', async () => {
  const env = setupDom();
  resetSteamDeckForTests();
  granted.clear();
  const keyboard = fakeDevice(0x01);
  const controller = fakeDevice(0xffff);
  const { hid, requests } = installHid([keyboard, controller]);
  const frames: string[][] = [];
  const stop = watchGamepads(frame => { if (frame.pressed.size) frames.push([...frame.pressed]); });
  try {
    assert.equal(await connectSteamDeck(), true);
    assert.deepEqual(requests, [{ filters: [{ vendorId: DECK_VENDOR_ID, productId: DECK_PRODUCT_ID }] }]);
    assert.equal(keyboard.opened, false, 'the keyboard interface is skipped');
    assert.equal(controller.opened, true);
    assert.equal(deckState().status, 'connected');

    const reader = new GamepadReader();
    assert.equal(reader.poll().connected, false, 'no pad until the first report');
    controller.sendReport(report({ buttons: A }));
    assert.deepEqual([...reader.poll().pressed], ['a']);

    env.flushFrames();
    assert.deepEqual(frames, [['a']], 'the idle pad loop woke up when the Deck connected');

    const gone = new window.Event('disconnect');
    Object.assign(gone, { device: controller });
    hid.dispatchEvent(gone);
    assert.equal(deckPad(), null);
    assert.equal(deckState().status, 'idle');
    assert.deepEqual([...reader.poll().released], ['a'], 'unplugging releases what was held');
  } finally {
    stop();
    env.cleanup();
  }
});

test('the pad loop wakes on the first report, even if a frame runs before it arrives', async () => {
  const env = setupDom();
  resetSteamDeckForTests();
  granted.clear();
  const controller = fakeDevice(0xffff);
  installHid([controller]);
  const pressed: string[][] = [];
  const stop = watchGamepads(frame => { if (frame.pressed.size) pressed.push([...frame.pressed]); });
  try {
    assert.equal(await connectSteamDeck(), true);
    env.flushFrames(); // a frame before any report: the loop sees no pad yet
    controller.sendReport(report({ buttons: A }));
    env.flushFrames();
    assert.deepEqual(pressed, [['a']], 'the first report woke the loop again');
  } finally {
    stop();
    env.cleanup();
  }
});

test('a Deck picked before reconnects without a prompt, and Disconnect forgets it', async () => {
  const env = setupDom();
  resetSteamDeckForTests();
  granted.clear();
  const controller = fakeDevice(0xffff);
  granted.add(controller);
  const { requests } = installHid([]);
  try {
    assert.equal(await resumeSteamDeck(), true);
    assert.equal(requests.length, 0, 'no picker');
    controller.sendReport(report({ buttons: MENU }));
    assert.ok(readPad(deckPad()!).has('start'));

    await disconnectSteamDeck();
    assert.equal(controller.opened, false);
    assert.equal(granted.size, 0, 'the permission is forgotten');
    assert.equal(await resumeSteamDeck(), false);
  } finally {
    env.cleanup();
  }
});

test('the connect button only appears where WebHID exists', async () => {
  const env = setupDom();
  resetSteamDeckForTests();
  granted.clear();
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => { root.render(createElement(SteamDeckConnect)); });
    assert.equal(document.querySelector('.kk-deck'), null, 'no WebHID, no button');
    await act(async () => { root.unmount(); });

    installHid([fakeDevice(0xffff)]);
    const second = createRoot(document.getElementById('root')!);
    await act(async () => { second.render(createElement(SteamDeckConnect)); });
    const button = document.querySelector<HTMLButtonElement>('.kk-deck-connect')!;
    assert.match(button.textContent!, /Connect Steam Deck controls/);
    await act(async () => { button.click(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    assert.match(document.querySelector('.kk-deck')!.textContent!, /connected/);
    await act(async () => { second.unmount(); });
  } finally {
    env.cleanup();
  }
});
