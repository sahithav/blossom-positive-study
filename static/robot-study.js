'use strict';
// One independent participant session per tab, reserved against one physical robot.
const LIVE={token:'',id:null,robots:[],busy:false,polling:false,warning:false,historyKey:'',epoch:0,hydrated:false,study:null,preview:null,namePending:false,nameAttempt:null,earBaselinePending:false,lastTouch:'',restore:null,returnAfterSettings:null,pendingTopic:null};
function settingsReturnStep(){return LIVE.returnAfterSettings==='talk'&&S.topic?idx('talk'):idx('dashboard');}
function settingsReturnLabel(){return LIVE.returnAfterSettings==='talk'&&S.topic?'conversation':'home';}
const movementAmount={calm:15,balanced:50,lively:85};
const nativeRender=render,nativeRenderRobot=renderRobot,nativeGo=go;
const TAB_LOG='blossom-study-tab-v2';
function robot(){return LIVE.robots.find(r=>r.id===LIVE.id);}
function previewsAllowed(){return !LIVE.study||LIVE.study.previews;}
function previewRunning(){return LIVE.preview?.status==='running';}
window.studyContext=()=>({robot_id:LIVE.id||'',dialogue_session_id:robot()?.dialogue?.session_id||'',study_session_id:LIVE.study?.id||'',condition:LIVE.study?(LIVE.study.previews?'previews':'no-previews'):''});
persist=function(){
  try{
    const data=JSON.stringify({events:S.events,config:S.config,study:LIVE.study,saved:S.saved,draft:S.draft,step:S.step,visited:[...S.visited],setupComplete:!!S.setupComplete,earBaselinePending:LIVE.earBaselinePending,namePending:LIVE.namePending,pendingTopic:LIVE.pendingTopic});
    sessionStorage.setItem(TAB_LOG,data);
    if(LIVE.study)localStorage.setItem(TAB_LOG+':'+LIVE.study.id,data);
  }
  catch(e){message('The browser log backup could not be saved. Export both CSV files now.',true);}
};
function message(text,error=false){
  $('connection-message').textContent=text;$('connection-message').style.color=error?'#9a392b':'';
  const box=$('participant-message');box.textContent=text;box.classList.toggle('error',error);box.hidden=!LIVE.study;
}
async function liveAPI(path,body){
  const response=await fetch(path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+LIVE.token,...(LIVE.study?{'X-Study-Session':LIVE.study.id}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json().catch(()=>({error:'Server returned '+response.status}));
  if(!response.ok)throw Error(data.error||'Request failed ('+response.status+')');return data;
}
function toUI(settings){
  const voiceID=({am_michael:'am_puck',bf_emma:'bf_isabella'})[settings.voice]||settings.voice;
  const voice=Object.entries(KOKORO).flatMap(([gender,accents])=>Object.entries(accents).map(([accent,id])=>({gender,accent,id}))).find(v=>v.id===voiceID);
  const rgb=settings.ear_color||[255,255,255],color='#'+rgb.map(c=>c.toString(16).padStart(2,'0')).join('');
  let ear=rgb.every(c=>c===0)?'off':Object.keys(EARS).find(k=>EARS[k]===color);
  if(!ear){ear='custom';EARS.custom=color;}
  return {...DEFAULTS,name:settings.name||'',gender:voice?.gender||(settings.voice==='masculine'?'male':'female'),accent:voice?.accent||'us',volume:settings.volume,liveliness:settings.expressiveness<33?'calm':settings.expressiveness>67?'lively':'balanced',idle:settings.idle,ear,touch:settings.touch};
}
function rgbFor(ear){return ear==='off'?[0,0,0]:[1,3,5].map(i=>parseInt(EARS[ear].slice(i,i+2),16));}
function settingsForStep(step,draft){
  const result={...robot().settings};
  if(step==='welcome'||step==='name')result.name=draft.name;
  if(step==='voice')Object.assign(result,{voice:KOKORO[draft.gender][draft.accent],volume:draft.volume});
  if(step==='move')Object.assign(result,{expressiveness:movementAmount[draft.liveliness],idle:draft.idle});
  if(step==='ears')Object.assign(result,{ear_color:rgbFor(draft.ear),touch:draft.touch});
  return result;
}
async function liveCommand(body,{allowWarning=false}={}){
  if(LIVE.busy){message('Wait for the current command to finish.',true);return null;}
  if(LIVE.study&&!LIVE.study.previews&&['audio','ears','ears_blink','movement_preview'].includes(body.action)){message('Previews are unavailable in this session. Save your settings to apply them.',true);return null;}
  if(!LIVE.token||!robot()?.online||(!allowWarning&&LIVE.warning)){message('The robot is not connected yet. Startup can take up to three minutes. Wait for the teal startup sequence and single flash to finish.',true);return null;}
  const id=LIVE.id,epoch=LIVE.epoch;LIVE.busy=true;render();
  try{
    const result=await liveAPI('/api/robots/'+encodeURIComponent(id)+'/commands',body);
    if(epoch!==LIVE.epoch)return null;
    if(result.settings)robot().settings=result.settings;
    log('ROBOT_COMMAND',body.action,'acknowledged');message(body.action==='audio'?'Speech request accepted. Wait for the Finished indicator.':(result.message||'The robot acknowledged this command.'));return result;
  }catch(e){message(e.message,true);log('ROBOT_ERROR',body.action,e.message);return null;}
  finally{LIVE.busy=false;render();}
}
function selectedDetails(){
  const r=robot();
  $('selected-robot').textContent=r?`Selected robot ID: ${r.id} · Reported name: ${r.name||'not yet reported'} · IP: ${r.ip||'not yet reported'} · Controls: ${r.online?'connected':'offline'} · Speech: ${r.dialogue?.connected?'connected':'offline'}${r.study?' · Reserved by '+r.study.participant_id+'/'+r.study.session_id:''}`:'No robot selected. Choose the ID printed on the robot.';
  $('release-session').hidden=!r?.study||!!LIVE.study;
  $('release-session').disabled=LIVE.busy||previewRunning();
  $('identify-robot').disabled=LIVE.busy||previewRunning()||!r?.online||!r?.capabilities?.ears||!!r?.study;
  $('session-start').disabled=LIVE.busy||previewRunning()||!r||!!r.study||!$('pid').value.trim()||!$('sid').value.trim()||!$('preview-condition').value;
}
function renderPreviewStatus(){
  const box=$('preview-status'),p=LIVE.preview;box.hidden=!p;
  if(!p)return;
  box.className='preview-status '+p.status;
  box.textContent=p.status==='running'?`${p.label} — ${p.phase||'running on the robot'}. Please wait until this says “Finished”.`:p.status==='completed'?`✓ Finished: ${p.label}.`:`Could not finish ${p.label}. ${p.error||'Check the robot and try again.'}`;
}
renderRobot=function(){
  S.offline=!robot()?.online||LIVE.warning;
  const draft=S.draft;
  // In the no-preview condition, the illustration also shows saved settings only.
  if(!previewsAllowed())S.draft=S.saved;
  nativeRenderRobot();S.draft=draft;
  $('robot').setAttribute('aria-label',(S.saved.name||'Your robot')+' head illustration');
  $('robot-title').textContent=S.saved.name||'Your robot';
  $('brand-name').textContent=LIVE.study?(S.saved.name||'Your robot'):'Your robot';
  $('hardware-label').textContent=LIVE.study?'Your robot':(LIVE.id||'No robot selected');
  if(robot()?.error)message(robot().error,true);
};
render=function(){
  nativeRender();
  const locked=LIVE.busy||previewRunning(),active=!!LIVE.study;
  $('stepper').hidden=!!S.setupComplete;
  $('screen').inert=!active||locked;$('stepper').inert=!active||locked;
  $('connection').hidden=active;
  $('robot-select').disabled=locked||!LIVE.token;
  $('connect-robot').disabled=locked;$('disconnect-ui').disabled=locked;
  $('home-robot').disabled=locked||!robot()?.online;
  $('end-session').disabled=!active||locked;
  $('reset-all').disabled=!active||locked;
  for(const id of ['fault-mute','fault-offline','fault-clear'])$(id).disabled=locked||!active;
  $('active-session').textContent=active?`${LIVE.id} · ${LIVE.study.participant_id}/${LIVE.study.session_id} · ${LIVE.study.previews?'Previews available':'No previews'}`:'No participant session is running.';
  document.querySelectorAll('[data-preview],[data-act="hello"]').forEach(el=>{el.hidden=!previewsAllowed();if(locked)el.disabled=true;});
  const caps=robot()?.capabilities||{};
  const touch=document.querySelector('input[data-set="touch"]');if(touch)touch.disabled=!caps.touch;
  document.querySelectorAll('[data-set="ear"]').forEach(el=>el.disabled=!caps.ears);
  const name=$('robot-name');
  if(name&&STEPS[S.step][0]==='welcome'){
    name.oninput=()=>{S.draft.name=name.value;$('name-err').textContent='';name.removeAttribute('aria-invalid');};
    name.onchange=()=>{log('SETTING_ADJUST','name',name.value);};name.onkeydown=e=>{if(e.key==='Enter')save();};
  }
  selectedDetails();renderPreviewStatus();
};
// Move naming into Welcome; the separate Name step is removed from the live flow.
STEPS.splice(idx('name'),1);
STEPS.push(['dashboard','Home'],['confirm','Ready to talk']);
screens.welcome=()=>`<h1>${S.setupComplete?'Robot name':'Meet your robot'}</h1><p>${S.setupComplete?'Change your robot’s name.':'Choose a name for your robot to begin.'}</p>
  <label class="label" for="robot-name">What would you like to call your robot?</label>
  <input id="robot-name" class="text-input" placeholder="Robot name" required maxlength="20" autocomplete="off" value="${esc(S.draft.name)}" aria-describedby="name-err"><p id="name-err" class="field-error" role="alert"></p>
  <p>You’ll use this name throughout setup, and your robot will use it when introducing itself.</p>
  <h2>A companion for conversation</h2><ul class="plain"><li>Chat, check in on your day, or make a simple plan</li><li>Choose its voice, movement and ear lights</li><li>Tap Talk when you want it to listen</li></ul>
  <details data-log="privacy"><summary>What happens to what I say?</summary><p>Your speech is transcribed on the lab computer. Researchers retain the conversation text for this study. Audio recordings are not retained by this app.</p></details>
  <div class="nav">${S.setupComplete?`<button class="secondary" data-goto="${settingsReturnStep()}">Cancel</button>`:'<span></span>'}<button data-act="save">${S.setupComplete?'Save & return to '+settingsReturnLabel():'Continue'}</button></div>`;
screens.ready=()=>`<h1>${S.offline?'Turn on '+RN():'Is '+RN()+' ready?'}</h1>
  <ol class="startup-steps"><li>Press the power button right beside the numbers displaying the battery percentage at the front of ${RN()}.</li><li>If the ears are not lit up during startup, ${RN()} is not on. Check the button before waiting for a connection.</li><li>After you press the button, the ears will light up <strong>teal during the startup sequence</strong>. ${RN()} will move to check its motors, so give it space.</li><li>The ears will then <strong>flash once</strong>, and ${RN()} will be ready soon afterward. The whole process can take <strong>up to three minutes</strong>. Wait for the connection confirmation below.</li></ol>
  <div class="info"><strong>${S.offline?'Waiting for '+RN()+' to connect…':RN()+' is connected.'}</strong><br>${!S.offline&&!robot()?.dialogue?.connected?'The microphone and speaker connection is still starting. Please wait.':''}${LIVE.namePending?' Your chosen name will be saved as soon as the robot is ready.':''}</div>
  ${LIVE.namePending&&!LIVE.busy&&LIVE.nameAttempt?'<button class="secondary" data-act="retry-name">Try saving the name again</button>':''}
  ${previewsAllowed()?`<div class="setting"><h2>Say hello</h2><p>${RN()} will blink its ears and speak. Wait for the “Finished” message before continuing.</p><button class="secondary" data-act="hello" ${S.offline||!robot()?.dialogue?.connected||LIVE.namePending?'disabled':''}>▶ Ask ${RN()} to say hello</button></div>`:''}
  <div class="nav"><button class="secondary" data-act="back">Back</button><button data-act="next" ${S.offline||!robot()?.dialogue?.connected||LIVE.namePending?'disabled':''}>It’s ready</button></div>`;
// Keep the shared screen templates; live-condition copy must not promise instant previews.
const nativeEars=screens.ears;
screens.ears=()=>nativeEars().replace('You’ll see it on '+RN()+' right away.',previewsAllowed()?'You’ll see it on '+RN()+' while previewing.':'Save & continue applies the color to '+RN()+'.');
const nativeVoice=screens.voice,nativeMove=screens.move;
function conditionScreen(html){
  if(previewsAllowed())return html;
  return html.replace(/<button\b[^>]*\bdata-preview=[^>]*>[\s\S]*?<\/button>/g,'').replace('Tap “Hear this voice” to listen before you save.','Save & continue applies your choices.').replace('Tap “Hear this voice” to listen before you save','Save & continue applies your choices');
}
screens.voice=()=>conditionScreen(nativeVoice());
screens.move=()=>conditionScreen(nativeMove()).replace('▶ Show me','▶ Swivel the robot').replace('▶ Swivel the robot</button>','▶ Swivel the robot</button><p>The preview moves the real robot left and right, then returns it to the center. Give it space.</p>');
const nativeSummary=screens.summary;
screens.summary=()=>nativeSummary().replace(/<button class="secondary" data-goto="[^"]*">Talk to [\s\S]*?<\/button>/,'<span></span>');
function conversationReady(){return !!LIVE.study&&!!S.setupComplete&&!LIVE.busy&&!previewRunning()&&!S.offline&&robot()?.dialogue?.connected&&robot()?.dialogue?.phase==='ready';}
function selectConversation(topic){
  if(!TOPICS[topic]||!conversationReady())return;
  LIVE.pendingTopic=topic;log('TOPIC_SELECT','participant',topic);go(idx('confirm'));
}
screens.confirm=()=>`<h1>Ready to start?</h1>
  <p>Selected conversation: <strong>${esc(TOPICS[LIVE.pendingTopic]?.name||'Choose a conversation')}</strong></p>
  <p>${esc(TOPICS[LIVE.pendingTopic]?.desc||'')}</p>
  <div class="info">When you’re ready, press Start conversation. ${RN()} will say hello and begin the activity you chose.</div>
  <p>You’ll tap Talk to respond, then Done when you have finished speaking.</p>
  <div class="nav"><button class="secondary" data-goto="${idx(S.setupComplete?'dashboard':'talk')}">Choose another conversation</button><button data-act="start-conversation" ${!LIVE.pendingTopic||!conversationReady()?'disabled':''}>Start conversation</button></div>`;
async function startConversation(){
  const topic=LIVE.pendingTopic;
  if(!TOPICS[topic]||STEPS[S.step][0]!=='confirm'||!conversationReady())return;
  if(await liveCommand({action:'dialogue_start',topic})){
    S.setupComplete=true;S.topic=topic;LIVE.pendingTopic=null;S.convo=[];
    log('CONVERSATION_START','participant',topic);go(idx('talk'));await liveRefresh();render();
  }
}
const sharedNavSave=navSave;
navSave=function(){return S.setupComplete?`<div class="nav"><button class="secondary" data-goto="${settingsReturnStep()}">Cancel</button><button data-act="save">Save & return to ${settingsReturnLabel()}</button></div>`:sharedNavSave();};
function settingsMenu(disabled=false){
  return `<details class="settings-menu"><summary>Settings</summary><div class="settings-options">${[['welcome','Robot name'],['voice','Voice & volume'],['move','Movement'],['ears','Ears & touch']].map(([step,label])=>`<button class="secondary" data-goto="${idx(step)}" ${disabled?'disabled':''}>${label}</button>`).join('')}</div></details>`;
}
screens.dashboard=()=>`<div class="spread"><h1>Spend time with ${RN()}</h1>${settingsMenu(S.offline||robot()?.dialogue?.phase==='recording')}</div>
  <p>Choose a conversation. You’ll review your choice before starting. You can change ${RN()}’s settings whenever you like.</p>
  <div class="choices">${Object.entries(TOPICS).map(([key,t])=>`<button class="choice" data-topic="${key}" ${S.offline||!robot()?.dialogue?.connected||robot()?.dialogue?.phase!=='ready'?'disabled':''}><strong>${t.name}</strong><small>${t.desc}</small></button>`).join('')}</div>
  ${S.offline?'<p>Waiting for your robot to reconnect…</p>':''}`;
async function flushName(){
  if(!LIVE.namePending||LIVE.nameAttempt||!robot()?.online||!robot()?.settings||LIVE.busy||previewRunning())return false;
  LIVE.nameAttempt=S.saved.name;
  const result=await liveCommand({action:'settings',settings:{...robot().settings,name:S.saved.name,...(LIVE.earBaselinePending?{ear_color:[255,255,255]}:{})}});
  if(result?.settings){LIVE.namePending=false;LIVE.earBaselinePending=false;message('Your robot is connected and its name is saved.');log('NAME_APPLIED','name',S.saved.name);persist();render();return true;}
  render();return false;
}
save=async function(){
  const step=STEPS[S.step][0];
  if(step==='welcome'){
    const name=String(S.draft.name).trim().replace(/\s+/g,' '),error=nameProblem(name);
    if(error){$('name-err').textContent=error;$('robot-name').setAttribute('aria-invalid','true');return;}
    if(S.setupComplete){
      const result=await liveCommand({action:'settings',settings:{...robot()?.settings,name}});
      if(!result?.settings)return;
      logConfig('name',S.saved.name,name,'participant');S.saved=toUI(result.settings);S.draft={...S.saved};go(settingsReturnStep());return;
    }
    logConfig('name',S.saved.name,name,'participant');S.saved.name=name;S.draft.name=name;
    LIVE.namePending=true;LIVE.nameAttempt=null;
    log('STEP_SAVE','welcome','name chosen; waiting for robot acknowledgement');persist();go(idx(S.setupComplete?'dashboard':'ready'));await flushName();return;
  }
  if(!robot()?.settings){message('Wait for the robot to connect and report its settings.',true);return;}
  const before={...S.saved},draft={...S.draft};
  const result=await liveCommand({action:'settings',settings:settingsForStep(step,draft)});
  if(!result?.settings)return;
  S.saved=toUI(result.settings);S.draft={...S.saved};
  for(const key of Object.keys(S.saved))if(before[key]!==S.saved[key])logConfig(key,before[key],S.saved[key],'participant');
  log('STEP_SAVE',step,'robot acknowledged');toast('✓ Saved on your robot.');go(S.setupComplete?settingsReturnStep():step==='ears'?idx('summary'):Math.min(S.step+1,idx('summary')));
};
function finishPreview(error){
  const p=LIVE.preview;if(!p||p.status!=='running')return;
  p.status=error?'failed':'completed';p.error=error||'';clearTimeout(p.timer);
  log(error?'PREVIEW_FAILED':'PREVIEW_COMPLETED',p.label,error||'robot acknowledged completion');
  const resolve=p.resolve;p.resolve=null;render();if(resolve)resolve(!error);
}
async function runPreview(label,operation){
  if(LIVE.busy||previewRunning())return false;
  if(!previewsAllowed()){message('Previews are unavailable for this study condition.',true);return false;}
  LIVE.preview={label,status:'running',phase:'sending request'};log('PREVIEW_STARTED',label);render();
  try{const ok=await operation();if(ok===false)throw Error('The robot did not accept the preview.');finishPreview();return true;}
  catch(e){finishPreview(e.message);message(e.message,true);return false;}
}
async function playSpeech(text,{gender=S.saved.gender,accent=S.saved.accent,volume=S.saved.volume}={}){
  if(!robot()?.dialogue?.connected)throw Error('The robot’s speech connection is unavailable.');
  $('bubble').textContent=text;
  const result=await liveCommand({action:'audio',text,voice:KOKORO[gender][accent],volume});
  if(!result?.request_id)throw Error('Speech was not accepted or the server needs updating.');
  LIVE.preview.requestID=result.request_id;LIVE.preview.phase='waiting for speech playback';renderPreviewStatus();
  return new Promise(resolve=>{
    LIVE.preview.resolve=resolve;
    LIVE.preview.timer=setTimeout(()=>finishPreview('Playback completion could not be confirmed. Check the robot before trying again.'),240000);
    liveRefresh();
  }).then(ok=>{if(!ok)throw Error(LIVE.preview.error);return true;});
}
speak=function(text,options={}){return runPreview('Speech preview',()=>playSpeech(text,options));};
talkScreen=function(){
  const d=robot()?.dialogue||{},ready=d.connected&&['ready','recording'].includes(d.phase)&&!S.offline,recording=d.phase==='recording';
  const leaveDisabled=!ready||recording;
  return `<div class="spread"><h1>${TOPICS[S.topic]?.name||'Conversation'}</h1><div class="row">${S.setupComplete?settingsMenu(leaveDisabled):''}<button class="link" data-act="change-topic" ${!ready?'disabled':''}>Change topic</button></div></div><p>Tap Talk, speak toward ${RN()}, then tap Done. ${RN()} will answer out loud.</p>
    <div class="convo" id="convo" role="log">${S.convo.map(m=>`<div class="msg ${m.who}">${esc(m.text)}</div>`).join('')||'<p>No conversation yet.</p>'}</div>
    <button class="talk-btn ${recording?'listening':''}" data-act="talk" ${!ready?'disabled':''}>${recording?'■ Done, send response':'🎙 Talk'}</button><p class="phase">${!d.connected?'Waiting for the microphone and speaker connection…':esc(d.phase||'ready')}</p>
    <div class="nav"><button class="secondary" data-act="back" ${leaveDisabled?'disabled':''}>${S.setupComplete?'Home':'Back'}</button><button data-act="next" ${leaveDisabled?'disabled':''}>I’m done talking</button></div>`;
};
const nativeTalk=screens.talk;
screens.talk=()=>{
  if(!S.setupComplete||S.topic)return nativeTalk();
  const d=robot()?.dialogue||{},ready=d.connected&&d.phase==='ready'&&!S.offline;
  return `<div class="spread"><h1>Let’s talk</h1>${settingsMenu(!ready)}</div>
    <p>Pick something to talk about. You can change ${RN()}’s settings whenever you like.</p>
    <div class="choices">${Object.entries(TOPICS).map(([k,t])=>`<button class="choice" data-topic="${k}" ${!ready?'disabled':''}><strong>${t.name}</strong><small>${t.desc}</small></button>`).join('')}</div>
    <details data-log="talk-how"><summary>How does talking work?</summary><p>Tap <b>Talk</b>, say what you want, then tap <b>Done</b>. ${RN()} thinks for a moment and then answers out loud.</p></details>
    <div class="nav"><button class="secondary" data-act="back" ${!ready?'disabled':''}>Home</button></div>`;
};
async function liveRefresh(initial=false){
  if(!LIVE.token||LIVE.polling||LIVE.busy)return;
  LIVE.polling=true;const epoch=LIVE.epoch;
  try{
    const robots=await liveAPI('/api/robots');if(epoch!==LIVE.epoch)return;LIVE.robots=robots;
    const select=$('robot-select'),placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Choose a robot…';
    select.replaceChildren(placeholder,...robots.map(r=>{const o=document.createElement('option');o.value=r.id;o.textContent=r.id+(r.online?' · connected':' · offline')+(r.study?' · in use':'');return o;}));select.value=LIVE.id||'';
    const r=robot();
    if((initial||!LIVE.hydrated)&&r?.settings){
      const name=S.saved.name,draftName=S.draft.name,ear=S.saved.ear,keepName=!!LIVE.study;
      S.saved=toUI(r.settings);S.draft={...S.saved};if(keepName){S.saved.name=name;S.draft.name=draftName;}if(LIVE.earBaselinePending){S.saved.ear=ear;S.draft.ear=ear;}LIVE.hydrated=true;
    }
    if(r?.settings&&LIVE.hydrated){
      const current=toUI(r.settings);
      for(const [field,value] of Object.entries(current)){
        if(field==='name'&&LIVE.study&&(!S.saved.name||LIVE.namePending)||field==='ear'&&LIVE.earBaselinePending)continue;
        const previous=S.saved[field];if(value===previous)continue;
        // Remote volume faults must also update a slider currently being edited.
        if(field==='volume'||S.draft[field]===previous)S.draft[field]=value;
        S.saved[field]=value;logConfig(field,previous,value,'robot-sync');
      }
    }
    const d=r?.dialogue||{},key=JSON.stringify([r?.settings,r?.online,d.connected,d.phase,d.history,d.error,r?.error,r?.touch,d.completion,r?.study]);
    S.phase=d.phase==='recording'?'listening':['ready',undefined].includes(d.phase)?'idle':['speaking','playing'].includes(d.phase)?'speaking':'thinking';
    if(initial||key!==LIVE.historyKey){
      const previous=S.convo;S.convo=(d.history||[]).filter(m=>['user','assistant'].includes(m.role)).map(m=>({who:m.role==='user'?'u':'b',text:m.content}));
      if(JSON.stringify(previous)!==JSON.stringify(S.convo))log('CONVERSATION_UPDATE',LIVE.id,JSON.stringify(S.convo));
      LIVE.historyKey=key;render();
    }else{renderRobot();selectedDetails();}
    if(previewRunning()&&LIVE.preview.requestID){
      if(d.completion?.id===LIVE.preview.requestID)finishPreview(d.completion.status==='completed'?null:(d.completion.error||'Speech playback failed.'));
      else if(!r?.online||!d.connected)finishPreview('The robot disconnected before playback finished.');
      else{LIVE.preview.phase=['speaking','playing'].includes(d.phase)?'playing on the robot':d.phase==='queued'?'waiting for the speech server':'preparing speech';renderPreviewStatus();}
    }
    if(d.error)message(d.error,true);
    if(r?.touch){$('touch-event').textContent='Latest touch: '+r.touch.label+' · '+r.touch.event;const key=JSON.stringify(r.touch);if(key!==LIVE.lastTouch){LIVE.lastTouch=key;log('TOUCH',r.touch.label,r.touch.event);}}
    if(LIVE.study&&r&&!r.study)message('The server no longer has this study session. Ask the researcher to end it and start a new one.',true);
  }catch(e){if(epoch===LIVE.epoch){LIVE.robots=[];if(previewRunning())finishPreview('Robot status could not be confirmed.');message('Could not refresh robot status: '+e.message,true);render();}}
  finally{LIVE.polling=false;}
  if(LIVE.namePending&&!LIVE.nameAttempt)await flushName();
}
async function resumeStudy(){
  if(!LIVE.restore?.study)return false;
  try{
    LIVE.study=await liveAPI('/api/study/sessions/'+LIVE.restore.study.id);LIVE.id=LIVE.study.robot_id;
    const old=LIVE.restore;S.saved=old.saved||S.saved;S.draft=old.draft||{...S.saved};S.setupComplete=!!old.setupComplete;S.step=Math.min(old.step||0,STEPS.length-1);S.visited=new Set(old.visited||[0]);
    S.session={pid:LIVE.study.participant_id,sid:LIVE.study.session_id,t0:performance.now()-(Date.now()-Date.parse(LIVE.study.started_at))};
    LIVE.pendingTopic=TOPICS[old.pendingTopic]?old.pendingTopic:null;LIVE.namePending=!!old.namePending;LIVE.earBaselinePending=!!old.earBaselinePending;LIVE.restore=null;LIVE.hydrated=false;render();message('Study session restored in this tab.');await liveRefresh();return true;
  }catch(e){LIVE.study=null;LIVE.restore=null;message('Previous session could not be resumed. Export any retained logs before starting a new session.',true);return false;}
}
$('connect-robot').onclick=async()=>{
  if(LIVE.busy)return;LIVE.epoch++;LIVE.token=$('admin-token').value;LIVE.id=null;LIVE.hydrated=false;LIVE.historyKey='';
  await liveRefresh(true);
  if(LIVE.robots.length){$('admin-token').value='';if(!await resumeStudy())message('Choose the robot ID printed on its physical label.');}
};
$('admin-token').onkeydown=e=>{if(e.key==='Enter')$('connect-robot').click();};
$('robot-select').onchange=async e=>{
  if(LIVE.study||LIVE.busy||previewRunning())return;
  LIVE.epoch++;LIVE.id=e.target.value||null;LIVE.hydrated=false;LIVE.historyKey='';LIVE.warning=false;S.topic=null;S.convo=[];
  if(robot()?.settings){S.saved=toUI(robot().settings);S.draft={...S.saved};LIVE.hydrated=true;}
  LIVE.preview=null;render();message(LIVE.id?'Selected '+LIVE.id+'. Match this ID to the robot’s label.':'Choose a robot.');await liveRefresh();
};
$('preview-condition').onchange=selectedDetails;$('pid').oninput=selectedDetails;$('sid').oninput=selectedDetails;
$('session-start').onclick=async()=>{
  if(LIVE.busy||previewRunning()||LIVE.study||!robot())return;
  const participant=$('pid').value.trim(),session=$('sid').value.trim(),condition=$('preview-condition').value;
  if(!participant||!session||!condition){message('Enter participant and session IDs and choose a study condition.',true);return;}
  LIVE.busy=true;render();
  try{
    const study=await liveAPI('/api/study/sessions',{robot_id:LIVE.id,participant_id:participant,session_id:session,previews:condition==='previews'});
    LIVE.study=study;if(study.dialogue_session_id&&robot()?.dialogue)robot().dialogue.session_id=study.dialogue_session_id;LIVE.warning=false;LIVE.preview=null;LIVE.pendingTopic=null;LIVE.namePending=false;LIVE.nameAttempt=null;
    const events=S.events,config=S.config;S=freshState();S.events=events;S.config=config;
    if(robot()?.settings){S.saved=toUI(robot().settings);S.draft={...S.saved};}
    S.saved.name='';S.draft.name='';S.saved.ear='white';S.draft.ear='white';LIVE.earBaselinePending=true;
    S.session={pid:participant,sid:session,t0:performance.now()};
    log('SESSION_START','researcher',JSON.stringify(study));log('CONDITION','previews',study.previews);
    message('Choose a name to begin setup.');persist();renderTasks();renderAlerts();$('console').hidden=true;
  }catch(e){message(e.message,true);}
  finally{LIVE.busy=false;render();}
};
async function endStudy(clear=false){
  if(!LIVE.study||LIVE.busy||previewRunning())return;
  if(!confirm(clear?'Export both CSV files first. End this session and clear this tab’s logs?':'Export both CSV files first. End this session and return to researcher setup?'))return;
  if(robot()?.dialogue?.phase==='recording'){message('Stop recording before ending the session.',true);return;}
  LIVE.busy=true;render();
  try{
    try{await liveAPI('/api/study/sessions/'+LIVE.study.id+'/end',{});}catch(e){if(!/not found/i.test(e.message))throw e;}
    if(S.task){log('TASK_END',S.task.id,(now()-S.task.t).toFixed(1)+'s');S.task=null;}
    log('SESSION_END','researcher');if(clear)localStorage.removeItem(TAB_LOG+':'+LIVE.study.id);LIVE.study=null;LIVE.restore=null;LIVE.preview=null;LIVE.pendingTopic=null;LIVE.namePending=false;
    const events=S.events,config=S.config;S=freshState();if(!clear){S.events=events;S.config=config;}
    sessionStorage.removeItem(TAB_LOG);persist();$('console').hidden=true;$('participant-message').hidden=true;
    renderTasks();renderAlerts();renderFeed();message('Session ended. Choose a robot and condition for the next participant.');
  }catch(e){message(e.message,true);}
  finally{LIVE.busy=false;render();await liveRefresh();}
}
$('release-session').onclick=async()=>{
  const previous=robot()?.study;if(!previous||LIVE.busy)return;
  if(!confirm('End the previous session '+previous.participant_id+'/'+previous.session_id+' on '+LIVE.id+'? Export its logs from its original tab first.'))return;
  LIVE.busy=true;render();
  try{await liveAPI('/api/study/sessions/'+previous.id+'/end',{});message('Previous reservation ended. You can now start a new session.');}
  catch(e){message(e.message,true);}finally{LIVE.busy=false;await liveRefresh();render();}
};
$('end-session').onclick=()=>endStudy();$('reset-all').onclick=()=>endStudy(true);
$('disconnect-ui').onclick=()=>{
  if(LIVE.study){message('End the participant session before signing out.',true);return;}
  LIVE.epoch++;LIVE.token='';LIVE.id=null;LIVE.robots=[];LIVE.historyKey='';$('admin-token').value='';render();message('Signed out.');
};
$('identify-robot').onclick=()=>runPreview('Robot identification: '+LIVE.id,async()=>!!await liveCommand({action:'ears_blink'}));
$('home-robot').onclick=async()=>{const result=await liveCommand({action:'home'});if(result){S.saved.idle=false;S.draft.idle=false;render();}};
$('fault-mute').onclick=async()=>{if(!robot()?.settings)return;const result=await liveCommand({action:'settings',settings:{...robot().settings,volume:0}});if(result?.settings){S.saved.volume=0;S.draft.volume=0;log('FAULT_INJECTED','volume','real robot muted');render();}};
$('fault-offline').onclick=()=>{if(robot()?.dialogue?.phase!=='ready'){message('Wait for the speech turn to finish.',true);return;}LIVE.warning=true;log('FAULT_INJECTED','offline','UI warning only');render();};
$('fault-clear').onclick=()=>{LIVE.warning=false;log('FAULT_CLEARED','offline');render();liveRefresh();};
// All attempted button actions are recorded before condition-specific handlers.
document.addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b||b.disabled)return;
  const data=Object.fromEntries(['act','preview','set','val','goto','topic','task','info'].filter(k=>b.dataset[k]!==undefined).map(k=>[k,b.dataset[k]]));
  log('UI_CLICK',b.id||b.getAttribute('aria-label')||b.textContent.trim().slice(0,100),JSON.stringify(data));
},true);
document.addEventListener('click',async e=>{
  const el=e.target.closest('button');if(!el||el.disabled)return;const d=el.dataset;
  if(!d.topic&&!d.preview&&!['hello','talk','reconnect','change-topic','retry-name','finish','start-conversation'].includes(d.act)&&d.set!=='ear')return;
  e.preventDefault();e.stopImmediatePropagation();if(LIVE.busy||previewRunning()||!LIVE.study)return;
  if(d.preview||d.act==='hello'){
    if(!previewsAllowed()){log('PREVIEW_BLOCKED',d.preview||d.act);return;}
    if(d.preview==='move'){await runPreview('Movement preview',async()=>!!await liveCommand({action:'movement_preview',expressiveness:movementAmount[S.draft.liveliness]}));return;}
    if(d.act==='hello'){
      await runPreview('Say hello',async()=>{if(robot()?.capabilities?.ears){LIVE.preview.phase='blinking ears';if(!await liveCommand({action:'ears_blink'}))return false;}return playSpeech('Hi there! I’m '+S.saved.name+', and I’m ready to talk.');});return;
    }
    await runPreview(d.preview==='volume'?'Volume preview':'Voice preview',()=>playSpeech(d.preview==='volume'?'This is how loud I’ll be.':'Hi! I’m '+S.saved.name+'. This is how I sound with this voice.',S.draft));return;
  }
  if(d.set==='ear'){
    if(!previewsAllowed()){S.draft.ear=d.val;log('SETTING_SELECT','ear',d.val);render();return;}
    await runPreview('Ear light preview',async()=>{const result=await liveCommand({action:'ears',ear_color:rgbFor(d.val)});if(!result?.settings)return false;logConfig('ear',S.saved.ear,d.val,'participant-preview');S.saved.ear=d.val;S.draft.ear=d.val;return true;});return;
  }
  if(d.act==='start-conversation'){await startConversation();return;}
  if(d.act==='retry-name'){LIVE.nameAttempt=null;await flushName();return;}
  if(d.act==='reconnect'){LIVE.warning=false;LIVE.nameAttempt=null;await liveRefresh();message(robot()?.online?'Your robot is connected.':'Still waiting for the robot. Allow up to three minutes after powering it on.');render();return;}
  if(d.act==='finish'){S.setupComplete=true;log('SETUP_FINISHED','summary');go(idx('dashboard'));return;}
  if(d.act==='talk'){
    const phase=robot()?.dialogue?.phase;if(!['ready','recording'].includes(phase))return;
    const result=await liveCommand({action:phase==='recording'?'record_stop':'record_start'});
    if(result){log(phase==='recording'?'TALK_STOP':'TALK_START','microphone');await liveRefresh();}return;
  }
  if(d.act==='change-topic'){if(await liveCommand({action:'dialogue_reset'})){S.topic=null;S.convo=[];render();}return;}
  if(d.topic){selectConversation(d.topic);return;}
},true);
go=function(i){
  const from=STEPS[S.step][0],to=STEPS[i]?.[0];
  // Setup ends with its summary; conversation selection happens afterward.
  if(!S.setupComplete&&from==='ears'&&to==='talk')i=idx('summary');
  if(!S.setupComplete&&from==='summary'&&i===S.step-1)i=idx('ears');
  // After setup, leave conversation via Home / I'm done — not the setup stepper (Ears / All set).
  if(S.setupComplete&&from==='talk'&&(i===idx('summary')||i===S.step-1)){i=idx('dashboard');}
  if(S.setupComplete&&from==='talk'&&['welcome','voice','move','ears'].includes(to))LIVE.returnAfterSettings='talk';
  else if(S.setupComplete&&from==='dashboard'&&['welcome','voice','move','ears'].includes(to))LIVE.returnAfterSettings='dashboard';
  else if(to==='talk'||to==='dashboard')LIVE.returnAfterSettings=null;
  if(previewRunning()){message('Wait for the preview to finish before continuing.');return;}
  if(robot()?.dialogue?.phase==='recording'){message('Tap Done to stop recording before leaving this step.',true);return;}
  nativeGo(i);if(STEPS[S.step][0]!=='confirm')LIVE.pendingTopic=null;persist();
};
window.addEventListener('beforeunload',e=>{if(previewRunning()||robot()?.dialogue?.phase==='recording'||JSON.stringify(S.draft)!==JSON.stringify(S.saved)){e.preventDefault();e.returnValue='';}});
try{const backup=JSON.parse(sessionStorage.getItem(TAB_LOG)||'null');if(backup&&Array.isArray(backup.events)&&Array.isArray(backup.config)){S.events=backup.events;S.config=backup.config;LIVE.restore=backup;renderFeed();}}
catch(e){message('The tab log backup could not be read. Export any available logs before starting a new session.',true);}
function savedSessionOptions(){
  const select=$('saved-session'),previous=select.value,options=[];
  try{
    for(let i=0;i<localStorage.length;i++){
      const key=localStorage.key(i);if(!key?.startsWith(TAB_LOG+':'))continue;
      const record=JSON.parse(localStorage.getItem(key));if(!record?.study)continue;
      const o=document.createElement('option');o.value=key;o.textContent=record.study.participant_id+'/'+record.study.session_id+' · '+record.study.robot_id+' · '+record.study.started_at;options.push(o);
    }
  }catch(e){message('Some saved browser logs could not be read.',true);}
  select.replaceChildren(...options);if(options.some(o=>o.value===previous))select.value=previous;
  $('recover-events').disabled=!options.length;$('recover-settings').disabled=!options.length;
}
function exportSaved(kind){
  try{
    const record=JSON.parse(localStorage.getItem($('saved-session').value)||'null');if(!record?.study)return;
    const cols=kind==='events'?['participant','session','robot_id','dialogue_session_id','study_session_id','condition','task','t','iso','type','element','detail','version']:['participant','session','robot_id','dialogue_session_id','study_session_id','condition','task','t','setting','prev','next','source'];
    const rows=(kind==='events'?record.events:record.config).filter(row=>row.study_session_id===record.study.id);
    download(record.study.participant_id+'_'+record.study.session_id+'_'+kind+'.csv',csv(rows,cols));
  }catch(e){message('Could not export that saved browser log.',true);}
}
$('recover-events').onclick=()=>exportSaved('events');$('recover-settings').onclick=()=>exportSaved('settings');
const nativeToggleConsole=toggleConsole;
toggleConsole=function(open){if(open)savedSessionOptions();nativeToggleConsole(open);};
const nativeOpenHelp=openHelp;
openHelp=function(source){
  const original=FAQ.map(pair=>[...pair]);
  FAQ.forEach(pair=>{pair[0]=pair[0].replace(/Blossom/g,()=>esc(S.saved.name||'your robot'));pair[1]=pair[1].replace(/Blossom/g,()=>esc(S.saved.name||'your robot'));});
  nativeOpenHelp(source);original.forEach((pair,i)=>{FAQ[i]=pair;});
};
setInterval(()=>liveRefresh(),1000);
render();
