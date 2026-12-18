"""Run one client per robot. No inbound robot port required."""
import argparse
from datetime import datetime
import json
import os
import queue
import runpy
import socket
import signal
import subprocess
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
from motion import autonomous_frames, preview_frames, touch_frames, touch_side

DEFAULTS = dict(volume=75, voice='default', expressiveness=50, ear_color=[255,255,255], touch=False, idle=False)
SHUTDOWN_REQUESTED=threading.Event()

VOICES = {'default','feminine','masculine','af_heart','bf_isabella','am_puck','bm_george','bf_emma','am_michael'}

def log_event(section, message):
    """Print a timestamped event; never print raw request dictionaries."""
    text = str(message)
    for variable in ("BLOSSOM_ROBOT_TOKEN", "TS_AUTHKEY"):
        secret = os.environ.get(variable)
        if secret:
            text = text.replace(secret, "[REDACTED]")
    print(f"[{datetime.now().astimezone():%H:%M:%S}] [{section}] {text}", flush=True)


def turn_off_ear_lights(robot=None, ears=None):
    """Darken hardware without changing the saved participant preferences."""
    lights=ears if ears is not None else getattr(robot,'ears',None)
    if lights is None:return
    try:lights.stop_animation()
    except Exception as exc:log_event('ears','Could not stop animation during shutdown ('+type(exc).__name__+').')
    try:
        if robot is not None:robot.set_ear_color((0,0,0))
        else:lights.set_color((0,0,0))
        log_event('ears','Shutdown color set to RGB(0, 0, 0).')
    except Exception as exc:log_event('ears','Could not turn off lights during shutdown ('+type(exc).__name__+').')


def shutdown_requested(signum, frame):
    # Never interrupt a Dynamixel SDK transaction with an asynchronous exception.
    SHUTDOWN_REQUESTED.set()


def outbound_ip(host, port):
    """Ask the OS for the source address without opening a TCP/TLS connection.

    Connecting a UDP socket chooses a route but sends no application packet.
    Support IPv4 and IPv6 and fall back to unknown if no route is available.
    """
    try:
        addresses = socket.getaddrinfo(host, port, type=socket.SOCK_DGRAM)
    except OSError:
        return "unknown"
    for family, kind, protocol, _, address in addresses:
        try:
            with socket.socket(family, kind, protocol) as route:
                route.connect(address)
                return route.getsockname()[0]
        except OSError:
            continue
    return "unknown"


def settings_summary(settings):
    return (
        f"volume={settings['volume']}%, voice={settings['voice']}, "
        f"expressiveness={settings['expressiveness']}%, "
        f"ears=RGB{tuple(settings['ear_color'])}, "
        f"touch={'on' if settings['touch'] else 'off'}, "
        f"idle={'on' if settings['idle'] else 'off'}"
    )


COMMAND_NAMES = {
    "settings": "apply robot settings",
    "ears": "set ear light color",
    "audio": "test audio",
    "movement_preview": "preview movement",
    "ears_blink": "blink ear lights",
    "home": "stop idle movement and go home",
    "calibrate_touch": "calibrate touch",
    "wifi_list": "list saved Wi-Fi networks",
    "wifi_scan": "scan nearby Wi-Fi networks",
    "wifi_add": "save Wi-Fi profile (password hidden)",
    "wifi_connect": "switch Wi-Fi connection",
}


def make_dialogue_client(controller, server, rid, token, mic, speaker):
    """Add event tracing without requiring a replacement dialogue_client.py."""
    from dialogue_client import DialogueIO

    class TracedDialogueIO(DialogueIO):
        def __init__(self, *args, **kwargs):
            self._received_audio_bytes = 0
            self._received_audio_chunks = 0
            log_event("dialogue", "Opening speech connection to the server.")
            super().__init__(*args, **kwargs)

        def send(self, event=None, audio=None):
            super().send(event=event, audio=audio)
            if audio is not None:
                log_event("recording", f"Uploaded WAV: {len(audio):,} bytes; waiting for Whisper/Ollama/Kokoro.")
            elif event and event.get("type") == "recording_error":
                log_event("recording", "Reported recording failure to the server; check microphone/device settings.")

        def start_recording(self):
            was_recording = self.recording
            try:
                super().start_recording()
            except Exception as exc:
                log_event("recording", f"Microphone startup failed ({type(exc).__name__}); check the selected input device.")
                raise
            if self.recording and not was_recording:
                log_event("recording", "Microphone recording started" + (" (simulation)." if self.ctl.simulate else "."))

        def stop_recording(self):
            if self.recording:
                log_event("recording", "Stopping microphone recording and preparing WAV upload.")
            super().stop_recording()

        def playback(self, pcm):
            try:
                super().playback(pcm)
            except Exception as exc:
                log_event("audio", f"Playback failed ({type(exc).__name__}); check the selected output device.")
                raise

        def handle(self, message):
            if isinstance(message, bytes):
                first_chunk = self._received_audio_chunks == 0
                super().handle(message)
                self._received_audio_bytes += len(message)
                self._received_audio_chunks += 1
                if first_chunk:
                    log_event("audio", "First PCM chunk received; " + ("playback simulated." if self.ctl.simulate else "playing through robot speaker."))
                return

            event = json.loads(message)
            kind = event.get("type")
            if kind == "start_recording":
                log_event("website", "Received: start recording.")
            elif kind == "stop_recording":
                log_event("website", "Received: stop recording and send response.")
            elif kind == "sentence":
                text = json.dumps(str(event.get("text", "")), ensure_ascii=False)
                log_event("speech", "Blossom: " + text)
            elif kind == "reset":
                log_event("website", "Received: reset conversation.")
            elif kind == "preferences_set":
                log_event("dialogue", "Connected; server confirmed this robot's dialogue session.")
            elif kind == "error":
                text = json.dumps(str(event.get("message", "Dialogue error")), ensure_ascii=False)
                log_event("dialogue", "Server reported an error: " + text)
            elif kind != "end_turn":
                log_event("dialogue", "Received an unrecognized control event.")

            super().handle(message)
            if kind == "end_turn":
                duration = self._received_audio_bytes / (24000 * 2)
                log_event("audio", f"Turn complete: {self._received_audio_chunks} PCM chunks, {duration:.1f}s of audio received; ready for the next command.")
            if kind in ("end_turn", "reset", "preferences_set"):
                self._received_audio_bytes = 0
                self._received_audio_chunks = 0

    return TracedDialogueIO(controller, server, rid, token, mic=mic, speaker=speaker)


def validate_settings(d):
    if not isinstance(d,dict) or set(d) not in (set(DEFAULTS), set(DEFAULTS)|{'name'}):
        raise ValueError('Submit a complete settings object.')
    if 'name' in d and (not isinstance(d['name'],str) or not 1<=len(d['name'].strip())<=20 or any(ord(c)<32 for c in d['name'])):
        raise ValueError('Name must contain 1–20 printable characters.')
    for k in ('volume','expressiveness'):
        if type(d[k]) is not int or not 0<=d[k]<=100:
            raise ValueError(k+' must be an integer from 0 to 100.')
    if d['voice'] not in VOICES:
        raise ValueError('Unknown voice')
    if not isinstance(d['ear_color'],list) or len(d['ear_color'])!=3 or any(type(n) is not int or not 0<=n<=255 for n in d['ear_color']):
        raise ValueError('Invalid RGB color')
    if any(type(d[k]) is not bool for k in ('touch','idle')):
        raise ValueError('Invalid toggle')
    return dict(d)

def load_robot_config(source, config_name="ROBOT_330_LAB"):
    """Load a trusted Python config dictionary or a robot JSON object."""
    path = Path(source).expanduser().resolve()
    if not path.is_file():
        raise ValueError(f"Robot configuration file does not exist: {path}")
    if path.suffix.lower() == ".py":
        namespace = runpy.run_path(str(path))
        if config_name not in namespace:
            raise ValueError(
                f"{path} does not define {config_name}. "
                "Select another dictionary with --config-name."
            )
        config = namespace[config_name]
    elif path.suffix.lower() == ".json":
        config = json.loads(path.read_text(encoding="utf-8"))
    else:
        raise ValueError("Use a .py robot config or a .json robot config.")
    if not isinstance(config, dict) or not isinstance(config.get("controllers"), dict) or not isinstance(config.get("motors"), dict):
        raise ValueError(
            "This is not a complete robot configuration: it must contain "
            "controllers and motors. Pass config.py containing ROBOT_330_LAB; "
            "tension_calibration.json is a calibration file, not the robot config."
        )
    return config, path.parent


class Controller:
    def __init__(self, config, settings_path, simulate=False, *, config_name="ROBOT_330_LAB", shutdown_event=None):
        self.path = Path(settings_path).expanduser()
        self.settings = dict(DEFAULTS)
        self.robot = None
        self.simulate = simulate
        self.lock = threading.RLock()
        self.stop = threading.Event()
        self.ear_lock=threading.RLock()
        self._close_once=threading.Lock()
        self._ears_closed=False
        self._startup_ears=None
        self.shutdown_event=shutdown_event
        if shutdown_event is not None:
            self.shutdown_watcher=threading.Thread(target=self.watch_shutdown,daemon=True)
            self.shutdown_watcher.start()
        self.touch = None
        self._touch_running = False
        self.motion_events=queue.Queue(maxsize=4)
        self.motion_failed=False
        self.behavior_config={}
        self.dialogue_phase = "ready"
        self.dialogue_connected = False
        self.error = None
        if self.path.exists():
            self.settings = validate_settings(json.loads(self.path.read_text()))
        early_ears = None
        try:
            if self.stop.is_set():raise RuntimeError('Shutdown requested before hardware startup.')
            if not simulate:
                config_dict, config_directory = load_robot_config(config, config_name)
                self.behavior_config=config_dict.pop('website_behaviors',{})
                from blossom_robot import BlossomRobot

                ear_config = dict(config_dict.get("features", {}).get("ears", {}))
                print(
                    "[ears] "
                    f"enabled={bool(ear_config.get('enabled', False))}, "
                    f"pin={ear_config.get('data_pin', 'D10')}, "
                    f"pixels={ear_config.get('num_pixels', 26)}, "
                    f"brightness={ear_config.get('brightness', 0.1)}, "
                    f"color={self.settings['ear_color']}",
                    flush=True,
                )
                if not bool(ear_config.get("enabled", False)):
                    print("[ears] Disabled by this robot configuration.", flush=True)
                if bool(ear_config.get("enabled", False)):
                    from blossom_robot.ears import EarLights
                    ear_args = {
                        key: value for key, value in ear_config.items()
                        if key not in ("enabled", "startup_signal")
                    }
                    # Light the ears before connecting/calibrating any motors.
                    with self.ear_lock:
                        if self.stop.is_set():raise RuntimeError('Shutdown requested before hardware startup.')
                        early_ears = EarLights(**ear_args)
                        self._startup_ears=early_ears
                        early_ears.set_color((0,180,160))
                    print("[ears] Startup color command sent; preparing guarded motor startup.", flush=True)

                self.robot = BlossomRobot(
                    config_dict,
                    base_directory=config_directory,
                    # Reuse the strip instead of opening a second GPIO owner.
                    ears_enabled=False if early_ears is not None else None,
                )
                with self.ear_lock:
                    if self.stop.is_set():raise RuntimeError('Shutdown requested during hardware startup.')
                    if early_ears is not None:
                        self.robot.ears = early_ears
                        self._startup_ears=None
                        early_ears = None  # The robot now owns cleanup of the strip.
                self.robot.start()  # Retains the library's guarded startup.
                if self.stop.is_set():raise RuntimeError('Shutdown requested during guarded startup.')
                if self.robot.ears is not None:
                    self.robot.ears_enabled = True
                    # Guarded startup used teal; application preferences are restored below.
            self.apply(self.settings, persist=False)
        except BaseException:
            self.request_shutdown()
            if self.robot:self.robot.close()
            raise
        self.worker = threading.Thread(target=self.idle_loop,daemon=True)
        self.worker.start()

    def watch_shutdown(self):
        while not self.stop.is_set():
            if self.shutdown_event.wait(.1):
                self.request_shutdown()
                return

    def request_shutdown(self):
        """Stop new work and clear/close LEDs independently of the motor bus."""
        self.stop.set()
        with self.ear_lock:
            if self._ears_closed:return
            lights=getattr(self.robot,'ears',None) if self.robot else self._startup_ears
            if lights is None:lights=self._startup_ears
            if lights is None:return
            turn_off_ear_lights(ears=lights)
            try:lights.close()
            except Exception as exc:log_event('ears','LED close failed ('+type(exc).__name__+').')
            self._ears_closed=True
            self._startup_ears=None
            if self.robot:
                # The strip was already closed here; the robot closes its other hardware.
                self.robot.ears=None
                self.robot.ears_enabled=False

    def capabilities(self):
        return dict(ears=self.simulate or self.robot.ears is not None,
                    touch=self.simulate or self.robot.touch is not None,
                    audio=self.dialogue_connected,
                    wifi=self.simulate or Path('/usr/local/sbin/blossom-wifi').exists(),
                    simulated=self.simulate)

    def on_touch(self,event):
        self.touch = dict(event=event.event,label=event.label,electrode=getattr(event,'electrode',None),time=time.time())
        log_event('touch', f"{json.dumps(str(event.label))}: {json.dumps(str(event.event))}")
        if event.event=='touched' and self.settings['touch'] and not self.stop.is_set():
            side=touch_side(event.label,getattr(event,'electrode',None),self.behavior_config.get('touch_electrodes',{}))
            if side:
                try:self.motion_events.put_nowait(side)
                except queue.Full:log_event('touch','Reaction queue is full; additional touch was ignored.')
            else:log_event('touch','No body-side mapping for this touch; configure website_behaviors.touch_electrodes.')

    def apply(self,d,persist=True):
        d = validate_settings(d)
        if d['touch'] and not self.capabilities()['touch']:
            raise ValueError('Touch hardware is disabled in robot.json.')
        with self.lock:
            previous = self.settings
            try:
                self.hardware_settings(d)
                if persist:
                    self.path.parent.mkdir(parents=True,exist_ok=True)
                    temp = self.path.with_suffix('.tmp')
                    fd = os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
                    with os.fdopen(fd,'w') as f:
                        json.dump(d,f)
                        f.flush()
                        os.fsync(f.fileno())
                    os.replace(temp,self.path)
                self.settings = d
                self.motion_failed=False
                self.error = None
            except Exception:
                try:
                    self.hardware_settings(previous)
                except Exception:
                    self.error = 'Settings rollback failed; inspect hardware before continuing.'
                raise
        log_event('settings', ('Saved on robot: ' if persist else 'Active: ') + settings_summary(d))
        return {'settings':d}

    def hardware_settings(self,d):
        if not self.robot:
            return
        with self.ear_lock:
            if self.stop.is_set():raise RuntimeError('Client is shutting down.')
            if self.robot.ears:
                self.robot.ears.stop_animation()
                self.robot.set_ear_color(tuple(d['ear_color']))
                log_event("ears", f"Color command applied: RGB{tuple(d['ear_color'])}.")
        if d['touch'] and not self._touch_running:
            self.robot.on_touch(self.on_touch)
            self._touch_running = True
            log_event("touch", "Monitoring started.")
        elif not d['touch'] and self._touch_running:
            self.robot.stop_touch()
            self._touch_running = False
            log_event("touch", "Monitoring stopped.")

    def run_motion_frames(self,frames,*,phase=None):
        """Called under the controller lock: a complete gesture owns the motors."""
        for positions,duration in frames:
            if self.stop.is_set():return
            if phase is not None and self.dialogue_phase!=phase:
                # A state change cancels the remainder and returns these motors home.
                if self.robot:
                    home={name:self.robot.config['motors'][name].get('home_deg',0) for name in positions}
                    self.robot.move(home,duration_ms=700)
                return
            if positions and self.robot:self.robot.move(positions,duration_ms=duration)

    def idle_loop(self):
        tick=0;next_motion=time.monotonic()+2
        while not self.stop.is_set():
            try:side=self.motion_events.get(timeout=.15)
            except queue.Empty:side=None
            with self.lock:
                if self.stop.is_set():return
                if not self.robot or self.motion_failed:continue
                try:
                    if side and self.settings['touch']:
                        self.run_motion_frames(touch_frames(self.robot.config['motors'],side))
                        next_motion=time.monotonic()+1
                        continue
                    if time.monotonic()<next_motion:continue
                    phase=self.dialogue_phase
                    frames=autonomous_frames(self.robot.config['motors'],self.settings['expressiveness'],phase,self.settings['idle'],tick)
                    if frames:
                        self.run_motion_frames(frames,phase=phase);tick+=1
                    next_motion=time.monotonic()+(.4 if phase=='speaking' else 3)
                except Exception:
                    self.motion_failed=True
                    self.error='Automatic movement stopped after a hardware error. Check the robot before saving settings to retry.'
                    log_event('motion',self.error)

    def execute(self, d):
        action = d.get("action")
        label = COMMAND_NAMES.get(action, "unknown command")
        log_event("website", "Received: " + label + ".")
        try:
            result = self._execute(d)
        except Exception as exc:
            # Settings/home have no credential payload: expose their reason.
            # Keep raw exception/request strings hidden for Wi-Fi commands.
            detail = type(exc).__name__
            if action in ("home", "settings"):
                detail += ": " + json.dumps(str(exc), ensure_ascii=False)
            log_event("website", f"Failed: {label} ({detail}); an error acknowledgement will be sent to the dashboard.")
            raise
        detail = ""
        if action in ("wifi_list", "wifi_scan"):
            detail = f"; found {len(result.get('networks', []))} network entries"
        log_event("website", "Completed: " + label + detail + ".")
        return result

    def _execute(self,d):
        action = d['action']
        if action == 'settings':
            return self.apply(d.get('settings'))
        if action == 'ears':
            if not self.capabilities()['ears']:
                raise ValueError('Ear lights are disabled in this robot configuration.')
            return self.apply({**self.settings, 'ear_color': d.get('ear_color')})
        if action == 'audio':
            raise ValueError('Speech tests must be generated by the server’s Kokoro pipeline.')
        if action == 'movement_preview':
            amount=d.get('expressiveness')
            if type(amount) is not int or not 0<=amount<=100:
                raise ValueError('Expressiveness must be an integer from 0 to 100.')
            with self.lock:
                if self.dialogue_phase not in ('ready',):
                    raise ValueError('Finish the current speech turn before previewing movement.')
                if self.robot:
                    frames=preview_frames(self.robot.config['motors'],amount)
                    try:self.run_motion_frames(frames)
                    finally:
                        names=set().union(*(set(targets) for targets,_ in frames))
                        self.robot.move({name:self.robot.config['motors'][name].get('home_deg',0) for name in names},duration_ms=700)
            return {'message':'Movement preview completed; preferences unchanged.'}
        if action == 'ears_blink':
            if not self.capabilities()['ears']:raise ValueError('Ear lights are unavailable.')
            with self.lock,self.ear_lock:
                if self.stop.is_set():raise ValueError('Client is shutting down.')
                if self.robot:
                    self.robot.ears.stop_animation()
                    try:
                        for _ in range(3):
                            self.robot.set_ear_color((0,0,0));time.sleep(.15)
                            self.robot.set_ear_color(tuple(self.settings['ear_color']));time.sleep(.15)
                    finally:
                        if not self.stop.is_set():self.robot.set_ear_color(tuple(self.settings['ear_color']))
            return {'message':'Ear blink completed.'}
        if action == 'home':
            with self.lock:
                self.apply({**self.settings,'idle':False})
                if self.robot:
                    self.robot.home(duration_ms=1500)
            return {'message':'Idle disabled; home command sent.'}
        if action == 'calibrate_touch':
            raise ValueError('The supplied robot library has no touch calibration API. Calibrate locally and configure its calibration_file before restarting the client.')
        if action.startswith('wifi_'):
            if self.simulate:
                if action=='wifi_list':
                    return {'networks':[dict(name='Lab Wi-Fi (demo)',uuid='11111111-1111-4111-8111-111111111111',type='802-11-wireless',device='wlan0')]}
                if action=='wifi_scan':
                    return {'networks':[dict(ssid='Lab Wi-Fi',signal='92',security='WPA2',active='*')]}
                return {'message':'Simulated Wi-Fi request; no network changes made.'}
            # Root helper receives credentials on stdin, never command-line arguments.
            payload = {k:v for k,v in d.items() if k!='id'}
            p = subprocess.run(['sudo','-n','/usr/local/sbin/blossom-wifi'],input=json.dumps(payload),capture_output=True,text=True,timeout=35)
            try:
                result = json.loads(p.stdout)
            except ValueError:
                raise ValueError('Wi-Fi helper unavailable. Check installation and sudoers.') from None
            if not result.pop('ok',False):
                raise ValueError(result.get('error','Wi-Fi operation failed'))
            return result
        raise ValueError('Unsupported action')

    def close(self):
        if not self._close_once.acquire(blocking=False):return
        log_event('client','Shutting down: clearing ears before waiting for workers.')
        self.request_shutdown()
        worker=getattr(self,'worker',None)
        if worker and worker is not threading.current_thread():worker.join(timeout=5)
        if self.robot:
            with self.lock:self.robot.close()

def main():
    signal.signal(signal.SIGTERM,shutdown_requested)
    signal.signal(signal.SIGINT,shutdown_requested)
    p = argparse.ArgumentParser()
    p.add_argument('--server',required=True,help='Lab host URL, e.g. https://lab-host.example')
    p.add_argument('--id',required=True)
    p.add_argument('--name',default=socket.gethostname())
    p.add_argument('--config',default='robot.json',help='Robot .json file or trusted .py config file')
    p.add_argument('--config-name',default='ROBOT_330_LAB',help='Dictionary name inside a Python config (default: ROBOT_330_LAB)')
    p.add_argument('--settings',default='~/.config/blossom-setup/settings.json')
    p.add_argument('--simulate',action='store_true')
    p.add_argument('--mic-device',type=int,default=None)
    p.add_argument('--speaker-device',type=int,default=None)
    p.add_argument('--no-dialogue',action='store_true',help='Setup transport debugging only; skips the speech WebSocket.')
    args = p.parse_args()
    token = os.environ.get('BLOSSOM_ROBOT_TOKEN','')
    if len(token)<24:
        p.error('Set BLOSSOM_ROBOT_TOKEN to the matching server-side robot token.')
    if not all(c.isalnum() or c in '-_' for c in args.id):
        p.error('Robot ID must contain letters, numbers, - or _.')
    parsed = urlsplit(args.server)
    if parsed.scheme not in ('http','https') or not parsed.hostname or parsed.username or parsed.query or parsed.fragment:
        p.error('Use a valid http(s) server URL without credentials, query, or fragment.')
    try:
        ctl = Controller(args.config,args.settings,args.simulate,config_name=args.config_name,shutdown_event=SHUTDOWN_REQUESTED)
    except (ValueError, OSError) as exc:
        p.error(str(exc))
    dialogue = None
    if not args.no_dialogue:
        try:
            dialogue = make_dialogue_client(ctl,args.server,args.id,token,args.mic_device,args.speaker_device)
        except BaseException:
            ctl.close()
            raise
    def post(path, payload, timeout):
        req = Request(path, data=json.dumps(payload).encode(), headers={'Authorization':'Bearer '+token, 'Content-Type':'application/json'}, method='POST')
        with urlopen(req, timeout=timeout) as response:
            return None if response.status==204 else json.loads(response.read())
    base = args.server.rstrip('/')+'/robot/'+args.id
    result_retry = None
    setup_connected = False
    last_connection_error = None
    log_event('client', f"Robot {args.id} ready; waiting for website commands.")
    try:
        while not SHUTDOWN_REQUESTED.is_set():
            try:
                if result_retry:
                    cid, result = result_retry
                    post(base+'/results/'+cid,result,10)
                    log_event('server', 'Command acknowledgement delivered (' + ('success' if result.get('ok') else 'failure') + ').')
                    result_retry = None
                ip = outbound_ip(
                    parsed.hostname,
                    parsed.port or (443 if parsed.scheme == "https" else 80),
                )
                status = dict(name=args.name,ip=ip,settings=ctl.settings,capabilities=ctl.capabilities(),touch=ctl.touch,error=ctl.error)
                cmd = post(base+'/poll',status,22)
                if SHUTDOWN_REQUESTED.is_set():break
                if not setup_connected:
                    log_event('server', 'Setup connection established; command channel is online.')
                setup_connected = True
                last_connection_error = None
                if cmd is None:
                    continue
                try:
                    result = dict(ok=True,**ctl.execute(cmd))
                except Exception as e:
                    # Do not print command payloads or exception strings that may contain credentials.
                    result = dict(ok=False,error=str(e) if isinstance(e,ValueError) or cmd.get('action') in ('home', 'settings') else 'Operation failed on the robot. Check local hardware and permissions.')
                result_retry = (cmd['id'],result)  # Retry acknowledgement only, never repeat hardware commands.
            except (URLError,OSError,ValueError) as exc:
                reason = f'HTTP {exc.code}' if isinstance(exc, HTTPError) else type(exc).__name__
                if setup_connected or reason != last_connection_error:
                    log_event('server', f'Setup connection unavailable ({reason}); retrying every 3 seconds.')
                setup_connected = False
                last_connection_error = reason
                SHUTDOWN_REQUESTED.wait(3)
    except KeyboardInterrupt:
        pass
    finally:
        try:
            if dialogue:dialogue.close()
        finally:ctl.close()

if __name__ == '__main__':
    try:main()
    except KeyboardInterrupt:pass
