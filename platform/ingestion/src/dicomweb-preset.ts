import type { CustomConnectorRequest } from '@datacube/contracts-ts';
import { contentDigest } from '@datacube/runs';
import { dicomwebSource } from './generated/dicomweb-source.ts';

export const DICOMWEB_PRESET: CustomConnectorRequest = {
  sourceName: 'datacube_dicomweb_v1',
  displayName: 'DICOMweb VNA/PACS',
  source: dicomwebSource,
  connectionSpec: [
    'display_name: DICOMweb VNA/PACS',
    'connection:',
    '  parameters:',
    '    - {name: base_url, type: string, required: true}',
    '    - {name: username, type: string, required: false}',
    '    - {name: password, type: string, required: false, secret: true}',
    '    - {name: token, type: string, required: false, secret: true}',
    'external_options_allowlist: page_size, starting_date, fetch_metadata',
  ].join('\n'),
};

export const isDicomwebPreset = (definition: { source_name: string; source_digest: string }) =>
  definition.source_name === DICOMWEB_PRESET.sourceName && definition.source_digest === contentDigest(DICOMWEB_PRESET.source);
