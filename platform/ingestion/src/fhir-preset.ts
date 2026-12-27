import type { CustomConnectorRequest } from '@datacube/contracts-ts';
import { fhirR4Source } from './generated/fhir-source.ts';

export const FHIR_R4_SOURCE_NAME = 'datacube_fhir_r4_v1';
export const FHIR_R4_PRESET: CustomConnectorRequest = {
  sourceName: FHIR_R4_SOURCE_NAME,
  displayName: 'FHIR R4',
  source: fhirR4Source,
  connectionSpec: [
    'display_name: FHIR R4',
    'connection:',
    '  parameters:',
    '    - {name: base_url, type: string, required: true}',
    '    - {name: bearer_token, type: string, required: false, secret: true}',
    'external_options_allowlist: page_size',
  ].join('\n'),
};
