import copy
import io
import json
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from client import Controller,DEFAULTS
from speech import DialogueSession,audio_preview_options
import wifi_helper

class Socket:
    def __init__(self):self.messages=[]
    def send(self,message):self.messages.append(message)
class Engine:
    def __init__(self):self.calls=[]
    def stream(self,text,voice):self.calls.append((text,voice));yield b'\0\0'*24

def wait(session):
    for _ in range(200):
        if session.phase=='playing' and session.playback_turn:
            session.playback_complete(session.playback_turn)
        if not session.active:return
        time.sleep(.005)
    raise AssertionError('Preview did not finish')

class DashboardUpdates(unittest.TestCase):
    def test_preview_overrides_unsaved_values_without_modifying_preferences_or_history(self):
        saved={'voice':'default','volume':75}
        before=copy.deepcopy(saved)
        engine=Engine();ws=Socket()
        with tempfile.TemporaryDirectory() as folder:
            session=DialogueSession('robot-01',ws,engine,lambda:saved,folder)
            try:
                session.control('audio',preview={'text':'This is my own phrase!','voice':'af_nicole','volume':23})
                wait(session)
                self.assertIsNone(session.error)
                self.assertEqual(engine.calls,[('This is my own phrase!','af_nicole')])
                sentence=next(json.loads(m) for m in ws.messages if isinstance(m,str) and json.loads(m)['type']=='sentence')
                self.assertEqual(sentence['volume'],23)
                self.assertEqual(saved,before)
                self.assertEqual(session.history,[])
                self.assertEqual(list(Path(folder).iterdir()),[])
            finally:session.close();session.worker.join(1)
    def test_preview_validation_and_silence(self):
        saved={'voice':'default','volume':75}
        self.assertEqual(audio_preview_options({'volume':0},saved)['volume'],0)
        for bad in [{'text':' '},{'volume':True},{'volume':101},{'voice':'../../file.pt'},[],{'text':'x'*1001}]:
            with self.subTest(bad=bad),self.assertRaises(ValueError):audio_preview_options(bad,saved)
    def test_direct_ear_color_only_changes_color_and_persists(self):
        with tempfile.TemporaryDirectory() as folder,redirect_stdout(io.StringIO()):
            path=Path(folder)/'settings.json'
            c=Controller(None,path,True)
            try:
                before=copy.deepcopy(c.settings)
                result=c.execute({'action':'ears','ear_color':[10,20,30]})
                self.assertEqual(result['settings'],{**before,'ear_color':[10,20,30]})
                self.assertEqual(json.loads(path.read_text()),result['settings'])
                with self.assertRaises(ValueError):c.execute({'action':'ears','ear_color':[256,0,0]})
                self.assertEqual(c.settings['ear_color'],[10,20,30])
            finally:c.close()
    def test_password_input_not_restricted_or_trimmed_and_control_characters_escaped(self):
        for password in ['x','','é! 漢字',' x\\y;z=#%$ ', 'line\n[wifi]\r\tvalue','a'*100]:
            with self.subTest(password=password),tempfile.TemporaryDirectory() as folder:
                with patch.object(wifi_helper,'DIRECTORY',Path(folder)),patch.object(wifi_helper,'run',return_value=''):
                    result=wifi_helper.execute({'action':'wifi_add','ssid':'Home','password':password})
                text=next(Path(folder).glob('*.nmconnection')).read_text()
                self.assertIn('psk='+wifi_helper.escape(password)+'\n',text)
                self.assertEqual(text.count('[wifi]\n'),1)
                self.assertNotIn('password',result)
    def test_open_network_omits_security_and_secret(self):
        with tempfile.TemporaryDirectory() as folder:
            with patch.object(wifi_helper,'DIRECTORY',Path(folder)),patch.object(wifi_helper,'run',return_value=''):
                wifi_helper.execute({'action':'wifi_add','ssid':'Public','security':'open','password':'ignored-secret'})
            text=next(Path(folder).glob('*.nmconnection')).read_text()
            self.assertNotIn('[wifi-security]',text)
            self.assertNotIn('psk=',text)
            self.assertNotIn('ignored-secret',text)
    def test_sae_and_nul_validation(self):
        with tempfile.TemporaryDirectory() as folder:
            with patch.object(wifi_helper,'DIRECTORY',Path(folder)),patch.object(wifi_helper,'run',return_value=''):
                wifi_helper.execute({'action':'wifi_add','ssid':'Home','security':'sae','password':'short'})
                with self.assertRaises(ValueError):wifi_helper.execute({'action':'wifi_add','ssid':'Home','password':'bad\0value'})
            self.assertIn('key-mgmt=sae',next(Path(folder).glob('*.nmconnection')).read_text())
    def test_networkmanager_rejection_removes_bad_profile_without_leaking_secret(self):
        with tempfile.TemporaryDirectory() as folder:
            with patch.object(wifi_helper,'DIRECTORY',Path(folder)),patch.object(wifi_helper,'run',side_effect=ValueError('NetworkManager rejected the request.')):
                with self.assertRaisesRegex(ValueError,'NetworkManager rejected'):
                    wifi_helper.execute({'action':'wifi_add','ssid':'Home','password':'my-secret'})
            self.assertEqual(list(Path(folder).iterdir()),[])

if __name__=='__main__':unittest.main()
