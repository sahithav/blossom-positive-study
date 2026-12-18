import json,time,subprocess,os,tempfile
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from pathlib import Path
root=str(Path(__file__).resolve().parents[1])
base='http://127.0.0.1:5155'
token='demo-admin-aaaaaaaaaaaaaaaaaaaaaaaa'
env={**os.environ,'PORT':'5155','BLOSSOM_ADMIN_TOKEN':token,'BLOSSOM_ROBOT_TOKENS':'{"robot-01":"demo-robot-bbbbbbbbbbbbbbbbbbbbbbbb","robot-02":"demo-robot-cccccccccccccccccccccccc","robot-03":"demo-robot-dddddddddddddddddddddddd"}'}
study_headers={}
def api(path,d=None,study=None):
 req=Request(base+path,data=None if d is None else json.dumps(d).encode(),headers={'Authorization':'Bearer '+token,'Content-Type':'application/json',**({'X-Study-Session':study or study_headers[path.split('/')[3]]} if path.startswith('/api/robots/') else {})})
 with urlopen(req,timeout=55) as r:return json.load(r)
procs=[]
with tempfile.TemporaryDirectory() as temp:
 try:
  procs.append(subprocess.Popen([__import__('sys').executable,'fleet.py'],cwd=root,env=env))
  time.sleep(.3)
  for rid,key in [('01','demo-robot-bbbbbbbbbbbbbbbbbbbbbbbb'),('02','demo-robot-cccccccccccccccccccccccc'),('03','demo-robot-dddddddddddddddddddddddd')]:
   procs.append(subprocess.Popen([__import__('sys').executable,'client.py','--simulate','--no-dialogue','--server',base,'--id','robot-'+rid,'--settings',temp+'/'+rid+'.json'],cwd=root,env={**os.environ,'BLOSSOM_ROBOT_TOKEN':key}))
  for _ in range(30):
   robots=api('/api/robots')
   if all(r['online'] for r in robots):break
   time.sleep(.1)
  assert len(robots)==3 and all(r['online'] for r in robots),robots
  for i in range(1,4):
   rid='robot-0'+str(i)
   study=api('/api/study/sessions',{'robot_id':rid,'participant_id':'P'+str(i),'session_id':'S1','previews':i!=2})
   study_headers[rid]=study['id']
  assert len(set(study_headers.values()))==3
  try:api('/api/robots/robot-02/commands',{'action':'movement_preview','expressiveness':50})
  except HTTPError as e:assert e.code==403
  else:raise AssertionError('No-preview command was accepted')
  try:api('/api/robots/robot-01/commands',{'action':'home'},study=study_headers['robot-03'])
  except HTTPError as e:assert e.code==409
  else:raise AssertionError('A different session controlled robot-01')
  s=dict(volume=32,voice='feminine',expressiveness=50,ear_color=[255,128,0],touch=False,idle=False)
  a=api('/api/robots/robot-01/commands',{'action':'settings','settings':s})
  assert a['ok'] and a['settings']==s
  for _ in range(30):
   states={r['id']:r for r in api('/api/robots')}
   if states['robot-01']['settings']['volume']==32:break
   time.sleep(.1)
  assert states['robot-01']['settings']['volume']==32
  assert states['robot-02']['settings']['volume']==75
  assert states['robot-03']['settings']['volume']==75
  for action in ['wifi_scan','wifi_list','home']:
   result=api('/api/robots/robot-02/commands',{'action':action})
   assert result['ok'],result
  print('PASS: live server + three client processes; independent study reservations, no-preview enforcement, cross-session rejection, isolated settings and simulated Wi-Fi/home commands.')
 finally:
  for p in procs:p.terminate()
  for p in procs:p.wait(timeout=5)
