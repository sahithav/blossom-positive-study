"""Motion plans use the application's motor names, configured homes and windows."""
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from client import Controller,DEFAULTS,load_robot_config
from motion import targets,touch_frames,touch_side,autonomous_frames,preview_frames

class MotionTests(unittest.TestCase):
    def setUp(self):
        config,_=load_robot_config(Path(__file__).resolve().parents[1]/'blossom_config/config.py')
        self.motors=config['motors']
    def test_four_legacy_touch_directions_and_ear_home(self):
        self.assertEqual(touch_frames(self.motors,'left')[0][0]['tower_3'],-75)
        self.assertEqual(touch_frames(self.motors,'right')[0][0]['tower_2'],-75)
        self.assertEqual(touch_frames(self.motors,'front')[0][0]['tower_1'],-75)
        back=touch_frames(self.motors,'back')
        self.assertEqual(back[0][0]['tower_1'],60)
        self.assertEqual(back[0][0]['ears'],117)
        self.assertEqual(back[-1][0]['ears'],97)
    def test_targets_use_named_motor_windows_and_skip_absent_motors(self):
        self.assertEqual(targets(self.motors,{'ears':-200,'tower_2':100,'missing':50}),{'ears':70,'tower_2':5})
    def test_movement_levels_swivel_increasingly(self):
        angles=[autonomous_frames(self.motors,x,'speaking',False)[0][0]['base'] for x in (15,50,85)]
        self.assertTrue(2<angles[0]<angles[1]<angles[2])
        self.assertLess(autonomous_frames(self.motors,50,'speaking',False,1)[0][0]['base'],0)
    def test_preview_swivels_both_ways_and_returns_home(self):
        for level in (15,50,85):
            frames=preview_frames(self.motors,level)
            home=self.motors['base']['home_deg']
            self.assertGreater(frames[0][0]['base'],home)
            self.assertLess(frames[1][0]['base'],home)
            for name,value in frames[-1][0].items():
                self.assertEqual(value,self.motors[name]['home_deg'])
            for positions,_ in frames:
                for name,value in positions.items():
                    low,high=self.motors[name]['angle_limit']
                    self.assertTrue(low<=value<=high)
        self.assertEqual(preview_frames(self.motors,0),[])
        with self.assertRaises(ValueError):preview_frames({},50)

    def test_idle_toggle_controls_ready_listening_and_thinking(self):
        for phase in ('ready','recording','thinking'):
            self.assertEqual(autonomous_frames(self.motors,50,phase,False),[])
            self.assertTrue(autonomous_frames(self.motors,50,phase,True))
        self.assertTrue(autonomous_frames(self.motors,50,'speaking',False))
        self.assertEqual(autonomous_frames(self.motors,0,'speaking',True),[])
    def test_listening_moves_more_gently_than_speaking(self):
        speech=autonomous_frames(self.motors,85,'speaking',True)
        listening=autonomous_frames(self.motors,85,'recording',True)
        self.assertLess(abs(listening[0][0]['base']),abs(speech[0][0]['base']))
        self.assertGreater(listening[0][1],speech[0][1])
    def test_all_frames_return_to_home_and_stay_in_bounds(self):
        for phase in ('speaking','recording','ready'):
            for level in (15,50,85):
                frames=autonomous_frames(self.motors,level,phase,True)
                for frame,_ in frames:
                    for name,value in frame.items():
                        low,high=self.motors[name]['angle_limit'];self.assertTrue(low<=value<=high)
                for name,value in frames[-1][0].items():self.assertEqual(value,self.motors[name]['home_deg'])
    def test_body_labels_and_explicit_electrode_mapping(self):
        for side in ('left','right','front','back'):
            self.assertEqual(touch_side('body_'+side),side)
        self.assertEqual(touch_side('belly'),'front')
        self.assertEqual(touch_side('wire',2,{'2':'left'}),'left')
        self.assertIsNone(touch_side('head',2,{}))
    def test_touch_callback_enqueues_reaction_without_doing_motor_io(self):
        with tempfile.TemporaryDirectory() as folder:
            ctl=Controller(None,Path(folder)/'settings.json',True)
            try:
                ctl.stop.set();ctl.worker.join(1);ctl.stop.clear()
                ctl.settings={**DEFAULTS,'touch':True}
                ctl.on_touch(SimpleNamespace(event='touched',label='body_left',electrode=0))
                self.assertEqual(ctl.motion_events.get_nowait(),'left')
                ctl.on_touch(SimpleNamespace(event='released',label='body_left',electrode=0))
                self.assertTrue(ctl.motion_events.empty())
            finally:ctl.close()
    def test_default_ears_are_white(self):self.assertEqual(DEFAULTS['ear_color'],[255,255,255])
