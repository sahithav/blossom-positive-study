# Phase 2 study UI (mockup)

A standalone, single-page prototype of the first-time setup flow used for the Phase 2 formative usability study. The robot is **simulated** in the browser. This folder doesn't depend on the Flask server, the robot client or anything else in the repo, and it doesn't change any of them.

## Run it

```sh
./study/start.sh          # serves this folder at http://localhost:8765 and opens it
```

Requires only `python3`. You can also open `study/index.html` directly in Chrome. That works for the **Scripted** and **Wizard-of-Oz** reply modes, but the **Local AI model** mode needs `start.sh`, because Ollama rejects requests from `file://` pages.

## Participant flow

Welcome → Is it ready? → **Name** → **Voice** (Female/Male + American/British) & volume → Movement → Ears & touch → Talk → Summary

- Every setting has an ⓘ explanation, a recommended default, a preview, and "Save & continue" with confirmation (a toast, an ear blink and spoken "Got it!").
- The "Need help" drawer has three rungs: FAQ → troubleshooting (incl. Reconnect) → Ask a researcher.
- A warning banner appears when the robot is disconnected or its volume is 0.

## Researcher console

Open it with the **Researcher** button (bottom-left) or **Ctrl+Shift+R**.

- Participant/session IDs, **Start session**, and task timers T0–T5.
- **I assisted** and **Log note** buttons.
- **Staged problems for T5:** mute the volume, or disconnect the robot (the participant can recover with Reconnect).
- **Robot's replies:**
  - **Scripted:** pre-written replies; the default.
  - **Local AI model (Ollama):** uses a local model (`qwen3:8b` if installed, else `llama3.2`). By default, questions about memory, data and abilities get fixed, true answers.
  - **Wizard-of-Oz:** the researcher types the replies.
- **Export events CSV / Export settings CSV.** Logs live in the browser's localStorage until exported. Export before pressing **Reset for next participant**.

## Mapping to the real app

| Mockup setting | Real robot |
| --- | --- |
| Voice Female/Male × American/British | Kokoro `af_heart` / `bf_isabella` / `am_puck` / `bm_george` |
| Movement Calm/Balanced/Lively | `expressiveness` (low/mid/high) |
| Name | not yet in `client.py` `DEFAULTS` / `validate_settings` |
| Topics (check-in, plan, fun) | not yet in `prompts.py` (only `hello`) |

In the mockup, the browser's built-in voices approximate the Kokoro voices, and the participant types instead of using the microphone.
