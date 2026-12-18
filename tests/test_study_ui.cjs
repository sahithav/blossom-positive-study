// Optional real-browser regression suite. API/model/hardware responses are simulated.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),{spawn}=require('node:child_process'),path=require('node:path');
const root=path.resolve(__dirname,'..');let server,browser;
async function cleanup(){if(browser)await browser.close();if(server)server.kill();}
(async()=>{
 server=spawn(process.env.PYTHON||'python3',['fleet.py'],{cwd:root,env:{...process.env,PORT:'5157',BLOSSOM_ADMIN_TOKEN:'a'.repeat(32),BLOSSOM_ROBOT_TOKENS:JSON.stringify({'r1':'b'.repeat(32)})},stdio:'ignore'});
 for(let i=0;i<40;i++){try{if((await fetch('http://127.0.0.1:5157/')).ok)break;}catch(e){}await new Promise(r=>setTimeout(r,50));}
 browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
 const ctx=await browser.newContext({viewport:{width:1440,height:1000}}),errors=[],commands=[],claims=new Map();
 const robots=['r1','r2','r3'].map(id=>({id,name:'Robot '+id,ip:'192.0.2.'+id[1],online:false,settings:{volume:75,voice:'default',expressiveness:43,ear_color:[128,0,128],touch:false,idle:false},capabilities:{ears:true,touch:true,simulated:true},dialogue:{connected:false,phase:'ready',history:[],session_id:'dialogue-'+id}}));
 await ctx.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url()),body=req.postDataJSON(),ok=(json,status=200)=>route.fulfill({status,json});
  if(req.headers().authorization!=='Bearer test-admin')return ok({error:'Invalid access token'},401);
  if(url.pathname==='/api/robots')return ok(robots.map(r=>({...r,study:claims.get(r.id)})));
  if(url.pathname==='/api/study/sessions'){
   if(claims.has(body.robot_id))return ok({error:'Robot reserved'},409);
   const study={...body,id:'study-'+body.robot_id,started_at:new Date().toISOString()};claims.set(body.robot_id,study);return ok(study,201);
  }
  if(url.pathname.endsWith('/end')){const study=[...claims.values()].find(s=>url.pathname.includes(s.id));if(study)claims.delete(study.robot_id);return ok({ok:true});}
  const r=robots.find(r=>url.pathname.includes('/'+r.id+'/')),claim=claims.get(r.id);commands.push({id:r.id,...body});
  if(claim&&req.headers()['x-study-session']!==claim.id)return ok({error:'Wrong study session'},409);
  if(claim&&!claim.previews&&['audio','ears','movement_preview','ears_blink'].includes(body.action))return ok({error:'No previews'},403);
  if(body.action==='settings'){r.settings=body.settings;return ok({ok:true,settings:r.settings});}
  if(body.action==='ears'){r.settings.ear_color=body.ear_color;return ok({ok:true,settings:r.settings});}
  if(body.action==='audio'){
   const id='speech-'+commands.length;r.dialogue.phase='queued';r.dialogue.completion=null;
   setTimeout(()=>{r.dialogue.phase='playing';},200);
   setTimeout(()=>{r.dialogue.phase='ready';r.dialogue.completion={id,status:'completed'};},1600);
   return ok({ok:true,request_id:id});
  }
  if(body.action==='dialogue_start')r.dialogue.history=[{role:'assistant',content:'Hi from the speech pipeline.'}];
  if(body.action==='record_start')r.dialogue.phase='recording';
  if(body.action==='record_stop'){r.dialogue.phase='ready';r.dialogue.history.push({role:'user',content:'Recorded response'},{role:'assistant',content:'Spoken answer'});}
  return ok({ok:true});
 });
 async function start(id,previews){
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:5157/');
  await page.fill('#admin-token','test-admin');await page.click('#connect-robot');
  await page.selectOption('#robot-select',id);await page.fill('#pid','P'+id[1]);await page.fill('#sid','S1');await page.selectOption('#preview-condition',previews?'previews':'no-previews');
  assert((await page.locator('#selected-robot').textContent()).includes('Selected robot ID: '+id));
  await page.click('#session-start');await page.locator('#connection').waitFor({state:'hidden'});return page;
 }
 const a=await start('r1',false),b=await start('r2',true),c=await start('r3',true);assert.equal(claims.size,3);
 await a.fill('#robot-name','Fern');await a.click('[data-act="save"]');await a.getByRole('heading',{name:'Turn on Fern'}).waitFor();
 assert(await a.getByText('up to three minutes',{exact:true}).isVisible());assert.equal(await a.locator('[data-act="hello"]').count(),0);
 robots[0].online=true;robots[0].dialogue.connected=true;
 await a.locator('[data-act="next"]:not([disabled])').waitFor();await a.click('[data-act="next"]');
 assert.equal(await a.locator('[data-preview="voice"]').count(),0);
 assert(await a.locator('#robot-select').isHidden());
 await a.click('[data-act="save"]');await a.getByRole('heading',{name:'Movement',exact:true}).waitFor();
 assert.equal(await a.locator('[data-preview="move"]').count(),0);await a.click('[data-act="save"]');
 const before=commands.length;await a.click('[data-set="ear"][data-val="off"]');assert.equal(commands.length,before);assert.deepEqual(robots[0].settings.ear_color,[255,255,255]);
 await a.click('[data-act="save"]');assert.deepEqual(robots[0].settings.ear_color,[0,0,0]);
 robots[1].online=true;robots[1].dialogue.connected=true;
 await b.fill('#robot-name','Pip');await b.click('[data-act="save"]');await b.locator('[data-act="hello"]:not([disabled])').waitFor();await b.click('[data-act="hello"]');
 await b.waitForFunction(()=>LIVE.preview?.status==='running');assert(await b.locator('#screen').evaluate(e=>e.inert));
 await b.waitForFunction(()=>LIVE.preview?.status==='completed');assert((await b.locator('#preview-status').textContent()).includes('Finished'));assert(!(await b.locator('#screen').evaluate(e=>e.inert)));
 for(const page of [a,b,c])assert(await page.evaluate(()=>S.events.filter(e=>e.participant).every(e=>e.participant===S.session.pid)));
 assert.equal(await a.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith(TAB_LOG+':')).length),3);
 await a.click('#console-open');const download=a.waitForEvent('download');await a.click('#export-events');assert((await download).suggestedFilename().endsWith('_events.csv'));await a.click('#console-close');
 if(process.env.STUDY_SCREENSHOTS)await b.screenshot({path:path.join(process.env.STUDY_SCREENSHOTS,'desktop.png'),fullPage:true});
 await b.setViewportSize({width:390,height:844});assert(await b.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 if(process.env.STUDY_SCREENSHOTS)await b.screenshot({path:path.join(process.env.STUDY_SCREENSHOTS,'mobile.png'),fullPage:true});
 assert.deepEqual(errors,[]);await cleanup();console.log('PASS: browser three-tab study setup, hidden admin controls, offline naming, condition enforcement, acknowledged previews, isolated backups, CSV export, mobile layout.');
})().catch(async e=>{console.error(e);await cleanup();process.exit(1)});
