"""Integration contracts for study settings and robot speech acknowledgements."""
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from client import Controller, DEFAULTS, validate_settings
from dialogue_client import DialogueIO
from speech import DialogueSession

class StudyIntegrationTests(unittest.TestCase):
    def test_named_robot_and_all_four_voices_survive_restart(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'settings.json'
            ctl=Controller(None,path,True)
            try:
                for voice in ('af_heart','bf_isabella','am_puck','bm_george'):
                    value={**DEFAULTS,'name':'Fern','voice':voice,'ear_color':[0,0,0]}
                    self.assertEqual(ctl.execute({'action':'settings','settings':value})['settings'],value)
            finally:ctl.close()
            restarted=Controller(None,path,True)
            try:self.assertEqual(restarted.settings,value)
            finally:restarted.close()
        self.assertEqual(validate_settings(DEFAULTS),DEFAULTS) # Existing settings files stay valid.
        for name in ('','x'*21,'bad\nname',42):
            with self.assertRaises(ValueError):validate_settings({**DEFAULTS,'name':name})

    def test_previews_preserve_preferences(self):
        with tempfile.TemporaryDirectory() as folder:
            ctl=Controller(None,Path(folder)/'settings.json',True)
            try:
                ctl.execute({'action':'settings','settings':{**DEFAULTS,'name':'Fern'}})
                before=dict(ctl.settings);disk=ctl.path.read_bytes()
                ctl.execute({'action':'movement_preview','expressiveness':85})
                ctl.execute({'action':'ears_blink'})
                self.assertEqual(ctl.settings,before);self.assertEqual(ctl.path.read_bytes(),disk)
                for bad in (-1,101,True,'85'):
                    with self.assertRaises(ValueError):ctl.execute({'action':'movement_preview','expressiveness':bad})
            finally:ctl.close()

    def test_hardware_movement_returns_to_home_after_failure(self):
        with tempfile.TemporaryDirectory() as folder:
            ctl=Controller(None,Path(folder)/'settings.json',True)
            try:
                hardware=Mock();hardware.config={'motors':{'base':{'home_deg':10}}}
                ctl.robot=hardware
                hardware.move.side_effect=[RuntimeError('motor failed'),None]
                with self.assertRaises(RuntimeError):ctl.execute({'action':'movement_preview','expressiveness':50})
                self.assertEqual(hardware.move.call_args.args[0],{'base':10})
                ctl.robot=None
            finally:ctl.close()

    def test_robot_drains_audio_before_acknowledgement(self):
        client=DialogueIO.__new__(DialogueIO)
        client.output_stream=Mock();stream=client.output_stream
        calls=[]
        stream.stop.side_effect=lambda:calls.append('drain')
        stream.close.side_effect=lambda:calls.append('close')
        client.send=lambda event:calls.append(event)
        client.set_phase=lambda phase:calls.append(phase)
        client.handle(json.dumps({'type':'end_turn','turn_id':'abc'}))
        self.assertEqual(calls,['drain','close',{'type':'playback_complete','turn_id':'abc'},'ready'])
        self.assertIsNone(client.output_stream)

    def test_study_topic_and_saved_name_reach_model(self):
        class Engine:
            prompts=[]
            def respond(self,messages):self.prompts.append(messages);return 'Hello!'
            def stream(self,text,voice):yield b'\0\0'
        class Socket:
            def send(self,message):pass
        with tempfile.TemporaryDirectory() as folder:
            engine=Engine();session=DialogueSession('r',Socket(),engine,lambda:{'name':'Fern','voice':'bf_isabella','volume':40},folder)
            # Simulate the real robot's completion acknowledgement.
            original=session.send_json
            def send(event):
                original(event)
                if event['type']=='end_turn' and event.get('turn_id'):session.playback_complete(event['turn_id'])
            session.send_json=send
            try:
                session.control('dialogue_start','checkin')
                import time
                deadline=time.monotonic()+2
                while session.active and time.monotonic()<deadline:time.sleep(.005)
                self.assertFalse(session.active)
                self.assertIsNone(session.error)
                prompt=engine.prompts[0][0]['content']
                self.assertIn('Fern',prompt);self.assertIn("day is going",prompt)
                saved=json.loads(next(Path(folder).glob('*.json')).read_text())
                self.assertEqual(saved['session_id'],session.session_id)
                self.assertEqual(saved['settings']['voice'],'bf_isabella')
                self.assertTrue(saved['updated_at'])
                self.assertEqual(saved['history'],session.history)
            finally:session.close();session.worker.join(1)

class StudySessionTests(unittest.TestCase):
    def setUp(self):
        from fleet import Fleet
        self.fleet=Fleet('a'*32,{'robot-'+str(i):str(i)*32 for i in range(1,4)})
    def start(self,rid,previews):
        return self.fleet.handle('POST','/api/study/sessions','a'*32,{'robot_id':rid,'participant_id':'P'+rid[-1],'session_id':'S1','previews':previews})[1]
    def test_three_independent_reservations_and_duplicate_guard(self):
        from fleet import APIError
        sessions=[self.start('robot-'+str(i),i%2==1) for i in range(1,4)]
        self.assertEqual(len({s['id'] for s in sessions}),3)
        self.assertEqual(self.fleet.study_context('robot-2')['participant_id'],'P2')
        with self.assertRaises(APIError) as err:self.start('robot-2',True)
        self.assertEqual(err.exception.status,409)
        with self.assertRaises(APIError):self.fleet.check_study('robot-1',sessions[1]['id'],{'action':'settings'})
        self.fleet.check_study('robot-1',sessions[0]['id'],{'action':'audio'})
        self.fleet.handle('POST','/api/study/sessions/'+sessions[1]['id']+'/end','a'*32,{})
        self.assertTrue(self.fleet.study_context('robot-1'));self.assertFalse(self.fleet.study_context('robot-2'))
        self.assertTrue(self.fleet.study_context('robot-3'))
    def test_no_previews_enforced_but_normal_settings_and_dialogue_allowed(self):
        from fleet import APIError
        study=self.start('robot-2',False)
        for action in ('audio','ears','ears_blink','movement_preview'):
            with self.assertRaises(APIError) as error:self.fleet.check_study('robot-2',study['id'],{'action':action})
            self.assertEqual(error.exception.status,403)
        for action in ('settings','dialogue_start','record_start','record_stop','home'):
            self.fleet.check_study('robot-2',study['id'],{'action':action})
        with self.assertRaises(APIError):self.fleet.check_study('robot-2','',{'action':'settings'})
    def test_start_validation_and_offline_session(self):
        from fleet import APIError
        for body in ({},{'robot_id':'robot-1','participant_id':'bad id','session_id':'S1','previews':True},{'robot_id':'robot-1','participant_id':'P1','session_id':'S1','previews':'no'}):
            with self.assertRaises(APIError):self.fleet.handle('POST','/api/study/sessions','a'*32,body)
        study=self.start('robot-1',False)
        self.assertEqual(self.fleet.handle('GET','/api/study/sessions/'+study['id'],'a'*32,None)[1],study)
        self.assertFalse(self.fleet.handle('GET','/api/robots','a'*32,None)[1][0]['online'])
    def test_speech_completion_id_only_finishes_after_matching_playback_ack(self):
        import time
        from speech import DialogueSession
        ended=threading.Event()
        class Engine:
            def stream(self,text,voice):yield b'\0\0'
        class Socket:
            def send(self,data):
                if isinstance(data,str) and json.loads(data)['type']=='end_turn':ended.set()
        with tempfile.TemporaryDirectory() as folder:
            session=DialogueSession('r',Socket(),Engine(),lambda:DEFAULTS,folder)
            try:
                submitted=session.control('audio',preview={'text':'Hi'})
                self.assertTrue(ended.wait(2))
                state=session.snapshot();self.assertEqual(state['phase'],'playing');self.assertIsNone(state['completion'])
                session.playback_complete('wrong-turn')
                self.assertFalse(session.playback_done.is_set())
                session.playback_complete(session.playback_turn)
                deadline=time.monotonic()+2
                while session.active and time.monotonic()<deadline:time.sleep(.005)
                self.assertEqual(session.snapshot()['completion'],{'id':submitted['request_id'],'status':'completed','error':None})
            finally:session.close();session.worker.join(1)


class ShutdownEarTests(unittest.TestCase):
    def test_shutdown_stops_animation_sets_black_and_preserves_saved_settings(self):
        with tempfile.TemporaryDirectory() as folder:
            ctl=Controller(None,Path(folder)/'settings.json',True)
            ctl.execute({'action':'settings','settings':{**DEFAULTS,'ear_color':[80,20,120]}})
            disk=ctl.path.read_bytes();settings=dict(ctl.settings)
            hardware=Mock();calls=[]
            hardware.ears.stop_animation.side_effect=lambda:calls.append('stop-animation')
            hardware.ears.set_color.side_effect=lambda color:calls.append(color)
            hardware.close.side_effect=lambda:calls.append('close')
            ctl.robot=hardware;ctl.close()
            self.assertEqual(calls,['stop-animation',(0,0,0),'close'])
            self.assertEqual(ctl.settings,settings);self.assertEqual(ctl.path.read_bytes(),disk)
    def test_shutdown_still_sets_black_when_animation_stop_fails(self):
        from client import turn_off_ear_lights
        hardware=Mock();hardware.ears.stop_animation.side_effect=RuntimeError('animation failed')
        turn_off_ear_lights(robot=hardware)
        hardware.set_ear_color.assert_called_once_with((0,0,0))
    def test_shutdown_closes_hardware_even_when_color_write_fails(self):
        with tempfile.TemporaryDirectory() as folder:
            ctl=Controller(None,Path(folder)/'settings.json',True)
            hardware=Mock();hardware.ears.set_color.side_effect=RuntimeError('hardware failed')
            ctl.robot=hardware;ctl.close();hardware.close.assert_called_once()
    def test_early_startup_strip_is_darkened(self):
        from client import turn_off_ear_lights
        ears=Mock();turn_off_ear_lights(ears=ears)
        ears.stop_animation.assert_called_once();ears.set_color.assert_called_once_with((0,0,0))

    def test_late_dialogue_cleanup_cannot_relight_ears_during_shutdown(self):
        from dialogue_client import DialogueIO
        with tempfile.TemporaryDirectory() as folder:
            ctl=Controller(None,Path(folder)/'settings.json',True)
            hardware=Mock();ctl.robot=hardware
            dialogue=DialogueIO.__new__(DialogueIO);dialogue.ctl=ctl
            try:
                ctl.stop.set();dialogue.set_phase('ready')
                hardware.set_ear_color.assert_not_called()
            finally:ctl.close()

    def test_shutdown_signal_clears_ears_without_waiting_for_motor_lock(self):
        with tempfile.TemporaryDirectory() as folder:
            event=threading.Event();ctl=Controller(None,Path(folder)/'settings.json',True,shutdown_event=event)
            hardware=Mock();lights=hardware.ears;cleared=threading.Event()
            lights.set_color.side_effect=lambda color:cleared.set()
            ctl.robot=hardware
            try:
                with ctl.lock:
                    event.set()
                    self.assertTrue(cleared.wait(1),'LED cleanup must not wait for motor/HTTP/audio cleanup')
                ctl.close();ctl.close();hardware.close.assert_called_once()
                lights.close.assert_called_once()
            finally:ctl.close()
    def test_signal_handler_requests_shutdown_without_raising(self):
        import signal
        from client import SHUTDOWN_REQUESTED,shutdown_requested
        try:
            SHUTDOWN_REQUESTED.clear();shutdown_requested(signal.SIGTERM,None)
            self.assertTrue(SHUTDOWN_REQUESTED.is_set())
        finally:SHUTDOWN_REQUESTED.clear()
    def test_pending_startup_strip_is_closed_on_shutdown(self):
        with tempfile.TemporaryDirectory() as folder:
            ctl=Controller(None,Path(folder)/'settings.json',True);lights=Mock();ctl._startup_ears=lights
            ctl.request_shutdown();ctl.close()
            lights.set_color.assert_called_once_with((0,0,0));lights.close.assert_called_once()
