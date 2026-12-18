# Validation scope

All 27 unit tests passed. The tests use no downloaded AI models or robot hardware. The setup-only two-client live simulation also passed.

- Core setup tests: access tokens, command IDs, two-robot isolation, busy/offline handling, settings validation/persistence, NetworkManager keyfile escaping, mode 0600 permissions, failed-load cleanup, HTTP transport headers.
- Speech orchestration tests use a fake Whisper/Ollama/Kokoro engine and fake WebSockets: intro, recording control, response routing, PCM streaming, voice/volume selection, separate histories, transcript persistence and reset behavior, recording/busy guards.
- `python tests/live_simulation.py` runs the lower-level setup HTTP adapter plus two separate simulated client processes. This is not an end-to-end Flask-Sock speech integration test.
- JavaScript syntax and Python compilation are checked.

Not verified in this environment: visual browser rendering; Flask/Flask-Sock deployment; installed Kokoro voice/model availability; Whisper.cpp output on a real recording; Ollama inference; PortAudio recording/playback; physical motors, LEDs and touch; real NetworkManager switching. The build environment lacks those dependencies, a browser executable and robot hardware.

Before deployment, start the revised Flask speech server in your existing model environment, run one physical client, test saved Kokoro voice/volume and one complete recorded turn, then run two clients concurrently and confirm their speech, histories, settings and Wi-Fi commands remain separate. Use each robot's actual robot.json. Test network preload without switching before testing a deliberate network switch and reconnect.

Dashboard update: custom audio preview isolation, direct ear-color persistence, password forwarding/escaping, open/SAE profile creation, and NetworkManager rejection cleanup are tested. `node tests/test_dashboard_ui.cjs` passes using a DOM harness for the actual UI event handlers (three tabs, password visibility, unsaved preview values, independent ear color); this is not a rendered-browser visual check. Passwords also round-tripped through the system GLib keyfile parser, preserving Unicode, whitespace and escaped controls.


November 16 revision validation: 54 Python tests passed, including previews
turning both ways within motor limits and returning home. Participant UI unit
checks cover selection without speech, participant-led explicit start, rejected
start retry, setup-to-summary navigation, and remote mute/unmute updates while
the volume control is open. Dashboard UI unit checks also passed. The optional
Playwright rendered-browser suite could not run: its bundled Chromium is
absent, and the system Chromium launch is blocked by environment socket permissions. Physical movement and model behavior require validation in the lab.
