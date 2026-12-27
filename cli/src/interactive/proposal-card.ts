// Tess Proposal Card in terminal (numbered choice, such as Codex approval), without approving anything here:
// It shows what changes and leads to the approval screen, where a person decides.
import { createElement as h } from 'react';
import type { ReactNode } from 'react';
import { Box, Text } from 'ink';
import { proposalStrings as text } from '../proposals.ts';
import type { ProposalView } from '../proposals.ts';

const C = { ink: '#EEEEEA', steel: '#9C9EA3', dim: '#6E7076', lime: '#C7FF9F' } as const;
/** Changes shown before asking for "all". */
const PREVIEW_EFFECTS = 3;

export type ProposalOption = 'open' | 'details' | 'later' | 'close';
/** Options of the proposal: unavailable only closes; no changes listed, no "show all". */
export function proposalOptions(view: ProposalView | undefined): ProposalOption[] {
  if (!view || view.check === 'unavailable') return ['close'];
  return view.effects.length > PREVIEW_EFFECTS ? ['open', 'details', 'later'] : ['open', 'later'];
}

export const proposalStatus = (v: ProposalView): string =>
  v.check === 'unavailable' ? text.unavailable : `${text.states[v.state ?? ''] ?? v.state ?? ''}${v.expiresAt && v.state === 'preview' ? ` · ${text.expires} ${v.expiresAt}` : ''}`;

export function ProposalDetails({ view, limit }: { view: ProposalView; limit?: number | undefined }): ReactNode {
  if (!view.effects.length) return h(Text, { color: C.dim }, text.noDetails);
  const shown = view.effects.slice(0, limit ?? view.effects.length);
  return h(Box, { flexDirection: 'column' },
    ...shown.map((e, i) => h(Text, { key: i, wrap: 'truncate-end' }, h(Text, { color: C.steel }, `${e.target} · ${e.property} → `), e.value, h(Text, { color: C.dim }, e.mode === 'writeback' ? ' (writeback)' : ''))),
    view.effectCount > shown.length ? h(Text, { color: C.dim }, text.more(view.effectCount - shown.length)) : null);
}

/** A proposal: summary, action, current status and amount of changes; `details` shows the changes (all or the first). */
export function ProposalBody({ view, details, limit }: { view: ProposalView; details: boolean; limit?: number | undefined }): ReactNode {
  const title = view.ref.summary || view.ref.proposalId;
  return h(Box, { flexDirection: 'column' },
    h(Text, { wrap: 'wrap' }, h(Text, { bold: true }, title),
      h(Text, { color: C.dim }, `  ${view.actionTypeId || '-'} · ${proposalStatus(view)}${view.check === 'unavailable' ? '' : ` · ${text.changes(view.effectCount)}`}`)),
    view.check === 'changed' ? h(Text, { color: 'yellow', wrap: 'wrap' }, text.changed) : null,
    details && view.check !== 'unavailable' ? h(ProposalDetails, { view, limit }) : null);
}

export function ProposalCard({ views, selected, option, details, width, cube }: { views: ProposalView[]; selected: number; option: number; details: boolean; width: number; cube: ReactNode }): ReactNode {
  const view = views[selected];
  const many = views.length > 1;
  const options = proposalOptions(view);
  const on = Math.min(option, options.length - 1);
  const label = (id: ProposalOption): string => (id === 'details' && details ? text.options.hideDetails : text.options[id]);
  return h(Box, { flexDirection: 'column', marginTop: 1, paddingLeft: 1, width: Math.min(width - 1, 100) },
    h(Box, { gap: 2, alignItems: 'center' }, cube,
      h(Text, { color: C.lime, bold: true }, text.wants, many ? h(Text, { color: C.dim, bold: false }, `  ${selected + 1}/${views.length}`) : null)),
    h(Box, { flexDirection: 'column', marginTop: 1, paddingLeft: 1 },
      view ? h(ProposalBody, { view, details: true, limit: details ? undefined : PREVIEW_EFFECTS }) : null,
      h(Text, { color: C.dim, wrap: 'wrap' }, text.onScreen)),
    h(Box, { flexDirection: 'column', marginTop: 1, paddingLeft: 1 },
      ...options.map((id, i) => h(Text, { key: id },
        h(Text, { color: i === on ? C.lime : undefined }, `${i === on ? '› ' : '  '}${i + 1}. ${label(id)}`),
        h(Text, { color: C.dim }, ` (${text.keys[id]})`)))),
    h(Text, { color: C.dim }, `  ${text.hint(many, selected, views.length)}`));
}
