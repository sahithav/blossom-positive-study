"""Original WAV upload / PCM playback protocol, sharing the setup client's robot owner."""
import io
import json
import threading
import time
from urllib.parse import urlsplit, urlunsplit

class DialogueIO:
    def __init__(self,controller,server,rid,token,mic=None,speaker=None):
        from websocket import create_connection
        self.connect=create_connection
        self.ctl=controller
        p=urlsplit(server)
        self.url=urlunsplit(('wss' if p.scheme=='https' else 'ws',p.netloc,p.path.rstrip('/')+'/dialogue_ws/'+rid,'',''))
        self.token=token
        self.mic,self.speaker=mic,speaker
        self.stop=threading.Event()
        self.send_lock=threading.Lock()
        self.record_lock=threading.RLock()
        self.ws=None
        self.input_stream=None
        self.output_stream=None
        self.frames=[]
        self.samples=0
        self.recording=False
        self.limit_hit=False
        self.volume=75
        self.thread=threading.Thread(target=self.run,daemon=True)
        self.thread.start()

    def send(self,event=None,audio=None):
        with self.send_lock:
            if self.ws is None:raise RuntimeError('Dialogue socket is disconnected.')
            if audio is not None:self.ws.send_binary(audio)
            else:self.ws.send(json.dumps(event))

    def set_phase(self,phase):
        self.ctl.dialogue_phase=phase
        if self.ctl.stop.is_set():return
        with self.ctl.ear_lock:
            if self.ctl.stop.is_set():return
            if self.ctl.robot and self.ctl.robot.ears:
                self.ctl.robot.set_ear_color((0,100,0) if phase=='recording' else tuple(self.ctl.settings['ear_color']))

    def start_recording(self):
        with self.record_lock:
            if self.recording:return
            if self.ctl.simulate:
                self.recording=True
                self.set_phase('recording')
                return
            import sounddevice as sd
            self.frames=[]
            self.samples=0
            self.limit_hit=False
            self.set_phase('recording')
            def callback(indata,count,timing,status):
                if self.samples+len(indata)>16000*120:
                    if not self.limit_hit:
                        self.limit_hit=True
                        threading.Thread(target=self.recording_failed,daemon=True).start()
                    return
                self.frames.append(indata.copy())
                self.samples+=len(indata)
            self.input_stream=sd.InputStream(samplerate=16000,channels=1,dtype='float32',device=self.mic,callback=callback)
            self.input_stream.start()
            self.recording=True

    def abort_recording(self):
        with self.record_lock:
            self.recording=False
            if self.input_stream:
                try:self.input_stream.stop()
                finally:
                    self.input_stream.close()
                    self.input_stream=None
            self.frames=[]

    def recording_failed(self):
        try:
            self.abort_recording()
            self.set_phase('ready')
            self.send({'type':'recording_error'})
        except Exception:pass

    def stop_recording(self):
        import wave
        with self.record_lock:
            if not self.recording:return
            if self.input_stream:
                self.input_stream.stop()
                self.input_stream.close()
                self.input_stream=None
            self.recording=False
            if self.ctl.simulate:
                pcm=b'\0\0'*16000
            else:
                import numpy as np
                if not self.frames:
                    self.recording_failed();return
                audio=np.concatenate(self.frames,axis=0)
                pcm=(np.clip(audio,-1,1)*32767).astype('<i2').tobytes()
            self.frames=[]
            self.set_phase('thinking')
            buf=io.BytesIO()
            with wave.open(buf,'wb') as wav:
                wav.setnchannels(1);wav.setsampwidth(2);wav.setframerate(16000);wav.writeframes(pcm)
            self.send(audio=buf.getvalue())

    def playback(self,pcm):
        if self.ctl.simulate:return
        import numpy as np
        import sounddevice as sd
        if self.output_stream is None:
            self.output_stream=sd.RawOutputStream(samplerate=24000,channels=1,dtype='int16',device=self.speaker)
            self.output_stream.start()
        if len(pcm)%2:raise ValueError('Invalid PCM audio frame.')
        samples=np.frombuffer(pcm,dtype='<i2').astype(np.float32)
        samples=(samples*(self.volume/100)).clip(-32768,32767).astype('<i2')
        self.output_stream.write(samples.tobytes())

    def handle(self,msg):
        if isinstance(msg,bytes):self.playback(msg);return
        event=json.loads(msg)
        kind=event.get('type')
        if kind=='start_recording':
            try:self.start_recording()
            except Exception:self.recording_failed()
        elif kind=='stop_recording':
            try:self.stop_recording()
            except Exception:self.recording_failed()
        elif kind=='sentence':
            self.volume=max(0,min(100,event.get('volume',self.ctl.settings['volume'])))
            self.set_phase('speaking')
        elif kind in ('end_turn','reset','preferences_set'):
            if kind=='end_turn':
                # Drain PortAudio's queued frames before acknowledging playback.
                if self.output_stream:
                    self.output_stream.stop()
                    self.output_stream.close()
                    self.output_stream=None
                if event.get('turn_id'):
                    self.send({'type':'playback_complete','turn_id':event['turn_id']})
            self.set_phase('ready')
        elif kind=='error':
            self.ctl.error=event.get('message','Dialogue error')
            self.set_phase('ready')

    def run(self):
        while not self.stop.is_set():
            try:
                self.ws=self.connect(self.url,header=['Authorization: Bearer '+self.token],timeout=10)
                self.ws.settimeout(None)
                self.ctl.dialogue_connected=True
                while not self.stop.is_set():
                    msg=self.ws.recv()
                    if msg is None or msg=='':break
                    self.handle(msg)
            except Exception:
                if not self.stop.is_set():print('Dialogue connection unavailable; reconnecting.',flush=True)
            finally:
                self.ctl.dialogue_connected=False
                self.abort_recording()
                self.set_phase('ready')
                if self.ws:
                    try:self.ws.close()
                    except Exception:pass
                    self.ws=None
            self.stop.wait(3)

    def close(self):
        self.stop.set()
        if self.ws:
            try:self.ws.close()
            except Exception:pass
        self.thread.join(timeout=5)
        self.abort_recording()
        if self.output_stream:
            self.output_stream.stop()
            self.output_stream.close()
