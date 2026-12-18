
'use strict';
const $=id=>document.getElementById(id);
const INTERFACE_VERSION='robot-study-v3';

/* ---------- model ---------- */
const DEFAULTS={name:'',gender:'female',accent:'us',volume:60,liveliness:'balanced',idle:false,ear:'white',touch:true};
const GENDERS={female:'Female',male:'Male'};
const ACCENTS={us:'American',gb:'British'};
/* What each combination would map to on the real robot (Kokoro voice IDs). */
const KOKORO={female:{us:'af_heart',gb:'bf_isabella'},male:{us:'am_puck',gb:'bm_george'}};
const voiceLabel=s=>GENDERS[s.gender]+' · '+ACCENTS[s.accent];
const RN=()=>esc(S.saved.name||'your robot');
const LIVELY={calm:{name:'Calm',desc:'Barely moves',amp:1.5},balanced:{name:'Balanced',desc:'Small, gentle movements',amp:4},lively:{name:'Lively',desc:'Moves a lot while talking',amp:9}};
const EARS={white:'#ffffff',purple:'#8a3fa0',pink:'#e05a8c',blue:'#4f86d9',teal:'#3bb3a8',green:'#5fae4f',yellow:'#efc540',orange:'#ec8a3c',off:'#d8d8d8'};
const TOPICS={checkin:{name:'Daily check-in',desc:'Talk about how your day is going',goal:'Ask how the person’s day is going and respond warmly. Ask one follow-up question at a time.',open:"Hi! I'd love to hear how your day is going. What's been the best part so far?",starters:['My day was busy','Ask me about my weekend','What can you help me with?']},
  plan:{name:'Plan something',desc:'Plan tomorrow or a weekend',goal:'Help the person make a simple plan for tomorrow or the weekend. Ask one question at a time and summarise the plan when asked.',open:"Let's plan something together. Are we thinking about tomorrow, or something further ahead?",starters:['Help me plan tomorrow','I want a relaxing weekend','What can you help me with?']},
  fun:{name:'Just for fun',desc:'Jokes, trivia and light chat',goal:'Offer clean, gentle jokes, simple trivia, or silly would-you-rather questions.',open:"Ooh, fun time! Want a joke, a bit of trivia, or a silly question?",starters:['Tell me a joke','Give me some trivia','What can you help me with?']}};
const REPLIES={checkin:["That sounds like a lot. What helped you get through it?","I'm glad you shared that. Is there anything you're looking forward to later?","Thanks for telling me. Would you like to talk about tomorrow too?"],
  plan:["Good idea. What's the one thing that has to happen?","Okay! Should we put something fun in there as well?","That sounds like a nice plan. Want me to go over it once more?"],
  fun:["Why did the robot go on holiday? It needed to recharge! Want another?","Here's one: octopuses have three hearts. Pretty wild, right?","Okay, silly question: if you could be any kitchen appliance, which would you be?"]};
const SELF={can:"I can chat with you, help you plan your day, check in with you, or just have some fun. I can't look things up on the internet or control other devices.",
  memory:"I only remember what we've said during this conversation. When it ends, I start fresh next time.",
  data:"What you say is turned into text on a computer in the USC lab, not sent to a company. For this study, the text of our chat is saved so the researchers can review it.",
  feel:"I'm happy to listen, but I'm not a therapist. If things feel really hard, talking to someone you trust or a professional is a great idea."};

const STEPS=[['welcome','Welcome'],['ready','Is it ready?'],['name','Name'],['voice','Voice & volume'],['move','Movement'],['ears','Ears & touch'],['talk','Talk'],['summary','All set']];
const idx=k=>STEPS.findIndex(s=>s[0]===k);
let S=freshState();
function freshState(){return{step:0,visited:new Set([0]),saved:{...DEFAULTS},draft:{...DEFAULTS},offline:false,alerts:true,mode:'scripted',
  topic:null,convo:[],phase:'idle',replyIdx:0,session:null,task:null,events:[],config:[],asked:false};}

/* ---------- logging ---------- */
function now(){return S.session?Math.round((performance.now()-S.session.t0)/100)/10:0;}
function log(type,element,detail=''){
  const e={...(window.studyContext?.()||{}),participant:S.session?.pid||'',session:S.session?.sid||'',task:S.task?.id||'',t:now(),iso:new Date().toISOString(),type,element,detail:String(detail),version:INTERFACE_VERSION};
  S.events.push(e);persist();renderFeed();
}
function logConfig(setting,prev,next,source){
  S.config.push({...(window.studyContext?.()||{}),participant:S.session?.pid||'',session:S.session?.sid||'',task:S.task?.id||'',t:now(),setting,prev:String(prev),next:String(next),source});
  log('CONFIG_CHANGE',setting,prev+' → '+next+' ('+source+')');
}
function persist(){try{localStorage.setItem('blossom-study-log',JSON.stringify({events:S.events,config:S.config}));}catch(e){}}

/* ---------- robot sim ---------- */
const NOVELTY=/bad news|good news|bahh|bells|boing|bubbles|cellos|wobble|jester|organ|superstar|trinoids|whisper|zarvox|hysterical|grandma|grandpa|junior|albert/i;
const FEMALE=/female|samantha|victoria|karen|kate|serena|stephanie|martha|zira|susan|hazel|libby|sonia|aria|jenny|allison|ava|moira|tessa|fiona|flo\b|shelley|sandy|kathy|google us english$/i;
const MALE=/(?<!fe)male|daniel|alex|fred|aaron|arthur|oliver|george|david|mark|guy|ryan|thomas|rishi|tom\b|evan|nathan|eddy|reed|rocko|ralph/i;
function pickVoice(gender,accent){
  const lang=accent==='gb'?'en-GB':'en-US';
  const inLang=speechSynthesis.getVoices().filter(v=>v.lang.replace('_','-')===lang&&!NOVELTY.test(v.name));
  const want=gender==='female'?FEMALE:MALE,avoid=gender==='female'?MALE:FEMALE;
  const exact=inLang.find(v=>want.test(v.name)&&!avoid.test(v.name));
  if(exact)return{voice:exact,pitch:1};
  // No matching voice installed: use any voice with the right accent and shift pitch.
  return{voice:inLang[0]||null,pitch:gender==='female'?1.2:.75};
}
function speak(text,{gender=S.saved.gender,accent=S.saved.accent,volume=S.saved.volume,onend}={}){
  if(S.offline){onend&&onend();return;}
  $('bubble').textContent=text;
  const robot=$('robot');robot.style.setProperty('--amp',LIVELY[S.saved.liveliness].amp+'deg');robot.classList.add('moving');
  const done=()=>{robot.classList.toggle('moving',S.saved.idle);robot.style.setProperty('--amp',(S.saved.idle?1.5:LIVELY[S.saved.liveliness].amp)+'deg');onend&&onend();};
  if(!('speechSynthesis' in window)){setTimeout(done,1500+text.length*45);return;}
  speechSynthesis.cancel();
  const u=new SpeechSynthesisUtterance(text);const v=pickVoice(gender,accent);
  if(v.voice)u.voice=v.voice;u.lang=accent==='gb'?'en-GB':'en-US';u.pitch=v.pitch;u.volume=Math.max(0,Math.min(1,volume/100));
  let ended=false;const fin=()=>{if(!ended){ended=true;done();}};
  u.onend=fin;u.onerror=fin;setTimeout(fin,4000+text.length*90);
  speechSynthesis.speak(u);
}
function blinkEars(){const r=$('robot');r.classList.remove('ears-blink');void r.getBBox();r.classList.add('ears-blink');}
function renderRobot(){
  const s=S.draft;
  for(const id of ['earL','earR'])$(id).setAttribute('fill',S.offline?'#ccc':EARS[s.ear]);
  $('robot').classList.toggle('offline',S.offline);
  if(S.saved.idle&&!S.offline){$('robot').style.setProperty('--amp','1.5deg');$('robot').classList.add('moving');}
  else if(S.phase!=='speaking')$('robot').classList.remove('moving');
  $('robot-title').textContent=S.saved.name;
  $('robot-meta').innerHTML='Voice <b>'+voiceLabel(S.saved)+'</b> · Volume <b>'+S.saved.volume+'%</b><br>Movement <b>'+LIVELY[S.saved.liveliness].name+'</b> · Ears <b>'+cap(S.saved.ear)+'</b>';
  $('status').classList.toggle('off',S.offline);
  $('status-text').textContent=S.offline?'Not connected':'Connected';
  const b=$('banner');
  if(S.alerts&&S.offline){b.className='banner err';b.hidden=false;b.innerHTML='<strong>'+RN()+' isn’t connected.</strong> <button class="secondary" data-act="open-trouble">What to do</button>';}
  else if(S.alerts&&S.saved.volume===0){b.className='banner warn';b.hidden=false;b.innerHTML='<strong>'+RN()+'’s volume is off,</strong> so you won’t hear it. <button class="secondary" data-act="goto-voice">Change volume</button>';}
  else b.hidden=true;
}
const cap=s=>s[0].toUpperCase()+s.slice(1);

/* ---------- screens ---------- */
function info(key,text){return `<button class="info-btn" data-info="${key}" aria-label="More about this">i</button></div><div class="info" id="info-${key}" hidden>${text}`;}
const screens={
welcome:()=>`
  <h1>Meet Blossom</h1>
  <p>Blossom is a small robot you can talk to out loud. Setup takes about 5 minutes, and you can change everything later.</p>
  <h2 style="margin-top:20px">What Blossom can do</h2>
  <ul class="plain"><li>Chat with you, check in on your day, or help you plan</li><li>Move gently and light up its ears while it talks</li><li>React when you touch its body</li></ul>
  <h2>What Blossom can’t do</h2>
  <ul class="plain"><li>Look things up online or control other devices</li><li>Remember past conversations: each chat starts fresh</li><li>Replace a doctor or therapist</li></ul>
  <details data-log="privacy"><summary>What happens to what I say?</summary>
    <p>Blossom only listens after you tap <b>Talk</b>. Your voice is turned into text on a computer in the USC lab, not sent to an outside company. For this study, the text of your conversation is saved so researchers can review it. Recordings are not kept.</p></details>
  <div class="nav"><span></span><button data-act="next">Get started</button></div>`,

ready:()=>`
  <h1>Is ${RN()} ready?</h1>
  <p>${RN()} has already been connected to Wi-Fi for you. Check that it’s ready to talk.</p>
  <div class="setting">
    <div class="row"><span style="font-size:22px">${S.offline?'⚠️':'✅'}</span><div><strong>${RN()} ${S.offline?'isn’t connected':'is connected'}</strong><p style="margin:0">${S.offline?'Waiting for the robot to connect.':'Connected to the study server'}</p></div></div>
  </div>
  <div class="setting">
    <div class="label">Say hello</div>
    <p>${RN()} will speak and blink its ears so you know it’s working.</p>
    <button class="secondary" data-act="hello" ${S.offline?'disabled':''}>▶ Ask ${RN()} to say hello</button>
  </div>
  <div class="nav"><button class="secondary" data-act="back">Back</button><button data-act="next">It’s ready</button></div>`,

name:()=>`
  <h1>Give your robot a name</h1>
  <p>Keep “Blossom” or choose your own. Your robot will use this name when it introduces itself.</p>
  <div class="setting">
    <div class="label"><label for="robot-name">Name</label> ${DEFAULTS.name===S.draft.name.trim()?'<span class="rec">Default</span>':''} ${info('name','The robot uses this name when it talks about itself, and you’ll see it on this screen. It doesn’t listen for its name: you still tap Talk to talk to it.')}</div>
    <input id="robot-name" class="text-input" maxlength="20" autocomplete="off" spellcheck="false" value="${esc(S.draft.name)}" aria-describedby="name-err">
    <p class="field-error" id="name-err" role="alert"></p>
    <button class="secondary" data-preview="name">▶ Hear it say its name</button>
  </div>
  ${navSave()}`,

voice:()=>`
  <h1>Voice & volume</h1>
  <p>Choose how ${RN()} sounds. Tap “Hear this voice” to listen before you save.</p>
  <div class="setting">
    <div class="label">Voice ${info('voice','This is the voice '+RN()+' uses every time it talks. It changes only how it sounds, not what it says.')}</div>
    <div class="seg-row"><span class="seg-label">Voice</span><div class="seg" role="group" aria-label="Voice">${seg('gender',GENDERS)}</div></div>
    <div class="seg-row"><span class="seg-label">Accent</span><div class="seg" role="group" aria-label="Accent">${seg('accent',ACCENTS)}</div></div>
    <div class="row"><button class="secondary" data-preview="voice">▶ Hear this voice</button>${S.draft.gender===DEFAULTS.gender&&S.draft.accent===DEFAULTS.accent?'<span class="rec">Recommended</span>':''}</div>
  </div>
  <div class="setting">
    <div class="label">Volume <span style="font-weight:400;color:var(--muted)" id="vol-out">${S.draft.volume}%</span> ${info('volume','How loud it speaks. Most people pick 50–70% for a quiet room. If you set it to 0, it will be silent.')}</div>
    <input type="range" min="0" max="100" step="5" value="${S.draft.volume}" id="volume" aria-label="Volume">
    <div class="scale"><span>Silent</span><span>Recommended: 60%</span><span>Loud</span></div>
    <button class="secondary" style="margin-top:12px" data-preview="volume">▶ Test this volume</button>
  </div>
  ${navSave()}`,

move:()=>`
  <h1>Movement</h1>
  <p>${RN()} moves its body while it talks. Choose how lively it should be.</p>
  <div class="setting">
    <div class="label">How much it moves while talking ${info('lively','This only changes the robot’s body movement while it speaks. It does not change what it says or its personality.')}</div>
    <div class="choices">${Object.entries(LIVELY).map(([k,v])=>`
      <button class="choice" data-set="liveliness" data-val="${k}" aria-pressed="${S.draft.liveliness===k}"><strong>${v.name} ${k===DEFAULTS.liveliness?'<span class="rec">Recommended</span>':''}</strong><small>${v.desc}</small></button>`).join('')}</div>
    <button class="secondary" data-preview="move">▶ Show me</button>
  </div>
  <div class="setting toggle">
    <div><div class="label">Move while idle or listening ${info('idle','When it is idle or listening, it makes small occasional movements. Turn this off if you’d rather it stay still.')}</div><p style="margin:0">Gentle movements while idle or listening</p></div>
    <input type="checkbox" class="switch" data-set="idle" ${S.draft.idle?'checked':''} aria-label="Move while idle or listening">
  </div>
  ${navSave()}`,

ears:()=>`
  <h1>Ears & touch</h1>
  <p>These are optional. Keep the recommendations or make it yours.</p>
  <div class="setting">
    <div class="label">Ear light color ${info('ear','The robot’s ears glow this color. It’s just for looks and doesn’t change how it behaves.')}</div>
    <div class="swatches">${Object.entries(EARS).map(([k,c])=>`<button class="swatch" style="background:${c}" data-set="ear" data-val="${k}" aria-pressed="${S.draft.ear===k}" aria-label="${cap(k)}" title="${cap(k)}"></button>`).join('')}</div>
    <p style="margin:0">Selected: <b>${cap(S.draft.ear)}</b>${S.draft.ear===DEFAULTS.ear?' <span class="rec">Recommended</span>':''}. You’ll see it on ${RN()} right away.</p>
  </div>
  <div class="setting toggle">
    <div><div class="label">Touch sensing ${info('touch','Touch-sensing wires on the robot’s body detect which side you touch. When enabled, the robot gently tilts toward that side.')}</div><p style="margin:0">React to touches on ${RN()}’s body</p></div>
    <input type="checkbox" class="switch" data-set="touch" ${S.draft.touch?'checked':''} aria-label="Touch sensing">
  </div>
  ${navSave()}`,

talk:()=>S.topic?talkScreen():`
  <h1>Let’s talk</h1>
  <p>Pick something to talk about. You can switch anytime.</p>
  <div class="choices">${Object.entries(TOPICS).map(([k,t])=>`<button class="choice" data-topic="${k}"><strong>${t.name}</strong><small>${t.desc}</small></button>`).join('')}</div>
  <details data-log="talk-how"><summary>How does talking work?</summary><p>Tap <b>Talk</b>, say what you want, then tap <b>Done</b>. ${RN()} thinks for a moment and then answers out loud.</p></details>
  <div class="nav"><button class="secondary" data-act="back">Back</button><button class="secondary" data-act="next">Skip for now</button></div>`,

summary:()=>`
  <h1>${RN()} is ready <span class="check">✓</span></h1>
  <p>Here’s how you set it up. You can change any of these at any time.</p>
  ${[['Name',RN(),'welcome'],['Voice',voiceLabel(S.saved),'voice'],['Volume',S.saved.volume+'%','voice'],['Movement',LIVELY[S.saved.liveliness].name+(S.saved.idle?', moves when idle':''),'move'],['Ear color',cap(S.saved.ear),'ears'],['Touch sensing',S.saved.touch?'On':'Off','ears']]
    .map(([k,v,st])=>`<div class="sumrow"><span><strong>${k}</strong><br><span style="color:var(--muted)">${v}</span></span><button class="secondary" data-goto="${idx(st)}">Change</button></div>`).join('')}
  <div class="nav"><button class="secondary" data-goto="${idx('talk')}">Talk to ${RN()}</button><button data-act="finish">Finish setup</button></div>`
};
function seg(key,opts){return Object.entries(opts).map(([k,n])=>`<button data-set="${key}" data-val="${k}" aria-pressed="${S.draft[key]===k}">${n}</button>`).join('');}
function navSave(){const changed=JSON.stringify(S.draft)!==JSON.stringify(S.saved);
  return `<div class="nav"><button class="secondary" data-act="back">Back</button><div class="row"><button class="link" data-act="recommended">Use recommended</button><button data-act="save">${changed?'Save & continue':'Continue'}</button></div></div>`;}
function talkScreen(){
  const t=TOPICS[S.topic];const p=S.phase;
  return `<div class="spread"><h1>${t.name}</h1><button class="link" data-act="change-topic">Change topic</button></div>
  <div class="convo" id="convo" role="log">${S.convo.map(m=>`<div class="msg ${m.who}">${esc(m.text)}</div>`).join('')||'<p>Starting…</p>'}</div>
  <div class="chips">${t.starters.map(s=>`<button class="chip" data-starter="${esc(s)}">${esc(s)}</button>`).join('')}</div>
  <div id="say-box" ${p==='listening'?'':'hidden'}><input id="say" placeholder="Type what you’d say (stands in for the microphone)" style="width:100%;padding:12px;border:1px solid var(--line);border-radius:10px;margin-bottom:8px"></div>
  <button class="talk-btn ${p==='listening'?'listening':''}" data-act="talk" ${['thinking','speaking'].includes(p)||S.offline?'disabled':''}>${p==='listening'?'■ Done, send to '+RN():'🎙 Talk'}</button>
  <div class="phase">${S.offline?RN()+' isn’t connected.':{idle:'Tap Talk when you’re ready.',listening:'Listening…',thinking:RN()+' is thinking…',speaking:RN()+' is speaking…'}[p]}</div>
  <div class="nav"><button class="secondary" data-act="back">Back</button><button data-act="next">I’m done talking</button></div>`;
}
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

function render(){
  const key=STEPS[S.step][0];
  $('stepper').innerHTML=STEPS.map(([k,n],i)=>`<button class="${i===S.step?'current':S.visited.has(i)?'done':''}" data-goto="${i}" ${S.visited.has(i)?'':'disabled'}>${S.visited.has(i)&&i!==S.step?'✓ ':''}${n}</button>`).join('');
  $('screen').innerHTML=screens[key]();
  const c=$('convo');if(c)c.scrollTop=c.scrollHeight;
  const say=$('say');if(say){say.focus();say.onkeydown=e=>{if(e.key==='Enter')act('talk');};}
  const vol=$('volume');if(vol)vol.oninput=()=>{S.draft.volume=+vol.value;$('vol-out').textContent=vol.value+'%';};
  if(vol)vol.onchange=()=>{log('SETTING_ADJUST','volume',vol.value);render();};
  const nm=$('robot-name');
  if(nm){
    nm.oninput=()=>{S.draft.name=nm.value;nm.removeAttribute('aria-invalid');$('name-err').textContent='';
      const b=document.querySelector('[data-act=save]');if(b)b.textContent=nm.value.trim()!==S.saved.name?'Save & continue':'Continue';};
    nm.onchange=()=>log('SETTING_ADJUST','name',nm.value);
    nm.onkeydown=e=>{if(e.key==='Enter')save();};
  }
  renderRobot();
}
function go(i){
  if(STEPS[S.step][0]!=='talk'&&JSON.stringify(S.draft)!==JSON.stringify(S.saved)&&i!==S.step){
    if(!confirm('You have unsaved changes on this step. Leave without saving?'))return;
    S.draft={...S.saved};log('DISCARD_CHANGES',STEPS[S.step][0]);
  }
  S.step=i;S.visited.add(i);log('NAVIGATION',STEPS[i][0]);render();
}
function toast(msg){const t=$('toast');t.textContent=msg;t.hidden=false;clearTimeout(t._h);t._h=setTimeout(()=>t.hidden=true,2600);}
function nameProblem(n){
  if(!n)return 'Please enter a name.';
  if(n.length>20)return 'Please use 20 characters or fewer.';
  if(!/^[\p{L}\p{M}][\p{L}\p{M}\p{N}' .-]*$/u.test(n))return 'Use letters, numbers, spaces, hyphens or apostrophes, starting with a letter.';
  return '';
}
function save(){
  if(STEPS[S.step][0]==='name'){
    S.draft.name=String(S.draft.name).trim().replace(/\s+/g,' ');
    const err=nameProblem(S.draft.name);
    if(err){log('VALIDATION_ERROR','name',S.draft.name+' | '+err);$('name-err').textContent=err;$('robot-name').setAttribute('aria-invalid','true');$('robot-name').focus();return;}
  }
  const changes=Object.keys(S.saved).filter(k=>S.draft[k]!==S.saved[k]);
  for(const k of changes)logConfig(k,S.saved[k],S.draft[k],'participant');
  S.saved={...S.draft};
  log('STEP_SAVE',STEPS[S.step][0],changes.join('|')||'no changes');
  if(changes.length&&!S.offline){toast('✓ Saved. '+S.saved.name+' has your new settings.');blinkEars();speak(changes.includes('name')?'Got it! You can call me '+S.saved.name+'.':'Got it!');}
  go(Math.min(S.step+1,STEPS.length-1));
}

/* ---------- conversation ---------- */
function blossomSay(text){
  S.convo.push({who:'b',text});S.phase='speaking';log('BLOSSOM_SAID',S.topic,text);render();
  speak(text,{onend:()=>{S.phase='idle';if(STEPS[S.step][0]==='talk')render();}});
}
function selfReply(text){
  const q=text.toLowerCase();
  if(/remember|memory|forget/.test(q))return SELF.memory;
  if(/record|data|privacy|listen|save|who.*hear|where.*go/.test(q))return SELF.data;
  if(/what can you|help me with|what do you do/.test(q))return SELF.can;
  if(/sad|depress|anxious|lonely|therap/.test(q))return SELF.feel;
  return null;
}
function scriptedReply(){const list=REPLIES[S.topic];return list[S.replyIdx++%list.length];}

/* ---------- local small language model (Ollama) ---------- */
const LLM={url:'http://localhost:11434',model:'',guard:true};
function systemPrompt(){
  const t=TOPICS[S.topic];
  return `You are ${S.saved.name}, a small, friendly social robot in a USC research study. You speak out loud, so answer in one or two short, natural sentences, with no lists, emoji, or formatting.
Current activity: ${t.name}. ${t.goal}
Facts about you (never contradict these): ${SELF.can} ${SELF.memory} ${SELF.data} ${SELF.feel}
You cannot see, browse the internet, set reminders, or remember earlier conversations. If you don't know something, say so honestly.`;
}
async function llmReply(){
  const messages=[{role:'system',content:systemPrompt()}].concat(S.convo.map(m=>({role:m.who==='b'?'assistant':'user',content:m.text})));
  const body={model:LLM.model,messages,stream:false,keep_alive:'30m',options:{temperature:.7,num_predict:120}};
  if(/qwen3|deepseek-r1|gpt-oss/i.test(LLM.model))body.think=false;
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),45000),t0=performance.now();
  try{
    const r=await fetch(LLM.url.replace(/\/$/,'')+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:ctl.signal});
    if(!r.ok)throw new Error('HTTP '+r.status);
    const data=await r.json();
    const text=(data.message?.content||'').replace(/<think>[\s\S]*?<\/think>/g,'').replace(/[*_#`]/g,'').trim();
    if(!text)throw new Error('empty reply');
    log('LLM_REPLY',LLM.model,Math.round(performance.now()-t0)+'ms');
    return text;
  }finally{clearTimeout(timer);}
}
async function llmCheck(){
  const st=$('llm-status');st.textContent='Checking…';
  LLM.url=$('llm-url').value.trim();
  try{
    const r=await fetch(LLM.url.replace(/\/$/,'')+'/api/tags');if(!r.ok)throw new Error('HTTP '+r.status);
    const names=(await r.json()).models.map(m=>m.name);
    if(!names.length)throw new Error('no models installed');
    const pref=['qwen3:8b','llama3.2:latest','gemma3n:e4b'].find(n=>names.includes(n))||names[0];
    const keep=names.includes(LLM.model)?LLM.model:pref;
    $('llm-model').innerHTML=names.map(n=>`<option ${n===keep?'selected':''}>${esc(n)}</option>`).join('');
    LLM.model=keep;st.textContent='✓ Connected · '+names.length+' models';log('CONDITION','llm-model',LLM.model);
    return true;
  }catch(e){
    st.textContent=location.protocol==='file:'
      ?'✗ Can’t reach Ollama from a file:// page. Run ./start.sh and use http://localhost:8765 instead.'
      :'✗ Can’t reach Ollama at '+LLM.url+' ('+e.message+'). Is it running?';
    return false;
  }
}
function userSaid(text){
  if(!text.trim())return;
  S.convo.push({who:'u',text});log('USER_SAID',S.topic,text);
  if(S.offline){S.phase='idle';render();toast(S.saved.name+' isn’t connected, so it couldn’t hear you.');return;}
  if(S.saved.volume===0)log('SILENT_REPLY','volume','robot replied with volume 0');
  S.phase='thinking';render();
  if(S.mode==='wizard'){log('WIZARD_WAITING','reply');return;}
  const fixed=(S.mode==='scripted'||LLM.guard)?selfReply(text):null;
  if(fixed||S.mode==='scripted'){setTimeout(()=>blossomSay(fixed||scriptedReply()),900+Math.random()*700);return;}
  const topic=S.topic,n=S.convo.length;
  llmReply().catch(e=>{log('LLM_ERROR',LLM.model,e.name==='AbortError'?'timeout':e.message);toast('AI model didn’t answer, using a scripted reply.');return scriptedReply();})
    .then(r=>{if(S.topic===topic&&S.convo.length===n&&!S.offline)blossomSay(r);});
}

/* ---------- actions ---------- */
function act(a,el){
  switch(a){
    case 'next':go(Math.min(S.step+1,STEPS.length-1));break;
    case 'back':go(Math.max(S.step-1,0));break;
    case 'save':save();break;
    case 'recommended':{
      const keys={name:['name'],voice:['gender','accent','volume'],move:['liveliness','idle'],ears:['ear','touch']}[STEPS[S.step][0]];
      keys.forEach(k=>S.draft[k]=DEFAULTS[k]);log('USE_RECOMMENDED',STEPS[S.step][0]);render();break;}
    case 'hello':log('PREVIEW','hello');blinkEars();speak('Hi there! I’m '+S.saved.name+', and I’m ready to talk.');break;
    case 'finish':log('SETUP_FINISHED','summary');toast('✓ Setup complete. Blossom is ready whenever you are.');speak('All set! Talk to me anytime.');break;
    case 'change-topic':log('TOPIC_CHANGE_OPEN','talk');S.topic=null;S.convo=[];S.phase='idle';render();break;
    case 'talk':
      if(S.phase==='listening'){const t=$('say').value;log('TALK_STOP','talk');S.phase='idle';userSaid(t||'(silence)');}
      else{log('TALK_START','talk');speechSynthesis?.cancel();S.phase='listening';render();}
      break;
    case 'open-trouble':openHelp('banner');break;
    case 'goto-voice':log('BANNER_ACTION','volume');go(idx('voice'));break;
    case 'reconnect':
      log('HELP_ACTION','reconnect');toast('Reconnecting…');
      setTimeout(()=>{if(S.offline&&S.faultRecoverable){S.offline=false;log('RECOVERED','offline','participant reconnect');toast('✓ Blossom is connected again.');}else if(S.offline)toast('Still not connected. Try “Ask a researcher”.');render();},2500);break;
  }
}
document.addEventListener('click',e=>{
  const el=e.target.closest('button,[data-log],summary');if(!el)return;
  if(el.matches('summary')){const d=el.parentElement;setTimeout(()=>{if(d.open)log(d.closest('#help')?'HELP_FAQ':'INFO_OPEN',d.dataset.log||el.textContent.trim());},0);return;}
  if(!el.matches('button'))return;
  const d=el.dataset;
  if(d.act)act(d.act,el);
  else if(d.goto)go(+d.goto);
  else if(d.info){const box=$('info-'+d.info);box.hidden=!box.hidden;if(!box.hidden)log('INFO_OPEN',d.info);}
  else if(d.set){
    if(el.type==='checkbox')return;
    S.draft[d.set]=d.val;log('SETTING_SELECT',d.set,d.val);
    if(d.set==='ear')log('PREVIEW','ear',d.val);
    render();
  }
  else if(d.preview){
    const dv={gender:S.draft.gender,accent:S.draft.accent,volume:S.draft.volume};
    log('PREVIEW',d.preview,{voice:voiceLabel(S.draft)+' ('+KOKORO[S.draft.gender][S.draft.accent]+')',volume:S.draft.volume,name:S.draft.name,move:S.draft.liveliness}[d.preview]);
    if(d.preview==='voice')speak('Hi! I’m '+S.saved.name+'. This is how I sound with this voice.',dv);
    if(d.preview==='volume')speak('This is how loud I’ll be.',dv);
    if(d.preview==='name'){const n=String(S.draft.name).trim();if(nameProblem(n)){$('name-err').textContent=nameProblem(n);return;}speak('Hi! I’m '+n+'. Nice to meet you!');}
    if(d.preview==='move'){const keep=S.saved.liveliness;S.saved.liveliness=S.draft.liveliness;speak('This is how much I move when I talk.',{...dv,onend:()=>{S.saved.liveliness=keep;}});}
  }
  else if(d.topic){S.topic=d.topic;S.convo=[];S.replyIdx=0;S.phase='idle';log('TOPIC_SELECT','talk',d.topic);render();blossomSay(TOPICS[d.topic].open);}
  else if(d.starter){log('STARTER_USED','talk',d.starter);userSaid(d.starter);}
});
document.addEventListener('change',e=>{
  const el=e.target;if(el.matches('.switch[data-set]')){S.draft[el.dataset.set]=el.checked;log('SETTING_SELECT',el.dataset.set,el.checked);render();}
});

/* ---------- help ---------- */
const FAQ=[['How do I change a setting later?','Use the steps at the top of the screen, or the “Change” buttons on the last page. Use Save & continue to apply changes. Ear colors apply immediately.'],
  ['Does Blossom listen all the time?','No. It only listens after you tap Talk, and stops when you tap Done.'],
  ['What does “movement” change?','Only how much Blossom’s body moves while it talks. It doesn’t change what it says.'],
  ['Will Blossom remember me?','Not yet. Each conversation starts fresh.'],
  ['What happens to my conversation?','It’s turned into text on a USC lab computer and saved for this study. Recordings are not kept.']];
function openHelp(source){
  $('help').hidden=false;log('HELP_OPEN',source);
  $('faq').innerHTML=FAQ.map(([q,a])=>`<details data-log="${esc(q)}"><summary>${q}</summary><p>${a}</p></details>`).join('');
  $('trouble').innerHTML=`
    <details data-log="cant-hear"><summary>I can’t hear ${RN()}</summary><ol class="steps">
      <li>Check the volume. It’s currently <b>${S.saved.volume}%</b>${S.saved.volume===0?' (silent!)':''}.</li>
      <li>Make sure the top of the screen says it’s connected at the top of the screen.</li></ol>
      <button class="secondary" data-act="goto-voice" >Go to volume</button></details>
    <details data-log="not-connected"><summary>It says “Not connected”</summary><ol class="steps">
      <li>Check that the power cable is plugged into ${RN()} and the wall.</li>
      <li>Allow up to two minutes after turning it on.</li><li>Then tap Reconnect.</li></ol>
      <button class="secondary" data-act="reconnect">Reconnect</button></details>
    <details data-log="not-understand"><summary>${RN()} didn’t understand me</summary><ol class="steps">
      <li>Tap Talk <b>before</b> you start speaking and Done when you finish.</li><li>Speak toward ${RN()} from about an arm’s length away.</li><li>Try one of the suggested phrases.</li></ol></details>`;
  $('asked').hidden=!S.asked;
}
$('help-open').onclick=()=>openHelp('button');
$('help-close').onclick=()=>{$('help').hidden=true;log('HELP_CLOSE','drawer');};
$('ask-researcher').onclick=()=>{S.asked=true;$('asked').hidden=false;log('HELP_RESEARCHER','drawer');renderAlerts();};

/* ---------- researcher console ---------- */
const TASKS=[['T0','Meet Blossom'],['T1','Is it ready?'],['T2','Personalize'],['T3','Conversation'],['T4','Revise'],['T5','Staged problem']];
function renderTasks(){
  $('tasks').innerHTML=TASKS.map(([id,n])=>`<button class="${S.task?.id===id?'active':'secondary'}" data-task="${id}">${S.task?.id===id?'■ ':'▶ '}${id} ${n}</button>`).join('');
}
$('tasks').onclick=e=>{const b=e.target.closest('[data-task]');if(!b)return;
  if(!S.session){alert('Start the session first.');return;}
  const id=b.dataset.task;
  if(S.task){log('TASK_END',S.task.id,(now()-S.task.t).toFixed(1)+'s');const was=S.task.id;S.task=null;if(was===id){renderTasks();return;}}
  S.task={id,t:now()};log('TASK_START',id,TASKS.find(x=>x[0]===id)[1]);renderTasks();};
$('session-start').onclick=()=>{
  S.session={pid:$('pid').value.trim()||'P00',sid:$('sid').value.trim()||'S00',t0:performance.now()};
  $('session-info').textContent='Running · '+S.session.pid+'/'+S.session.sid;log('SESSION_START','console');};
$('mark-assist').onclick=()=>{log('ASSIST','researcher',$('note').value);$('note').value='';S.asked=false;renderAlerts();};
$('mark-note').onclick=()=>{log('NOTE','researcher',$('note').value);$('note').value='';};
$('fault-mute').onclick=()=>{logConfig('volume',S.saved.volume,0,'researcher-fault');S.saved.volume=0;S.draft.volume=0;log('FAULT_INJECTED','volume');render();};
$('fault-offline').onclick=()=>{S.offline=true;S.faultRecoverable=true;speechSynthesis?.cancel();log('FAULT_INJECTED','offline');render();};
$('fault-clear').onclick=()=>{S.offline=false;log('FAULT_CLEARED','all');render();};
$('alerts-on').onchange=e=>{S.alerts=e.target.checked;log('CONDITION','alerts',S.alerts);render();};
function setMode(m){S.mode=m;$('wizard-box').hidden=m!=='wizard';$('llm-box').hidden=m!=='llm';
  document.querySelectorAll('input[name=mode]').forEach(r=>r.checked=r.value===m);
  log('CONDITION','replies',m+(m==='llm'?':'+(LLM.model||'?'):''));if(m==='llm'&&!LLM.model)llmCheck();}
document.querySelectorAll('input[name=mode]').forEach(r=>r.onchange=()=>setMode(r.value));
$('llm-test').onclick=llmCheck;
$('llm-model').onchange=e=>{LLM.model=e.target.value;log('CONDITION','llm-model',LLM.model);};
$('llm-url').onchange=e=>{LLM.url=e.target.value.trim();};
$('llm-guard').onchange=e=>{LLM.guard=e.target.checked;log('CONDITION','llm-guard',LLM.guard);};
$('wizard-send').onclick=()=>{const t=$('wizard-text').value.trim();if(!t)return;$('wizard-text').value='';if(STEPS[S.step][0]!=='talk'||!S.topic){alert('Participant is not in a conversation.');return;}blossomSay(t);};
function renderAlerts(){$('alerts').innerHTML=S.asked?'<div class="alert">🙋 Participant asked for help</div>':'';}
function renderFeed(){
  const f=$('feed');if(!f)return;
  f.innerHTML=S.events.slice(-60).map(e=>`<div>${e.t.toFixed(1)}s ${e.task?'['+e.task+'] ':''}<b>${e.type}</b> ${esc(e.element)} ${esc(e.detail)}</div>`).join('');
  f.scrollTop=f.scrollHeight;$('count').textContent='('+S.events.length+' events)';
}
function csv(rows,cols){return [cols.join(',')].concat(rows.map(r=>cols.map(c=>'"'+String(r[c]??'').replace(/"/g,'""')+'"').join(','))).join('\n');}
function download(name,text){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/csv'}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}
const tag=()=>(S.session?.pid||'P00')+'_'+(S.session?.sid||'S00');
$('export-events').onclick=()=>download(tag()+'_events.csv',csv(S.events,['participant','session','robot_id','dialogue_session_id','study_session_id','condition','task','t','iso','type','element','detail','version']));
$('export-config').onclick=()=>download(tag()+'_settings.csv',csv(S.config,['participant','session','robot_id','dialogue_session_id','study_session_id','condition','task','t','setting','prev','next','source']));
$('reset-all').onclick=()=>{if(!confirm('Export first! Reset everything for the next participant?'))return;
  speechSynthesis?.cancel();S=freshState();try{localStorage.removeItem('blossom-study-log');}catch(e){}
  $('session-info').textContent='';$('alerts-on').checked=true;setMode('scripted');
  renderTasks();renderAlerts();renderFeed();render();$('bubble').textContent='…';};
function toggleConsole(open){$('console').hidden=!open;}
$('console-open').onclick=()=>toggleConsole(true);
$('console-close').onclick=()=>toggleConsole(false);
document.addEventListener('keydown',e=>{if(e.ctrlKey&&e.shiftKey&&e.key.toLowerCase()==='r'){e.preventDefault();toggleConsole($('console').hidden);}});

renderTasks();render();
