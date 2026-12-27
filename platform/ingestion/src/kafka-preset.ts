import type { CustomConnectorRequest } from '@datacube/contracts-ts';
import { contentDigest } from '@datacube/runs';
import { kafkaSource } from './generated/kafka-source.ts';

export const KAFKA_PRESET: CustomConnectorRequest = {
  sourceName: 'datacube_kafka_v1',
  displayName: 'Apache Kafka',
  source: kafkaSource,
  connectionSpec: [
    'display_name: Apache Kafka',
    'connection:',
    '  parameters:',
    '    - {name: topic, type: string, required: true}',
    '    - {name: username, type: string, required: false}',
    '    - {name: password, type: string, required: false, secret: true}',
    '    - {name: sasl_mechanism, type: string, required: false}',
    'external_options_allowlist: starting_offsets',
  ].join('\n'),
};

export const isKafkaPreset = (definition: { source_name: string; source_digest: string }) =>
  definition.source_name === KAFKA_PRESET.sourceName && definition.source_digest === contentDigest(KAFKA_PRESET.source);
