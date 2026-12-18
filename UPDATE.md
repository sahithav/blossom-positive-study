# Apply this dashboard update

This is application code only. It contains no Dockerfiles, container configuration, tokens, or robot-specific configuration/calibration files. Preserve your existing `blossom_config/` directory and `.env`.

## Changes

- Password eye button to reveal/hide Wi-Fi credentials.
- Removed app-side password length/ASCII validation; exact strings are escaped for NetworkManager. Personal, WPA3 personal-only, and open network choices. NetworkManager still validates credentials; enterprise login is not implemented.
- Three separate tabs: Robot preferences, Wi-Fi networks, Conversation test.
- Fresh Kokoro audio previews using the current unsaved volume, voice preset or custom voice ID, and custom phrase; saved preferences/history are not changed.
- Set ear color independently, without applying other unsaved controls.
- Includes the latest Pi client: early ear illumination, baby-blue ready color, command logging, idempotent touch monitoring, and the TLS-probe fix.
- Includes the two previously missing Blinka platform dependencies in requirements-client.txt.

## Lab server

Replace the application files in `/home/setup-study/repos/blossom-setup` with these updated files. Keep your own configuration files. Then:

```bash
sudo docker restart blossom-setup-study
```

Refresh the browser page after restart (hard refresh if needed). No Docker image rebuild or .env change is required.

Server files changed for these controls: `server.py`, `speech.py`, `fleet.py`, `static/index.html`, `static/app.js`, `static/style.css`.

## Raspberry Pi

Replace `client.py` and `wifi_helper.py` in `/home/blossom/repos/blossom-setup` with the updated versions. Keep `dialogue_client.py` and your existing `blossom_config` folder. Update requirements-client.txt as well if maintaining your install manifest.

Reinstall the root-owned Wi-Fi helper; merely replacing its repository copy does not update the installed executable:

```bash
sudo install -o root -g root -m 0755 /home/blossom/repos/blossom-setup/wifi_helper.py /usr/local/sbin/blossom-wifi
```

Your existing sudoers rule stays the same. Stop the Pi client with Ctrl+C and restart it:

```bash
cd /home/blossom/repos/blossom-setup
python client.py --server https://blossom-setup.taild84ea8.ts.net --id robot-01 --name Blossom-01 --config blossom_config/config.py
```

The robot token must remain exported in that terminal. Preview speech uses the existing WebSocket protocol, while direct ear color needs the updated client action. Use the updated server and client together.

## Checks performed

27 Python tests passed, including preview overrides without persistence, direct ear color isolation/persistence, unrestricted password forwarding/escaping, open/SAE profiles, and rejection cleanup. A Node DOM harness exercises the actual UI handlers for tabs, password visibility, custom previews, and direct ear color with unrelated unsaved preferences. Python compilation and JavaScript syntax checks pass. This is not a visual browser or real hardware/NetworkManager test; those are not available in the build environment.
