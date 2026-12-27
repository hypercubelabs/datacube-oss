// New version notice (such as Claude Code): consult the manifesto at most once an hour in the background. It also applies to those who
// installed only CLI (install.ps1 / install.sh): compares CLI with manifest.cli.version and, having Datacube installed, also
// its version with manifest.latest. Without network or without key, it stays quiet.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { Layout } from './layout.ts';
import type { Env } from './layout.ts';
import { ReleaseSource, compareVersions, fetchManifest, runtimeNodeBehind, updateCliFile, updateRuntimeNode } from './releases.ts';
import { noteLatest } from './update-status.ts';
import { CLI_VERSION } from '../version.ts';

// Please consult the manifesto at most once an hour: a published version appears on the same day, not only the following day.
const CHECK_TTL_MS = 60 * 60 * 1000;

interface Check { at: string; latest: string; cli?: string; node?: string; notesUrl?: string; applied?: string }

function readCheck(layout: Layout): Check | null {
  try {
    const c = JSON.parse(readFileSync(layout.updateCheckFile, 'utf8')) as Check;
    return typeof c.at === 'string' && typeof c.latest === 'string' ? c : null;
  } catch { return null; }
}

/** The new version to announce (manifest.latest) when CLI or Datacube installed are behind; null if there is nothing to warn. */
export async function updateNotice(env: Env, now = Date.now(), doFetch: typeof fetch = fetch, cliVersion = CLI_VERSION): Promise<string | null> {
  if (env.DATACUBE_NO_UPDATE_CHECK === '1') return null;
  const layout = new Layout(env);
  let check = readCheck(layout);
  if (!check || !(now - Date.parse(check.at) <= CHECK_TTL_MS)) {
    try {
      const source = new ReleaseSource(env, layout.accessKey(env), doFetch);
      const m = await fetchManifest(source);
      check = { at: new Date(now).toISOString(), latest: m.latest, ...(m.cli ? { cli: m.cli.version } : {}), ...(m.node ? { node: m.node.version } : {}), ...(m.notesUrl ? { notesUrl: m.notesUrl } : {}) };
      mkdirSync(layout.root, { recursive: true });
      writeFileSync(layout.updateCheckFile, JSON.stringify(check) + '\n');
      // Connected by the person (datecube update --auto on): exchange CLI and Node from her; they are valid at the next opening. If it fails, the warning remains.
      if (layout.autoUpdateCli) {
        try {
          if (await updateCliFile(layout, m, source, cliVersion) && m.cli) { check.applied = m.cli.version; writeFileSync(layout.updateCheckFile, JSON.stringify(check) + '\n'); }
          await updateRuntimeNode(layout, m, doFetch);
        } catch { /* The warning below continues to be valid */ }
      }
    } catch { return null; }
  }
  const state = layout.installed();
  if (state) noteLatest(layout, check, check.at);
  // CLI already switched on this machine only goes at the next opening: do not warn her again.
  const running = check.applied && compareVersions(check.applied, cliVersion) > 0 ? check.applied : cliVersion;
  const behind = (check.cli !== undefined && compareVersions(check.cli, running) > 0) || runtimeNodeBehind(layout, check.node) || (state !== null && compareVersions(check.latest, state.version) > 0);
  return behind ? check.latest : null;
}
