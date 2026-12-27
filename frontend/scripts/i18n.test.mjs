// Language resolution, fallback, plural rules, formatting and checks for hardcoded text.
import test from 'node:test';
import assert from 'node:assert/strict';
import {t, render, setLocale, locale, intlLocale, resolveLocale, matchLocale, languages, isComplete, missingKeys, formatNumber, formatDay, navLabel, DEFAULT_LOCALE} from '../src/core/i18n.js';
import en from '../src/core/locale-en.js';
import ptBR from '../src/core/locale-pt-BR.js';
import {count, write} from './check-i18n.mjs';
import {NAV} from '../src/core/routes.js';
import './loader/register.mjs';

test('locale priority is user, workspace, browser, then English', () => {
  const available = ['en', 'pt-BR'];
  assert.equal(resolveLocale({preference: 'pt-BR', workspace: 'en', browser: ['en-US']}, available), 'pt-BR');
  assert.equal(resolveLocale({preference: null, workspace: 'pt-BR', browser: ['en-US']}, available), 'pt-BR');
  assert.equal(resolveLocale({browser: ['fr-FR', 'pt-PT']}, available), 'pt-BR');
  assert.equal(resolveLocale({browser: ['fr-FR']}, available), 'en');
  assert.equal(resolveLocale({}, available), DEFAULT_LOCALE);
  assert.equal(matchLocale('EN-gb', available), 'en');
  assert.equal(matchLocale('', available), null);
});

test('only complete catalogs appear in the language selector', () => {
  assert.ok(isComplete('en'));
  assert.deepEqual(missingKeys('en'), []);
  assert.ok(languages().some(item => item.value === 'en' && item.label === 'English'));
  assert.equal(languages().some(item => item.value === 'pt-BR'), isComplete('pt-BR'));
  // Unavailable language falls into English, even if the person chose it.
  if (!isComplete('pt-BR')) assert.equal(resolveLocale({preference: 'pt-BR'}), 'en');
});

test('missing messages fall back to English and unknown keys display as written', () => {
  setLocale('pt-BR');
  assert.equal(locale(), 'pt-BR');
  const missing = Object.keys(en).find(key => !(key in ptBR));
  if (missing) assert.equal(t(missing), typeof en[missing] === 'string' ? en[missing] : t(missing));
  assert.equal(t('nao.existe'), 'nao.existe');
  setLocale('xx');
  assert.equal(locale(), 'en');
});

test('interpolates variables and selects plural forms', () => {
  const many = {one: '{count} table', other: '{count} tables'};
  assert.equal(render('Hello {name}', {name: 'Ana'}), 'Hello Ana');
  assert.equal(render('Hello {name}', {}), 'Hello {name}');
  assert.equal(render(many, {count: 1}, 'en-US'), '1 table');
  assert.equal(render(many, {count: 3}, 'en-US'), '3 tables');
  assert.equal(render({one: '{count} tabela', other: '{count} tabelas'}, {count: 0}, 'pt-BR'), '0 tabela');
  assert.equal(render(vars => `${vars.n}!`, {n: 2}), '2!');
});

test('dates and numbers follow the locale and English uses en-US', () => {
  setLocale('en');
  assert.equal(intlLocale(), 'en-US');
  assert.equal(formatNumber(1234.5), '1,234.5');
  assert.equal(formatDay('2026-11-01T12:00:00Z', {timeZone: 'UTC'}), '11/1/2026');
  setLocale('pt-BR');
  assert.equal(formatNumber(1234.5), '1.234,5');
  assert.equal(formatDay('2026-11-01T12:00:00Z', {timeZone: 'UTC'}), '01/11/2026');
  setLocale('en');
});

test('menu labels are translated while internal identifiers stay stable', () => {
  for (const [group, items] of NAV) for (const name of [group, ...items].filter(Boolean)) {
    assert.ok(`nav.${name}` in en, `nav.${name} missing in locale-en.js`);
    assert.equal(navLabel(name), name);
  }
  assert.equal(navLabel('Item sem frase'), 'Item sem frase');
});

test('Preferences and Data Engineering follow the same language before and after saving', async ctx => {
  globalThis.window = new EventTarget();
  ctx.after(() => { delete globalThis.window; setLocale('en'); });
  ctx.mock.getter(globalThis, 'navigator', () => ({language: 'pt-BR', languages: ['pt-BR', 'en']}));
  const {initializeAuth} = await import('../src/real/auth.js');
  const {preferencesApi} = await import('../src/services/preferences-api.js');
  const {settingsRealContent} = await import('../src/components/settings-real.js');
  const {renderSidebar} = await import('../src/shell/chrome.js');
  let saved = {theme: 'system', locale: 'en', timezone: 'UTC', dateFormat: 'locale', shortcuts: {}, revision: 1};
  ctx.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === '/auth/state') return Response.json({authenticated: true, setupRequired: false, recoveryRequired: false, csrfToken: 'a'.repeat(32), profile: {email: 'fixture@example.test'}});
    assert.equal(path, '/v1/preferences');
    if (options.method === 'PUT') {
      assert.equal(options.headers['If-Match'], `"${saved.revision}"`);
      saved = {...JSON.parse(options.body), revision: saved.revision + 1};
    }
    return Response.json(saved, {headers: {ETag: `"${saved.revision}"`}});
  });
  await initializeAuth();
  const check = (data, selected, menuLabel) => {
    const settings = settingsRealContent({section: 'preferences', status: 'ready', data});
    assert.ok(settings.includes(`<option value="${selected}" selected>`));
    const menu = renderSidebar({route: 'data-ingestion', params: {}}, {groups: {}});
    assert.ok(menu.includes(menuLabel));
  };
  let prefs = await preferencesApi.get();
  check(prefs, 'pt-BR', 'Data Engineering');
  prefs = await preferencesApi.save(prefs, {theme: 'dark'});
  check(prefs, 'pt-BR', 'Data Engineering');
  await preferencesApi.save(prefs, {locale: 'en'});
  setLocale('pt-BR');
  prefs = await preferencesApi.get();
  check(prefs, 'en', 'Data Engineering');
  await preferencesApi.save(prefs, {locale: 'pt-BR'});
  check(await preferencesApi.get(), 'pt-BR', 'Data Engineering');
});

test('the check counts hardcoded text and formatting tied to en-US', () => {
  assert.deepEqual(count('`<span>New dashboard</span><b title="Open file">x</b>`'), {text: 2, pinned: 0});
  assert.deepEqual(count("`<span>${t('nav.New')}</span>`; d.toLocaleString('en-US')"), {text: 0, pinned: 1});
  assert.equal(write([['b.js', 2], ['a.js', 1]]), '{\n "a.js": 1,\n "b.js": 2\n}\n');
});
