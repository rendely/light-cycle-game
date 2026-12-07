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

export const MAX_MULTIPLAYER_PLAYERS = 20;
export const MIN_MATCH_PLAYERS = 4;

export const MP_SIM_TICK_HZ = 25;
export const MP_SIM_DT = 1 / MP_SIM_TICK_HZ;
export const MP_INTERMISSION_SEC = 5.0;
export const MP_INPUT_MIN_INTERVAL_MS = 65;
export const MP_HEARTBEAT_TIMEOUT_MS = 15000;
export const MP_HEALTH_TIMEOUT_MS = 3000;

export interface ColorSlot {
  colorName: string;
  colorHex: number;
  cssColor: string;
  emissiveHex: number;
}

export const PLAYER_PALETTE: readonly ColorSlot[] = [
  { colorName: 'Cyan', colorHex: 0x00f0ff, cssColor: '#00f0ff', emissiveHex: 0x00d8ff },
  { colorName: 'Orange', colorHex: 0xff7b00, cssColor: '#ff7b00', emissiveHex: 0xff6a00 },
  { colorName: 'Magenta', colorHex: 0xff00cc, cssColor: '#ff00cc', emissiveHex: 0xe600b8 },
  { colorName: 'Yellow', colorHex: 0xffe600, cssColor: '#ffe600', emissiveHex: 0xffcc00 },
  { colorName: 'Lime', colorHex: 0x55ff00, cssColor: '#55ff00', emissiveHex: 0x44e000 },
  { colorName: 'Crimson', colorHex: 0xff2244, cssColor: '#ff2244', emissiveHex: 0xe61838 },
  { colorName: 'Violet', colorHex: 0xaa44ff, cssColor: '#aa44ff', emissiveHex: 0x922ee6 },
  { colorName: 'Mint', colorHex: 0x00ffaa, cssColor: '#00ffaa', emissiveHex: 0x00e094 },
  { colorName: 'Coral', colorHex: 0xff5e7e, cssColor: '#ff5e7e', emissiveHex: 0xe64969 },
  { colorName: 'Sky', colorHex: 0x33aaff, cssColor: '#33aaff', emissiveHex: 0x1f92eb },
  { colorName: 'Gold', colorHex: 0xffbb22, cssColor: '#ffbb22', emissiveHex: 0xe6a310 },
  { colorName: 'Teal', colorHex: 0x00d4b4, cssColor: '#00d4b4', emissiveHex: 0x00b89c },
  { colorName: 'Pink', colorHex: 0xff66e0, cssColor: '#ff66e0', emissiveHex: 0xe64cc7 },
  { colorName: 'Chartreuse', colorHex: 0xc8ff00, cssColor: '#c8ff00', emissiveHex: 0xb0e000 },
  { colorName: 'Cobalt', colorHex: 0x4d6bff, cssColor: '#4d6bff', emissiveHex: 0x3856e6 },
  { colorName: 'Peach', colorHex: 0xff9466, cssColor: '#ff9466', emissiveHex: 0xe67c4d },
  { colorName: 'Emerald', colorHex: 0x00e676, cssColor: '#00e676', emissiveHex: 0x00c864 },
  { colorName: 'Ruby', colorHex: 0xff0066, cssColor: '#ff0066', emissiveHex: 0xe0005a },
  { colorName: 'Lavender', colorHex: 0xcc88ff, cssColor: '#cc88ff', emissiveHex: 0xb56ee6 },
  { colorName: 'Ice', colorHex: 0x80f4ff, cssColor: '#80f4ff', emissiveHex: 0x60dfeb },
];

export function getBotNameForColor(colorName: string): string {
  return `Bot-${colorName}`;
}

export interface CyclePalette {
  id: string;
  name: string;
  controlType: ControlType;
  colorName: string;
  colorHex: number;
  cssColor: string;
  emissiveHex: number;
}

export const CYCLE_CONFIGS: readonly CyclePalette[] = [
  {
    id: 'player',
    name: 'YOU',
    controlType: 'local',
    ...PLAYER_PALETTE[0],
  },
  {
    id: 'ai-orange',
    name: getBotNameForColor(PLAYER_PALETTE[1].colorName),
    controlType: 'ai',
    ...PLAYER_PALETTE[1],
  },
  {
    id: 'ai-magenta',
    name: getBotNameForColor(PLAYER_PALETTE[2].colorName),
    controlType: 'ai',
    ...PLAYER_PALETTE[2],
  },
  {
    id: 'ai-yellow',
    name: getBotNameForColor(PLAYER_PALETTE[3].colorName),
    controlType: 'ai',
    ...PLAYER_PALETTE[3],
  },
];
