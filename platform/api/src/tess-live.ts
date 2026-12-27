// DAT-174 T2: unique composition of Tess live text in the API process (dedicated memory + listener)
import { createLiveBus } from '@datacube/ai-tess';
import type { ApiContext } from './module.ts';

export function tessLiveFor(context: ApiContext): NonNullable<ApiContext['tessLive']> {
  return context.tessLive ??= { bus: createLiveBus(), listener: null };
}
