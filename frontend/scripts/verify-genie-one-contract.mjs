import assert from 'node:assert/strict';
let bytes=JSON.stringify({version:1,extension:{keep:true},preferences:{},resources:[]});
let fail=false;
globalThis.localStorage={getItem:()=>bytes,setItem:(key,value)=>{if(fail)throw Error('Quota');bytes=value;}};
globalThis.CustomEvent=class{constructor(type,init={}){this.type=type;this.detail=init.detail;}};
globalThis.window={addEventListener(){},removeEventListener(){},dispatchEvent(){return true;}};
globalThis.fetch=()=>{throw Error('Network forbidden');};
const {store}=await import('../src/core/store.js');
const {oneChats,oneTasks,oneConnectors,oneSettings,oneFeedback,simulateReply,titleOf,ONE_LIMITS}=await import('../src/services/genie-one.js');
// Chat: create, answer, title, evaluation, rename, fix, share, delete
const id=oneChats.create('  hello there  ');assert.equal(oneChats.get(id).status,'thinking');assert.equal(oneChats.get(id).messages[0].text,'hello there');
assert.throws(()=>oneChats.send(id,'again'),/Wait/);
oneChats.answer(id);const chat=oneChats.get(id);assert.equal(chat.status,'idle');assert.equal(chat.messages.length,2);assert.equal(chat.messages[1].text,'Hello there, nice to meet you!');assert.equal(chat.title,'Simple Greeting');assert.equal(chat.unread,true);
oneChats.answer(id);assert.equal(oneChats.get(id).messages.length,2);
oneChats.markRead(id);assert.equal(oneChats.get(id).unread,false);
oneChats.setFeedback(id,chat.messages[1].id,'down');assert.equal(oneChats.get(id).messages[1].feedback,'down');oneChats.setFeedback(id,chat.messages[1].id,'down');assert.equal(oneChats.get(id).messages[1].feedback,null);assert.throws(()=>oneChats.setFeedback(id,chat.messages[1].id,'meh'),/rating/);assert.throws(()=>oneChats.setFeedback(id,chat.messages[0].id,'up'),/no longer/);
oneChats.rename(id,' Meu chat ');assert.equal(oneChats.get(id).title,'Meu chat');assert.throws(()=>oneChats.rename(id,'  '),/Enter/);
const second=oneChats.create('what is my data');oneChats.pin(second,true);assert.equal(oneChats.list()[0].id,second);oneChats.stop(second);assert.equal(oneChats.get(second).status,'idle');assert.ok(oneChats.get(second).title);
oneChats.share(id,'Anyone in this account');assert.throws(()=>oneChats.share(id,'Everyone'),/Choose/);
assert.throws(()=>oneChats.create('x'.repeat(ONE_LIMITS.text+1)),/too long/);assert.throws(()=>oneChats.get('missing'),/no longer/);
// Simulated response and scheduled task
assert.equal(simulateReply('Hi').text,'Hello there, nice to meet you!');assert.equal(titleOf('create a morning digest,   please!'),'create a morning digest, please!');
const scheduled=oneChats.create('Create a morning digest to help me prepare');oneChats.answer(scheduled);assert.equal(oneTasks.list().length,1);assert.equal(oneTasks.list()[0].cadence,'Every weekday at 8:00 AM');
oneTasks.setEnabled(oneTasks.list()[0].id,false);assert.equal(oneTasks.list()[0].enabled,false);
oneChats.remove(scheduled);assert.equal(oneTasks.list().length,0);assert.throws(()=>oneChats.remove(scheduled),/no longer/);
// Skills e conectores
oneConnectors.setConnected('Slack',true);assert.equal(oneConnectors.list().find(item=>item.name==='Slack').connected,true);assert.throws(()=>oneConnectors.setConnected('Orkut',true),/Choose/);
oneSettings.dismiss('install');oneSettings.dismiss('install');assert.deepEqual(oneSettings.get().dismissed,['install']);oneSettings.setCompute('Serverless');assert.equal(oneSettings.get().compute,'Serverless');assert.throws(()=>oneSettings.setCompute('GPU'),/Choose/);
// Send feedback: empty refused, local record
assert.throws(()=>oneFeedback.send({text:'   '}),/Enter/);oneFeedback.send({text:'Great',contact:false});assert.equal(oneFeedback.list()[0].text,'Great');assert.equal(oneFeedback.list()[0].contact,false);
// Unsupported format and recording failure preserve bytes
const good=bytes;fail=true;assert.throws(()=>oneChats.create('x'),/Quota/);fail=false;assert.equal(bytes,good);
const saved=JSON.parse(bytes);saved.genieOne={version:9};bytes=JSON.stringify(saved);store.refresh();const odd=bytes;assert.throws(()=>oneChats.list(),/unsupported/);assert.throws(()=>oneChats.create('x'),/unsupported/);assert.equal(bytes,odd);
saved.genieOne=undefined;delete saved.genieOne;assert.deepEqual(saved.extension,{keep:true});
console.log('genie one contract ok');
