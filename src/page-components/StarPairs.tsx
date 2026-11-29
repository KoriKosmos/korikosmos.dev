import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  BEST_KEY, DIFFICULTIES, SIGNS, concealPairCards, createPairGame, flipPairCard,
  isBetterScore, parsePersonalBests, type Difficulty, type PairGame, type PersonalBests,
} from '../lib/starPairs';
import { DirectionRepeater, otherDialogOpen, watchGamepads, type PadButton, type PadDirection, type PadFrame } from '../lib/gamepad';
import { STAR_PAIRS_CONTROLS, actionForKey, keyLabel, padActions, padLabel, type Bindings } from '../lib/controls';
import { ControlsEditor, useControls } from './ControlsEditor';
import { SteamDeckConnect } from './SteamDeckConnect';
import { haptic, trackInputSource } from '../lib/haptics';
import { HapticsToggle } from './HapticsToggle';
import { dailyKey, dailyRandom, readDaily, writeDaily } from '../lib/daily';

const DAILY_KEY = 'kk-star-pairs-daily-v1';

/** One day's daily-sky bests, tagged with that day so a stale page can't mix two days. */
interface DailyBests { day: string; bests: PersonalBests }
const loadDailyBests = (day: string): DailyBests =>
  ({ day, bests: parsePersonalBests(JSON.stringify(readDaily<PersonalBests>(DAILY_KEY, day) ?? {})) });

const COLUMNS = 4;
const OFFSETS: Record<PadDirection, number> = { left: -1, right: 1, up: -COLUMNS, down: COLUMNS };
const DIRECTIONS: readonly PadDirection[] = ['up', 'down', 'left', 'right'];
const isDirection = (action: string | null): action is PadDirection => DIRECTIONS.includes(action as PadDirection);

/**
 * The pad frame the direction repeater should see: each movement action
 * counts as held or pressed when any button bound to it is, so a remapped
 * move still repeats like the d-pad.
 */
function directionFrame(bindings: Bindings, frame: PadFrame): PadFrame {
  const map = (buttons: ReadonlySet<PadButton>) =>
    new Set([...padActions(bindings, buttons)].filter(isDirection) as PadButton[]);
  return { ...frame, held: map(frame.held), pressed: map(frame.pressed), released: map(frame.released) };
}

/** Keys for an action as a readable list, e.g. "↑, W". */
const keysFor = (bindings: Bindings, action: string) => (bindings.keys[action] ?? []).map(keyLabel);
const padFor = (bindings: Bindings, action: string) => (bindings.pad[action] ?? []).map(padLabel);
const or = (labels: string[]) => labels.length ? labels.join(' or ') : 'nothing (unbound)';

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

export function StarPairs() {
  const [difficulty, setDifficulty] = useState<Difficulty>('orbit');
  const [game, setGame] = useState<PairGame | null>(null);
  const [roundId, setRoundId] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [paused, setPaused] = useState(false);
  const [focused, setFocused] = useState(0);
  const [message, setMessage] = useState('Find the matching constellations. Take your time.');
  const [bests, setBests] = useState<PersonalBests>({});
  // The day a daily sky was dealt, or null for a free game. A daily sky that
  // runs past midnight still counts for the day it was dealt.
  const [dailyDay, setDailyDay] = useState<string | null>(null);
  const [dailyBests, setDailyBests] = useState<DailyBests | null>(null);
  const [padConnected, setPadConnected] = useState(false);
  const buttons = useRef(new Map<number, HTMLButtonElement>());
  const { bindings, bindingsRef, setBindings } = useControls(STAR_PAIRS_CONTROLS);

  useEffect(() => {
    try { setBests(parsePersonalBests(localStorage.getItem(BEST_KEY))); } catch { /* Storage is optional. */ }
    setDailyBests(loadDailyBests(dailyKey()));
  }, []);

  useEffect(() => {
    if (!game || game.won || paused) return;
    const interval = window.setInterval(() => setSeconds(value => value + 1), 1000);
    const onVisibility = () => { if (document.hidden) setPaused(true); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [roundId, Boolean(game), game?.won, paused]);

  useEffect(() => {
    if (!game || game.flipped.length !== 2 || paused) return;
    const timeout = window.setTimeout(() => setGame(current => current ? concealPairCards(current) : current), 1000);
    return () => window.clearTimeout(timeout);
  }, [game, paused]);

  useEffect(() => {
    if (!game?.won) return;
    const score = { moves: game.moves, seconds };
    setBests(previous => {
      if (!isBetterScore(score, previous[game.difficulty])) return previous;
      const next = { ...previous, [game.difficulty]: score };
      try { localStorage.setItem(BEST_KEY, JSON.stringify(next)); } catch { /* Play still works without storage. */ }
      return next;
    });
    if (dailyDay) {
      // Re-read the dealt day's bests from storage rather than trusting state,
      // which may belong to another day if the page stayed open past midnight.
      const { bests: current } = loadDailyBests(dailyDay);
      if (isBetterScore(score, current[game.difficulty])) {
        const next = { ...current, [game.difficulty]: score };
        writeDaily(DAILY_KEY, next, dailyDay);
        setDailyBests({ day: dailyDay, bests: next });
      }
    }
  }, [game?.won]);

  function start(daily = false) {
    const day = dailyKey();
    setRoundId(value => value + 1);
    setSeconds(0);
    setPaused(false);
    setFocused(0);
    setDailyDay(daily ? day : null);
    if (daily) setDailyBests(loadDailyBests(day));
    setGame(createPairGame(difficulty, daily ? dailyRandom(`star-pairs:${difficulty}`, day) : Math.random));
    setMessage(daily
      ? `Today's ${DIFFICULTIES[difficulty].label} sky is the same for everyone. Reveal two cards to find a pair.`
      : 'A new sky is ready. Reveal two cards to find a pair.');
  }

  function flip(id: number) {
    if (!game || paused) return;
    const next = flipPairCard(game, id);
    if (next === game) return;
    const name = SIGNS[next.cards[id].sign].name;
    setGame(next);
    if (next.won) {
      setMessage(`Sky complete! All ${DIFFICULTIES[difficulty].pairs} pairs found in ${next.moves} moves.`);
      haptic('win');
    } else if (next.matched.length > game.matched.length) {
      setMessage(`${name} matched! ${next.matched.length / 2} pairs found.`);
      haptic('match');
    } else if (next.flipped.length === 2) {
      setMessage(`${SIGNS[next.cards[next.flipped[0]].sign].name} and ${name}. Try another pair.`);
      haptic('miss');
    } else {
      setMessage(`${name} revealed. Choose another card.`);
      haptic('tap');
    }
  }

  function focusCard(id: number) {
    setFocused(id);
    buttons.current.get(id)?.focus();
  }

  // Keys on a card: the bound moves walk the board, the flip keys turn the
  // card over, and unbound Home/End jump to the board's ends. Enter and Space always flip too,
  // because that is what a focused button does.
  function cardKey(event: KeyboardEvent<HTMLButtonElement>, id: number) {
    if (!game || event.ctrlKey || event.metaKey || event.altKey) return;
    // A bound action wins; Home/End only jump when the player hasn't given them a job.
    const action = actionForKey(bindings, event.key);
    let next: number;
    if (isDirection(action)) next = (id + OFFSETS[action] + game.cards.length) % game.cards.length;
    else if (action === 'flip') {
      event.preventDefault();
      if (!event.repeat) flip(id);
      return;
    } else if (action) return;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = game.cards.length - 1;
    else return;
    event.preventDefault();
    focusCard(next);
  }

  // Page-wide keys for starting, pausing and dealing, outside text fields
  // and open dialogs.
  const keyActions = useRef({ game, start, setPaused });
  keyActions.current = { game, start, setPaused };
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      if (otherDialogOpen()) return;
      const action = actionForKey(bindingsRef.current, event.key);
      const { game, start, setPaused } = keyActions.current;
      if (action === 'pause') {
        event.preventDefault();
        if (!game || game.won) start();
        else setPaused(value => !value);
      } else if (action === 'new') {
        event.preventDefault();
        start();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Controller: the d-pad or stick walks the board like the arrow keys (held
  // to repeat), A flips the card in focus, Start starts or pauses, Select deals
  // a fresh sky. The pad loop is mounted once, so it reads the latest state
  // through a ref instead of closing over a stale render.
  const padState = useRef({ game, focused, paused, start, flip, focusCard, setPaused });
  padState.current = { game, focused, paused, start, flip, focusCard, setPaused };
  useEffect(() => trackInputSource(), []);

  useEffect(() => {
    const repeater = new DirectionRepeater();
    return watchGamepads((frame, dt) => {
      const bindings = bindingsRef.current;
      const step = repeater.update(directionFrame(bindings, frame), dt);
      if (otherDialogOpen()) return;
      const { game, focused, paused, start, flip, focusCard, setPaused } = padState.current;
      const pressed = padActions(bindings, frame.pressed);
      if (pressed.has('pause')) {
        if (!game || game.won) start();
        else setPaused(value => !value);
        return;
      }
      if (pressed.has('new')) { start(); return; }
      if (!game || paused) return;
      const onBoard = [...buttons.current.values()].includes(document.activeElement as HTMLButtonElement);
      if (step) {
        // The first press only brings focus to the board; after that it moves.
        const count = game.cards.length;
        focusCard(onBoard ? (focused + OFFSETS[step] + count) % count : Math.min(focused, count - 1));
      }
      if (pressed.has('flip')) {
        if (onBoard) flip(focused);
        else focusCard(Math.min(focused, game.cards.length - 1));
      }
    }, setPadConnected);
  }, []);

  const best = bests[difficulty];
  const dailyBest = dailyBests?.day === dailyKey() ? dailyBests.bests[difficulty] : undefined;
  return (
    <section className="star-pairs py-8 space-y-6" aria-labelledby="star-pairs-title">
      <header className="space-y-3">
        <p className="text-primary font-semibold text-sm uppercase tracking-widest">A little cosmic brain break</p>
        <h1 id="star-pairs-title" className="text-4xl font-black">Star Pairs</h1>
        <p className="text-base-content/70">Turn over two cards. Remember the patterns. Bring the whole sky together.</p>
      </header>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex-1 min-w-40">
          <span className="block text-sm font-semibold mb-2">Your patch of sky</span>
          <select
            className="select select-bordered bg-base-200 w-full"
            value={difficulty}
            onChange={event => {
              setDifficulty(event.target.value as Difficulty);
              setGame(null);
              setDailyDay(null);
              setSeconds(0);
              setPaused(false);
              setMessage('Choose Start game when you are ready.');
            }}
          >
            {Object.entries(DIFFICULTIES).map(([value, option]) => <option key={value} value={value}>{option.label} · {option.pairs} pairs</option>)}
          </select>
        </label>
        <button type="button" className="btn btn-primary" onClick={() => start()}>{game ? 'New game' : 'Start game'}</button>
        <button type="button" className="btn btn-outline" onClick={() => start(true)} aria-label={`Play today's daily ${DIFFICULTIES[difficulty].label} sky`}>Daily sky</button>
        {game && !game.won && <button type="button" className="btn btn-outline" onClick={() => setPaused(value => !value)}>{paused ? 'Resume' : 'Pause'}</button>}
        <HapticsToggle padConnected={padConnected} />
      </div>

      <dl className="grid grid-cols-3 gap-3 text-center">
        {[['Pairs', `${(game?.matched.length ?? 0) / 2} / ${DIFFICULTIES[difficulty].pairs}`], ['Moves', String(game?.moves ?? 0)], ['Time', clock(seconds)]].map(([label, value]) => (
          <div key={label} className="rounded-xl border border-base-content/10 bg-base-200/70 p-3">
            <dt className="text-xs uppercase tracking-wider text-base-content/70">{label}</dt>
            <dd className="text-xl font-bold tabular-nums mt-1">{value}</dd>
          </div>
        ))}
      </dl>

      <p role="status" className="min-h-6 text-sm font-medium">{paused ? 'Paused. Your cards are hidden and the clock has stopped.' : message}</p>

      {!game ? (
        <div className="rounded-2xl border border-dashed border-primary/40 bg-base-200/40 p-10 text-center">
          <span className="text-5xl text-primary" aria-hidden="true">✧</span>
          <p className="mt-4 font-semibold">A fresh constellation with every game.</p>
          <p className="text-sm text-base-content/70 mt-2">Start with Orbit, then explore a bigger sky.</p>
        </div>
      ) : (
        <div role="group" aria-label="Star Pairs board" aria-describedby="star-pairs-controls" className="grid grid-cols-4 gap-2 sm:gap-3">
          {game.cards.map(card => {
            const matched = game.matched.includes(card.id);
            const revealed = !paused && (matched || game.flipped.includes(card.id));
            const sign = SIGNS[card.sign];
            return (
              <button
                key={card.id}
                ref={element => { if (element) buttons.current.set(card.id, element); else buttons.current.delete(card.id); }}
                type="button"
                tabIndex={focused === card.id ? 0 : -1}
                aria-label={`Card ${card.id + 1}, ${revealed ? `${sign.name}, ${matched ? 'matched' : 'revealed'}` : 'face down'}`}
                aria-disabled={paused || matched || game.flipped.includes(card.id) || game.flipped.length === 2}
                data-revealed={revealed}
                data-matched={matched}
                className={`star-pairs-card aspect-square rounded-xl border-2 p-1 sm:p-2 flex flex-col items-center justify-center motion-safe:transition-colors ${revealed ? 'border-primary/60 bg-primary/10 text-base-content' : 'border-base-content/10 bg-base-200 text-primary hover:border-primary/50'}`}
                onFocus={() => setFocused(card.id)}
                onKeyDown={event => cardKey(event, card.id)}
                onClick={() => flip(card.id)}
              >
                {revealed ? (
                  <>
                    <svg viewBox="0 0 100 100" className="w-3/4 h-3/4 text-primary" aria-hidden="true">
                      <polyline points={sign.points.map(point => point.join(',')).join(' ')} fill="none" stroke="currentColor" strokeWidth="2" opacity="0.65" />
                      {sign.points.map(([x, y], index) => <circle key={index} cx={x} cy={y} r="3.5" fill="currentColor" />)}
                    </svg>
                    <span className="text-[10px] sm:text-xs font-semibold">{matched ? '✓ ' : ''}{sign.name}</span>
                  </>
                ) : <span className="text-3xl sm:text-5xl" aria-hidden="true">✧</span>}
              </button>
            );
          })}
        </div>
      )}

      {game?.won && <div className="rounded-xl bg-primary/10 border border-primary/30 p-5 text-center"><p className="text-xl font-bold">Constellation complete ✨</p><p className="mt-2">{game.moves} moves in {clock(seconds)}. {dailyDay ? 'That was today\'s daily sky; it comes back tomorrow with a new deal.' : 'Fancy another sky?'}</p></div>}
      <footer className="text-sm text-base-content/70 space-y-2">
        <p id="star-pairs-controls">
          Tap a card, or move with {DIRECTIONS.flatMap(d => keysFor(bindings, d)).join(' ') || 'the keys you set'} and flip with {or([...new Set(['Enter', 'Space', ...keysFor(bindings, 'flip')])])}.
          {' '}{or(keysFor(bindings, 'pause'))} pauses and {or(keysFor(bindings, 'new'))} deals a new sky.
          {padConnected ? ` On a controller, ${DIRECTIONS.flatMap(d => padFor(bindings, d)).join(' ') || 'the buttons you set'} move (the stick follows the d-pad), ${or(padFor(bindings, 'flip'))} flips, ${or(padFor(bindings, 'pause'))} pauses, and ${or(padFor(bindings, 'new'))} deals a new sky.` : ''}
          {' '}Leaving this tab pauses the game.
        </p>
        <ControlsEditor controls={STAR_PAIRS_CONTROLS} bindings={bindings} onChange={setBindings} onOpen={() => { if (game && !game.won) setPaused(true); }} />
        {' '}<SteamDeckConnect />
        <p>{best ? `Your best ${DIFFICULTIES[difficulty].label}: ${best.moves} moves in ${clock(best.seconds)}.` : `Complete ${DIFFICULTIES[difficulty].label} to set your first personal best.`} Bests stay on this device, with fewer moves ranked first.</p>
        <p>Daily sky deals the same board to everyone until midnight UTC. {dailyBest ? `Your best today: ${dailyBest.moves} moves in ${clock(dailyBest.seconds)}.` : `You haven't finished today's ${DIFFICULTIES[difficulty].label} sky yet.`}</p>
      </footer>
    </section>
  );
}

export default StarPairs;
