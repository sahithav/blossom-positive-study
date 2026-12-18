'use strict';
const $ = id => document.getElementById(id);
const tabs = ['settings', 'wifi', 'dialogue'];
let conversationKey='';
let token = '', selected = null, robots = [], busy = false, dirty = false, pendingSwitch = null;
const defaults = {volume:75, voice:'default', expressiveness:50, ear_color:[255,255,255], touch:false, idle:false};
const palette = ['#ed3428','#f4af3b','#f8e84a','#387d2e','#62de53','#80eded','#3210ef','#800080','#de25e9','#ec3281'];
function notice(message, error=false) { $('notice').textContent=message; $('notice').className=error?'error':''; }
async function api(path, body) {
  const r=await fetch(path, {method:body?'POST':'GET', headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})}, ...(body?{body:JSON.stringify(body)}:{})});
  const d=await r.json().catch(()=>({error:'Server returned '+r.status}));
  if(!r.ok) throw Error(d.error||'Request failed ('+r.status+')');
  return d;
}
function rgb(value) { return [1,3,5].map(i=>parseInt(value.slice(i,i+2),16)); }
function hex(color) { return '#'+color.map(n=>n.toString(16).padStart(2,'0')).join(''); }
function labels() {
  for(const k of ['volume','expressiveness']) $(k+'-value').textContent=$(k).value+'%';
  $('color-value').textContent='RGB('+rgb($('color').value).join(', ')+')';
  document.querySelectorAll('.swatch').forEach(b=>b.setAttribute('aria-pressed',b.dataset.color===$('color').value));
}
function fill(s) {
  for(const k of ['volume','expressiveness','voice']) $(k).value=s[k];
  for(const k of ['touch','idle']) $(k).checked=s[k];
  $('color').value=hex(s.ear_color); labels(); dirty=false;
}
function settings() { return {...(robots.find(r=>r.id===selected)?.settings?.name?{name:robots.find(r=>r.id===selected).settings.name}:{}),volume:+$('volume').value,voice:$('voice').value,expressiveness:+$('expressiveness').value,ear_color:rgb($('color').value),touch:$('touch').checked,idle:$('idle').checked}; }
function matchesSettings(a,b) { return Object.keys(defaults).every(k=>JSON.stringify(a[k])===JSON.stringify(b[k])); }
function showPassword(visible) {
  $('password').type=visible?'text':'password';
  $('toggle-password').setAttribute('aria-pressed',String(visible));
  $('toggle-password').setAttribute('aria-label',visible?'Hide Wi-Fi password':'Show Wi-Fi password');
  $('toggle-password').title=visible?'Hide Wi-Fi password':'Show Wi-Fi password';
  $('eye-slash').toggleAttribute('hidden',!visible);
}
function wifiSecurity() {
  const open=$('wifi-security').value==='open';
  $('password').disabled=busy||open;
  $('toggle-password').disabled=busy||open;
  if(open) showPassword(false);
}
function locked(value) {
  busy=value;
  document.querySelectorAll('#controls button,#controls input,#controls select,#controls textarea,.robot').forEach(el=>el.disabled=value);
  if(!value) {
    const r=robots.find(x=>x.id===selected);
    $('touch').disabled=!r?.capabilities?.touch;
    $('set-ears').disabled=!r?.capabilities?.ears;
    $('audio').disabled=!(r?.dialogue?.connected||r?.capabilities?.audio);
    for(const id of ['dialogue-start','dialogue-reset']) $(id).disabled=!r?.dialogue?.connected;
  }
  recordingButton();
  wifiSecurity();
}
function recordingButton() {
  const d=robots.find(r=>r.id===selected)?.dialogue||{};
  const recording=!!d.recording&&d.phase==='recording';
  const button=$('record-toggle');
  button.textContent=recording?'Stop & send response':'Start recording';
  button.classList.toggle('is-recording',recording);
  button.setAttribute('aria-pressed',String(recording));
  button.disabled=busy||!d.connected||!['ready','recording'].includes(d.phase);
}
async function command(payload) {
  if(busy||!selected) return null;
  const rid=selected; locked(true); notice('Sending to '+rid+'…');
  try {
    const result=await api('/api/robots/'+encodeURIComponent(rid)+'/commands',payload);
    notice(result.message||'Command completed on '+rid+'.'); return result;
  } catch(e) { notice(e.message,true); return null; }
  finally { locked(false); await refresh(false).catch(()=>{}); }
}
function selectRobot(id) {
  if(busy) return;
  if(dirty&&!window.confirm('Discard unsaved preferences before selecting another robot?')) return;
  selected=id; dirty=false; pendingSwitch=null;
  $('switch-confirm').hidden=true; $('saved').textContent='Refresh to view profiles on this robot.';
  $('nearby').replaceChildren(); $('password').value=''; showPassword(false); notice(''); render(true);
}
function render(force=false) {
  $('robots').replaceChildren();
  for(const r of robots) {
    const b=document.createElement('button'); b.className='robot'+(r.id===selected?' selected':''); b.disabled=busy;
    b.append(document.createTextNode(r.name||r.id));
    const detail=document.createElement('span'); detail.textContent=r.id+' · '+(r.online?'Connected':'Offline'); b.append(detail);
    b.onclick=()=>selectRobot(r.id); $('robots').append(b);
  }
  const r=robots.find(x=>x.id===selected); $('controls').hidden=!r; if(!r) return;
  $('robot-name').textContent=r.name||r.id;
  $('robot-meta').textContent=r.id+' / IP '+(r.ip||'—')+(r.capabilities?.simulated?' / SIMULATION':'');
  $('status').textContent=r.online?'● Connected':'○ Offline';
  if((force||!dirty)&&r.settings) fill(r.settings);
  $('touch-note').textContent=r.touch?'Last event: '+r.touch.label+' — '+r.touch.event:'Listen for touch and release events.';
  if(r.error) notice(r.error,true);
  const d=r.dialogue||{};
  $('dialogue-status').textContent=d.connected?d.phase:'Disconnected';
  $('dialogue-error').textContent=d.error||'';
  renderConversation(r.id,d);
  if(!busy) locked(false);
}
function renderConversation(rid,d) {
  const history=d.history||[];
  const key=JSON.stringify([rid,d.session_id,history]);
  if(key===conversationKey)return;
  const log=$('conversation-history');
  const nearBottom=log.scrollHeight-log.scrollTop-log.clientHeight<80;
  const previousScroll=log.scrollTop;
  const changedSession=log.dataset.session!==rid+':'+(d.session_id||'');
  log.replaceChildren();
  if(!history.length) {
    const empty=document.createElement('p');empty.textContent='No conversation yet.';log.append(empty);
  }
  for(const message of history) {
    if(!['user','assistant'].includes(message.role))continue;
    const turn=document.createElement('div');turn.className='conversation-turn '+message.role;
    const label=document.createElement('strong');label.textContent=message.role==='user'?'You':'Blossom';
    const text=document.createElement('p');text.textContent=message.content;
    turn.append(label,text);
    if(message.partial){const progress=document.createElement('span');progress.className='hint';progress.textContent='Reply in progress…';turn.append(progress);}
    log.append(turn);
  }
  log.dataset.session=rid+':'+(d.session_id||'');
  log.scrollTop=changedSession||nearBottom?log.scrollHeight:previousScroll;
  conversationKey=key;
}
async function refresh(force=false) {
  try { robots=await api('/api/robots'); if(!selected&&robots.length) selected=robots[0].id; render(force); }
  catch(e) { notice(e.message,true); throw e; }
}
$('signin').onclick=async()=>{
  token=$('token').value;
  try {
    const topics=await api('/api/topics');
    $('topic').replaceChildren(...topics.map(t=>{const o=document.createElement('option');o.value=t;o.textContent=t;return o;}));
    await refresh(true); $('login').hidden=true; $('dashboard').hidden=false; $('token').value=''; $('login-error').textContent='';
  } catch(e) { $('login-error').textContent='Could not open dashboard: '+e.message; token=''; }
};
$('token').onkeydown=e=>{if(e.key==='Enter') $('signin').click();};
$('logout').onclick=()=>{token='';selected=null;dirty=false;$('password').value='';showPassword(false);$('dashboard').hidden=true;$('login').hidden=false;};
$('refresh').onclick=()=>refresh(false).catch(()=>{});
for(const color of palette) {
  const b=document.createElement('button');b.className='swatch';b.dataset.color=color;b.setAttribute('aria-label','Ear color '+color);b.style.backgroundColor=color;
  b.onclick=()=>{$('color').value=color;dirty=true;labels();}; $('swatches').append(b);
}
for(const id of ['volume','voice','expressiveness','color','touch','idle']) $(id).oninput=()=>{dirty=true;labels();};
$('defaults').onclick=()=>{fill(defaults);dirty=true;notice('Defaults loaded into the form. Save to apply them.');};
$('save').onclick=async()=>{const result=await command({action:'settings',settings:settings()});if(result?.settings) fill(result.settings);};
$('audio').onclick=()=>command({action:'audio',text:$('preview-text').value,voice:$('preview-voice').value.trim()||$('voice').value,volume:+$('volume').value});
$('set-ears').onclick=async()=>{
  const result=await command({action:'ears',ear_color:rgb($('color').value)});
  if(result?.settings) { dirty=!matchesSettings(settings(),result.settings); notice('Ear color applied and saved. Other unsaved preferences have not been applied.'); }
};
$('home').onclick=async()=>{const r=await command({action:'home'});if(r) $('idle').checked=false;};
function activateTab(tab) {
  for(const t of tabs) { $(t+'-panel').hidden=t!==tab; $('tab-'+t).classList.toggle('active',t===tab); $('tab-'+t).setAttribute('aria-selected',String(t===tab)); }
}
for(const tab of tabs) {
  $('tab-'+tab).onclick=()=>activateTab(tab);
  $('tab-'+tab).onkeydown=e=>{
    const index=tabs.indexOf(tab);
    const next=e.key==='ArrowRight'?tabs[(index+1)%tabs.length]:e.key==='ArrowLeft'?tabs[(index+tabs.length-1)%tabs.length]:null;
    if(next) {e.preventDefault();activateTab(next);$('tab-'+next).focus();}
  };
}
$('toggle-password').onclick=()=>showPassword($('password').type==='password');
$('wifi-security').onchange=wifiSecurity;
$('wifi-form').onsubmit=async e=>{
  e.preventDefault();
  const payload={action:'wifi_add',ssid:$('ssid').value,nickname:$('nickname').value,password:$('wifi-security').value==='open'?'':$('password').value,security:$('wifi-security').value,hidden:$('hidden-network').checked};
  try {const r=await command(payload);if(r){$('password').value='';showPassword(false);}}
  finally {payload.password='';}
};
$('scan').onclick=async()=>{
  const r=await command({action:'wifi_scan'});if(!r)return;$('nearby').replaceChildren();
  for(const n of r.networks) {
    if(!n.ssid)continue;
    const row=document.createElement('div');row.className='network';
    const text=document.createElement('span');text.textContent=n.ssid+' · '+n.signal+'% · '+(n.security||'Open');
    const b=document.createElement('button');b.className='secondary';b.textContent='Use network';
    b.onclick=()=>{ $('ssid').value=n.ssid;const security=n.security||'';$('wifi-security').value=security===''||security==='--'?'open':/WPA3|SAE/.test(security)&&!/WPA2/.test(security)?'sae':'wpa-psk';wifiSecurity(); };
    row.append(text,b);$('nearby').append(row);
  }
};
$('networks').onclick=async()=>{
  const r=await command({action:'wifi_list'});if(!r)return;$('saved').replaceChildren();if(!r.networks.length)$('saved').textContent='No saved Wi-Fi profiles.';
  for(const n of r.networks) {
    const row=document.createElement('div');row.className='network';const text=document.createElement('span');text.textContent=n.name+(n.device&&n.device!=='--'?' · active on '+n.device:'');
    const b=document.createElement('button');b.className='secondary';b.textContent='Connect';
    b.onclick=()=>{pendingSwitch=n.uuid;$('switch-text').textContent='Switch '+selected+' to “'+n.name+'”? It may go offline. The server must be reachable from the new network.';$('switch-confirm').hidden=false;};
    row.append(text,b);$('saved').append(row);
  }
};
$('confirm-switch').onclick=async()=>{if(pendingSwitch){const uid=pendingSwitch;pendingSwitch=null;$('switch-confirm').hidden=true;await command({action:'wifi_connect',uuid:uid});}};
$('cancel-switch').onclick=()=>{pendingSwitch=null;$('switch-confirm').hidden=true;};
$('dialogue-start').onclick=()=>command({action:'dialogue_start',topic:$('topic').value});
$('record-toggle').onclick=()=>{
  const d=robots.find(r=>r.id===selected)?.dialogue;
  if(!d?.connected||busy||!['ready','recording'].includes(d.phase))return;
  return command({action:d.recording&&d.phase==='recording'?'record_stop':'record_start'});
};
$('dialogue-reset').onclick=()=>command({action:'dialogue_reset'});
setInterval(()=>{if(token&&!busy)refresh(false).catch(()=>{});},5000);
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
labels();showPassword(false);wifiSecurity();
