"""Original Flask/Flask-Sock speech architecture, extended with a fleet setup UI."""
import argparse
import json
import os
import threading
from fleet import Fleet, APIError, Server  # Server is used only by transport unit tests.
from speech import SpeechEngine, DialogueSession
from prompts import SYSTEM_PROMPTS

DIALOGUE_ACTIONS={'audio','dialogue_start','record_start','record_stop','dialogue_reset'}

def create_app(engine=None):
    from flask import Flask, request, jsonify, send_from_directory
    from flask_sock import Sock
    app=Flask(__name__,static_folder='static')
    # Robot WAV is sent by WebSocket; HTTP carries only setup/status JSON.
    app.config['MAX_CONTENT_LENGTH']=16384
    app.config['SOCK_SERVER_OPTIONS']={'max_message_size':10_000_000,'ping_interval':25}
    sock=Sock(app)
    fleet=Fleet(os.environ.get('BLOSSOM_ADMIN_TOKEN',''),json.loads(os.environ.get('BLOSSOM_ROBOT_TOKENS','{}')))
    engine=engine or SpeechEngine()
    sessions={}
    sessions_lock=threading.Lock()

    def token():return request.headers.get('Authorization','').removeprefix('Bearer ')
    def admin():fleet.auth(token(),fleet.admin_token)

    @app.after_request
    def secure(response):
        response.headers['Cache-Control']='no-store'
        response.headers['X-Content-Type-Options']='nosniff'
        response.headers['Content-Security-Policy']="default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'"
        return response

    @app.errorhandler(APIError)
    def api_error(e):return jsonify(error=e.message),e.status

    @app.get('/')
    def index():return send_from_directory(app.static_folder,'study.html')

    @app.get('/dashboard')
    def dashboard():return send_from_directory(app.static_folder,'index.html')

    @app.get('/api/topics')
    def topics():
        admin()
        return jsonify(list(SYSTEM_PROMPTS))

    @app.route('/api/study/sessions',methods=['POST'])
    @app.route('/api/study/sessions/<study_key>',methods=['GET'])
    @app.route('/api/study/sessions/<study_key>/end',methods=['POST'])
    @app.route('/api/robots',methods=['GET'])
    @app.route('/api/robots/<rid>/commands',methods=['POST'])
    @app.route('/robot/<rid>/poll',methods=['POST'])
    @app.route('/robot/<rid>/results/<cid>',methods=['POST'])
    def dispatch(rid=None,cid=None,study_key=None):
        body=request.get_json() if request.method=='POST' else None
        if request.path.startswith('/api/robots/') and isinstance(body,dict) and body.get('action') in DIALOGUE_ACTIONS:
            admin()
            fleet.check_study(rid,request.headers.get('X-Study-Session',''),body)
            with sessions_lock:session=sessions.get(rid)
            if session is None:return jsonify(error='This robot’s dialogue WebSocket is disconnected.'),409
            try:return jsonify(session.control(
                body['action'], body.get('topic','hello'),
                preview={key:body[key] for key in ('text','voice','volume') if key in body}
            ))
            except ValueError as e:return jsonify(error=str(e)),409
        # Do not end a study or replace its transcript context during a speech turn.
        if request.path.startswith('/api/study/sessions') and request.method=='POST':
            admin()
            target=body.get('robot_id') if isinstance(body,dict) else None
            if study_key:
                _,study=fleet.handle('GET','/api/study/sessions/'+study_key,token(),None)
                target=study['robot_id']
            with sessions_lock:existing=sessions.get(target)
            if existing and existing.snapshot()['phase']!='ready':
                raise APIError(409,'Finish the current speech turn or recording before changing the study session.')
            if existing and (request.path.endswith('/end') or (request.path=='/api/study/sessions' and not fleet.study_context(target))):existing.control('dialogue_reset')
        status,result=fleet.handle(request.method,request.path,token(),body,request.headers.get('X-Study-Session',''))
        if request.path=='/api/study/sessions' and request.method=='POST':
            with sessions_lock:existing=sessions.get(result['robot_id'])
            if existing:result['dialogue_session_id']=existing.snapshot()['session_id']
        if request.path=='/api/robots':
            with sessions_lock:
                for r in result:
                    session=sessions.get(r['id'])
                    r['dialogue']=session.snapshot() if session else {'connected':False}
        return ('',204) if result is None else (jsonify(result),status)

    @sock.route('/dialogue_ws/<rid>')
    def dialogue(ws,rid):
        if rid not in fleet.tokens:
            ws.close();return
        try:fleet.auth(token(),fleet.tokens[rid])
        except APIError:
            ws.close();return
        def settings():
            state=fleet.states[rid]
            with state['lock']:
                return dict(state['info'].get('settings',{'voice':'default','volume':75}))
        with sessions_lock:
            if rid in sessions:
                ws.send(json.dumps({'type':'error','message':'A dialogue client already owns this robot ID.'}))
                ws.close();return
            session=DialogueSession(rid,ws,engine,settings,os.environ.get('TRANSCRIPT_DIR','transcripts'),study_context=lambda:fleet.study_context(rid))
            sessions[rid]=session
        try:
            session.send_json({'type':'preferences_set','topic':'hello','robot_id':rid})
            while True:
                message=ws.receive()
                if message is None:break
                try:
                    if isinstance(message,bytes):session.receive_audio(message)
                    else:
                        event=json.loads(message)
                        if event.get('type')=='recording_error':session.recording_error('Recording failed on the robot. Check its microphone.')
                        elif event.get('type')=='set_preferences':session.control('dialogue_start',event.get('topic','hello'))
                        elif event.get('type')=='playback_complete':session.playback_complete(event.get('turn_id'))
                        elif event.get('type')=='reset':session.control('dialogue_reset')
                except (ValueError,KeyError):
                    session.send_json({'type':'error','message':'Invalid or out-of-sequence dialogue message.'})
        finally:
            session.close()
            with sessions_lock:
                if sessions.get(rid) is session:sessions.pop(rid)
    return app

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--host',default=os.environ.get('BLOSSOM_HOST','127.0.0.1'))
    p.add_argument('--port',type=int,default=int(os.environ.get('PORT','5075')))
    args=p.parse_args()
    print('Loading original Whisper.cpp / Ollama / Kokoro speech stack…',flush=True)
    create_app().run(host=args.host,port=args.port,threaded=True,debug=False,use_reloader=False)
