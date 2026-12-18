"""The original Whisper.cpp → Ollama → Kokoro pipeline, scoped to one robot/session."""
import io
import json
import os
import queue
import re
import subprocess
import tempfile
import threading
import time
import logging
import uuid
import wave
from datetime import datetime
from pathlib import Path
from prompts import SYSTEM_PROMPTS, OPENING_PROMPTS

def timing(stage, started, **fields):
    details=' '.join(f'{key}={value}' for key,value in fields.items())
    print(f"[timing] worker={threading.current_thread().name} stage={stage} seconds={time.perf_counter()-started:.3f} {details}", flush=True)


VOICE_NAMES = {'default':os.environ.get('KOKORO_VOICE','af_heart'), 'feminine':os.environ.get('KOKORO_FEMININE_VOICE','af_heart'), 'masculine':os.environ.get('KOKORO_MASCULINE_VOICE','am_puck')}

def audio_preview_options(requested, saved):
    """Snapshot an unsaved audio preview; never modify persistent preferences."""
    if requested is None:
        requested = {}
    if not isinstance(requested, dict):
        raise ValueError('Audio preview must be a JSON object.')
    text = requested.get('text', 'Hello! I am Blossom. This is my current voice and volume.')
    voice = requested.get('voice', saved.get('voice', 'default'))
    volume = requested.get('volume', saved.get('volume', 75))
    if not isinstance(text, str) or not text.strip() or len(text) > 1000:
        raise ValueError('Enter a phrase between 1 and 1000 characters.')
    if not isinstance(voice, str) or not re.fullmatch(r'[a-z][a-z0-9_]{0,79}', voice):
        raise ValueError('Choose a voice preset or enter a Kokoro voice ID, such as af_heart.')
    if type(volume) is not int or not 0 <= volume <= 100:
        raise ValueError('Preview volume must be an integer from 0 to 100.')
    return {'text': text, 'voice': voice, 'volume': volume}


class SpeechEngine:
    def __init__(self):
        # Lazy imports permit protocol tests without downloading models.
        import numpy as np
        import ollama
        from kokoro import KPipeline
        self.np=np
        self.ollama=ollama
        started=time.perf_counter()
        self.tts=KPipeline(lang_code=os.environ.get('KOKORO_LANG','a'))
        self.tts_by_lang={os.environ.get('KOKORO_LANG','a'):self.tts}
        self.pipeline_factory=KPipeline
        timing('kokoro_init',started)
        self.tts_lock=threading.Lock()
        self.whisper_lock=threading.Lock()
        self.whisper_bin=os.environ.get('WHISPER_BIN','/home/lydia/docs/whisper.cpp/build/bin/whisper-cli')
        self.whisper_model=os.environ.get('WHISPER_MODEL','/home/lydia/docs/whisper.cpp/models/ggml-large-v3-turbo.bin')
        self.model=os.environ.get('OLLAMA_MODEL','qwen3:8b')

    def transcribe(self,wav_bytes):
        if len(wav_bytes)>10_000_000:
            raise ValueError('Recording exceeds the 10 MB limit.')
        with wave.open(io.BytesIO(wav_bytes),'rb') as wav:
            if wav.getnchannels()!=1 or wav.getframerate()!=16000 or wav.getsampwidth()!=2 or wav.getnframes()>16000*120:
                raise ValueError('Use mono 16 kHz PCM16 WAV, up to 120 seconds.')
        # Unique files per request; never share another robot's transcript path.
        with tempfile.TemporaryDirectory(prefix='blossom-whisper-') as directory:
            path=Path(directory)/'input.wav'
            path.write_bytes(wav_bytes)
            waiting=time.perf_counter()
            with self.whisper_lock:
                timing('whisper_queue',waiting)
                started=time.perf_counter()
                result=subprocess.run([self.whisper_bin,'-m',self.whisper_model,'-f',str(path),'--output-txt'],capture_output=True,timeout=120)
                timing('whisper_process',started, status=result.returncode)
            if result.returncode:
                raise RuntimeError('Whisper.cpp failed. Check WHISPER_BIN and WHISPER_MODEL on the server.')
            text_path=Path(str(path)+'.txt')
            if not text_path.exists():
                raise RuntimeError('Whisper.cpp did not produce its transcript file.')
            return text_path.read_text().strip()

    def respond(self,messages):
        return ''.join(self.respond_chunks(messages))

    def respond_chunks(self,messages):
        started=time.perf_counter()
        think=os.environ.get('BLOSSOM_OLLAMA_THINK','false').lower() in ('1','true','yes')
        client=self.ollama.Client(timeout=120)
        response=client.chat(
            model=self.model,messages=messages,think=think,stream=True,
            keep_alive=os.environ.get('BLOSSOM_OLLAMA_KEEP_ALIVE','30m'))
        first=True
        final={}
        try:
            for chunk in response:
                final=chunk
                text=chunk.get('message',{}).get('content','')
                if text:
                    if first:
                        timing('ollama_first_text',started,model=self.model)
                        first=False
                    yield text
            metrics={}
            for key in ('load_duration','prompt_eval_duration','eval_duration','total_duration'):
                value=final.get(key)
                if value is not None:metrics[key+'_s']=f'{value/1e9:.3f}'
            for key in ('prompt_eval_count','eval_count'):
                if final.get(key) is not None:metrics[key]=final[key]
            if final.get('eval_duration') and final.get('eval_count'):
                metrics['tokens_per_second']=f"{final['eval_count']/(final['eval_duration']/1e9):.2f}"
            timing('ollama',started,model=self.model,think=think,**metrics)
        finally:
            close=getattr(response,'close',None)
            if close:close()

    def stream(self,text,voice):
        # Kokoro's shared pipeline is serialized; no session/voice globals are mutated.
        waiting=time.perf_counter()
        with self.tts_lock:
            timing('kokoro_queue',waiting)
            resolved=VOICE_NAMES.get(voice,voice)
            language='b' if resolved.startswith(('bf_','bm_')) else 'a' if resolved.startswith(('af_','am_')) else os.environ.get('KOKORO_LANG','a')
            if language not in self.tts_by_lang:
                self.tts_by_lang[language]=self.pipeline_factory(lang_code=language)
            generator=iter(self.tts_by_lang[language](text,voice=resolved))
            compute=0.0
            samples=0
            chunks=0
            while True:
                started=time.perf_counter()
                try:_,_,audio=next(generator)
                except StopIteration:
                    compute+=time.perf_counter()-started
                    break
                audio=self.np.clip(self.np.asarray(audio,dtype=self.np.float32),-1,1)
                pcm=(audio*32767).astype('<i2').tobytes()
                compute+=time.perf_counter()-started
                samples+=len(pcm)//2
                chunks+=1
                yield pcm
            print(f"[timing] worker={threading.current_thread().name} stage=kokoro_compute seconds={compute:.3f} audio_seconds={samples/24000:.3f} chunks={chunks}",flush=True)

class DialogueSession:
    def __init__(self,rid,ws,engine,settings,save_dir='transcripts',study_context=None):
        self.rid,self.ws,self.engine,self.settings=rid,ws,engine,settings
        self.study_context=study_context or (lambda:{})
        self.current_request=None
        self.completion=None
        self.history=[]
        self.topic='hello'
        self.send_lock=threading.Lock()
        self.state_lock=threading.Lock()
        self.jobs=queue.Queue(maxsize=1)
        self.closed=threading.Event()
        self.active=False
        self.current_kind=None
        self.playback_turn=None
        self.playback_done=threading.Event()
        self.recording=False
        self.phase='ready'
        self.error=None
        self.last_user=''
        self.last_assistant=''
        self.session_id=uuid.uuid4().hex
        self.save_dir=Path(save_dir)
        self.worker=threading.Thread(target=self.work,name='dialogue-'+rid,daemon=True)
        self.worker.start()

    def send_json(self,event):
        with self.send_lock:
            if not self.closed.is_set():self.ws.send(json.dumps(event))
    def send_audio(self,data):
        with self.send_lock:
            if not self.closed.is_set():self.ws.send(data)
    def snapshot(self):
        with self.state_lock:
            history=[dict(message) for message in list(self.history)]
            return dict(request_id=self.current_request,completion=self.completion,history=history,session_id=self.session_id,connected=not self.closed.is_set(),phase=self.phase,recording=self.recording,topic=self.topic,error=self.error,last_user=self.last_user,last_assistant=next((m['content'] for m in reversed(history) if m['role']=='assistant'),''))

    def submit(self,kind,payload=None):
        with self.state_lock:
            if self.closed.is_set():raise ValueError('Dialogue client is disconnected.')
            if self.active or self.recording:raise ValueError('Finish the current turn/recording first.')
            self.current_request=uuid.uuid4().hex
            self.active=True
            self.phase='queued'
            self.error=None
            self.jobs.put_nowait((kind,payload))
        return {'ok':True,'request_id':self.current_request,'message':'Speech request queued for '+self.rid+'.'}

    def control(self,action,topic=None,preview=None):
        if action=='audio':
            options=audio_preview_options(preview, self.settings())
            return self.submit('test', options)
        if action=='dialogue_start':
            if topic not in SYSTEM_PROMPTS:raise ValueError('Unknown dialogue topic.')
            return self.submit('intro',topic)
        with self.state_lock:
            if action=='record_stop':
                if not self.recording:raise ValueError('This robot is not recording.')
                self.send_json({'type':'stop_recording'})
                self.phase='uploading'
                return {'ok':True,'message':'Stopping this robot’s recording; waiting for its WAV upload.'}
            if self.active or self.recording:raise ValueError('Finish the current turn/recording first.')
            if action=='record_start':
                self.send_json({'type':'start_recording'})
                self.recording=True
                self.phase='recording'
            elif action=='dialogue_reset':
                self.archive()
                self.history=[]
                self.session_id=uuid.uuid4().hex
                self.last_user=self.last_assistant=''
                self.phase='ready'
                self.send_json({'type':'reset'})
            else:raise ValueError('Unknown dialogue control.')
        return {'ok':True,'message':'Command sent to '+self.rid+'.'}

    def receive_audio(self,data):
        with self.state_lock:
            if not self.recording or self.phase!='uploading':
                raise ValueError('Audio was not requested for this robot.')
            self.recording=False
            self.current_request=uuid.uuid4().hex
            self.active=True
            self.phase='queued'
            self.jobs.put_nowait(('audio',data))

    def recording_error(self,message):
        with self.state_lock:
            self.recording=False
            self.phase='ready'
            self.error=message

    def generated_sentences(self,messages):
        """Generate on a producer thread while this worker synthesizes ordered sentences."""
        pending=queue.Queue(maxsize=8)
        cancelled=threading.Event()
        result={}

        def put(item):
            while not cancelled.is_set() and not self.closed.is_set():
                try:
                    pending.put(item,timeout=.1)
                    return True
                except queue.Full:pass
            return False

        def produce():
            pieces=[]
            buffer=''
            source=None
            try:
                chunks=getattr(self.engine,'respond_chunks',None)
                source=iter(chunks(messages) if chunks else [self.engine.respond(messages)])
                for fragment in source:
                    if cancelled.is_set() or self.closed.is_set():break
                    pieces.append(fragment)
                    buffer+=fragment
                    while True:
                        # Wait for whitespace after punctuation, so decimal points are retained.
                        match=re.search(r'[.!?]["\'”’)]*(?:\s+)',buffer)
                        cut=match.end() if match else 0
                        if not cut and len(buffer)>240:
                            cut=buffer.rfind(' ',0,240)+1
                        if not cut:break
                        sentence,buffer=buffer[:cut].strip(),buffer[cut:]
                        if sentence and not put(('sentence',sentence)):return
                if cancelled.is_set() or self.closed.is_set():return
                if buffer.strip() and not put(('sentence',buffer.strip())):return
                if not ''.join(pieces).strip():
                    raise ValueError('Ollama returned an empty reply. Try again.')
                result['text']=''.join(pieces)
                put(('done',None))
            except Exception as exc:
                put(('error',exc))
            finally:
                if source is not None:
                    close=getattr(source,'close',None)
                    if close:close()

        producer=threading.Thread(target=produce,name=threading.current_thread().name+'-ollama',daemon=True)
        producer.start()
        try:
            while not self.closed.is_set():
                try:kind,value=pending.get(timeout=.1)
                except queue.Empty:continue
                if kind=='error':raise value
                if kind=='done':
                    self.last_assistant=result['text']
                    return
                yield value
        finally:
            cancelled.set()
            producer.join(timeout=.2)

    def playback_complete(self,turn_id):
        with self.state_lock:
            if self.playback_turn is not None and turn_id==self.playback_turn:
                self.playback_done.set()

    def work(self):
        while not self.closed.is_set():
            try:kind,payload=self.jobs.get(timeout=.3)
            except queue.Empty:continue
            self.current_kind=kind
            turn_started=time.perf_counter()
            first_audio=True
            sentences=None
            send_seconds=0.0
            audio_seconds=0.0
            turn_id=uuid.uuid4().hex[:8]
            print(f'[timing] robot={self.rid} turn={turn_id} kind={kind} started',flush=True)
            try:
                settings=dict(self.settings())
                system_prompt=SYSTEM_PROMPTS[self.topic]+ '\nYour name is '+json.dumps(settings.get('name','Blossom'))+'. Use this name when introducing yourself.'
                voice=settings.get('voice','default')
                if kind=='test':
                    options=audio_preview_options(payload, settings)
                    text=options['text']
                    sentences=re.findall(r'[^.!?]+[.!?]?',text)
                    self.last_assistant=text
                    voice=options['voice']
                    settings['volume']=options['volume']
                elif kind=='intro':
                    self.archive()
                    self.history=[]
                    self.session_id=uuid.uuid4().hex
                    self.topic=payload
                    system_prompt=SYSTEM_PROMPTS[self.topic]+'\nYour name is '+json.dumps(settings.get('name','Blossom'))+'. Use this name when introducing yourself.'
                    self.last_user=''
                    self.phase='thinking'
                    self.last_assistant=''
                    sentences=self.generated_sentences([{'role':'system','content':system_prompt},{'role':'user','content':OPENING_PROMPTS.get(self.topic,"Hi, let's start a conversation.")}])
                else:
                    self.phase='transcribing'
                    transcript=self.engine.transcribe(payload)
                    if not transcript:raise ValueError('No speech was transcribed. Try recording again.')
                    self.last_user=transcript
                    self.history.append({'role':'user','content':transcript})
                    self.phase='thinking'
                    self.last_assistant=''
                    sentences=self.generated_sentences([{'role':'system','content':system_prompt}]+list(self.history))
                for i,sentence in enumerate(sentences):
                    if self.closed.is_set():break
                    self.phase='speaking'
                    if kind!='test':self.last_assistant+=(' ' if self.last_assistant else '')+sentence.strip()
                    self.send_json({'type':'sentence','i':i,'text':sentence.strip(),'volume':settings.get('volume',75)})
                    for pcm in self.engine.stream(sentence.strip(),voice):
                        if self.closed.is_set():break
                        if first_audio:
                            timing('first_audio_ready',turn_started,robot=self.rid,turn=turn_id)
                            first_audio=False
                        audio_seconds+=len(pcm)/48000
                        send_started=time.perf_counter()
                        self.send_audio(pcm)
                        send_seconds+=time.perf_counter()-send_started
                self.playback_done.clear()
                self.playback_turn=turn_id
                self.phase='playing'
                self.send_json({'type':'end_turn','turn_id':turn_id})
                waiting=time.perf_counter()
                deadline=waiting+max(180,audio_seconds+60)
                while not self.playback_done.wait(.1):
                    if self.closed.is_set():raise RuntimeError('Robot disconnected before playback completed.')
                    if time.perf_counter()>deadline:raise RuntimeError('Robot did not confirm playback. Update dialogue_client.py on the Pi.')
                timing('playback_confirmed',turn_started,robot=self.rid,turn=turn_id,ack_wait_seconds=f'{time.perf_counter()-waiting:.3f}')
                if kind!='test' and not self.closed.is_set():
                    self.history.append({'role':'assistant','content':self.last_assistant})
                    self.archive()
            except Exception as e:
                logging.exception('Speech pipeline failed: robot=%s turn=%s stage=%s',self.rid,turn_id,self.phase)
                self.error=str(e) if isinstance(e,ValueError) else 'Speech pipeline failed. Check the server model paths/services.'
                try:
                    self.send_json({'type':'error','message':self.error})
                    self.send_json({'type':'end_turn'})
                except Exception:pass
            finally:
                if sentences is not None:
                    close=getattr(sentences,'close',None)
                    if close:close()
                timing('turn_total',turn_started,robot=self.rid,turn=turn_id,audio_send_seconds=f'{send_seconds:.3f}')
                with self.state_lock:
                    self.completion={'id':self.current_request,'status':'failed' if self.error else 'completed','error':self.error}
                    self.active=False
                    self.current_kind=None
                    self.playback_turn=None
                    self.phase='ready'

    def archive(self):
        if not self.history:return
        self.save_dir.mkdir(parents=True,exist_ok=True)
        # Atomic replacement of the current session log, separated by robot ID.
        path=self.save_dir/(self.rid+'_'+self.session_id+'.json')
        temp=path.with_suffix('.tmp')
        fd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
        with os.fdopen(fd,'w') as handle:
            json.dump(dict(robot_id=self.rid,session_id=self.session_id,updated_at=datetime.now().astimezone().isoformat(),topic=self.topic,settings=dict(self.settings()),study=self.study_context(),history=self.history),handle,ensure_ascii=False,indent=2)
        os.replace(temp,path)

    def close(self):
        self.closed.set()
        # Worker owns history/archiving. Avoid joining blocked model calls in a socket handler.
        self.recording=False
