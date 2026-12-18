"""Application-owned, named-motor gestures; the robot library retains all guards."""
import re

# Legacy poses are expressed as offsets from the configured home, not raw IDs.
# In the supplied configuration motor 5 is the ear motor, whose home is 97°.
TOUCH_OFFSETS={
    'left': {'tower_1':-60,'tower_2':0,'tower_3':-75,'base':0,'ears':0},
    'right':{'tower_1':-60,'tower_2':-75,'tower_3':0,'base':0,'ears':0},
    'front':{'tower_1':-75,'tower_2':0,'tower_3':0,'base':0,'ears':0},
    'back': {'tower_1':60,'tower_2':0,'tower_3':0,'base':0,'ears':20},
}

def targets(motors,offsets):
    result={}
    for name,offset in offsets.items():
        motor=motors.get(name)
        if not motor:continue
        home=float(motor.get('home_deg',0))
        value=home+float(offset)
        limits=motor.get('angle_limit')
        if limits:value=max(float(limits[0]),min(float(limits[1]),value))
        result[name]=value
    return result

def touch_side(label,electrode=None,electrodes=None):
    words=set(re.split(r'[^a-z]+',str(label).lower()))
    for side in TOUCH_OFFSETS:
        if side in words:return side
    aliases={'belly':'front','stomach':'front','rear':'back'}
    for word,side in aliases.items():
        if word in words:return side
    side=(electrodes or {}).get(str(electrode))
    return side if side in TOUCH_OFFSETS else None

def touch_frames(motors,side):
    offsets=TOUCH_OFFSETS[side]
    return [(targets(motors,offsets),650),(targets(motors,{name:0 for name in offsets}),850)]

def autonomous_frames(motors,expressiveness,phase,idle,tick=0):
    if expressiveness<=0:return []
    speaking=phase=='speaking'
    if not speaking and not (idle and phase in ('ready','recording','thinking')):return []
    if 'base' not in motors:raise ValueError('Movement requires a named base motor.')
    level=max(0,min(100,expressiveness))/100
    amplitude=(3+12*level)*(1 if speaking else .45)
    direction=1 if tick%2==0 else -1
    body=(2+6*level)*(1 if speaking else .35)
    offsets={'base':direction*amplitude,'tower_1':(-1 if tick%3 else 1)*body*.55,
             'tower_2':-body if direction>0 else 0,'tower_3':-body if direction<0 else 0}
    duration=int(1700-650*level) if speaking else int(2400-500*level)
    return [(targets(motors,offsets),duration),(targets(motors,{name:0 for name in offsets}),duration)]


def preview_frames(motors, expressiveness):
    """Show both swivel directions at the selected level within configured limits."""
    if 'base' not in motors:
        raise ValueError('Movement preview requires a named base motor.')
    if expressiveness <= 0:
        return []
    right, home = autonomous_frames(motors, expressiveness, 'speaking', False, 0)
    left, _ = autonomous_frames(motors, expressiveness, 'speaking', False, 1)
    return [right, left, home]
