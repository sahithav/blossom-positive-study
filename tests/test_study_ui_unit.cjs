// Real participant scripts in isolated tab contexts; hardware API is mocked.
const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const path=require('path'),root=path.resolve(__dirname,'..');
class Element{
 constructor(){this.value='';this.textContent='';this.dataset={};this.style={setProperty(){}};this.classList={toggle(){},add(){},remove(){}};this.children=[];}
 getAttribute(){return ''} setAttribute(){} removeAttribute(){} focus(){} getBBox(){return {}} click(){} append(...v){this.children.push(...v)} replaceChildren(...v){this.children=v}
}
let rejected=false;
const states=new Map(['r1','r2','r3'].map(id=>[id,{id,online:false,name:'Blossom-'+id,settings:{volume:75,voice:'default',expressiveness:43,ear_color:[17,28,39],touch:false,idle:false},capabilities:{ears:true,touch:true},dialogue:{connected:false,phase:'ready',history:[],session_id:'dialogue-'+id}}]));
const claims=new Map(),requests=[],browserBackups=new Map();
function tab(){
 const els={},el=id=>els[id]||(els[id]=new Element()),listeners=[],store=new Map(),previewButton=new Element(),earButton=new Element();
 const document={getElementById:el,querySelectorAll:s=>s==='[data-preview],[data-act="hello"]'?[previewButton]:s==='[data-set="ear"]'?[earButton]:[],querySelector:()=>null,addEventListener(type,callback,capture){listeners.push({type,callback,capture})},createElement:()=>new Element()};
 const context=vm.createContext({document,console,window:{addEventListener(){}},sessionStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},localStorage:{getItem:k=>browserBackups.get(k)||null,setItem:(k,v)=>browserBackups.set(k,v),removeItem:k=>browserBackups.delete(k)},setInterval(){},setTimeout(){return 1},clearTimeout(){},performance:{now:()=>100},confirm:()=>true,alert(){},location:{},URL,Blob,fetch:async(url,options)=>{
  const response=(data,status=200)=>({ok:status<400,json:async()=>structuredClone(data)});
  if(options.method==='GET'){
   if(url==='/api/robots')return response([...states.values()].map(r=>({...r,study:claims.get(r.id)})));
   const study=[...claims.values()].find(c=>url.endsWith(c.id));return study?response(study):response({error:'not found'},404);
  }
  const body=JSON.parse(options.body);requests.push({url,body,headers:options.headers});
  if(url==='/api/study/sessions'){
   if(claims.has(body.robot_id))return response({error:'Robot already reserved'},409);
   const study={...body,id:'study-'+body.robot_id,started_at:new Date().toISOString()};claims.set(body.robot_id,study);return response(study,201);
  }
  if(url.endsWith('/end')){const c=[...claims.values()].find(c=>url.includes(c.id));if(c)claims.delete(c.robot_id);return response({ok:true});}
  const rid=url.split('/')[3],r=states.get(rid),claim=claims.get(rid);
  if(claim&&options.headers['X-Study-Session']!==claim.id)return response({error:'Wrong study session'},409);
  if(rejected)return response({error:'Rejected on robot'},422);
  if(body.action==='settings'){r.settings=body.settings;return response({ok:true,settings:r.settings});}
  if(body.action==='ears'){r.settings.ear_color=body.ear_color;return response({ok:true,settings:r.settings});}
  if(body.action==='audio'){r.dialogue.request_id='request-'+requests.length;r.dialogue.phase='queued';r.dialogue.completion=null;return response({ok:true,request_id:r.dialogue.request_id});}
  return response({ok:true});
 }});
 const run=code=>vm.runInContext(code,context);
 run(fs.readFileSync(path.join(root,'static/study.js'),'utf8'));
 run(fs.readFileSync(path.join(root,'static/robot-study.js'),'utf8'));
 return {run,el,store,previewButton,earButton,listeners};
}
async function prepare(t,id,condition,pid){
 t.run("LIVE.token='test'");await t.run('liveRefresh(true)');assert.equal(t.run('LIVE.id'),null,'No automatic robot selection');
 await t.el('robot-select').onchange({target:{value:id}});
 assert(t.el('selected-robot').textContent.includes('Selected robot ID: '+id));
 t.el('pid').value=pid;t.el('sid').value='S1';t.el('preview-condition').value=condition;
 await t.el('session-start').onclick();assert(t.run('!!LIVE.study'));assert.equal(t.el('connection').hidden,true);
}
(async()=>{
 const a=tab(),b=tab(),c=tab();
 await prepare(a,'r1','no-previews','P1');await prepare(b,'r2','previews','P2');await prepare(c,'r3','previews','P3');
 assert.equal(claims.size,3);assert.equal(browserBackups.size,3);assert(!browserBackups.has('blossom-study-log'));assert.equal(a.previewButton.hidden,true);assert.equal(b.previewButton.hidden,false);
 a.run("S.draft.name='Fern'");await a.run('save()');
 assert.equal(a.run('STEPS[S.step][0]'),'ready');assert.equal(a.run('LIVE.namePending'),true,'Name can be chosen while robot is off');
 states.get('r1').online=true;states.get('r1').dialogue.connected=true;await a.run('liveRefresh()');
 assert.equal(states.get('r1').settings.name,'Fern');assert.equal(a.run('LIVE.namePending'),false);
 assert(a.run('screens.ready()').includes('up to three minutes'));assert(!a.run('screens.ready()').includes('data-act="hello"'));
 assert(!a.run('STEPS.some(s=>s[0]===\'name\')'));
 assert.equal(a.run('DEFAULTS.name'),'');assert.equal(a.run('DEFAULTS.ear'),'white');
 assert(!a.run('screens.voice()').includes('Hear this voice'));assert(!a.run('screens.move()').includes('data-preview'));
 assert(a.run('screens.ears()').includes('body'));
 const before=requests.length;await a.run("speak('Forbidden preview')");assert.equal(requests.length,before);
 const clickLogger=a.listeners.find(l=>l.type==='click'&&l.capture).callback;
 const button=new Element();button.id='color';button.dataset={set:'ear',val:'off'};
 const event={target:{closest:()=>button},preventDefault(){},stopImmediatePropagation(){}};
 clickLogger(event);await a.listeners.filter(l=>l.type==='click'&&l.capture)[1].callback(event);
 assert.equal(requests.length,before,'No-preview ear selection sends no command');assert.equal(a.run('S.draft.ear'),'off');assert.deepEqual(states.get('r1').settings.ear_color,[255,255,255]);
 a.run("S.step=idx('ears')");await a.run('save()');assert.deepEqual(states.get('r1').settings.ear_color,[0,0,0],'Color changes only on save');
 a.run("S.step=idx('voice');S.draft.accent='gb';S.draft.volume=40");rejected=true;await a.run('save()');assert.equal(a.run('STEPS[S.step][0]'),'voice');rejected=false;
 await a.run('save()');assert.equal(states.get('r1').settings.voice,'bf_isabella');assert.equal(states.get('r1').settings.expressiveness,43);
 states.get('r2').online=true;states.get('r2').dialogue.connected=true;await b.run('liveRefresh()');
 const pending=b.run("speak('Preview speech')");await new Promise(setImmediate);
 assert.equal(b.run('previewRunning()'),true);assert.equal(b.el('screen').inert,true);assert(b.el('preview-status').textContent.includes('Please wait'));
 b.run('go(1)');assert.equal(b.run('S.step'),0,'Cannot navigate away during preview');
 states.get('r2').dialogue.phase='ready';states.get('r2').dialogue.completion={id:'wrong',status:'completed'};await b.run('liveRefresh()');assert.equal(b.run('previewRunning()'),true);
 states.get('r2').dialogue.completion={id:states.get('r2').dialogue.request_id,status:'completed'};await b.run('liveRefresh()');await pending;
 assert.equal(b.run('LIVE.preview.status'),'completed');assert.equal(b.el('screen').inert,false);assert(b.el('preview-status').textContent.includes('Finished'));
 const p2=b.run("speak('Disconnected preview')");await new Promise(setImmediate);states.get('r2').dialogue.connected=false;await b.run('liveRefresh()');await p2;assert.equal(b.run('LIVE.preview.status'),'failed');
 for(const [t,pid] of [[a,'P1'],[b,'P2'],[c,'P3']]){
  const backup=JSON.parse([...t.store.values()][0]);assert.equal(backup.study.participant_id,pid);assert(!JSON.stringify(backup).includes('Bearer'));
  assert(t.run('S.events.filter(e=>e.participant).every(e=>e.participant===S.session.pid)'));
 }
 a.run("S.step=idx('summary')");
 const finish=new Element();finish.dataset={act:'finish'};
 await a.listeners.filter(l=>l.type==='click'&&l.capture)[1].callback({target:{closest:()=>finish},preventDefault(){},stopImmediatePropagation(){}});
 assert.equal(a.run('STEPS[S.step][0]'),'dashboard');assert(a.run('screens.dashboard()').includes('Settings'));
 a.run("go(idx('voice'));S.draft.volume=35");await a.run('save()');assert.equal(a.run('STEPS[S.step][0]'),'dashboard');
 const topic=new Element();topic.dataset={topic:'checkin'};
 await a.listeners.filter(l=>l.type==='click'&&l.capture)[1].callback({target:{closest:()=>topic},preventDefault(){},stopImmediatePropagation(){}});
 assert.equal(a.run('STEPS[S.step][0]'),'confirm');
 assert(!requests.slice(-1).some(r=>r.body.action==='dialogue_start'),'Selecting a topic must not start speech');
 assert(a.run('screens.confirm()').includes('data-act="start-conversation"'));
 assert(!a.run('screens.confirm()').includes('researcher'));
 assert(!fs.readFileSync(path.join(root,'static/study.html'),'utf8').includes('id="researcher-topic"'));
 const start=new Element();start.dataset={act:'start-conversation'};
 const startEvent={target:{closest:()=>start},preventDefault(){},stopImmediatePropagation(){}};
 const participantStart=()=>a.listeners.filter(l=>l.type==='click'&&l.capture)[1].callback(startEvent);
 const starts=requests.filter(r=>r.body.action==='dialogue_start').length;
 rejected=true;await participantStart();rejected=false;
 assert.equal(a.run('STEPS[S.step][0]'),'confirm','Rejected start stays on confirmation');
 await participantStart();
 assert.equal(requests.filter(r=>r.body.action==='dialogue_start').length,starts+2);
 assert.equal(a.run('STEPS[S.step][0]'),'talk');a.run("go(idx('summary'))");assert.equal(a.run('STEPS[S.step][0]'),'dashboard');
 // Remote administrative settings must reach the sidebar and an open volume control.
 a.run("go(idx('voice'));S.draft.volume=65;S.draft.accent='us'");
 states.get('r1').settings.volume=0;await a.run('liveRefresh()');
 assert.equal(a.run('S.saved.volume'),0);assert.equal(a.run('S.draft.volume'),0);
 assert(a.el('robot-meta').innerHTML.includes('0%'));assert(a.el('screen').innerHTML.includes('id="vol-out">0%'));
 assert.equal(a.run('S.draft.accent'),'us','Preserve other unsaved fields');
 assert(a.el('banner').innerHTML.includes('volume is off'));
 states.get('r1').settings.volume=55;await a.run('liveRefresh()');assert.equal(a.run('S.saved.volume'),55);
 a.run("S.setupComplete=false;S.step=idx('ears');S.draft={...S.saved}");await a.run('save()');
 assert.equal(a.run('STEPS[S.step][0]'),'summary','Settings end on summary without a conversation');
 assert(!a.run('screens.summary()').includes('Talk to'));
 a.run("S.offline=true;renderRobot()");assert(!a.el('banner').innerHTML.includes('plugged in'));
 await a.el('end-session').onclick();assert.equal(claims.size,2);assert.equal(a.el('connection').hidden,false);assert.equal(b.run('LIVE.study.participant_id'),'P2');
 console.log('PASS: explicit robot identification; 3 independent tabs/sessions/logs; offline naming/startup; hidden researcher setup; condition gating; save-only ears; acknowledged speech completion; navigation lock; failures; release isolation.');
})().catch(e=>{console.error(e);process.exit(1)});
