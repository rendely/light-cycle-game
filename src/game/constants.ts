import type { ControlType } from './types.ts';

export const ARENA_RADIUS = 34;
export const BIKE_SPEED = 22.5;
export const MAX_TURN_RATE = 3.9;
export const WALL_HEIGHT = 1.48;
export const TRAIL_EMITTER_OFFSET = 1.58;

export const BOOST_SPEED_MULTIPLIER = 1.5;
export const BOOST_DURATION_SEC = 1.0;
export const BOOST_COOLDOWN_SEC = 10.0;
export const BOOST_START_LOCK_SEC = 5.0;
export const ROUND_COUNTDOWN_SEC = 3.0;

export const SELF_COLLISION_GRACE_TIME = 0.36;

export const ROUND_END_DELAY_SEC = 0.75;
export const DEREZ_HOLD_SEC = 0.75;
export const SPECTATE_TARGET_DEREZ_HOLD_SEC = 0.65;

export const TRAIL_SAMPLE_DIST = 0.85;
export const MAX_TRAIL_POINTS = 4000;
export const SELF_COLLISION_GRACE_SEGMENTS = 14;
export const HIT_RADIUS = 0.34;
export const BIKE_COLLISION_RADIUS = 1.45;

// Bike OBB hitbox for trail wall collisions (matches CycleMesh flank width with forgiving rear tail)
export const BIKE_HITBOX_HALF_WIDTH = 0.34;
export const BIKE_HITBOX_MIN_Y = 0.12;
export const BIKE_HITBOX_MAX_Y = 1.32;
export const BIKE_HITBOX_REAR_Z = -0.65;
export const BIKE_HITBOX_FRONT_Z = 1.15;

// Bike OBB hitbox for bike-to-bike collisions
export const BIKE_BODY_HALF_WIDTH = 0.34;
export const BIKE_BODY_MIN_Y = 0.08;
export const BIKE_BODY_MAX_Y = 1.34;
export const BIKE_BODY_REAR_Z = -1.35;
export const BIKE_BODY_FRONT_Z = 1.45;

export interface CyclePalette {
  id: string;
  name: string;
  controlType: ControlType;
  colorHex: number;
  cssColor: string;
  emissiveHex: number;
}

export const CYCLE_CONFIGS: readonly CyclePalette[] = [
  {
    id: 'player',
    name: 'YOU',
    controlType: 'local',
    colorHex: 0x00f0ff,
    cssColor: '#00f0ff',
    emissiveHex: 0x00d8ff,
  },
  {
    id: 'ai-orange',
    name: 'CLU-01',
    controlType: 'ai',
    colorHex: 0xff7b00,
    cssColor: '#ff7b00',
    emissiveHex: 0xff6a00,
  },
  {
    id: 'ai-magenta',
    name: 'VEX-02',
    controlType: 'ai',
    colorHex: 0xff00cc,
    cssColor: '#ff00cc',
    emissiveHex: 0xe600b8,
  },
  {
    id: 'ai-yellow',
    name: 'SOL-03',
    controlType: 'ai',
    colorHex: 0xffe600,
    cssColor: '#ffe600',
    emissiveHex: 0xffcc00,
  },
];
