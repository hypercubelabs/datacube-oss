// DAT-248 (ACC-03/08/10/11/21): Cloud-only screens warn "does not apply" and remain disabled; SSO/SCIM is future improvement.
import test from 'node:test';
import assert from 'node:assert/strict';
import {renderAccountDemo,newAccountDemoState} from '../src/components/account-demo.js';
import {accountDemoText as T} from '../src/components/account-demo-strings.js';

const render=(view,extra={})=>renderAccountDemo({...newAccountDemoState(),view,...extra});
const esc=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');

test('Cloud screens only show the warning not to apply',()=>{
 for(const [view,key] of [['C03','naMetastore'],['S01','naNetwork'],['S02','naNetwork'],['S03','naNetwork'],['S04','naNetwork'],['S07','naCompliance'],['W06','naCompliance'],['W03','naWorkspaceCloud']]){
  const html=render(view);
  assert.ok(html.includes('data-not-applicable'),view);
  assert.ok(html.includes(esc(T[key])),`${view} ${key}`);
  assert.match(T[key],/^Not applicable to this installation:/);
 }
});

test('create metastore and configure security are still disabled',()=>{
 const c=render('C03');
 assert.ok(/<button[^>]*disabled[^>]*>Create metastore<\/button>/.test(c));
 for(const view of ['S07','W06'])assert.ok(/<button[^>]*disabled[^>]*>Configure<\/button>/.test(render(view)),view);
 assert.ok(/<button[^>]*disabled[^>]*>Add network configuration<\/button>/.test(render('S01')));
});

test('edit computer, network and workspace storage bring the warning as a hint and are disabled',()=>{
 const html=render('W03',{wsMenu:true});
 for(const label of [T.editComputeAction,T.editNetworkingAction,T.editStorageAction])
  assert.ok(new RegExp(`<button[^>]*disabled title="${esc(T.cloudOnly)}"[^>]*>${label}</button>`).test(html),label);
 assert.ok(T.cloudOnly.startsWith('Not applicable to this installation:'));
});

test('Identity provider setup warns that SSO and SCIM are planned and buttons are disabled',()=>{
 const html=render('S06');
 assert.ok(html.includes('Single sign-on with your company identity provider and SCIM user provisioning are planned. Today people sign in with the Datacube sign-in page.'));
 for(const label of [T.scimToken,T.configure,T.createPolicy])assert.ok(new RegExp(`<button[^>]*disabled[^>]*>${label}</button>`).test(html),label);
});
