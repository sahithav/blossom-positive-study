# Blossom Setup + Original Speech Pipeline

The Phase 2 participant flow is now the default interface at `/`, connected to the real robot. The original advanced dashboard is at `/dashboard`.

This revision extends the original educational project's **Flask / Flask-Sock server**, retaining:

**Robot microphone → 16 kHz WAV → Whisper.cpp → Ollama (`qwen3:8b`) → Kokoro (`af_heart` by default) → streamed 24 kHz PCM → robot speaker.**

The new website manages settings and Wi-Fi and can start a test interaction. Each robot has its own authenticated WebSocket, conversation history, recording state, voice/volume preferences, settings file, and command queue. The hardware client uses the supplied **blossom_robot.BlossomRobot**, replacing `blossom_sdk` and `blossom_cbt`.

This corrects the earlier package: **there is no eSpeak dependency or replacement speech stack.** `prompts.py` is copied from the original educational project; the original prompt choices remain available. The old survey website is not included in this setup application. The server was adapted for robot identities and dashboard routing, so it is not a byte-for-byte copy of the original server.py.

## Files and responsibilities

| File | Runs on | Purpose |
| --- | --- | --- |
| `server.py` | Lab computer | Original Flask/Flask-Sock architecture, dashboard/API, robot WebSocket registration |
| `speech.py` | Lab computer | Whisper.cpp subprocess, Ollama calls, Kokoro PCM streaming, per-robot dialogue session |
| `prompts.py` | Lab computer | Original educational prompts |
| `fleet.py` | Lab computer | Isolated setup queues, credentials and online status; built-in test HTTP adapter |
| `client.py` | Each robot | Owns one BlossomRobot, saved preferences, setup commands, Wi-Fi helper calls |
| `motion.py` | Each robot | Named-motor touch reactions and level-dependent speaking/idle/listening gestures |
| `dialogue_client.py` | Each robot | Original microphone WAV upload and PCM playback protocol, on a separate connection/thread |
| `wifi_helper.py` | Each robot | Narrow root-owned helper for NetworkManager operations |
| `static/` | Served by lab server | Participant setup flow at `/`; advanced controls and Wi-Fi at `/dashboard` |
| `scripts/launcher.sh` | Each robot | Loads that Pi’s `~/.config/blossom-setup/client.env` and starts the client |
| `scripts/ulauncher.service` | Each robot | Shared systemd user service for startup at login |
| `study/` | Researcher laptop | Standalone Phase 2 study prototype with simulated robot; see `study/README.md` |

## 1. Lab server

Use the existing environment that already runs your Whisper/Ollama/Kokoro server if possible. Otherwise, use Python 3.10+ and install requirements. Kokoro and its model assets still need the working setup from the original server; this package does not bundle model weights, Whisper.cpp or Ollama.

```bash
cd blossom-setup
pip install -r requirements.txt
```

Generate a different token for the dashboard and for **each** robot. Run this command once per token:

```bash
python -c 'import secrets; print(secrets.token_urlsafe(32))'
```

Configure:

```bash
export BLOSSOM_ADMIN_TOKEN='PASTE_FIRST_TOKEN_HERE'
export BLOSSOM_ROBOT_TOKENS='{"robot-01":"PASTE_SECOND_TOKEN_HERE","robot-02":"PASTE_THIRD_TOKEN_HERE"}'

# These defaults retain the original server settings; override if needed.
export WHISPER_BIN='/home/lydia/docs/whisper.cpp/build/bin/whisper-cli'
export WHISPER_MODEL='/home/lydia/docs/whisper.cpp/models/ggml-large-v3-turbo.bin'
export OLLAMA_MODEL='qwen3:8b'
export KOKORO_VOICE='af_heart'
export KOKORO_LANG='a'

python server.py --host 127.0.0.1 --port 5075
```

Keep your Ollama service running with the selected model available, as in the original project. `OLLAMA_HOST` can be set if it is not on its default local endpoint. Whisper.cpp runs on the **lab computer**, and Kokoro initializes on the **lab computer**, never on the Pi.

The default local address is **http://127.0.0.1:5075**. After setting the tokens above, `python server.py` uses that host and port unless BLOSSOM_HOST or PORT overrides them; the explicit command above always selects them. Enter the admin token in the dashboard. This leaves your original app on port 5050 available. Point your reverse proxy at `http://127.0.0.1:5075`; remote browsers and robots use the proxy’s reachable HTTPS hostname (`https://YOUR_SERVER_HOSTNAME`). Loopback is accessible only on the lab computer. For direct LAN access instead, explicitly start with `--host 0.0.0.0 --port 5075` and use `http://LAB_COMPUTER_IP:5075` on the trusted lab network.

Run one server process: robot registration and queues live in memory. The app uses Flask's threaded runner, like the original lab server. This is a lab deployment entry point, not a public production server. A deployment behind a reverse proxy must support both ordinary HTTP and WebSocket upgrade requests. Use HTTPS/WSS on shared or untrusted networks: plain HTTP/WS exposes access tokens, speech and Wi-Fi credentials in transit. Do not expose the development server directly to the public Internet.

## 2. First-time robot setup (Raspberry Pi)

Run these steps **on each Pi as `blossom`**, not as root. These instructions assume desktop autologin is already enabled, the Pi can reach the lab server, and the repository will be at `/home/blossom/repos/blossom-setup`. The shared launcher and service are identical on every robot; only that Pi's `~/.config/blossom-setup/client.env` differs.

### 2.1. Clone the repository

```bash
mkdir -p ~/repos
git clone https://github.com/lydiaignatova/blossom-setup-webapp.git ~/repos/blossom-setup
cd ~/repos/blossom-setup
```

Authenticate with an account that has repository access if prompted. If you already cloned or copied the repository to this location, skip the clone. The folder name `blossom-setup` is intentional: `scripts/ulauncher.service` uses this path even though the GitHub repository is named `blossom-setup-webapp`.

### 2.2. Create the client virtual environment

Install Python venv support and the PortAudio runtime if they are not already installed:

```bash
sudo apt update
sudo apt install -y python3-venv libportaudio2

mkdir -p ~/envs
python3 -m venv ~/envs/setup_env
source ~/envs/setup_env/bin/activate
cd ~/repos/blossom-setup
python -m pip install -r requirements-client.txt
```

Install your existing robot-control library **into this same virtual environment**. Replace the example path with the actual location of your robot-control checkout:

```bash
python -m pip install -e '/absolute/path/to/blossom-robot-control[hardware]'
```

If `~/envs/setup_env` already exists and has the working hardware dependencies, activate and reuse it rather than recreating it. The Pi does not need Whisper, Ollama or Kokoro; those run on the lab server. Retain the GPIO, serial and audio permissions used by your existing robot-control installation.

### 2.3. Check this robot's hardware configuration

Use this robot's own configuration, including its serial port, motor IDs and limits, ear pixel count, touch hardware and calibration paths. The launcher example below loads `blossom_config/config.py`, whose selected dictionary must be named `ROBOT_330_LAB`. The client also accepts a complete robot JSON configuration instead; change `BLOSSOM_CONFIG` to that file's path.

Do not use another robot's configuration or calibration unchanged. A calibration JSON file by itself is not a complete robot configuration. Stop any previous robot-control client/service before testing this one so that only one process owns motors, GPIO and audio. Startup may move the robot.

### 2.4. Create this Pi's launcher configuration

```bash
mkdir -p ~/.config/blossom-setup
nano ~/.config/blossom-setup/client.env
```

For Blossom 014, enter:

```bash
BLOSSOM_REPO=/home/blossom/repos/blossom-setup
BLOSSOM_VENV=/home/blossom/envs/setup_env
BLOSSOM_SERVER=https://blossom-setup.taild84ea8.ts.net
BLOSSOM_ROBOT_ID=blossom014
BLOSSOM_ROBOT_NAME=Blossom-014
BLOSSOM_ROBOT_TOKEN=REPLACE_WITH_THIS_ROBOTS_TOKEN
BLOSSOM_CONFIG=blossom_config/config.py
```

Replace the token placeholder before starting. The server's `BLOSSOM_ROBOT_TOKENS` map must contain the exact robot ID and matching token (at least 24 characters). Each Pi receives **only its own token**, never the admin token or the full server token map. Change the ID, name and token for each robot; adjust paths or the server address if your installation differs. Quote values containing spaces or shell-special characters because the launcher sources this file as Bash configuration. Keep this file outside the repository.

Save with **Ctrl+O, Enter, Ctrl+X**, then protect it:

```bash
chmod 600 ~/.config/blossom-setup/client.env
```

`BLOSSOM_CONFIG` is resolved relative to `BLOSSOM_REPO` unless it is an absolute path. Saved robot preferences are separate from this launcher configuration and persist at `~/.config/blossom-setup/settings.json`.

### 2.5. Test the launcher manually

With the old robot client stopped:

```bash
chmod +x ~/repos/blossom-setup/scripts/launcher.sh
~/repos/blossom-setup/scripts/launcher.sh
```

Open the lab website, enter the admin token, and confirm that the intended robot appears connected. Test Hello, ear lights and a conversation through its microphone and speaker. Press **Ctrl+C** to stop this manual instance before enabling the service.

The launcher uses the system's default microphone and speaker. To inspect available audio devices:

```bash
source ~/envs/setup_env/bin/activate
python -m sounddevice
```

The client supports `--mic-device NUMBER` and `--speaker-device NUMBER` for a manual run; these flags are not currently exposed as launcher configuration variables. If the default devices are wrong, configure the Pi's audio defaults before relying on automatic startup.

### 2.6. Enable automatic startup at login

Run the following once on each Pi as `blossom`. These `systemctl --user` commands do **not** use `sudo`:

```bash
chmod +x ~/repos/blossom-setup/scripts/launcher.sh

mkdir -p ~/.config/systemd/user
cp ~/repos/blossom-setup/scripts/ulauncher.service ~/.config/systemd/user/

systemctl --user daemon-reload
systemctl --user enable --now ulauncher.service
```

The service starts immediately and at subsequent user logins. With the Pi's existing desktop autologin enabled, it starts after boot when `blossom` logs in automatically. **No linger setup is needed.** The service retries a failed client after 15 seconds; the client reconnects after network interruptions.

Check status and follow live logs:

```bash
systemctl --user status ulauncher.service
journalctl --user -u ulauncher.service -f
```

Press **Ctrl+C** to leave the log viewer; this does not stop the service. Logs go to the systemd journal, not `python_start.log`.

### 2.7. Verify after reboot and maintain the client

Reboot, reconnect to the Pi, then check this boot's logs and confirm the robot reconnects in the website:

```bash
systemctl --user status ulauncher.service
journalctl --user -u ulauncher.service -b --no-pager -n 100
```

After changing code or `client.env`:

```bash
systemctl --user restart ulauncher.service
```

If `scripts/ulauncher.service` itself changes, copy the updated unit again before restarting:

```bash
cp ~/repos/blossom-setup/scripts/ulauncher.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user restart ulauncher.service
```

Before running the launcher manually again, stop the automatic instance:

```bash
systemctl --user stop ulauncher.service
```

To disable automatic startup entirely:

```bash
systemctl --user disable --now ulauncher.service
```

If startup fails, inspect the journal for a missing config/venv, an incorrect repository path, an authentication mismatch, unreachable server or hardware/audio errors. Fix the relevant setting and restart the service. Do not add `sudo` to `systemctl --user` as a workaround.

Each client opens two outbound channels to the same server: a long-poll HTTP channel for setup commands and `/dialogue_ws/ROBOT_ID` for speech, both authenticated with its own token. They share one `BlossomRobot` object. Do not run duplicate clients for the same robot ID; the server rejects a second dialogue connection. A new dialogue connection starts a new conversation history, while existing transcript files remain on the server.


## Participant study sessions (`/`)

Open the main page once per robot in separate browser tabs, windows or devices. Three robots can run three independent sessions on the same server. The server separates settings, dialogue histories, command queues and study metadata by robot ID. Whisper and Kokoro are shared resources, so simultaneous requests can wait for model time without sharing participant data.

Before handing the interface to a participant:

1. Enter the admin access token and click **Connect**.
2. Explicitly select the robot ID printed on its physical label. The selection details show that exact ID, its reported name/IP, and separate control/speech connection status. If it is already powered on, **Blink selected robot’s ears** identifies it physically. Nothing automatically switches to another robot if it goes offline.
3. Enter participant and session IDs (letters, numbers, underscores or hyphens), and select **Previews available** or **No previews**.
4. Click **Start participant session**. This reserves that robot and hides the researcher setup panel. The robot may still be off at this point. A different study cannot reserve the same robot until this session ends.

The participant must enter a robot name on **Welcome**; the field starts blank. New participant sessions begin with white ears. Naming happens before the **Is it ready?** step. The name is retained in the interface while the robot is off and saved to the robot as soon as it connects. The readiness page explains how to press the button beside the battery, allow up to one minute before the motor check starts, and expect teal ears during that check. The robot connects automatically after startup; allow about two minutes in total, with additional time if calibration is required. Progression waits for the control and speech connections and the name-save acknowledgement; if startup takes longer, the participant can ask for help.

In the **Previews available** condition, voice, volume, movement, ear-light and Hello previews are available. A persistent progress indicator says the action is running, blocks navigation during the preview and changes to **Finished** only after completion is confirmed. Speech completion is tied to the matching request and the robot's playback acknowledgement, rather than the initial queue response. Disconnects, failures and timeouts show a failure message rather than a success indicator.

In the **No previews** condition, feature preview buttons and Hello are hidden. Ear selection changes only the draft; **Save & continue** applies the color to the real robot. The robot illustration also uses saved settings rather than previewing draft ear colors. Normal conversation remains available. The server additionally rejects preview commands for this condition, including requests made outside the participant UI. The original advanced dashboard cannot control a robot reserved by a different study session.

Use the **Researcher** button (or Ctrl+Shift+R) to view the active robot, participant/session IDs and condition, time tasks, mark assistance or notes, and export both events and settings CSVs. Rows include the robot ID, dialogue-session ID, study-session ID and condition. Each tab has its own session state; persistent browser backups use distinct study-session keys. **Saved session backups** in the researcher console can export earlier records from this browser. Do not rely on browser storage as the only study record: export both CSVs after every participant.

**End session & return to setup** releases the robot and keeps the tab's logs. **End session & clear exported logs** also clears the current session's browser backup after confirmation. Other robots' sessions/backups are untouched. If an old tab was lost, select the reserved robot in researcher setup and use **End previous session on selected robot** after saving any accessible logs. Study reservations live in server memory; after a server restart, end the stale browser session and start a new one. Reloading a tab requires re-entering the admin token to resume its active session; credentials are not stored in browser backups.

Conversation JSON files remain under `TRANSCRIPT_DIR` (default `transcripts/`) and include the study's participant ID, session ID, condition and robot metadata alongside the dialogue history. Raw audio is temporary. The participant interface uses the server AI pipeline; the standalone `study/` prototype is separate.

During normal client shutdown (Ctrl+C, systemd stop/restart or SIGTERM), a signal sets a shutdown event without interrupting an in-flight motor transaction. A watcher stops ear animations, sets RGB `(0, 0, 0)` and closes the LED strip before waiting for network, audio or motor cleanup. Later dialogue callbacks cannot relight the closed strip. Cleanup is idempotent. The user service allows up to 60 seconds for orderly exit; copy the updated service and reload systemd when upgrading. Saved color preferences are unchanged. This cleanup cannot run after a power cut or forced SIGKILL.

### Home after setup and movement behavior

**Finish setup** opens a participant Home dashboard with new conversation choices and a **Settings** menu. After setup, saved setting changes return to Home, and finishing a conversation returns there too. The selected preview condition continues to apply in settings. Changing a name after setup requires a successful robot save before returning Home.

Touch sensing is on the robot's **body wires**, not the head. Events labeled `left`, `right`, `front` or `back` (including labels such as `body_left`) select that side's reaction; `belly` maps to front. For unlabeled/numerically identified wires, populate `website_behaviors.touch_electrodes` in that robot's hardware config with the actual mapping. The supplied threshold file identifies electrodes 0–3 but does not establish which physical side each wire occupies, so the application does not guess. Unmapped touches are still logged, but do not trigger a directional movement.

The legacy touch poses are translated to named offsets relative to each motor's configured home. In the supplied robot config, motor 5 is the ear motor with a 97° home; a legacy zero therefore maps to home, and the back pose's +20 maps to 117°, within its configured window. Targets are clamped to configured limits and return home after each reaction. Hardware orientation and wire labels must still be verified on each robot.

## 3. Use the advanced dashboard (`/dashboard`)

1. Select the robot in the sidebar.
2. Change voice, volume, ear color, touch sensing or idle movement, then **Save to this robot**.
3. **Speak preview** uses the form’s current volume, voice preset (or custom Kokoro ID), and phrase, without saving preferences. Kokoro generates fresh audio on the server and streams PCM to the selected robot. Acknowledgement means it is queued; watch the Conversation test tab for errors/status. **Set ear color** applies and saves only the selected color, preserving other unsaved form values.
4. Open the separate **Conversation test** tab, choose an original interaction topic and click **Start interaction / intro**.
5. After Blossom speaks, click **Start recording**, answer through that robot's microphone, then **Stop & send response**. Its WAV goes to Whisper.cpp, its own history goes to Ollama, and Kokoro streams the reply only to its own WebSocket.
6. **Reset conversation** clears only the selected robot's current history, preserving the previous log.

Voice presets map to Kokoro IDs: default = `KOKORO_VOICE` (default `af_heart`), feminine = `KOKORO_FEMININE_VOICE` (default `af_heart`), masculine = `KOKORO_MASCULINE_VOICE` (default `am_puck`). Set those environment variables to other voices supported by your Kokoro installation. Volume applies a 0–100% gain to received PCM on the robot, rather than changing ALSA/system volume. Audio previews do not require saving; the preview snapshots its requested voice/volume/phrase when accepted. Ordinary conversation turns use the saved robot preferences. Custom Kokoro IDs affect previews only and must be supported by your installed Kokoro pipeline.

Settings are isolated per robot. The shared Kokoro pipeline and Whisper subprocess are serialized to avoid simultaneous model use; robots may wait for those shared resources, but they do not share histories, sockets or settings. Ollama requests include the requesting session's own history. Recording is manually controlled, as in the original protocol; this does not add automatic VAD or continuous listening. Recordings are capped at 120 seconds and 10 MB. Raw microphone data is used transiently; dialogue turns are saved under `transcripts/ROBOT_ID_SESSION_ID.json` (mode 0600). Set `TRANSCRIPT_DIR` to change that directory.

The supplied robot library lacks a remote touch-calibration API; configure its `features.touch.calibration_file` locally. Expressiveness controls a base swivel with small tower movements while speaking. Calm, balanced and lively select progressively larger/faster gestures. The idle toggle additionally permits gentler movements while idle, listening/recording or thinking. Touch events enqueue complete directional reactions on the same motion worker. All targets use motor names, configured homes and angle windows; startup guards remain enabled. This is not a full port of the old gesture/celebration or task-scoring behavior. Browser/headphone playback is not included; sound plays through the robot output.

## 4. Enable Wi-Fi management on each robot

From this folder:

```bash
sudo install -o root -g root -m 0755 wifi_helper.py /usr/local/sbin/blossom-wifi
sudo visudo -f /etc/sudoers.d/blossom-wifi
```

Insert this line, replacing `ROBOT_USER` with the Unix user running client.py:

```sudoers
ROBOT_USER ALL=(root) NOPASSWD: /usr/local/sbin/blossom-wifi ""
```

The empty argument string restricts invocation to no command-line arguments. The helper also checks that itself and runs Python in isolated mode. Keep the installed helper and its directories root-owned and unwritable by the robot user. No blanket sudo permission is needed; do not run the whole server/client as root just for Wi-Fi. Hardware GPIO still needs the permissions used by your robot-control installation.

Test as the robot user:

```bash
printf '%s' '{"action":"wifi_list"}' | sudo -n /usr/local/sbin/blossom-wifi
```

Use the dashboard to scan/list networks or save an SSID, password and optional profile nickname. The helper creates a UUID-named NetworkManager profile as root with mode 0600 and loads it. Passwords are sent to the helper via stdin, not command-line arguments. New profiles autoconnect when appropriate; saving does **not** immediately switch the active connection. **Connect** is separate and asks for confirmation. Profiles are selected by UUID; duplicate names do not accidentally target another profile. Existing profiles are not overwritten/deleted.

New profiles support personal Wi-Fi, WPA3-only personal Wi-Fi, open networks and hidden SSIDs. The eye button temporarily reveals the password; the app does not trim it or impose password length/ASCII restrictions. Keyfile escaping preserves whitespace, backslashes and special characters; NUL is not representable. NetworkManager and the Wi-Fi protocol still determine which credentials are valid. Enterprise/802.1X and captive-portal login require another setup path. NetworkManager and a functioning adapter are required. Configure Wi-Fi while no speech/recording is in progress, since switching interrupts those connections.

## IP addresses and first setup

Open the **lab server's IP or hostname** in the browser and choose a robot ID. The robot connects outbound; its current source IP is displayed for reference. You do not need inbound ports on the Pi. The robot must already have reachable Wi-Fi/Ethernet or a configured hotspot for first setup; this package does not create an initial access point.

Preload a participant's Wi-Fi while the robot is in the lab. At the participant's home, it can join that saved network. The speech pipeline also needs the lab server to be reachable from home: a private lab IP normally requires an approved VPN or another routable server endpoint. VPN setup is not included. Campus network client isolation may also block robot-to-server access.

A network switch may prevent its own acknowledgement from returning. A timeout means the outcome is unknown; check the destination network before retrying. Setup commands are not automatically replayed, and credentials are not stored on disk by the lab server. Failed/undelivered commands expire. Robot online status is a periodic snapshot, not an instant link monitor.

## Simulation and validation

With the speech server running, start each client using `--simulate` and a separate settings path. It connects to the real speech server but skips physical microphones/speakers/motors/Wi-Fi. Simulated recording uploads one second of silence, so a useful Whisper reply is not expected; models are still real unless explicitly mocked by the unit tests.

```bash
BLOSSOM_ROBOT_TOKEN='PASTE_SECOND_TOKEN_HERE' python client.py --simulate --server http://127.0.0.1:5075 --id robot-01 --settings /tmp/blossom-01.json
BLOSSOM_ROBOT_TOKEN='PASTE_THIRD_TOKEN_HERE' python client.py --simulate --server http://127.0.0.1:5075 --id robot-02 --settings /tmp/blossom-02.json
```

Run these commands in separate terminals. The lower-level automated tests use fake models/sockets and require only Python's standard library:

```bash
python -m unittest discover -s tests -v
python tests/live_simulation.py
node --check static/app.js
```

The live simulation script exercises the setup transport adapter and three real client processes with `--no-dialogue`; it does not validate Flask-Sock or live AI inference. See TESTING.md for the precise verification scope.


## November 16 setup and conversation update

The live participant interface is served at `/study`. Setup now ends on the
settings summary. After the researcher enters the participant/session IDs and starts the session
at the top, the rest of the flow is participant led. The participant finishes
setup, selects a conversation, reviews the selected activity on a separate page,
and presses **Start conversation** there to begin the robot's introduction.
Selecting an activity alone does not start speech. A failed start leaves the
review page available for retrying.

Startup instructions identify the power button beside the battery percentage
at the front, the teal startup sequence and single flash, and up to three
minutes for startup. The top disconnected banner simply reports connection
status.

Movement previews command the physical base motor in both directions at the
selected movement level, then return home, retaining the configured motor
limits. Preview availability still follows the study condition. Remote settings
changes are synchronized during status polling; an administrative `volume: 0`
command updates the sidebar, volume control, and silent-volume warning. Other
unsaved fields are preserved when their remote values have not changed.

The planning conversation emphasizes activities and preferences, accepts vague
timing, and asks for dates or times only when scheduling help is requested.

Deploy the revised server files (`prompts.py` and `static/`) and restart the
server. Deploy both `client.py` and `motion.py` to the robot and restart its
client for the two-direction movement preview. Reload the browser to load the
updated scripts. No package dependency changes are required.
