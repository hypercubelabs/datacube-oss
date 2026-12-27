const maxSqlChars = 8000;
const names = ['object','relation','saved_query','dataset','policy_search','semantic_search','memory_recall','find_tables','run_sql','propose_action','query_objects','call_function'] as const;
type ToolName = typeof names[number];

/**
 * * Single record of Tess tools: description, JSON Schema of arguments and an example of each. This is where the text that the template receives
 * in the system prompt comes from; `validCall` (protocol.ts) is the strict validation in the same way, and the unit test checks that every
 * example passes through it. The model never receives a field that validation refuses, and validation accepts nothing but what the prompt teaches.
 */
export interface ToolSpec { description: string; schema: Record<string, unknown>; example: { name: ToolName; title?: string; arguments: Record<string, unknown> } }
const text = (description: string, maxLength: number): Record<string, unknown> => ({ type: 'string', minLength: 1, maxLength, description });
const refSchema = (kind: string): Record<string, unknown> => ({
  type: 'object', additionalProperties: false, required: ['tenantId', 'workspaceId', 'kind', 'id', 'version'],
  properties: { tenantId: { type: 'string' }, workspaceId: { type: 'string' }, kind: { const: kind }, id: { type: 'string' }, version: { type: 'string' } },
});
const resourceArgs = (kind: string): Record<string, unknown> => ({ type: 'object', additionalProperties: false, required: ['resource'], properties: { resource: refSchema(kind) } });
const queryArgs = (description: string): Record<string, unknown> => ({ type: 'object', additionalProperties: false, required: ['query'], properties: { query: text(description, 256) } });
const ref = (kind: string, id: string, version = 'v1'): Record<string, unknown> => ({ tenantId: 'tenant-1', workspaceId: 'workspace-1', kind, id, version });
const call = (name: ToolName, args: Record<string, unknown>, title?: string): ToolSpec['example'] => (title ? { name, title, arguments: args } : { name, arguments: args });

export const toolSpecs: Record<ToolName, ToolSpec> = {
  object: { description: 'Lê um objeto da ontologia. Use um resource de um objeto citado no contexto.', schema: resourceArgs('object'), example: call('object', { resource: ref('object', 'delivery-ENT-01', 'r3') }) },
  relation: { description: 'Lê uma relação da ontologia. Use um resource de uma relação citada no contexto.', schema: resourceArgs('relation'), example: call('relation', { resource: ref('relation', 'relation-1', 'r1') }) },
  saved_query: { description: 'Lê uma consulta salva (texto e parâmetros, sem executar). O kind do resource é "query"; version é o número da versão.', schema: resourceArgs('query'), example: call('saved_query', { resource: ref('query', 'pedidos-por-regiao', '1') }) },
  dataset: { description: 'Lê o schema e o snapshot de um dataset (nunca linhas). Use o datasetRef devolvido por find_tables, inteiro, no campo resource. Para ver linhas ou contar, use run_sql.', schema: resourceArgs('dataset'), example: call('dataset', { resource: ref('dataset', 'dataset-1', 'v1') }) },
  semantic_search: { description: 'Busca semântica nas fontes autorizadas dos índices atuais.', schema: queryArgs('Pergunta ou texto de busca'), example: call('semantic_search', {query:'objetos históricos preservados'}) },
  policy_search: { description: 'Busca nos documentos de política do agente.', schema: queryArgs('Texto a procurar'), example: call('policy_search', { query: 'retenção de dados' }) },
  memory_recall: { description: 'Busca nas memórias autorizadas da pessoa e do workspace.', schema: queryArgs('Texto a procurar'), example: call('memory_recall', { query: 'preferências de formato' }) },
  find_tables: {
    description: 'Procura tabelas que a pessoa pode ler, pelo nome ou por parte dele (por exemplo "pedidos" ou "workspace.default.pedidos"). Devolve o nome completo catálogo.esquema.tabela, o datasetRef, as colunas e o citationId de cada tabela. Use antes de run_sql quando não souber o nome exato. Com query vazia ("") LISTA as tabelas que a pessoa pode ver (até 50, por catálogo e esquema, com aviso se houver mais): use para "quais tabelas você tem" ou "liste as tabelas".',
    schema: { type: 'object', additionalProperties: false, required: ['query'], properties: { query: { type: 'string', maxLength: 256, description: 'Nome ou parte do nome da tabela; vazio lista as tabelas visíveis' } } }, example: call('find_tables', { query: 'pedidos' }, 'Find tables named pedidos'),
  },
  run_sql: {
    description: 'Executa uma consulta SQL de LEITURA (somente um comando SELECT ou WITH) com o nome completo das tabelas, como workspace.default.pedidos. Roda com as permissões da pessoa e devolve as colunas, até 100 linhas e o total. Só afirme números que vieram deste resultado. Escrever, alterar ou apagar não é permitido.',
    schema: { type: 'object', additionalProperties: false, required: ['sql'], properties: { sql: text('Um único comando SELECT/WITH', maxSqlChars) } },
    example: call('run_sql', { sql: 'SELECT COUNT(*) AS total_pedidos FROM workspace.default.pedidos' }, 'Count orders in pedidos table'),
  },
  propose_action: {
    description: 'Propõe uma ação para aprovação humana (nunca executa). Só no modo Act e sozinha no lote. definition é a ação (kind "action"); readSet lista os objetos lidos que embasam a proposta.',
    schema: {
      type: 'object', additionalProperties: false, required: ['definition', 'input', 'readSet'],
      properties: { definition: refSchema('action'), input: { type: 'object', description: 'Parâmetros da ação; cada valor é {"type":"string|integer|decimal|double|boolean|date|timestamp","value":...}' }, readSet: { type: 'array', minItems: 1, description: 'Objetos lidos que embasam a proposta; copie os campos do objeto do contexto', items: { type: 'object', additionalProperties: false, required: ['resource', 'typeId', 'objectId', 'revision', 'sourceSnapshot'], properties: { resource: refSchema('object'), typeId: { type: 'string' }, objectId: { type: 'string' }, revision: { type: 'integer', minimum: 1 }, sourceSnapshot: { type: 'object', required: ['resource', 'snapshotId', 'digest'], properties: { resource: { type: 'object' }, snapshotId: { type: 'string' }, digest: { type: 'string', description: 'sha256:<64 hex>' } } } } } } },
    },
    example: call('propose_action', { definition: ref('action', 'reenviar-entrega', 'r1'), input: { deliveryId: { type: 'string', value: 'ENT-01' } }, readSet: [{ resource: ref('object', 'delivery-ENT-01', 'r3'), typeId: 'delivery', objectId: 'delivery-ENT-01', revision: 3, sourceSnapshot: { resource: ref('dataset', 'dataset-1'), snapshotId: 'snapshot-1', digest: 'sha256:' + '0'.repeat(64) } }] }),
  },
  query_objects: {
    description: 'Consulta objetos de UM tipo da ontologia que a pessoa pode ler (só os tipos liberados a este agente). query é um texto opcional que procura nas propriedades de texto; sem query lista os primeiros. Cada objeto devolvido entra no contexto com o citationId.',
    schema: { type: 'object', additionalProperties: false, required: ['typeId'], properties: { typeId: { type: 'string', description: 'Identificador do tipo de objeto' }, query: text('Texto a procurar (opcional)', 256), limit: { type: 'integer', minimum: 1, maximum: 20 } } },
    example: call('query_objects', { typeId: 'example-collection-item', query: 'water meter', limit: 5 }, 'Find collection items'),
  },
  call_function: {
    description: 'Chama uma Function publicada (versão fixada pelo dono do agente) com os argumentos tipados dela. Roda com as permissões da pessoa e devolve o resultado tipado.',
    schema: { type: 'object', additionalProperties: false, required: ['functionId'], properties: { functionId: { type: 'string', description: 'Identificador da Function liberada' }, arguments: { type: 'object', description: 'Argumentos nomeados da Function, no formato tipado dela' } } },
    example: call('call_function', { functionId: 'ofn-creditOf', arguments: { order: { type: 'object', objectId: 'order:PED-1001' } } }, 'Compute order credit'),
  },
};

export const answerSchema

: Record<string, unknown> = {
  type: 'object', additionalProperties: false, required: ['answer', 'citations'],
  properties: {
    answer: text('Resposta no idioma da pessoa, em Markdown simples', 32000),
    citations: { type: 'array', maxItems: 64, items: { type: 'string' }, description: 'citationId das fontes usadas (do contexto ou dos resultados das ferramentas); nunca invente. Cite só a fonte de que a resposta realmente depende; numa pergunta geral ou conceitual (sem dado lido agora) a lista fica vazia, sem citar fontes de falas anteriores. Resposta com dado lido por ferramenta nesta fala sempre cita a fonte' },
    title: text('Título curto da conversa (opcional)', 300), summary: text('Resumo de uma linha (opcional)', 500),
    followUps: { type: 'array', maxItems: 3, items: text('Pergunta seguinte', 200), description: 'Opcional' },
  },
};
export const answerExample = { answer: 'Existem 1000 pedidos em workspace.default.pedidos.', citations: ['s-0123456789abcdef0123456789abcdef'], title: 'Total de pedidos', summary: 'Contagem de pedidos', followUps: ['E por região?'] };

/** The text of the system prompt describing the exact format of the response and each tool registered in the agent (name, schema and example). */
export function toolGuide(registered: ReadonlyArray<{ name: string; maxCalls: number }>): string {
  const known = registered.filter((tool): tool is { name: ToolName; maxCalls: number } => (names as readonly string[]).includes(tool.name));
  const lines = [
    'FORMATO: sua resposta inteira é UM objeto JSON, sem texto fora dele, sem Markdown em volta e sem bloco de código. Há dois formatos.',
    '1) Resposta final, quando já puder responder:',
    'schema: ' + JSON.stringify(answerSchema),
    'exemplo: ' + JSON.stringify(answerExample),
    '2) Pedido de ferramentas, quando precisar de dados: {"toolCalls":[{"name":"<ferramenta>","title":"<título>","arguments":{...}}]}. O campo do nome é "name" (nunca "tool" nem "toolName"). "title" é opcional: um título descritivo e curto da chamada, em inglês, de até 80 caracteres, texto puro sem marcação (por exemplo "Count orders in pedidos table"); ele só rotula o passo na tela e nunca dá permissão a nada. "arguments" tem exatamente os campos do schema da ferramenta, com esses nomes e tipos, sem campos extras. Até 16 chamadas por pedido, respeitando o limite de cada ferramenta. Depois dos resultados você recebe uma nova mensagem e responde (formato 1) ou pede mais.',
    'Ferramentas registradas (máximo de chamadas por conversa entre parênteses):',
  ];
  for (const tool of known) {
    const spec = toolSpecs[tool.name];
    lines.push(`- ${tool.name} (${tool.maxCalls}): ${spec.description}`, `  schema dos arguments: ${JSON.stringify(spec.schema)}`, `  exemplo: ${JSON.stringify({ toolCalls: [spec.example] })}`);
  }
  return lines.join('\n');
}

/** Tess/CLI typed shift with catalog proposal tools (only model with native tool calling). */
export const proposalToolsGuide = 'FERRAMENTAS DE PROPOSTA: se (e somente se) a pessoa pedir explicitamente para criar um dashboard, uma conexão de banco ou uma ingestão, chame a ferramenta de proposta correspondente. Ela apenas registra a proposta para a pessoa aprovar e nunca executa nada. Depois responda no formato JSON pedido acima. Para qualquer outra pergunta, não chame ferramenta.';

/** Capacity Index Item (Discover Step 1): only what the model needs to choose. */
export interface CapabilityIndexItem { id: string; summary: string; mode: 'read' | 'proposal-only' }

/** Short index of permitted and available capacities now (already filtered by law, activation, availability and budget). Schemas only come in step 2. */
export function capabilityIndexGuide(items: readonly CapabilityIndexItem[]): string {
  if (items.length === 0) return '';
  return [
    'CAPACIDADES ADICIONAIS (descoberta em duas etapas): além das ferramentas acima há as capacidades abaixo, cada uma com o seu id. Para usar alguma, peça primeiro a ferramenta discover_capabilities com os ids que quer (até 6); o servidor devolve o schema completo só dessas e só então você pode chamá-las. Capacidade que não está nesta lista não existe para você. Capacidades "proposal-only" apenas registram uma proposta que a pessoa aprova; elas nunca executam nada.',
    ...items.map(item => `- ${item.id} (${item.mode}): ${item.summary}`),
  ].join('\n');
}

/**
 * Guide for providers with native tool calling. Preserve the final response format, citation rules, tool names
 * and schemas. Request tools through the provider's native calls instead of embedding {"toolCalls":[...]} in text.
 */
export function nativeToolGuide(registered: ReadonlyArray<{ name: string; maxCalls: number }>, capabilityIndex: string): string {
  const known = registered.filter((tool): tool is { name: ToolName; maxCalls: number } => (names as readonly string[]).includes(tool.name));
  const lines = [
    'FORMATO: quando já puder responder, sua resposta inteira é UM objeto JSON, sem texto fora dele, sem Markdown em volta e sem bloco de código:',
    'schema: ' + JSON.stringify(answerSchema),
    'exemplo: ' + JSON.stringify(answerExample),
    'Quando precisar de dados, use as ferramentas fornecidas nesta conversa como chamadas de ferramenta nativas (function calling), com exatamente os campos do schema de cada uma, sem campos extras; não escreva o JSON {"toolCalls":[...]} no texto. "title" não existe nas chamadas nativas. Até 16 chamadas por pedido, respeitando o limite de cada ferramenta. Depois dos resultados você recebe uma nova mensagem e responde (JSON acima) ou pede mais.',
    'Ferramentas registradas (máximo de chamadas por conversa entre parênteses):',
    ...known.map(tool => `- ${tool.name} (${tool.maxCalls}): ${toolSpecs[tool.name].description}`),
  ];
  if (capabilityIndex) lines.push(capabilityIndex);
  return lines.join('\n');
}
