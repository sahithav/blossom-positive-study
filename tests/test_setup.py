import json
import sys
import threading
import time
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from fleet import Fleet, APIError, Server
from client import Controller, DEFAULTS, validate_settings
import wifi_helper
from urllib.request import Request,urlopen
from urllib.error import HTTPError

ADMIN='a'*32
TOKENS={'robot-01':'b'*32,'robot-02':'c'*32}

class SetupTests(unittest.TestCase):
    def setUp(self):
        self.fleet=Fleet(ADMIN,TOKENS)
        self.temp=tempfile.TemporaryDirectory()
        self.path=Path(self.temp.name)
    def tearDown(self):self.temp.cleanup()
    def register(self,rid):self.fleet.states[rid]['seen']=time.monotonic()
    def test_authentication(self):
        for token in ('',TOKENS['robot-01']):
            with self.assertRaises(APIError) as err:self.fleet.handle('GET','/api/robots',token,None)
            self.assertEqual(err.exception.status,401)
        with self.assertRaises(APIError):self.fleet.handle('POST','/robot/robot-02/poll',TOKENS['robot-01'],{})
        self.assertEqual(self.fleet.handle('GET','/api/robots',ADMIN,None)[0],200)
    def test_two_robot_isolation_and_acknowledgements(self):
        outputs={}
        def submit(rid,color):
            outputs[rid]=self.fleet.handle('POST','/api/robots/'+rid+'/commands',ADMIN,{'id':'malicious-overwrite','action':'settings','settings':{**DEFAULTS,'ear_color':color}})
        pairs=[('robot-01',[1,2,3]),('robot-02',[9,8,7])]
        for rid,_ in pairs:self.register(rid)
        threads=[threading.Thread(target=submit,args=pair) for pair in pairs]
        for t in threads:t.start()
        for rid,color in pairs:
            _,cmd=self.fleet.handle('POST','/robot/'+rid+'/poll',TOKENS[rid],{})
            self.assertEqual(cmd['settings']['ear_color'],color)
            self.assertNotEqual(cmd['id'],'malicious-overwrite')
            with self.assertRaises(APIError):self.fleet.handle('POST','/robot/robot-02/results/'+cmd['id'],TOKENS['robot-01'],{'ok':True})
            self.fleet.handle('POST','/robot/'+rid+'/results/'+cmd['id'],TOKENS[rid],{'ok':True,'settings':cmd['settings']})
        for t in threads:t.join(2)
        self.assertEqual(len(outputs),2)
        for rid,color in pairs:
            self.assertEqual(outputs[rid][0],200)
            self.assertEqual(outputs[rid][1]['settings']['ear_color'],color)
    def test_busy_and_offline(self):
        with self.assertRaises(APIError) as err:self.fleet.handle('POST','/api/robots/robot-01/commands',ADMIN,{'action':'home'})
        self.assertEqual(err.exception.status,409)
        self.register('robot-01')
        self.fleet.states['robot-01']['pending']['existing']={}
        with self.assertRaises(APIError) as err:self.fleet.handle('POST','/api/robots/robot-01/commands',ADMIN,{'action':'home'})
        self.assertEqual(err.exception.status,409)
    def test_settings_persistence_and_isolation(self):
        a=Controller(None,self.path/'a.json',True)
        b=Controller(None,self.path/'b.json',True)
        s={**DEFAULTS,'volume':12,'ear_color':[20,30,40]}
        try:
            a.execute({'action':'settings','settings':s})
            self.assertEqual(a.settings,s)
            self.assertEqual(b.settings,DEFAULTS)
            self.assertEqual(json.loads((self.path/'a.json').read_text()),s)
            self.assertEqual((self.path/'a.json').stat().st_mode & 0o777,0o600)
        finally:a.close();b.close()
        c=Controller(None,self.path/'a.json',True)
        try:self.assertEqual(c.settings['volume'],12)
        finally:c.close()
    def test_validation(self):
        for change in [{'volume':101},{'idle':'yes'},{'ear_color':[True,0,0]},{'voice':'bad'}]:
            with self.subTest(change=change),self.assertRaises(ValueError):validate_settings({**DEFAULTS,**change})
    def test_wifi_file_permissions_escaping_no_activation(self):
        calls=[]
        with patch.object(wifi_helper,'DIRECTORY',self.path),patch.object(wifi_helper,'run',lambda *a:calls.append(a) or ''):
            result=wifi_helper.execute({'action':'wifi_add','ssid':' My Home Network ','nickname':'Participant 1','password':'pass word\\ok'})
        files=list(self.path.glob('*.nmconnection'))
        self.assertEqual(len(files),1)
        self.assertEqual(files[0].stat().st_mode & 0o777,0o600)
        text=files[0].read_text()
        self.assertIn('ssid=\\sMy\\sHome\\sNetwork\\s',text)
        self.assertIn('psk=pass\\sword\\\\ok',text)
        self.assertEqual(calls,[('connection','load',str(files[0]))])
        self.assertNotIn('password',json.dumps(result))
    def test_wifi_rejects_config_injection(self):
        with patch.object(wifi_helper,'DIRECTORY',self.path),self.assertRaises(ValueError):wifi_helper.execute({'action':'wifi_add','ssid':'a\n[connection]','password':'abcdefgh'})
        self.assertFalse(list(self.path.iterdir()))
    def test_wifi_failed_load_removes_profile(self):
        with patch.object(wifi_helper,'DIRECTORY',self.path),patch.object(wifi_helper,'run',side_effect=ValueError('rejected')):
            with self.assertRaises(ValueError):wifi_helper.execute({'action':'wifi_add','ssid':'Home','password':'abcdefgh'})
        self.assertFalse(list(self.path.iterdir()))
    def test_escaped_nmcli_fields(self):
        self.assertEqual(wifi_helper.fields(r'Home\: Lab:uuid:802-11-wireless:wlan0'),['Home: Lab','uuid','802-11-wireless','wlan0'])
    def test_http_transport_static_auth_and_bad_body(self):
        s=Server(('127.0.0.1',0),self.fleet)
        thread=threading.Thread(target=s.serve_forever,daemon=True);thread.start()
        base='http://127.0.0.1:'+str(s.server_port)
        try:
            with urlopen(base) as r:
                self.assertIn(b'Blossom Setup Study',r.read())
                self.assertIn("frame-ancestors 'none'",r.headers['Content-Security-Policy'])
            with self.assertRaises(HTTPError) as e:urlopen(base+'/api/robots')
            self.assertEqual(e.exception.code,401)
            with urlopen(Request(base+'/api/robots',headers={'Authorization':'Bearer '+ADMIN})) as r:self.assertEqual(len(json.load(r)),2)
            with self.assertRaises(HTTPError) as e:urlopen(Request(base+'/robot/robot-01/poll',data=b'bad',headers={'Authorization':'Bearer '+TOKENS['robot-01'],'Content-Type':'application/json'}))
            self.assertEqual(e.exception.code,400)
        finally:s.shutdown();s.server_close();thread.join(2)

if __name__=='__main__':unittest.main()
