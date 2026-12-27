// Classification engine doors: what it needs the rest of the platform, injected by API composition.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { Principal } from '@datacube/contracts-ts';
import type { DecideOptions } from '@datacube/policy';

export interface SampleRequest {
  datasetId: string;
  catalog: string; schema: string; table: string;
  columns: Array<{ name: string; type: string }>;
  /** Reference returned by a previous call `pending`, or null on the first. */
  ref: string | null;
  /** Execution that failed and is being remade (new unique attempt of the reader). */
  retryOf?: string;
}
export type SampleResult =
  /** `masked`: columns that a ABAC policy masks for the reader (the values read are not the given). */
  | { status: 'ready'; rows: Record<string, Array<string | null>>; masked?: string[] }
  | { status: 'pending'; ref: string }
  | { status: 'denied' }
  /** No vacancy now (full queue or unavailable computer): says nothing about access; the same reading is requested again later. */
  | { status: 'busy' }
  | { status: 'failed'; message: string };
/**
 * * Reads a limited sample (cents of lines) by the same server read path (see actor policy: permitted
 * columns, line filter and masks). Reading can be asynchronous: `pending` asks for a new call with `ref`.
 */
export type SampleReader = (s: TenantSession, actor: ResolvedIdentity, request: SampleRequest, ctx: { requestId: string }) => Promise<SampleResult>;

/** Optional IA Provider (Tess router). Receives only general name, type and shapes (never values); returns a class.* or null key. */
export type AiClassifier = (input: { column: string; type: string; shapes: string[] }) => Promise<string | null>;

/** Who read the dataset since `since` (story of executions). */
export type ReadersPort = (s: TenantSession, workspaceId: string, datasetId: string, since: Date) => Promise<Array<{ subjectId: string; subjectKind: 'human' | 'service'; lastReadAt: Date; reads: number }>>;

/** The actor's execution identity (reread membership groups); null when membership ceased to exist. */
export type ActorResolver = (s: TenantSession, principal: Principal) => Promise<ResolvedIdentity | null>;

export interface DataClassificationOptions {
  policy: DecideOptions;
  actor: ActorResolver;
  sample?: SampleReader;
  ai?: AiClassifier;
  readers?: ReadersPort;
  now?: () => Date;
  /** Interval between automatic scans. Standard 24 h. */
  intervalMs?: number;
  /** How many tables each tick advances. 20 pattern. */
  tablesPerTick?: number;
  /** How many samples does a scan leave in progress at the same time. Pattern 5: The pool queue also serves people's queries. */
  maxPendingSamples?: number;
  /** Default regions: Global, All regions and BR. */
  regions?: string[];
  /** Threshold of most samples (0.5 to 1). Standard 0.8. */
  threshold?: number;
}
