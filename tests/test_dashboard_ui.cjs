// Exercise the actual UI handlers with a small DOM harness, not a visual browser.
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const path=require('path');const root=path.resolve(__dirname,'..');
class Element {
  constructor(id=''){this.id=id;this.value='';this.checked=false;this.disabled=false;this.hidden=false;this.type='';this.children=[];this.attributes={};this.dataset={};this.style={};this.className='';this.classList={toggle:(name,on)=>{const s=new Set(this.className.split(' '));on?s.add(name):s.delete(name);this.className=[...s].join(' ');}};}
  setAttribute(k,v){this.attributes[k]=String(v);}
  toggleAttribute(k,on){if(on)this.attributes[k]='';else delete this.attributes[k];}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  focus(){}
}
const html=fs.readFileSync(path.join(root,'static/index.html'),'utf8');const elements={};
for(const m of html.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*\bid="([^"]+)"[^>]*)>/g)){
 const e=new Element(m[3]);e.tag=m[1];e.hidden=/\bhidden\b/.test(m[2]);e.type=m[2].match(/type="([^"]+)"/)?.[1]||'';e.value=m[2].match(/value="([^"]+)"/)?.[1]||'';elements[e.id]=e;
}
elements['wifi-security'].value='wpa-psk';elements.voice.value='default';elements.password.type='password';
const document={getElementById:id=>{assert(elements[id],'Unknown ID '+id);return elements[id];},createElement:()=>new Element(),createTextNode:s=>s,querySelectorAll:selector=>selector==='.swatch'?elements.swatches.children:Object.values(elements).filter(e=>['button','input','select','textarea'].includes(e.tag)).concat(elements.robots.children)};
const initial={volume:75,voice:'default',expressiveness:50,ear_color:[128,0,128],touch:false,idle:false};
let robots=[{id:'robot-01',name:'Blossom-01',online:true,settings:structuredClone(initial),capabilities:{ears:true,touch:true,audio:true},dialogue:{connected:true,phase:'ready'}}];
const requests=[];
async function fetch(url,opts){
 if(url==='/api/topics')return {ok:true,json:async()=>['hello']};
 if(url==='/api/robots')return {ok:true,json:async()=>structuredClone(robots)};
 const body=JSON.parse(opts.body);requests.push(body);let result={ok:true,message:'Queued'};
 if(body.action==='ears'){robots[0].settings.ear_color=body.ear_color;result.settings=structuredClone(robots[0].settings);}
 return {ok:true,json:async()=>result};
}
const context=vm.createContext({document,window:{confirm:()=>true,addEventListener(){}},fetch,setInterval(){}});
vm.runInContext(fs.readFileSync(path.join(root,'static/app.js'),'utf8'),context);
(async()=>{
 elements.token.value='admin-test';await elements.signin.onclick();assert(!elements.dashboard.hidden,elements['login-error'].textContent);
 elements['tab-dialogue'].onclick();assert(!elements['dialogue-panel'].hidden&&elements['wifi-panel'].hidden&&elements['settings-panel'].hidden);
 elements['tab-wifi'].onclick();assert(!elements['wifi-panel'].hidden&&elements['dialogue-panel'].hidden);
 elements['toggle-password'].onclick();assert.equal(elements.password.type,'text');assert.equal(elements['toggle-password'].attributes['aria-label'],'Hide Wi-Fi password');
 elements['toggle-password'].onclick();assert.equal(elements.password.type,'password');
 elements['wifi-security'].value='open';elements['wifi-security'].onchange();assert(elements.password.disabled);
 elements['wifi-security'].value='wpa-psk';elements['wifi-security'].onchange();assert(!elements.password.disabled);
 elements.ssid.value='Home';elements.password.value='x é! ';await elements['wifi-form'].onsubmit({preventDefault(){}});
 const wifi=requests.find(r=>r.action==='wifi_add');assert.equal(wifi.password,'x é! ');assert.equal(elements.password.value,'');assert.equal(elements.password.type,'password');
 elements['tab-settings'].onclick();elements.volume.value='31';elements.volume.oninput();elements.voice.value='feminine';elements.voice.oninput();elements['preview-text'].value='My custom phrase';elements['preview-voice'].value='af_nicole';await elements.audio.onclick();
 const audio=requests.find(r=>r.action==='audio');assert.equal(audio.volume,31);assert.equal(audio.voice,'af_nicole');assert.equal(audio.text,'My custom phrase');assert.equal(robots[0].settings.volume,75);
 elements.color.value='#112233';elements.color.oninput();await elements['set-ears'].onclick();
 const ears=requests.find(r=>r.action==='ears');assert.deepEqual(ears.ear_color,[17,34,51]);assert(!('settings' in ears));assert.equal(elements.volume.value,'31');assert.equal(elements.voice.value,'feminine');assert.equal(robots[0].settings.volume,75);
 console.log('PASS: three separate tabs, password reveal/hide/reset, unrestricted exact password payload, unsaved custom audio preview, independent ear command preserving unsaved controls.');
})().catch(e=>{console.error(e);process.exitCode=1;});
