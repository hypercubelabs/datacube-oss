// Interactive mode: `datacube` without arguments, in a terminal. Ink is only loaded here, so script commands do not slow down.
import { createElement as h } from 'react';
import { render } from 'ink';
import type { Command } from '../types.ts';
import { App } from './app.ts';
import { Session, findLocalInstallation } from './session.ts';
import { detectGraphics, imageStdout } from './terminal-image.ts';
import { altStdout, enterScreen } from './screen.ts';
import type { Env, RunCli } from './session.ts';

/** No color, dumb terminal or explicit request: the Tess cube is stopped and only the color changes. */
export function prefersReducedMotion(env: Env): boolean {
  return env.DATACUBE_REDUCE_MOTION === '1' || env.NO_COLOR !== undefined || env.TERM === 'dumb';
}

export async function startInteractive(env: Env, runCli: RunCli, registry: readonly Command[],options:{profile?:string;resume?:boolean}={}): Promise<number> {
  const session = new Session(env, runCli,options.profile);
  // First time on this computer (no profile, no installation): the first guided execution of the installer comes before the conversation.
  if (!options.resume && await offerInstaller(env, session)) {
    const { runWizard } = await import('../installer/wizard.ts');
    const choice = await runWizard(env, {
      reduceMotion: prefersReducedMotion(env),
      signIn: async (host, open) => {
        const r = await session.loginBrowser(host, { open });
        return r.status === 'ready' ? r.userName : null;
      },
    });
    if (choice === 'quit') return 0;
  }
  // Ask the terminal if it shows image before Ink takes over the input; then CLI occupies the entire window (alternative screen).
  const graphics = await detectGraphics(env);
  const tty = Boolean(process.stdout.isTTY);
  const base = graphics.kind === 'sixel' ? imageStdout(process.stdout) : process.stdout;
  const stdout = tty ? altStdout(base) : base;
  // The mouse gets CLI (the wheel rolls the conversation); DATACUBE_NO_MOUSE=1 returns the normal selection of the terminal.
  const leave = tty ? enterScreen({ mouse: env.DATACUBE_NO_MOUSE !== '1' }) : () => {};
  try {
    const instance = render(h(App, { session, registry, reduceMotion: prefersReducedMotion(env),resume:options.resume,graphics }), { exitOnCtrlC: false, stdout });
    await instance.waitUntilExit();
  } finally { leave(); }
  // In the normal terminal: a line to resume the conversation.
  if (tty && session.conversationId) process.stdout.write('Conversation saved · datacube --resume\n');
  return 0;
}

/** It offers install when there is no configured profile, no installation made by CLI, nor an installation responding on this computer. */
export async function offerInstaller(env: Env, session: Session): Promise<boolean> {
  if (env.DATACUBE_NO_INSTALLER === '1') return false;
  const { Layout } = await import('../installer/layout.ts');
  if (new Layout(env).readState()) return false;
  const connected = await session.connect().catch(() => ({ status: 'error' as const }));
  if (connected.status !== 'no-profile') return false;
  return (await findLocalInstallation(env)) === null;
}
