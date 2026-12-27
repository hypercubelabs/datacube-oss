// DAT-248 / ADR-28 (slice 3b): RLS by workspace protects against forgotten filter; withAccountScope and withWorkspaceScope are the explicit
// and rare output. New use outside this fixed list fails: Adding a file requires motive and revision.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const allowed: Record<string, string> = {
  'api/src/modules/account-workspaces.ts': 'criar, renomear, atribuir administrador e excluir (vazio) um workspace da conta: escreve no workspace alvo, que não é o da identidade (só após a checagem de Account admin); a exclusão prende a sessão ao workspace excluído (withWorkspaceScope) para a varredura e a purga',
  'catalog/src/assets.ts': 'loadAsset: ativo do workspace pedido (dataset de catálogo ligado vive no workspace de origem)',
  'catalog/src/catalog-workspaces.ts': 'diretório de workspaces da conta (workspace_settings e memberships de todos)',
  'catalog/src/functions.ts': 'função de catálogo de outro workspace (DAT-248 6a-2c): corpo e runtime lidos, e artefato gravado, no workspace de ORIGEM do catálogo (fundacao.artifacts e runtime_versions têm RLS por workspace); a função já passou pela política do catálogo resolvido',
  'catalog/src/data-policy-guard.ts': 'importações pendentes do dataset no workspace de origem',
  'catalog/src/governed-tag-permissions.ts': 'política das tags governadas, no pseudo-workspace metastore',
  'catalog/src/groups.ts': 'aninhamento de grupos do workspace de origem do catálogo',
  'catalog/src/metadata-target.ts': 'trava do ativo no workspace de origem ao gravar tags',
  'catalog/src/metadata.ts': 'trava do ativo no workspace de origem ao gravar metadados da tabela',
  'catalog/src/open-sharing-context.ts': 'diretório de pessoas da conta, só para o administrador do metastore escolher destinatários',
  'catalog/src/open-sharing-protocol.ts': 'protocolo Open: esquema, external location e credencial da tabela compartilhada vivem no workspace do PUBLICADOR e são conferidos a partir da sessão do destinatário (só revisões; nunca URL ou credencial)',
  'catalog/src/permissions.ts': 'alvo de permissão no workspace de origem do catálogo ligado',
  'catalog/src/tables.ts': 'chaves de deduplicação do conector do dataset no workspace de origem; lista de tabelas do esquema de um catálogo de outro workspace (assets e ledger da origem; cada tabela passa pela política)',
  'ingestion/src/foreign-catalog-service.ts': 'consulta federada de um workspace vinculado (DAT-248, CON-05): a operação de banco é gravada no workspace de ORIGEM do catálogo, onde mora a conexão, depois do vínculo e do SELECT conferidos e do run admitido no workspace de quem consulta',
  'identity/src/memberships.ts': 'findMemberships: quem é o sujeito em cada workspace (origem, default da instalação, lista dele); filtro por sujeito no SQL',
  'identity/src/workspaces.ts': 'listMemberWorkspaces: workspaces em que o sujeito tem membership ativo (seletor do topo); filtro por sujeito e membership ativo no SQL',
  'identity/src/principals.ts': 'e-mail do dono e existência de pessoa/grupo no workspace pedido (dono de catálogo de outro workspace, destino global)',
  'ml/src/open-sharing.ts': 'modelo no share (CAT-07): versão e artefato portátil lidos no workspace de ORIGEM do modelo (fundacao.artifacts e versões são workspace-local), só leitura e presos a id, versão e digest escolhidos pelo dono do share',
  'notifications/src/service.ts': 'destino de notificação global, que vive no workspace default da conta',
  'policy/src/nested-groups.ts': 'aninhamento de grupos do workspace de origem',
  'policy/src/open-sharing-resources.ts': 'volume e modelo no share (CAT-07): autoridade do publicador conferida no workspace de ORIGEM do ativo (assets e políticas workspace-local), só leitura, depois de o dono do share ter leitura nativa do item',
  'policy/src/open-sharing-access.ts': 'compartilhamento aberto: política do workspace de origem lida a partir do destinatário',
  'policy/src/open-sharing-notebooks.ts': 'notebook compartilhado: ativo, versão publicada, grupos e regras do PUBLICADOR conferidos a partir da sessão do destinatário (prévia, clone e protocolo)',
  'policy/src/permissions.ts': 'permissões de item recaem no workspace de origem do catálogo; opção de grupos restritos do workspace alvo',
  'policy/src/rules.ts': 'regras do workspace pedido e do pseudo-workspace metastore',
  'search/src/index.ts': 'busca entre workspaces ligados e índice derivado gravado no workspace de origem',
  'secrets/src/platform-vault.ts': 'cofre da configuração da plataforma: segredo da conta, guardado no workspace default',
  'secrets/src/service.ts': 'openForSharingProvider (DAT-248, CON-06): token do provedor OpenSharing importado, lido no workspace de ORIGEM do provedor a partir da sessão de quem consulta um catálogo vinculado a outro workspace, pelo id exato do segredo e só depois de SELECT + USE conferidos pelo chamador',
};
// Any mention counts (called, import with nickname, reexport, loose reference): the original name always appears in the file.
const call = /\bwith(Account|Workspace)Scope\b/;
const workers = fileURLToPath(new URL('../../../../workers/', import.meta.url));
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'test' || name === 'dist') continue;
    const path = `${dir}${name}`;
    if (statSync(path).isDirectory()) walk(`${path}/`, out); else if (name.endsWith('.ts')) out.push(path);
  }
  return out;
}

test('withAccountScope and withWorkspaceScope only appear in the files on the fixed list, each with motive', () => {
  const used: string[] = [];
  for (const file of [...walk(root), ...walk(workers)]) {
    const rel = file.startsWith(workers) ? '../workers/' + file.slice(workers.length) : file.slice(root.length);
    if (rel === 'db/src/account-scope.ts' || rel === 'db/src/index.ts') continue;
    if (call.test(readFileSync(file, 'utf8'))) used.push(rel);
  }
  assert.deepEqual(used.filter(f => !(f in allowed)), [], 'new use of withAccountScope/withWorkspaceScope out of the list: add the file with the account-scope-allowlist.test.ts motif');
  assert.deepEqual(Object.keys(allowed).filter(f => !used.includes(f)), [], 'list has file that no longer uses output: remove');
  for (const [file, reason] of Object.entries(allowed)) assert.ok(reason.length > 10, file);
});
