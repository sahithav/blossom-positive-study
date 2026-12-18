#!/usr/bin/env python
# -*- coding: utf-8 -*-

# Mac bench configuration: robot connected to a Mac via U2D2 with Blossom-USC-26.
ROBOT_330_LAB = {
    "unit": "Blossom-USC-014",
    "controllers": {
        "port": "/dev/ttyACM0",   # <-- your U2D2 port
        "protocol": 2,
        "baudrate": 1000000,
        "drivemode": 12,         # time-based profile and torque on by goal update
        "blocking": True,
        "position_p_gain": 640,   # optional; XL-330 default is 400
        "position_i_gain": 300,   # optional; XL-330 default is 0 -- this is the goal-reaching fix
        "calibration": "auto",    # calibration option to prevent driving motor to stress point
    },
    "motors": {
        "base": {
            "id": 4,
            "type": 1200,       # code for XL-330
            "angle_limit": [-145.0, 145.0],
            "home_deg": 0.0,
            "current_limit": 700,   
        },
        "tower_1": {
            "id": 1,
            "type": 1200,
            "angle_limit": [-90.0, 70.0],
            "home_deg": 0.0,
            "pose_scale": "auto",
            "current_limit": 700,  
            "takeup_direction": -1,
        },
        "tower_2": {
            "id": 2,
            "type": 1200,
            "angle_limit": [-90.0, 5.0],
            "home_deg": 0.0,
            "pose_scale": "auto",
            "antagonist": "tower_3",
            "current_limit": 700,
            "takeup_direction": -1,
        },
        "tower_3": {
            "id": 3,
            "type": 1200,
            "angle_limit": [-90.0, 5.0],
            "home_deg": 0.0,
            "pose_scale": "auto",
            "antagonist": "tower_2",
            "current_limit": 700,
            "takeup_direction": -1,
        },
        "ears": {
            "id": 5,
            "type": 1200,
            "angle_limit": [70.0, 125.0],
            "home_deg": 97.0,
            "pose_scale": "auto",
            "current_limit": 700,
            "takeup_direction": 0,
        },
        "lungs": {
            "id": 6,
            "type": 1200,
            "angle_limit": [-85, 85.0],
            "home_deg": 0.0,
            "pose_scale": "auto",
            "current_limit": 700,
            "takeup_direction": 0,
        }
    }
}

# Original ROBOT_330_LAB retained for comparison
ROBOT_330_LAB_ORIG = {
    "controllers": {
        "port": "/dev/ttyACM0",
        "protocol": 2,
        "baudrate": 1000000,
        "drivemode": 12,         # time-based profile and torque on by goal update 
        "blocking": True,
    },
    "motors": {
        "base": {
            "id": 4,
            "type": 1200,       # code for XL-330
            "angle_limit": [-150.0, 150.0],
        },
        "tower_1": {
            "id": 1,
            "type": 1200,
            "angle_limit": [-150.0, 150.0],
        },
        "tower_2": {
            "id": 2,
            "type": 1200,
            "angle_limit": [-150.0, 150.0],
        },
        "tower_3": {
            "id": 3,
            "type": 1200,
            "angle_limit": [-150.0, 150.0],
        },
        "ears": {
            "id": 5,
            "type": 1200,
            "angle_limit": [-150.0, 150.0]
        },
        "lungs": {
            "id": 6,
            "type": 1200,
            "angle_limit": [-90.0, 90.0]
        }
    }
}

from pathlib import Path

_CONFIG_DIR = Path(__file__).resolve().parent

ROBOT_330_LAB.setdefault("startup_safety", {})["calibration_file"] = str(
    _CONFIG_DIR / "tension_calibration.json"
)

_touch = ROBOT_330_LAB.setdefault("features", {}).setdefault("touch", {})
_touch["enabled"] = True
_touch["calibration_file"] = str(_CONFIG_DIR / "touch_calibration.json")

ROBOT_330_LAB.setdefault("features", {}).setdefault("ears", {})["enabled"] = True


# Optional website-level fallback when touch events do not have side labels.
# Fill in the actual electrode -> body-side wiring for THIS robot, e.g.
# {"0": "left"} only if electrode 0 is physically the left body wire.
ROBOT_330_LAB["website_behaviors"] = {"touch_electrodes": {}}
