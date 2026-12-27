// Coding agents that use the AI Gateway (AIM-06): the file each program reads and the commands that go with it.
// The token never enters these texts: the person pastes their own in the marked place.
export const TOKEN_PLACEHOLDER = '<your access token>';
// Programs, not models: the models of each one come from GET /v1/ai-gateway/coding-agents.
const PROGRAMS = {
  'claude-code': {name: 'Claude Code', file: '~/.claude/settings.json'},
  codex: {name: 'Codex', file: '~/.codex/config.toml'},
};
export const CODING_AGENTS = Object.freeze(Object.entries(PROGRAMS).map(([id, program]) => ({id, ...program})));

// Claude Code: all its model families point to the choice model, so no step ask for one the workspace does not have.
function claudeCode(model, origin) {
  const env = {
    ANTHROPIC_BASE_URL: origin + '/v1/ai-gateway/anthropic',
    ANTHROPIC_AUTH_TOKEN: TOKEN_PLACEHOLDER,
    ANTHROPIC_MODEL: model.id,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model.id,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model.id,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model.id,
    ANTHROPIC_DEFAULT_FABLE_MODEL: model.id,
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(model.contextTokens),
  };
  // A name Claude Code knows gives it the real abilities of the model behind the workspace's own name.
  const known = model.name.startsWith('claude-') && model.name !== model.id;
  return JSON.stringify({env, ...(known ? {modelOverrides: {[model.name]: model.id}} : {})}, null, 2);
}
// JSON strings are valid TOML basic strings for the characters a model id accepts.
const codex = (model, origin) => [
  `model = ${JSON.stringify(model.id)}`,
  'model_provider = "datacube"',
  `model_context_window = ${model.contextTokens}`,
  '',
  '[model_providers.datacube]',
  'name = "Datacube AI Gateway"',
  `base_url = ${JSON.stringify(origin + '/v1/ai-gateway/codex/v1')}`,
  'env_key = "DATACUBE_TOKEN"',
  'wire_api = "responses"',
  'requires_openai_auth = false',
  'supports_websockets = false',
].join('\n');

export const agentConfig = (agent, model, origin) => agent === 'codex' ? codex(model, origin) : claudeCode(model, origin);
export const agentRun = agent => agent === 'codex' ? `export DATACUBE_TOKEN="${TOKEN_PLACEHOLDER}"\ncodex` : 'claude';
