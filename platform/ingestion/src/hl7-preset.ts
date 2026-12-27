import type { CustomConnectorRequest } from '@datacube/contracts-ts';
import { contentDigest } from '@datacube/runs';
import { hl7V2Source } from './generated/hl7-source.ts';

export const HL7_V2_PRESET: CustomConnectorRequest = {
  sourceName: 'datacube_hl7_v2_v1',
  displayName: 'HL7 v2',
  source: hl7V2Source,
  connectionSpec: [
    'display_name: HL7 v2',
    'connection:',
    '  parameters:',
    '    - {name: volume_id, type: string, required: true}',
    '    - {name: directory, type: string, required: false}',
  ].join('\n'),
};

export const isHl7Preset = (definition: { source_name: string; source_digest: string }) =>
  definition.source_name === HL7_V2_PRESET.sourceName && definition.source_digest === contentDigest(HL7_V2_PRESET.source);
