"""Single-process threaded lab server. Standard library only."""
from datetime import datetime, timezone
import hmac
import json
import mimetypes
import os
import queue
import re
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

STATIC = Path(__file__).parent / 'static'
ACTIONS = {'movement_preview','ears_blink','ears','settings','audio','wifi_list','wifi_scan','wifi_add','wifi_connect','home','calibrate_touch'}

class APIError(Exception):
    def __init__(self,status,message):
        self.status,self.message=status,message

class Fleet:
    def __init__(self,admin_token,robot_tokens):
        if len(admin_token)<24 or not robot_tokens or any(not re.fullmatch(r'[A-Za-z0-9_-]+',rid) or not isinstance(v,str) or len(v)<24 for rid,v in robot_tokens.items()):
            raise ValueError('Configure an admin token and robot ID → token map (24+ characters each).')
        if len(set(robot_tokens.values())|{admin_token})!=len(robot_tokens)+1:
            raise ValueError('All admin and robot tokens must differ.')
        self.admin_token=admin_token
        self.tokens=robot_tokens
        self.study_lock=threading.RLock()
        self.studies={}
        self.states={rid:dict(info={},seen=0,queue=queue.Queue(maxsize=1),pending={},lock=threading.Lock()) for rid in robot_tokens}

    def auth(self,supplied,expected):
        if not hmac.compare_digest(supplied,expected):
            raise APIError(401,'Access token is missing or invalid.')

    def study_context(self,rid):
        with self.study_lock:
            context=self.studies.get(rid)
            if not context:return {}
            return {k:context[k] for k in ('id','robot_id','participant_id','session_id','previews','started_at')}

    def check_study(self,rid,study_id,body):
        with self.study_lock:
            study=self.studies.get(rid)
            if study and not hmac.compare_digest(study_id,study['id']):
                raise APIError(409,'This robot is reserved by another study session. End that session before using other controls.')
            if study_id and not study:
                raise APIError(409,'Study session no longer exists. Ask the researcher to start a new session.')
            if study and not study['previews'] and body.get('action') in {'audio','ears','ears_blink','movement_preview'}:
                raise APIError(403,'Previews are disabled for this study condition. Save settings to apply them.')

    def handle(self,method,path,token,body,study_id=''):
        if path=='/api/study/sessions' and method=='POST':
            self.auth(token,self.admin_token)
            if not isinstance(body,dict):raise APIError(400,'Expected study session details.')
            rid=body.get('robot_id')
            if not isinstance(rid,str):raise APIError(400,'Choose a robot.')
            self.state(rid)
            for key in ('participant_id','session_id'):
                value=body.get(key)
                if not isinstance(value,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}',value):
                    raise APIError(400,'Participant and session IDs must use 1–64 letters, numbers, underscores or hyphens.')
            if type(body.get('previews')) is not bool:raise APIError(400,'Choose whether previews are available.')
            with self.study_lock:
                if rid in self.studies:raise APIError(409,'This robot already has an active study session. Use a different robot or end its session first.')
                with self.states[rid]['lock']:
                    if self.states[rid]['pending']:raise APIError(409,'Wait for the current robot command before starting the session.')
                study=dict(id=uuid.uuid4().hex,robot_id=rid,participant_id=body['participant_id'],session_id=body['session_id'],previews=body['previews'],started_at=datetime.now(timezone.utc).isoformat())
                self.studies[rid]=study
                return 201,dict(study)
        match=re.fullmatch(r'/api/study/sessions/([a-f0-9]{32})(/end)?',path)
        if match and ((method=='GET' and not match[2]) or (method=='POST' and match[2])):
            self.auth(token,self.admin_token)
            with self.study_lock:
                study=next((s for s in self.studies.values() if s['id']==match[1]),None)
                if not study:raise APIError(404,'Study session was not found; it may have ended or the server restarted.')
                if method=='GET':return 200,dict(study)
                with self.states[study['robot_id']]['lock']:
                    if self.states[study['robot_id']]['pending']:raise APIError(409,'Wait for the current robot command before ending the session.')
                del self.studies[study['robot_id']]
                return 200,{'ok':True}

        if path=='/api/robots' and method=='GET':
            self.auth(token,self.admin_token)
            result=[]
            for rid,s in self.states.items():
                with s['lock']:
                    result.append(dict(id=rid,online=time.monotonic()-s['seen']<25,**s['info']))
                context=self.study_context(rid)
                if context:result[-1]['study']=context
            return 200,result
        m=re.fullmatch(r'/api/robots/([A-Za-z0-9_-]+)/commands',path)
        if m and method=='POST':
            self.auth(token,self.admin_token)
            rid=m[1]
            s=self.state(rid)
            if not isinstance(body,dict) or body.get('action') not in ACTIONS:
                raise APIError(400,'Invalid command.')
            self.check_study(rid,study_id,body)
            cid=uuid.uuid4().hex
            entry=dict(event=threading.Event(),result=None,dispatched=False,expires=time.monotonic()+10)
            with s['lock']:
                if time.monotonic()-s['seen']>25:
                    raise APIError(409,'Robot is offline.')
                if s['pending']:
                    raise APIError(409,'Robot is busy. Wait for the current command.')
                # Remove an undelivered expired command, including its credential payload.
                while not s['queue'].empty():
                    try:s['queue'].get_nowait()
                    except queue.Empty:break
                s['pending'][cid]=entry
                # Never allow a supplied ID to override the server-generated ID.
                s['queue'].put_nowait({**body,'id':cid})
            try:
                if not entry['event'].wait(50):
                    raise APIError(504,'No acknowledgement. Outcome unknown; refresh robot status before retrying.')
                result=entry['result']
                return (200 if result['ok'] else 422),result
            finally:
                with s['lock']:
                    s['pending'].pop(cid,None)
                    # Clear an undelivered payload promptly on timeout.
                    if not entry['dispatched']:
                        try:s['queue'].get_nowait()
                        except queue.Empty:pass
        m=re.fullmatch(r'/robot/([A-Za-z0-9_-]+)/(poll|results/([a-f0-9]+))',path)
        if m and method=='POST':
            rid=m[1]
            s=self.state(rid)
            self.auth(token,self.tokens[rid])
            if not isinstance(body,dict):
                raise APIError(400,'Expected a JSON object.')
            if m[2]=='poll':
                with s['lock']:
                    s['seen']=time.monotonic()
                    s['info']={k:body[k] for k in ('name','ip','settings','capabilities','touch','error') if k in body}
                deadline=time.monotonic()+15
                while time.monotonic()<deadline:
                    try:cmd=s['queue'].get(timeout=max(.01,deadline-time.monotonic()))
                    except queue.Empty:break
                    with s['lock']:
                        entry=s['pending'].get(cmd['id'])
                        if entry and entry['expires']>time.monotonic():
                            entry['dispatched']=True
                            return 200,cmd
                        if entry:
                            entry['result']=dict(ok=False,error='Command expired before delivery.')
                            entry['event'].set()
                return 204,None
            if type(body.get('ok')) is not bool:
                raise APIError(400,'Expected an acknowledgement.')
            with s['lock']:
                entry=s['pending'].get(m[3])
                if entry and entry['dispatched'] and not entry['event'].is_set():
                    entry['result']=body
                    if body['ok'] and isinstance(body.get('settings'),dict):
                        s['info']['settings']=body['settings']
                    entry['event'].set()
            return 204,None
        raise APIError(404,'Not found.')

    def state(self,rid):
        if rid not in self.states:raise APIError(404,'Unknown robot.')
        return self.states[rid]

class Server(ThreadingHTTPServer):
    daemon_threads=True
    allow_reuse_address=True
    def __init__(self,address,fleet):
        self.fleet=fleet
        super().__init__(address,Handler)

class Handler(BaseHTTPRequestHandler):
    # HTTP/1.0 closes each response; no ambiguous body framing/keepalive handling.
    server_version='BlossomSetup/1'
    def setup(self):
        super().setup()
        self.connection.settimeout(60)
    def log_message(self,*args):
        pass  # Never log tokens, profile bodies, or other credentials.
    def do_GET(self):
        self.dispatch()
    def do_POST(self):
        self.dispatch()
    def dispatch(self):
        try:
            path=urlsplit(self.path).path
            if self.command=='GET' and (path in ('/','/dashboard') or path.startswith('/static/')):
                name='study.html' if path=='/' else 'index.html' if path=='/dashboard' else path.removeprefix('/static/')
                if name not in {'index.html','app.js','style.css','study.html','study.css','study.js','robot-study.js'}:
                    raise APIError(404,'Not found.')
                mime=mimetypes.guess_type(name)[0] or 'application/octet-stream'
                self.respond(200,(STATIC/name).read_bytes(),mime)
                return
            body=None
            if self.command=='POST':
                length=int(self.headers.get('Content-Length','0'))
                if not 0<length<=16384:
                    raise APIError(413,'Request body must be 1–16384 bytes.')
                if self.headers.get('Content-Type','').split(';')[0]!='application/json':
                    raise APIError(415,'Use application/json.')
                body=json.loads(self.rfile.read(length))
            token=self.headers.get('Authorization','').removeprefix('Bearer ')
            status,payload=self.server.fleet.handle(self.command,path,token,body,self.headers.get('X-Study-Session',''))
            self.respond(status,b'' if payload is None else json.dumps(payload).encode(),'application/json')
        except APIError as e:
            self.respond(e.status,json.dumps({'error':e.message}).encode(),'application/json')
        except (ValueError,UnicodeError):
            self.respond(400,b'{"error":"Invalid JSON or request length."}','application/json')
        except (BrokenPipeError,ConnectionResetError,TimeoutError):
            pass
        except Exception:
            self.respond(500,b'{"error":"Server operation failed."}','application/json')
    def respond(self,status,data,mime):
        self.send_response(status)
        self.send_header('Content-Type',mime+'; charset=utf-8')
        self.send_header('Content-Length',str(len(data)))
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        self.wfile.write(data)

def main():
    fleet=Fleet(os.environ.get('BLOSSOM_ADMIN_TOKEN',''),json.loads(os.environ.get('BLOSSOM_ROBOT_TOKENS','{}')))
    server=Server((os.environ.get('BLOSSOM_HOST','127.0.0.1'),int(os.environ.get('PORT','5075'))),fleet)
    print('Blossom Setup listening on port',server.server_port,flush=True)
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:server.server_close()

if __name__=='__main__':main()
