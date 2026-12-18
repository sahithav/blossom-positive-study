"""Tests the original speech pipeline's orchestration using fake models/sockets."""
import io
import json
import sys
import tempfile
import threading
import time
import unittest
import wave
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from speech import DialogueSession,VOICE_NAMES,SpeechEngine
from unittest.mock import patch
from types import SimpleNamespace

class Socket:
    def __init__(self):self.messages=[]
    def send(self,m):self.messages.append(m)
class Engine:
    def __init__(self):self.prompts=[];self.voices=[];self.wavs=[]
    def transcribe(self,wav):self.wavs.append(wav);return 'My response'
    def respond(self,messages):self.prompts.append(messages);return 'Hello there.'
    def stream(self,text,voice):self.voices.append(voice);yield b'\0\0'*12

def wait_ready(s):
    for _ in range(200):
        if s.phase=='playing' and s.playback_turn:
            s.playback_complete(s.playback_turn)
        if not s.active:return
        time.sleep(.005)
    raise AssertionError('Speech worker did not finish')

class SpeechTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.engine=Engine()
        self.settings={'volume':25,'voice':'masculine'}
        self.ws=Socket()
        self.s=DialogueSession('robot-01',self.ws,self.engine,lambda:self.settings,self.temp.name)
    def tearDown(self):self.s.close();self.s.worker.join(1);self.temp.cleanup()
    def test_kokoro_voice_and_volume_sent_to_right_socket(self):
        self.s.control('audio');wait_ready(self.s)
        self.assertTrue(self.engine.voices)
        self.assertEqual(set(self.engine.voices),{'masculine'})
        messages=[json.loads(m) for m in self.ws.messages if isinstance(m,str)]
        self.assertEqual(messages[0]['type'],'sentence')
        self.assertEqual(messages[0]['volume'],25)
        self.assertTrue(any(isinstance(m,bytes) for m in self.ws.messages))
        self.assertEqual(messages[-1]['type'],'end_turn')
        self.assertEqual(self.s.history,[])  # Audio test doesn't enter conversation history.
    def test_full_whisper_ollama_kokoro_orchestration(self):
        self.s.control('dialogue_start','hello');wait_ready(self.s)
        self.s.control('record_start');self.s.control('record_stop')
        self.s.receive_audio(b'test-wav');wait_ready(self.s)
        self.assertEqual(self.engine.wavs,[b'test-wav'])
        self.assertEqual(self.s.history[-2],{'role':'user','content':'My response'})
        self.assertEqual(self.engine.prompts[-1][-1]['content'],'My response')
        logs=list(Path(self.temp.name).glob('robot-01_*.json'))
        self.assertEqual(len(logs),1)
        self.assertEqual(logs[0].stat().st_mode & 0o777,0o600)
    def test_two_sessions_keep_history_audio_and_voices_separate(self):
        ws2=Socket()
        other=DialogueSession('robot-02',ws2,self.engine,lambda:{'voice':'feminine','volume':90},self.temp.name)
        try:
            self.s.control('dialogue_start','hello');wait_ready(self.s)
            self.assertEqual(other.history,[])
            self.assertEqual(ws2.messages,[])
            other.control('audio');wait_ready(other)
            self.assertEqual(self.engine.voices[0],'masculine')
            self.assertEqual(set(self.engine.voices[1:]),{'feminine'})
            self.assertEqual(len(self.s.history),1)
            self.assertEqual(other.history,[])
        finally:other.close();other.worker.join(1)
    def test_reset_preserves_previous_log_instead_of_overwriting_it(self):
        self.s.control('dialogue_start','hello');wait_ready(self.s)
        self.s.control('dialogue_reset')
        self.s.control('dialogue_start','hello');wait_ready(self.s)
        self.assertEqual(len(list(Path(self.temp.name).glob('*.json'))),2)
    def test_unrequested_audio_rejected(self):
        with self.assertRaises(ValueError):self.s.receive_audio(b'unrequested')
    def test_busy_and_recording_guards(self):
        self.s.control('record_start')
        with self.assertRaises(ValueError):self.s.control('audio')
        with self.assertRaises(ValueError):self.s.control('dialogue_reset')
        self.s.recording_error('No mic')
        self.assertFalse(self.s.recording)
    def test_closed_session_rejects_jobs(self):
        self.s.close()
        with self.assertRaises(ValueError):self.s.control('audio')

    def test_whisper_command_and_unique_tempfile_cleanup(self):
        buf=io.BytesIO()
        with wave.open(buf,'wb') as wav:
            wav.setnchannels(1);wav.setsampwidth(2);wav.setframerate(16000);wav.writeframes(b'\0\0'*160)
        engine=SpeechEngine.__new__(SpeechEngine)
        engine.whisper_lock=threading.Lock()
        engine.whisper_bin='/test/whisper-cli'
        engine.whisper_model='/test/model.bin'
        captured=[]
        def run(cmd,**kwargs):
            captured.append(cmd)
            wav_path=Path(cmd[cmd.index('-f')+1])
            Path(str(wav_path)+'.txt').write_text('Recognized response')
            return SimpleNamespace(returncode=0)
        with patch('speech.subprocess.run',side_effect=run):
            self.assertEqual(engine.transcribe(buf.getvalue()),'Recognized response')
        self.assertEqual(captured[0][:3],['/test/whisper-cli','-m','/test/model.bin'])
        self.assertIn('--output-txt',captured[0])
        self.assertFalse(Path(captured[0][4]).exists())
    def test_original_client_pcm_and_recording_protocol(self):
        from dialogue_client import DialogueIO
        from client import Controller
        ctl=Controller(None,Path(self.temp.name)/'settings.json',True)
        io_client=DialogueIO.__new__(DialogueIO)
        io_client.ctl=ctl
        io_client.record_lock=threading.RLock()
        io_client.send_lock=threading.Lock()
        io_client.input_stream=None
        io_client.output_stream=None
        io_client.recording=False
        io_client.frames=[]
        io_client.volume=75
        uploads=[]
        class FakeWebsocket:
            def send_binary(self,data):uploads.append(data)
        io_client.ws=FakeWebsocket()
        try:
            io_client.handle(json.dumps({'type':'start_recording'}))
            self.assertEqual(ctl.dialogue_phase,'recording')
            io_client.handle(json.dumps({'type':'stop_recording'}))
            self.assertEqual(len(uploads),1)
            with wave.open(io.BytesIO(uploads[0]),'rb') as wav:
                self.assertEqual((wav.getnchannels(),wav.getframerate(),wav.getsampwidth()),(1,16000,2))
            io_client.handle(json.dumps({'type':'sentence','text':'Hi','volume':25}))
            self.assertEqual(io_client.volume,25)
            self.assertEqual(ctl.dialogue_phase,'speaking')
            io_client.handle(b'\0\0')
            io_client.handle(json.dumps({'type':'end_turn'}))
            self.assertEqual(ctl.dialogue_phase,'ready')
        finally:ctl.close()

    def test_voice_defaults_match_original_kokoro(self):
        self.assertEqual(VOICE_NAMES['default'],'af_heart')

if __name__=='__main__':unittest.main()
