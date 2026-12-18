#!/usr/bin/python3 -I
"""Install root-owned as /usr/local/sbin/blossom-wifi. JSON stdin; no arguments."""
import json
import os
import re
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

DIRECTORY = Path('/etc/NetworkManager/system-connections')

def run(*args):
    p = subprocess.run(['/usr/bin/nmcli', *args], capture_output=True, text=True, timeout=30, env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LC_ALL':'C'})
    if p.returncode:
        raise ValueError('NetworkManager rejected the request. Check the robot network configuration locally.')
    return p.stdout

def fields(line):
    parts, buf, escaped = [], '', False
    for c in line:
        if escaped:
            buf += c
            escaped = False
        elif c == '\\':
            escaped = True
        elif c == ':':
            parts.append(buf)
            buf = ''
        else:
            buf += c
    parts.append(buf)
    return parts

def clean(value, label, maximum):
    if not isinstance(value, str) or not 1 <= len(value.encode()) <= maximum or any(ord(c)<32 for c in value):
        raise ValueError('Invalid '+label)
    return value

def escape(value):
    return (value.replace('\\', '\\\\').replace('\n', '\\n')
            .replace('\r', '\\r').replace('\t', '\\t').replace(' ', '\\s'))

def execute(d):
    action = d.get('action')
    if action == 'wifi_list':
        return {'networks': [dict(zip(['name','uuid','type','device'], fields(l))) for l in run('-t','-f','NAME,UUID,TYPE,DEVICE','connection','show').splitlines() if fields(l)[2] == '802-11-wireless']}
    if action == 'wifi_scan':
        return {'networks': [dict(zip(['active','ssid','signal','security'], fields(l))) for l in run('-t','-f','IN-USE,SSID,SIGNAL,SECURITY','device','wifi','list','--rescan','yes').splitlines()]}
    if action == 'wifi_connect':
        uid = str(uuid.UUID(d['uuid']))
        run('--wait','20','connection','up','uuid',uid)
        return {'message':'Connection activated.'}
    if action != 'wifi_add':
        raise ValueError('Unsupported Wi-Fi action')
    ssid = clean(d.get('ssid'), 'SSID', 32)
    nickname = clean(d.get('nickname') or ssid, 'profile name', 80)
    password = d.get('password', '')
    if not isinstance(password, str) or '\0' in password:
        raise ValueError('Password must be text without a NUL character.')
    security = d.get('security', 'wpa-psk')
    if security not in {'wpa-psk', 'sae', 'open'}:
        raise ValueError('Choose WPA personal, WPA3 personal, or an open network.')
    # Preserve the exact password; NetworkManager validates the selected mode.
    # Escape keyfile metacharacters instead of trimming/restricting the secret.
    security_block = '' if security == 'open' else (
        f'\n[wifi-security]\nkey-mgmt={security}\npsk={escape(password)}\n'
    )
    uid = str(uuid.uuid4())
    text = f'[connection]\nid={escape(nickname)}\nuuid={uid}\ntype=wifi\nautoconnect=true\n\n[wifi]\nmode=infrastructure\nssid={escape(ssid)}\nhidden={str(bool(d.get("hidden",False))).lower()}\n{security_block}\n[ipv4]\nmethod=auto\n\n[ipv6]\naddr-gen-mode=default\nmethod=auto\n'
    fd, temp = tempfile.mkstemp(prefix='.blossom-',dir=DIRECTORY)
    target = DIRECTORY / ('blossom-'+uid+'.nmconnection')
    try:
        os.fchmod(fd,0o600)
        with os.fdopen(fd,'w') as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp,target)
        try:
            run('connection','load',str(target))
        except Exception:
            target.unlink(missing_ok=True)
            raise
    finally:
        Path(temp).unlink(missing_ok=True)
    return {'message':'Wi-Fi profile saved. Current network unchanged.', 'uuid':uid}

if __name__ == '__main__':
    try:
        if len(sys.argv)!=1 or os.geteuid()!=0:
            raise ValueError('Use the installed helper through sudo with no arguments.')
        raw = sys.stdin.read(8193)
        if len(raw)>8192:
            raise ValueError('Request too large')
        print(json.dumps(dict(ok=True, **execute(json.loads(raw)))))
    except Exception as e:
        print(json.dumps(dict(ok=False,error=str(e) if isinstance(e,ValueError) else 'Wi-Fi operation failed.')))
        sys.exit(1)
