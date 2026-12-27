// Interactive mode full screen: alternative terminal screen, mouse (wheel) and guaranteed return to normal.
// Whoever calls `enterScreen` receives the function that restores everything; it also rotates in `exit`, in signs and in untreated error.

import { SCREEN, ScreenText } from './selection.ts';

const ENTER = '\x1b[?1049h\x1b[2J\x1b[H';
const MOUSE_ON = '\x1b[?1000h\x1b[?1002h\x1b[?1006h';
const MOUSE_OFF = '\x1b[?1006l\x1b[?1002l\x1b[?1000l';
const LEAVE = '\x1b[?25h\x1b[?1049l';

/** SGR mouse events use `ESC [ < button ; column ; row M|m`. Ink strips the initial ESC. */
const MOUSE = /^\[<(\d+);(\d+);(\d+)([Mm])$/;

/** Mouse wheel: 64 up, 65 down (32+ buttons are motion and others stay out). Returns null if not wheel; `undefined` for another mouse event. */
export function parseWheel(input: string): { direction: 'up' | 'down' } | null | undefined {
  const m = MOUSE.exec(input);
  if (!m) return undefined;
  const button = Number(m[1]) & ~(4 | 8 | 16);   // removes the modifier keys (shift, alt, ctrl)
  if (m[4] !== 'M') return null;
  if (button === 64) return { direction: 'up' };
  if (button === 65) return { direction: 'down' };
  return null;
}

export type MouseEvent =
  | { type: 'wheel'; direction: 'up' | 'down' }
  | { type: 'press' | 'drag' | 'release' | 'other'; col: number; row: number };

/** Full SGR mouse event: wheel, left button (press, drag, release) and the rest (`other`, swallowed). Undefined if not mouse. */
export function parseMouse(input: string): MouseEvent | undefined {
  const m = MOUSE.exec(input);
  if (!m) return undefined;
  const button = Number(m[1]) & ~(4 | 8 | 16), col = Number(m[2]), row = Number(m[3]), down = m[4] === 'M';
  if (down && button === 64) return { type: 'wheel', direction: 'up' };
  if (down && button === 65) return { type: 'wheel', direction: 'down' };
  if (button === 0) return { type: down ? 'press' : 'release', col, row };
  if (button === 32 && down) return { type: 'drag', col, row };
  if (!down && button >= 32 && button < 64) return { type: 'release', col, row };
  return { type: 'other', col, row };
}

export interface ScreenOptions { mouse: boolean; stdout?: NodeJS.WriteStream }

/** Enter the alternative screen (with mouse, if requested) and return `leave`, which restores the terminal only once. */
export function enterScreen(options: ScreenOptions): () => void {
  const out = options.stdout ?? process.stdout;
  let left = false;
  const write = (text: string): void => { try { out.write(text); } catch { /* terminal already closed */ } };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const onSignal = (signal: NodeJS.Signals): void => { leave(); process.exit(128 + ({ SIGINT: 2, SIGTERM: 15, SIGHUP: 1 }[signal as 'SIGINT'] ?? 0)); };
  const onError = (error: unknown): void => { leave(); console.error(error instanceof Error ? error.stack ?? error.message : String(error)); process.exit(1); };
  const onExit = (): void => leave();
  function leave(): void {
    if (left) return;
    left = true;
    process.off('exit', onExit);
    for (const s of signals) process.off(s, onSignal);
    process.off('uncaughtException', onError);
    process.off('unhandledRejection', onError);
    write((options.mouse ? MOUSE_OFF : '') + LEAVE);
  }
  write(ENTER + (options.mouse ? MOUSE_ON : ''));
  process.on('exit', onExit);
  for (const s of signals) process.on(s, onSignal);
  process.on('uncaughtException', onError);
  process.on('unhandledRejection', onError);
  return leave;
}

/**
 * * Ink deletes the entire terminal (with `ESC[3J`) when the window shrinks. On the alternative screen there is no history to clear,
 * and some terminals erase the history of the normal screen: `3J` never passes.
 */
export function altStdout<T extends NodeJS.WriteStream>(stdout: T): T {
  const raw = (chunk: unknown, ...rest: unknown[]): boolean => (stdout.write as (...a: unknown[]) => boolean)(chunk, ...rest);
  const screen = new ScreenText(text => { raw(text); });
  const write = (chunk: unknown, ...rest: unknown[]): boolean => {
    const text = typeof chunk === 'string' ? chunk.split('\x1b[3J').join('') : chunk;
    const ok = raw(text, ...rest);
    if (typeof text === 'string') screen.onWrite(text);
    return ok;
  };
  return new Proxy(stdout, {
    get(target, prop) {
      if (prop === 'write') return write;
      if (prop === SCREEN) return screen;
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}
