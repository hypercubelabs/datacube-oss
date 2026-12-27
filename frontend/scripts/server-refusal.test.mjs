// Server refusals with names and counts inside: the screen translates the template and keeps the names.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadPhrases, setLocale} from '../src/core/i18n.js';
import {serverRefusal} from '../src/services/server-refusal.js';

test('the refused key exchange says in portuguese what uses current ids', async () => {
  setLocale('pt-BR');
  await loadPhrases('pt-BR');
  try {
    assert.equal(serverRefusal("The primary key of Troca chave can't change while 3 user edits, 1 link type use the current object IDs. Remove them first, or keep the primary key."),
      'A chave primária de Troca chave ainda não pode mudar. Isto usa os IDs atuais dos objetos: 3 edições de usuário, 1 tipo de ligação. Remova antes ou mantenha a chave.');
    assert.equal(serverRefusal("The primary key of Pedido can't change while 1 link uses the current object IDs. Remove them first, or keep the primary key."),
      'A chave primária de Pedido ainda não pode mudar. Isto usa os IDs atuais dos objetos: 1 ligação. Remova antes ou mantenha a chave.');
    assert.equal(serverRefusal('Frase que a tela não conhece.'), 'Frase que a tela não conhece.');
  } finally { setLocale('en'); }
});
