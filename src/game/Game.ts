import * as THREE from 'three';
import {
  BIKE_SPEED,
  BOOST_COOLDOWN_SEC,
  BOOST_DURATION_SEC,
  BOOST_SPEED_MULTIPLIER,
  BOOST_START_LOCK_SEC,
  CYCLE_CONFIGS,
  HIT_RADIUS,
  MAX_TURN_RATE,
  ROUND_COUNTDOWN_SEC,
  SELF_COLLISION_GRACE_TIME,
  TRAIL_EMITTER_OFFSET,
  type CyclePalette,
} from './constants.ts';
import { cyclesCollide, segmentHitsTrailQuad } from './collision.ts';
import {
  canActivateBoost,
  createInitialBoostState,
  stepBoostState,
  tryActivateBoost,
  type BoostState,
} from './math.ts';
import {
  LEVELS,
  getLevelById,
  getLevelForRound,
  stepGroundedOnSurface,
  type ArenaLevel,
  type LevelId,
} from './levels/index.ts';
import { Arena } from './Arena.ts';
import { CycleMesh } from './CycleMesh.ts';
import { TrailMesh } from './TrailMesh.ts';
import { EffectsManager } from './Effects.ts';
import { SceneRenderer } from './SceneRenderer.ts';
import { CameraController } from './CameraController.ts';
import { InputController } from './InputController.ts';
import { AiController, type AiCycleView } from './AiController.ts';
import { SphereRadar } from './SphereRadar.ts';
import { Hud } from './Hud.ts';
import { AudioEngine } from './AudioEngine.ts';
import { getProceduralTextures } from './Textures.ts';
import { RoundManager } from './RoundManager.ts';
import { SpectatorController } from './SpectatorController.ts';
import {
  MultiplayerClient,
  getSavedNickname,
  saveNickname,
} from './net/MultiplayerClient.ts';
import type {
  NetCycleMeta,
  RoomWelcomePayload,
  ServerMessage,
  ServerRoundOutcome,
  SimEvent,
} from './net/protocol.ts';
import type {
  CycleInputCommand,
  GameMode,
  ParticipantSummary,
  RoomPhase,
  RoomRosterEntry,
  RoundOutcome,
} from './types.ts';

interface CycleEntity {
  config: CyclePalette;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  fwd: THREE.Vector3;
  up: THREE.Vector3;
  netPos: THREE.Vector3;
  netFwd: THREE.Vector3;
  netUp: THREE.Vector3;
  hasNetTarget: boolean;
  alive: boolean;
  boost: BoostState;
  boostsUsed: number;
  steerInput: number;
  zoneSurgeTimer: number;
  speedMultiplier: number;
  activeZoneLabel: string | null;
  mesh: CycleMesh;
  trail: TrailMesh;
  radarStrokes: THREE.Vector3[][];
  lastRadarSample: THREE.Vector3;
}

export class Game {
  private readonly sceneRenderer: SceneRenderer;
  private readonly arena: Arena;
  private readonly effects: EffectsManager;
  private readonly cameraController: CameraController;
  private readonly input: InputController;
  private readonly ai = new AiController();
  private readonly radar: SphereRadar;
  private readonly hud: Hud;
  private readonly audio = new AudioEngine();
  private readonly roundManager = new RoundManager();
  private readonly spectator = new SpectatorController();
  private readonly mpClient: MultiplayerClient;

  private readonly cycles: CycleEntity[] = [];
  private readonly _tailPos = new THREE.Vector3();
  private readonly _rearDir = new THREE.Vector3();
  private readonly _tmpVecA = new THREE.Vector3();
  private readonly _tmpVecB = new THREE.Vector3();
  private readonly remoteInputs = new Map<string, CycleInputCommand>();

  private mode: GameMode = 'title';
  private round = 1;
  private startLevelOffset = 0;
  private currentLevel: ArenaLevel = LEVELS[0];
  private localPlayerId: string | null =
    CYCLE_CONFIGS.find((c) => c.controlType === 'local')?.id ?? null;
  private observedCycleId: string | null = null;
  private spectateInputLockTimer = 0;
  private countdownRemaining = 0;
  private lastCountdownInt = 0;

  // Online multiplayer client state
  private isMultiplayer = false;
  private mpMenuOpen = false;
  private mpPhase: RoomPhase = 'idle';
  private mpElapsed = 0;
  private mpIntermissionRemaining = 0;
  private mpWaitingForNextRound = false;
  private mpCanForceNextRound = false;
  private mpRoster: RoomRosterEntry[] = [];
  private mpHumansCount = 0;
  private mpMaxPlayers = 20;
  private mpHealthTimer: number | null = null;

  private totalTime = 0;
  private lastFrameTime = performance.now();
  private rafId = 0;

  constructor() {
    const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
    const radarCanvas = document.getElementById('radar-canvas') as HTMLCanvasElement;
    const boostBtn = document.getElementById('btn-boost-mobile') as HTMLButtonElement;
    const touchIndicator = document.getElementById('touch-indicator')!;
    const touchKnob = document.getElementById('touch-knob')!;

    this.sceneRenderer = new SceneRenderer(canvas);
    this.arena = new Arena(this.currentLevel);
    this.effects = new EffectsManager();
    this.sceneRenderer.scene.add(this.arena.group, this.effects.group);

    this.cameraController = new CameraController();
    this.radar = new SphereRadar(radarCanvas);
    this.hud = new Hud();
    this.hud.setNicknameValue(getSavedNickname());

    this.mpClient = new MultiplayerClient({
      onMessage: (msg) => this.handleServerMessage(msg),
      onPingUpdate: (pingMs) => this.hud.setLivePing(pingMs),
      onDisconnect: (reason, intentional) => this.handleMultiplayerDisconnect(reason, intentional),
    });

    this.rebuildCycles(CYCLE_CONFIGS);

    this.input = new InputController(canvas, boostBtn, touchIndicator, touchKnob, {
      onBoost: () => this.handleBoostInput(),
      onPauseToggle: () => this.togglePause(),
      onRestart: () => {
        if (!this.isMultiplayer && this.mode === 'gameover') {
          this.startNewRound(true);
        }
      },
      onMuteToggle: () => this.toggleAudio(),
      onSpectatePrev: () => {
        if (this.spectateInputLockTimer <= 0) {
          this.cycleSpectator(-1);
        }
      },
      onSpectateNext: () => {
        if (this.spectateInputLockTimer <= 0) {
          this.cycleSpectator(1);
        }
      },
      onForceNextRound: () => {
        if (this.spectateInputLockTimer <= 0) {
          this.forceStartNextRound();
        }
      },
      onRosterHold: (held) => {
        if (this.isMultiplayer && this.mode !== 'title') {
          this.hud.setRosterHeld(held);
        }
      },
    });

    this.bindUiButtons();
    window.addEventListener('resize', () => {
      this.sceneRenderer.resize(window.innerWidth, window.innerHeight);
    });

    this.exposeDebugHandle();
    this.resetArena();
    this.hud.setSelectedLevelChip(this.startLevelOffset);
    this.hud.setMultiplayerActive(false);
    this.hud.setScreen('title');

    this.startHealthPolling();
  }

  public start(): void {
    this.lastFrameTime = performance.now();
    const tick = (now: number) => {
      const rawDt = (now - this.lastFrameTime) / 1000;
      this.lastFrameTime = now;
      const dt = Math.min(0.05, Math.max(0.001, rawDt));
      this.update(dt);
      this.sceneRenderer.render();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    if (this.mpHealthTimer !== null) {
      window.clearInterval(this.mpHealthTimer);
      this.mpHealthTimer = null;
    }
    this.mpClient.dispose();
    this.audio.dispose();
    this.arena.dispose();
    this.effects.dispose();
    this.clearCycles();
    this.sceneRenderer.dispose();
    getProceduralTextures().dispose();
  }

  private clearCycles(): void {
    for (const c of this.cycles) {
      this.sceneRenderer.scene.remove(c.mesh.root, c.mesh.reticle, c.trail.mesh);
      c.mesh.dispose();
      c.trail.dispose();
    }
    this.cycles.length = 0;
  }

  private rebuildCycles(configs: readonly CyclePalette[]): void {
    this.clearCycles();
    for (const config of configs) {
      const mesh = new CycleMesh(config.colorHex, config.controlType === 'local');
      const trail = new TrailMesh(config.colorHex);
      this.sceneRenderer.scene.add(mesh.root, mesh.reticle, trail.mesh);

      this.cycles.push({
        config,
        pos: new THREE.Vector3(),
        prevPos: new THREE.Vector3(),
        fwd: new THREE.Vector3(0, 0, -1),
        up: new THREE.Vector3(0, 1, 0),
        netPos: new THREE.Vector3(),
        netFwd: new THREE.Vector3(0, 0, -1),
        netUp: new THREE.Vector3(0, 1, 0),
        hasNetTarget: false,
        alive: true,
        boost: createInitialBoostState(),
        boostsUsed: 0,
        steerInput: 0,
        zoneSurgeTimer: 0,
        speedMultiplier: 1,
        activeZoneLabel: null,
        mesh,
        trail,
        radarStrokes: [],
        lastRadarSample: new THREE.Vector3(),
      });
    }
  }

  public setRemoteInput(cycleId: string, cmd: CycleInputCommand): void {
    this.remoteInputs.set(cycleId, cmd);
  }

  public forceStartNextRound(): boolean {
    if (this.mode !== 'playing') return false;
    if (this.isMultiplayer) {
      if (!this.mpCanForceNextRound) return false;
      this.audio.unlock();
      this.audio.playSpectateSwitch();
      this.mpClient.sendSkipRound();
      return true;
    }

    const summaries = this.getParticipantSummaries();
    if (!this.roundManager.canForceNextRound(summaries)) return false;

    this.audio.unlock();
    this.audio.playSpectateSwitch();
    this.startNewRound(true);
    return true;
  }

  public cycleSpectator(direction: 1 | -1): void {
    if (this.mode !== 'playing') return;
    const summaries = this.getParticipantSummaries();
    const res = this.spectator.cycle(direction, summaries, this.localPlayerId);
    if (!res.target) return;

    this.observedCycleId = res.target.id;
    if (res.targetChanged) {
      const targetCycle = this.getCycleById(res.target.id);
      if (targetCycle) {
        this.cameraController.snapToCycle(
          targetCycle.pos,
          targetCycle.fwd,
          targetCycle.up,
          this.currentLevel
        );
      }
      this.audio.playSpectateSwitch();
    }
  }

  private getCycleById(id: string): CycleEntity | null {
    return this.cycles.find((c) => c.config.id === id) ?? null;
  }

  private getLocalCycle(): CycleEntity | null {
    if (this.localPlayerId === null) return null;
    return this.getCycleById(this.localPlayerId);
  }

  private getParticipantSummaries(): ParticipantSummary[] {
    return this.cycles.map((c) => ({
      id: c.config.id,
      name: c.config.name,
      controlType: c.config.controlType,
      alive: c.alive,
      colorHex: c.config.colorHex,
      cssColor: c.config.cssColor,
    }));
  }

  private bindUiButtons(): void {
    document.getElementById('btn-start')?.addEventListener('click', () => {
      this.audio.unlock();
      this.hud.setMultiplayerError(null);
      this.isMultiplayer = false;
      this.mpMenuOpen = false;
      this.hud.setMultiplayerActive(false);
      this.localPlayerId = CYCLE_CONFIGS.find((c) => c.controlType === 'local')?.id ?? null;
      this.rebuildCycles(CYCLE_CONFIGS);
      this.round = 1;
      this.startNewRound(false);
    });

    document.getElementById('btn-join-mp')?.addEventListener('click', () => {
      this.joinMultiplayer();
    });

    document.getElementById('input-nickname')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.joinMultiplayer();
      }
    });

    document.getElementById('btn-resume')?.addEventListener('click', () => {
      this.audio.unlock();
      if (this.isMultiplayer) {
        this.mpMenuOpen = false;
        this.hud.setScreen(this.mpPhase === 'intermission' ? 'gameover' : 'playing');
      } else if (this.mode === 'paused') {
        this.mode = 'playing';
        this.hud.setScreen('playing');
      }
    });

    document.getElementById('btn-leave-mp-pause')?.addEventListener('click', () => {
      this.audio.unlock();
      this.leaveMultiplayer();
    });

    document.getElementById('btn-leave-mp-gameover')?.addEventListener('click', () => {
      this.audio.unlock();
      this.leaveMultiplayer();
    });

    document.getElementById('btn-players')?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.hud.toggleRosterPinned();
    });

    document.getElementById('btn-restart-pause')?.addEventListener('click', () => {
      this.audio.unlock();
      this.startNewRound(false);
    });

    document.getElementById('btn-next-level-pause')?.addEventListener('click', () => {
      this.audio.unlock();
      this.startNewRound(true);
    });

    document.getElementById('btn-restart')?.addEventListener('click', () => {
      this.audio.unlock();
      this.startNewRound(true);
    });

    document.getElementById('btn-pause')?.addEventListener('click', () => {
      this.togglePause();
    });

    document.getElementById('btn-audio')?.addEventListener('click', () => {
      this.audio.unlock();
      this.toggleAudio();
    });

    document.querySelectorAll<HTMLButtonElement>('.level-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.levelIndex ?? '0');
        if (!Number.isFinite(idx)) return;
        this.startLevelOffset = ((idx % LEVELS.length) + LEVELS.length) % LEVELS.length;
        this.round = 1;
        this.hud.setSelectedLevelChip(this.startLevelOffset);
        this.resetArena();
      });
    });

    document.getElementById('btn-spectate-prev')?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.audio.unlock();
      this.cycleSpectator(-1);
    });

    document.getElementById('btn-spectate-next')?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.audio.unlock();
      this.cycleSpectator(1);
    });

    document.getElementById('btn-force-next-round')?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.audio.unlock();
      this.forceStartNextRound();
    });
  }

  private toggleAudio(): void {
    const muted = this.audio.toggleMute();
    this.hud.setMuted(muted);
  }

  private togglePause(): void {
    if (this.isMultiplayer) {
      if (this.mode === 'title') return;
      this.mpMenuOpen = !this.mpMenuOpen;
      if (this.mpMenuOpen) {
        this.hud.setScreen('paused');
      } else {
        this.hud.setScreen(this.mpPhase === 'intermission' ? 'gameover' : 'playing');
      }
      return;
    }

    if (this.mode === 'playing') {
      this.mode = 'paused';
      this.audio.updateEngine(false, false, 0);
      this.hud.setScreen('paused');
    } else if (this.mode === 'paused') {
      this.mode = 'playing';
      this.hud.setScreen('playing');
    }
  }

  private startNewRound(incrementRound: boolean): void {
    if (incrementRound) this.round += 1;
    this.input.setSpectating(false);
    this.hud.updateSpectator({
      active: false,
      isHoldingDerez: false,
      targetName: null,
      targetColor: null,
      targetControlType: null,
      index: -1,
      total: 0,
      canForceNextRound: false,
      aliveHumansCount: 0,
    });
    this.resetArena();
    this.input.resetSteering();
    this.mode = 'playing';
    this.countdownRemaining = ROUND_COUNTDOWN_SEC;
    this.lastCountdownInt = Math.ceil(ROUND_COUNTDOWN_SEC);
    this.hud.setScreen('playing');
    this.hud.showLevelBanner(this.currentLevel, this.round);
    this.hud.updateCountdown(this.countdownRemaining);
    this.audio.playCountdownBeep(false);
  }

  private resetArena(): void {
    this.ai.reset();
    this.effects.clear();
    this.spectator.reset();
    this.remoteInputs.clear();
    this.spectateInputLockTimer = 0;
    this.countdownRemaining = 0;
    this.lastCountdownInt = 0;

    this.currentLevel = getLevelForRound(this.round, this.startLevelOffset);
    this.arena.setLevel(this.currentLevel);

    const spawns = this.currentLevel.getSpawns(this.cycles.length);

    this.cycles.forEach((c, i) => {
      const sp = spawns[i % spawns.length];
      this.currentLevel.projectToSurface(sp.pos, c.pos);
      c.prevPos.copy(c.pos);
      this.currentLevel.inwardNormal(c.pos, c.up);

      c.fwd.copy(sp.fwd);
      c.fwd.addScaledVector(c.up, -c.fwd.dot(c.up));
      if (c.fwd.lengthSq() < 1e-4) {
        c.fwd.set(0, 0, -1).addScaledVector(c.up, c.up.z).normalize();
      } else {
        c.fwd.normalize();
      }

      c.alive = true;
      c.boost = createInitialBoostState();
      c.boostsUsed = 0;
      c.steerInput = 0;
      c.zoneSurgeTimer = 0;
      c.speedMultiplier = 1;
      c.activeZoneLabel = null;

      c.mesh.setVisible(true);
      c.mesh.setWallActive(true);
      c.mesh.setBoostActive(false);
      c.mesh.updateLandingReticle(false);
      c.mesh.syncTransform(c.pos, c.fwd, c.up, 0, 0, 1);

      // Permanent light wall ribbon starts immediately from spawn
      c.trail.reset();
      this.computeTailPos(c, this._tailPos);
      c.trail.beginRibbon(this._tailPos, c.up, c.fwd);

      c.radarStrokes = [[c.pos.clone()]];
      c.lastRadarSample.copy(c.pos);
    });

    this.roundManager.startRound(this.round, this.getParticipantSummaries(), this.localPlayerId);

    const focusCycle = this.getLocalCycle() ?? this.cycles[0];
    this.observedCycleId = focusCycle.config.id;
    this.cameraController.snapToCycle(
      focusCycle.pos,
      focusCycle.fwd,
      focusCycle.up,
      this.currentLevel
    );
  }

  private pruneRadarHistory(cycle: CycleEntity): void {
    let total = 0;
    for (const s of cycle.radarStrokes) total += s.length;
    while (total > 180 && cycle.radarStrokes.length > 0) {
      const oldest = cycle.radarStrokes[0];
      if (oldest.length > 2) {
        oldest.shift();
        total -= 1;
      } else if (cycle.radarStrokes.length > 1) {
        total -= oldest.length;
        cycle.radarStrokes.shift();
      } else {
        break;
      }
    }
  }

  private handleBoostInput(): void {
    this.audio.unlock();
    if (this.mode !== 'playing') return;
    if (this.isMultiplayer) {
      if (this.mpMenuOpen || this.mpPhase !== 'playing' || this.mpWaitingForNextRound) return;
      const local = this.getLocalCycle();
      if (!local || !local.alive) return;
      if (!canActivateBoost(local.boost, this.mpElapsed, BOOST_START_LOCK_SEC)) {
        this.audio.playBoostUnavailable();
        return;
      }
      this.mpClient.sendInput(this.input.getSteer(), true);
      return;
    }

    const local = this.getLocalCycle();
    if (!local || !local.alive) return;

    if (!this.executeBoost(local, true)) {
      this.audio.playBoostUnavailable();
    }
  }

  private executeBoost(cycle: CycleEntity, playFeedback: boolean): boolean {
    if (this.countdownRemaining > 0) {
      return false;
    }
    const elapsed = this.roundManager.getElapsed();
    if (!tryActivateBoost(cycle.boost, BOOST_DURATION_SEC, elapsed, BOOST_START_LOCK_SEC)) {
      return false;
    }

    cycle.boostsUsed += 1;
    cycle.mesh.setBoostActive(true);

    this.effects.spawnPulseRing(cycle.pos, cycle.up, cycle.config.colorHex, 5.2, 0.4);
    this._rearDir.copy(cycle.fwd).negate();
    this.effects.spawnSparks(
      cycle.pos,
      this._rearDir,
      cycle.config.colorHex,
      20,
      18,
      0.38
    );

    if (playFeedback && cycle.config.id === this.observedCycleId) {
      this.cameraController.addShake(0.22);
      this.audio.playBoost();
    }
    return true;
  }

  private update(dt: number): void {
    this.totalTime += dt;
    this.effects.update(dt);
    this.hud.tickLevelBanner(dt);

    for (const c of this.cycles) {
      c.trail.update(this.totalTime, dt);
    }

    if (this.isMultiplayer) {
      const steer = this.mpMenuOpen ? 0 : this.input.update(dt);
      this.updateMultiplayer(dt, steer);
      return;
    }

    if (this.mode === 'paused') {
      this.audio.setMusicMode('paused', false);
      this.arena.update(this.totalTime, 0, this.cyclesToArenaData());
      return;
    }

    const steer = this.input.update(dt);

    if (this.mode === 'title') {
      this.audio.setMusicMode('title', false);
      this.stepSimulation(dt, true, 0);
      this.cameraController.updateAttract(
        this.sceneRenderer.camera,
        this.totalTime,
        dt,
        this.currentLevel
      );
      const aliveCount = this.cycles.filter((c) => c.alive).length;
      if (aliveCount <= 1) {
        this.resetArena();
      }
      const p0 = this.cycles[0];
      this.sceneRenderer.updateHeroLight(p0.pos, p0.fwd, p0.up);
      this.arena.update(this.totalTime, this.audio.getBeatPulse(), this.cyclesToArenaData());
      return;
    }

    if (this.mode === 'playing') {
      this.hud.tickCountdownGo(dt);

      if (this.countdownRemaining > 0) {
        this.countdownRemaining = Math.max(0, this.countdownRemaining - dt);
        const nextInt = Math.ceil(this.countdownRemaining);
        if (nextInt > 0 && nextInt < this.lastCountdownInt) {
          this.lastCountdownInt = nextInt;
          this.audio.playCountdownBeep(false);
        }
        if (this.countdownRemaining > 0) {
          this.hud.updateCountdown(this.countdownRemaining);
        } else {
          this.lastCountdownInt = 0;
          this.audio.playCountdownBeep(true);
          this.hud.showCountdownGo();
        }

        const focusCycle =
          (this.observedCycleId ? this.getCycleById(this.observedCycleId) : null) ??
          this.getLocalCycle() ??
          this.cycles[0];

        this.cameraController.updateChase(
          this.sceneRenderer.camera,
          focusCycle.pos,
          focusCycle.fwd,
          focusCycle.up,
          dt,
          this.currentLevel,
          0
        );
        this.sceneRenderer.updateHeroLight(focusCycle.pos, focusCycle.fwd, focusCycle.up);
        this.audio.setMusicMode('playing', false);
        this.audio.updateEngine(false, false, 0);

        this.hud.updateGameplay({
          round: this.roundManager.getRound(),
          levelShortName: this.currentLevel.shortName,
          levelAccentCss: this.currentLevel.accentCss,
          zoneLabel: null,
          aliveCount: this.cycles.length,
          totalCount: this.cycles.length,
          elapsed: 0,
          boostActive: false,
          boostRemaining: 0,
          boostCharge: 1,
          boostLockRemaining: BOOST_START_LOCK_SEC,
          steer: 0,
        });

        this.radar.render(
          this.cycles.map((c) => ({
            pos: c.pos,
            cssColor: c.config.cssColor,
            alive: c.alive,
            isFocused: c.config.id === focusCycle.config.id,
            trailStrokes: c.radarStrokes,
          })),
          focusCycle.fwd,
          focusCycle.up,
          this.currentLevel
        );
        this.arena.update(this.totalTime, this.audio.getBeatPulse(), this.cyclesToArenaData());
        return;
      }

      this.spectateInputLockTimer = Math.max(0, this.spectateInputLockTimer - dt);
      this.stepSimulation(dt, false, steer);

      const summaries = this.getParticipantSummaries();
      const local = this.getLocalCycle();
      const roundStep = this.roundManager.step(
        dt,
        summaries,
        local ? { boostsUsed: local.boostsUsed } : undefined
      );

      if (roundStep.roundJustTriggeredEnd && roundStep.winner?.id === this.localPlayerId) {
        this.audio.playVictory();
      }

      const specState = this.spectator.update(dt, summaries, this.localPlayerId);
      this.input.setSpectating(specState.isSpectating);
      this.observedCycleId = specState.target?.id ?? null;

      if (specState.targetChanged && specState.target) {
        const nextCycle = this.getCycleById(specState.target.id);
        if (nextCycle) {
          this.cameraController.snapToCycle(
            nextCycle.pos,
            nextCycle.fwd,
            nextCycle.up,
            this.currentLevel
          );
        }
      }

      const observed = this.observedCycleId ? this.getCycleById(this.observedCycleId) : null;

      if (observed && observed.alive) {
        const boostFactor = observed.boost.active
          ? 1.0
          : Math.max(0, Math.min(0.6, (observed.speedMultiplier - 1) / 0.35));
        this.cameraController.updateChase(
          this.sceneRenderer.camera,
          observed.pos,
          observed.fwd,
          observed.up,
          dt,
          this.currentLevel,
          boostFactor
        );
        this.sceneRenderer.updateHeroLight(observed.pos, observed.fwd, observed.up);
      } else {
        this.cameraController.updateDerezHold(
          this.sceneRenderer.camera,
          dt,
          this.currentLevel
        );
      }

      const observedAlive = Boolean(observed && observed.alive);
      const observedBoosting = Boolean(observedAlive && observed!.boost.active);
      this.audio.setMusicMode('playing', observedBoosting);
      this.audio.updateEngine(
        observedAlive,
        observedBoosting,
        observedAlive ? Math.abs(observed!.steerInput) : 0
      );

      const hudTarget = observed ?? local ?? this.cycles[0];
      const aliveCount = summaries.filter((s) => s.alive).length;
      const boostLockRemaining = Math.max(0, BOOST_START_LOCK_SEC - this.roundManager.getElapsed());

      this.hud.updateGameplay({
        round: this.roundManager.getRound(),
        levelShortName: this.currentLevel.shortName,
        levelAccentCss: this.currentLevel.accentCss,
        zoneLabel: observedAlive ? hudTarget.activeZoneLabel : null,
        aliveCount,
        totalCount: this.cycles.length,
        elapsed: this.roundManager.getElapsed(),
        boostActive: hudTarget.boost.active,
        boostRemaining: hudTarget.boost.remainingSec,
        boostCharge: hudTarget.boost.charge,
        boostLockRemaining,
        steer: observedAlive ? hudTarget.steerInput : 0,
      });

      this.hud.updateSpectator({
        active: specState.isSpectating,
        isHoldingDerez: specState.isHoldingDerez,
        targetName: specState.target?.name ?? null,
        targetColor: specState.target?.cssColor ?? null,
        targetControlType: specState.target?.controlType ?? null,
        index: specState.index,
        total: specState.total,
        canForceNextRound: this.roundManager.canForceNextRound(summaries),
        aliveHumansCount: this.roundManager.getAliveHumansCount(summaries),
      });

      const radarObserver = observed ?? local ?? this.cycles[0];
      this.radar.render(
        this.cycles.map((c) => ({
          pos: c.pos,
          cssColor: c.config.cssColor,
          alive: c.alive,
          isFocused: c.config.id === radarObserver.config.id,
          trailStrokes: c.radarStrokes,
        })),
        radarObserver.fwd,
        radarObserver.up,
        this.currentLevel
      );

      if (roundStep.outcome) {
        this.mode = 'gameover';
        this.input.setSpectating(false);
        this.audio.updateEngine(false, false, 0);
        this.hud.setRoundResult(roundStep.outcome);
        this.hud.setNextLevelPreview(getLevelForRound(this.round + 1, this.startLevelOffset));
        this.hud.setScreen('gameover');
      }
    } else if (this.mode === 'gameover') {
      this.audio.setMusicMode('gameover', false);
      this.cameraController.updateAttract(
        this.sceneRenderer.camera,
        this.totalTime,
        dt,
        this.currentLevel
      );
    }

    this.arena.update(this.totalTime, this.audio.getBeatPulse(), this.cyclesToArenaData());
  }

  private stepSimulation(dt: number, attractMode: boolean, localSteer: number): void {
    const substeps = dt > 0.018 ? 2 : 1;
    const subDt = dt / substeps;
    const elapsed = this.roundManager.getElapsed();

    const aiViews: AiCycleView[] = this.cycles.map((c) => ({
      id: c.config.id,
      alive: c.alive,
      boostActive: c.boost.active,
      boostReady: canActivateBoost(c.boost, elapsed, BOOST_START_LOCK_SEC),
      boostRemaining: c.boost.remainingSec,
      speedMultiplier: c.speedMultiplier,
      pos: c.pos,
      fwd: c.fwd,
      up: c.up,
      segments: c.trail.segments,
    }));

    for (let s = 0; s < substeps; s++) {
      for (let i = 0; i < this.cycles.length; i++) {
        const cycle = this.cycles[i];
        const view = aiViews[i];
        view.alive = cycle.alive;
        view.boostActive = cycle.boost.active;
        view.boostReady = canActivateBoost(cycle.boost, elapsed, BOOST_START_LOCK_SEC);
        view.boostRemaining = cycle.boost.remainingSec;
        view.speedMultiplier = cycle.speedMultiplier;
      }

      for (let i = 0; i < this.cycles.length; i++) {
        const cycle = this.cycles[i];
        if (!cycle.alive) continue;

        cycle.prevPos.copy(cycle.pos);

        if (attractMode || cycle.config.controlType === 'ai') {
          const decision = this.ai.decide(aiViews[i], aiViews, elapsed, subDt, this.currentLevel);
          cycle.steerInput = decision.steer;
          if (decision.boost) {
            this.executeBoost(cycle, !attractMode);
          }
        } else if (cycle.config.controlType === 'local') {
          cycle.steerInput = localSteer;
        } else {
          const remoteCmd = this.remoteInputs.get(cycle.config.id);
          cycle.steerInput = remoteCmd?.steer ?? 0;
          if (remoteCmd?.boost) {
            this.executeBoost(cycle, false);
            remoteCmd.boost = false;
          }
        }

        const zone = this.currentLevel.getZoneModifier(cycle.pos, cycle.fwd);
        stepBoostState(cycle.boost, subDt, BOOST_COOLDOWN_SEC, zone.boostRechargeMultiplier);
        cycle.mesh.setBoostActive(cycle.boost.active);

        if (zone.surgeDuration > 0) {
          cycle.zoneSurgeTimer = Math.max(cycle.zoneSurgeTimer, zone.surgeDuration);
        } else {
          cycle.zoneSurgeTimer = Math.max(0, cycle.zoneSurgeTimer - subDt);
        }

        const zoneMult = Math.max(zone.speedMultiplier, cycle.zoneSurgeTimer > 0 ? 1.2 : 1.0);
        const effectiveSpeedMult =
          (cycle.boost.active ? BOOST_SPEED_MULTIPLIER : 1.0) * zoneMult;
        cycle.speedMultiplier = effectiveSpeedMult;
        cycle.activeZoneLabel = cycle.boost.active
          ? 'BOOST ×1.5'
          : zone.zoneLabel ?? (cycle.zoneSurgeTimer > 0 ? 'SLIPSTREAM' : null);

        const res = stepGroundedOnSurface(
          this.currentLevel,
          cycle.pos,
          cycle.fwd,
          cycle.steerInput,
          BIKE_SPEED * effectiveSpeedMult,
          MAX_TURN_RATE,
          subDt
        );
        cycle.pos.copy(res.pos);
        cycle.fwd.copy(res.fwd);
        cycle.up.copy(res.up);

        // Permanent light wall extrusion while alive
        this.computeTailPos(cycle, this._tailPos);
        cycle.trail.appendPoint(this._tailPos, cycle.up, elapsed, cycle.fwd);

        if (cycle.pos.distanceToSquared(cycle.lastRadarSample) >= 7.5) {
          let stroke = cycle.radarStrokes[cycle.radarStrokes.length - 1];
          if (!stroke) {
            stroke = [];
            cycle.radarStrokes.push(stroke);
          }
          stroke.push(cycle.pos.clone());
          cycle.lastRadarSample.copy(cycle.pos);
          this.pruneRadarHistory(cycle);
        }
      }

      this.checkCollisions(attractMode);
    }

    for (const cycle of this.cycles) {
      if (!cycle.alive) continue;
      const wheelSpeed = BIKE_SPEED * cycle.speedMultiplier;
      cycle.mesh.syncTransform(
        cycle.pos,
        cycle.fwd,
        cycle.up,
        cycle.steerInput,
        0,
        dt,
        wheelSpeed
      );
    }
  }

  private checkCollisions(attractMode: boolean): void {
    const derezQueue: Array<{ cycle: CycleEntity; killerId: string | null }> = [];
    const elapsed = this.roundManager.getElapsed();

    for (const cycle of this.cycles) {
      if (!cycle.alive) continue;
      let crashed = false;
      let killerId: string | null = null;

      for (const owner of this.cycles) {
        if (!owner.alive) continue;
        const segs = owner.trail.segments;
        const isSelf = owner === cycle;

        for (let i = 0; i < segs.length; i++) {
          const seg = segs[i];
          if (isSelf && elapsed - seg.createdAt < SELF_COLLISION_GRACE_TIME) {
            continue;
          }
          if (
            segmentHitsTrailQuad(cycle.prevPos, cycle.pos, cycle.up, seg, HIT_RADIUS, cycle.fwd)
          ) {
            crashed = true;
            killerId = isSelf ? null : owner.config.id;
            break;
          }
        }
        if (crashed) break;
      }

      if (!crashed && elapsed > 1.4) {
        for (const other of this.cycles) {
          if (other === cycle || !other.alive) continue;
          if (
            cyclesCollide(
              cycle.prevPos,
              cycle.pos,
              cycle.fwd,
              cycle.up,
              other.prevPos,
              other.pos,
              other.fwd,
              other.up
            )
          ) {
            crashed = true;
            killerId = other.config.id;
            break;
          }
        }
      }

      if (crashed) {
        derezQueue.push({ cycle, killerId });
      }
    }

    for (const item of derezQueue) {
      this.derezCycle(item.cycle, item.killerId, attractMode);
    }
  }

  private derezCycle(cycle: CycleEntity, killerId: string | null, attractMode: boolean): void {
    if (!cycle.alive) return;
    cycle.alive = false;
    cycle.radarStrokes = [];
    cycle.mesh.setWallActive(false);
    cycle.mesh.setBoostActive(false);
    cycle.mesh.setVisible(false);
    cycle.trail.startDerezFade();

    this.effects.spawnPulseRing(cycle.pos, cycle.up, cycle.config.colorHex, 9.0, 0.65);
    this.effects.spawnSparks(cycle.pos, cycle.up, cycle.config.colorHex, 42, 24, 0.75);

    if (!attractMode) {
      this.roundManager.recordElimination(cycle.config.id, killerId, cycle.boostsUsed);

      if (cycle.config.id === this.localPlayerId) {
        this.cameraController.addShake(1.0);
        this.audio.playDerez();
        this.input.resetSteering();
        this.spectateInputLockTimer = 0.25;
        this.spectator.onLocalEliminated(
          killerId,
          this.getParticipantSummaries(),
          this.localPlayerId
        );
      } else if (cycle.config.id === this.observedCycleId) {
        this.cameraController.addShake(0.85);
        this.audio.playDerez();
      }
    }
  }

  private computeTailPos(cycle: CycleEntity, out: THREE.Vector3): THREE.Vector3 {
    out.copy(cycle.pos).addScaledVector(cycle.fwd, -TRAIL_EMITTER_OFFSET);
    this.currentLevel.projectToSurface(out, out);
    return out;
  }

  private cyclesToArenaData(): Array<{
    pos: THREE.Vector3;
    fwd: THREE.Vector3;
    colorHex: number;
    alive: boolean;
  }> {
    const aliveCycles = this.cycles.filter((c) => c.alive);
    if (aliveCycles.length <= 4) {
      return aliveCycles.map((c) => ({
        pos: c.pos,
        fwd: c.fwd,
        colorHex: c.config.colorHex,
        alive: c.alive,
      }));
    }

    const focus =
      (this.observedCycleId ? this.getCycleById(this.observedCycleId) : null) ??
      this.getLocalCycle() ??
      aliveCycles[0];

    const sorted = aliveCycles
      .map((c) => ({
        c,
        distSq: c === focus ? -1 : c.pos.distanceToSquared(focus.pos),
      }))
      .sort((a, b) => a.distSq - b.distSq)
      .slice(0, 4);

    return sorted.map(({ c }) => ({
      pos: c.pos,
      fwd: c.fwd,
      colorHex: c.config.colorHex,
      alive: c.alive,
    }));
  }

  // ---------------------------------------------------------------------------
  // Online Multiplayer Integration
  // ---------------------------------------------------------------------------

  private startHealthPolling(): void {
    if (!this.mpClient.isConfigured()) {
      this.hud.setMultiplayerAvailability({ reachable: false });
      return;
    }

    void this.refreshBackendHealth();
    this.mpHealthTimer = window.setInterval(() => {
      if (this.mode === 'title' && !this.isMultiplayer) {
        void this.refreshBackendHealth();
      }
    }, 10000);
  }

  private async refreshBackendHealth(): Promise<void> {
    const status = await this.mpClient.checkHealth();
    if (!this.isMultiplayer) {
      this.hud.setMultiplayerAvailability(status);
    }
  }

  private joinMultiplayer(): void {
    if (this.isMultiplayer || !this.mpClient.isConfigured()) return;
    this.audio.unlock();
    const nickname = this.hud.getNicknameValue();
    saveNickname(nickname);
    this.hud.setMultiplayerError(null);
    this.hud.setMultiplayerConnecting(true);
    this.mpClient.connect(nickname);
  }

  private leaveMultiplayer(errorMessage: string | null = null): void {
    this.mpClient.disconnect();
    this.isMultiplayer = false;
    this.mpMenuOpen = false;
    this.mpPhase = 'idle';
    this.mpWaitingForNextRound = false;
    this.mpCanForceNextRound = false;
    this.mpRoster = [];
    this.mpHumansCount = 0;

    this.input.setSpectating(false);
    this.input.resetSteering();
    this.audio.updateEngine(false, false, 0);
    this.hud.setMultiplayerActive(false);
    this.hud.setMultiplayerConnecting(false);
    this.hud.setMultiplayerError(errorMessage);

    this.localPlayerId = CYCLE_CONFIGS.find((c) => c.controlType === 'local')?.id ?? null;
    this.rebuildCycles(CYCLE_CONFIGS);
    this.round = 1;
    this.resetArena();
    this.mode = 'title';
    this.hud.setScreen('title');

    void this.refreshBackendHealth();
  }

  private handleMultiplayerDisconnect(reason: string, intentional: boolean): void {
    if (intentional) return;
    if (this.isMultiplayer) {
      this.leaveMultiplayer(`DISCONNECTED (${reason.toUpperCase()})`);
    } else {
      this.hud.setMultiplayerConnecting(false);
      this.hud.setMultiplayerError(reason);
      void this.refreshBackendHealth();
    }
  }

  private handleServerMessage(msg: ServerMessage): void {
    switch (msg.t) {
      case 'welcome':
        this.applyWelcome(msg.data);
        break;
      case 'round_start':
        this.applyRoundStart(msg.round, msg.levelId, msg.countdown, msg.cycles, msg.roster);
        break;
      case 'snap':
        this.applySnapshot(msg);
        break;
      case 'roster':
        this.mpRoster = msg.roster;
        this.mpHumansCount = msg.humans;
        this.mpMaxPlayers = msg.maxPlayers;
        this.mpCanForceNextRound = msg.canForceNextRound;
        this.hud.updateRoster(this.mpRoster, this.mpHumansCount, this.mpMaxPlayers, this.localPlayerId);
        break;
      case 'round_end':
        this.applyRoundEnd(msg.outcome, msg.nextLevelId, msg.intermission, msg.roster);
        break;
      case 'error':
        this.leaveMultiplayer(msg.message);
        break;
      case 'pong':
        break;
    }
  }

  private buildCyclesFromNetMeta(netCycles: readonly NetCycleMeta[], localId: string): void {
    const palettes: CyclePalette[] = netCycles.map((nc) => ({
      id: nc.id,
      name: nc.name,
      controlType: nc.id === localId ? 'local' : nc.controlType,
      colorName: nc.colorName,
      colorHex: nc.colorHex,
      cssColor: nc.cssColor,
      emissiveHex: nc.emissiveHex,
    }));

    this.rebuildCycles(palettes);

    for (let i = 0; i < netCycles.length; i++) {
      const nc = netCycles[i];
      const c = this.cycles[i];
      c.pos.set(nc.pose[0], nc.pose[1], nc.pose[2]);
      c.prevPos.copy(c.pos);
      c.fwd.set(nc.pose[3], nc.pose[4], nc.pose[5]).normalize();
      c.up.set(nc.pose[6], nc.pose[7], nc.pose[8]).normalize();
      c.netPos.copy(c.pos);
      c.netFwd.copy(c.fwd);
      c.netUp.copy(c.up);
      c.hasNetTarget = true;

      c.alive = nc.alive;
      c.steerInput = nc.steer;
      c.speedMultiplier = nc.speedMult;
      c.boost.active = nc.boostActive;
      c.boost.remainingSec = nc.boostRem;
      c.boost.charge = nc.boostCharge;
      c.activeZoneLabel = nc.zoneLabel;

      c.mesh.setVisible(c.alive);
      c.mesh.setWallActive(c.alive);
      c.mesh.setBoostActive(c.alive && c.boost.active);
      c.mesh.updateLandingReticle(false);
      c.mesh.syncTransform(c.pos, c.fwd, c.up, c.steerInput, 0, 1);

      c.trail.reset();
      if (c.alive) {
        this.computeTailPos(c, this._tailPos);
        c.trail.beginRibbon(this._tailPos, c.up, c.fwd);
        c.radarStrokes = [[c.pos.clone()]];
        c.lastRadarSample.copy(c.pos);
      } else {
        c.radarStrokes = [];
      }
    }
  }

  private replayTrailPoints(cycle: CycleEntity, flatPoints: readonly number[], elapsed: number): void {
    if (flatPoints.length < 6) return;
    for (let i = 0; i + 5 < flatPoints.length; i += 6) {
      this._tmpVecA.set(flatPoints[i], flatPoints[i + 1], flatPoints[i + 2]);
      this._tmpVecB.set(flatPoints[i + 3], flatPoints[i + 4], flatPoints[i + 5]).normalize();

      if (!cycle.trail.isRibbonActive()) {
        cycle.trail.beginRibbon(this._tmpVecA, this._tmpVecB, cycle.fwd);
      } else {
        cycle.trail.appendPoint(this._tmpVecA, this._tmpVecB, elapsed, cycle.fwd);
      }

      if (this._tmpVecA.distanceToSquared(cycle.lastRadarSample) >= 7.5) {
        let stroke = cycle.radarStrokes[cycle.radarStrokes.length - 1];
        if (!stroke) {
          stroke = [];
          cycle.radarStrokes.push(stroke);
        }
        stroke.push(this._tmpVecA.clone());
        cycle.lastRadarSample.copy(this._tmpVecA);
        this.pruneRadarHistory(cycle);
      }
    }
  }

  private applyWelcome(welcome: RoomWelcomePayload): void {
    this.isMultiplayer = true;
    this.mpMenuOpen = false;
    this.localPlayerId = welcome.playerId;
    this.mpPhase = welcome.phase;
    this.round = welcome.round;
    this.mpElapsed = welcome.elapsed;
    this.countdownRemaining = welcome.countdown;
    this.lastCountdownInt = Math.ceil(welcome.countdown);
    this.mpIntermissionRemaining = welcome.intermission;
    this.mpWaitingForNextRound = welcome.waitingForNextRound;
    this.mpCanForceNextRound = welcome.canForceNextRound;
    this.mpRoster = welcome.roster;
    this.mpHumansCount = welcome.roster.filter((r) => !r.isBot).length;

    this.hud.setMultiplayerConnecting(false);
    this.hud.setMultiplayerError(null);
    this.hud.setMultiplayerActive(true);
    this.hud.updateRoster(this.mpRoster, this.mpHumansCount, this.mpMaxPlayers, this.localPlayerId);

    this.effects.clear();
    this.spectator.reset();
    this.input.resetSteering();
    this.spectateInputLockTimer = 0;

    this.currentLevel = getLevelById(welcome.levelId);
    this.arena.setLevel(this.currentLevel);
    this.buildCyclesFromNetMeta(welcome.cycles, welcome.playerId);

    // Replay full trail history so mid-round spectators immediately see every active light wall
    for (const c of this.cycles) {
      const pts = welcome.trails[c.config.id];
      if (pts && pts.length >= 6) {
        c.trail.reset();
        c.radarStrokes = [];
        c.lastRadarSample.set(Infinity, Infinity, Infinity);
        this.replayTrailPoints(c, pts, welcome.elapsed);
      }
    }

    if (welcome.phase === 'intermission' && welcome.lastOutcome) {
      this.applyRoundEnd(
        welcome.lastOutcome,
        welcome.nextLevelId,
        welcome.intermission,
        welcome.roster
      );
      return;
    }

    this.mode = 'playing';
    this.hud.setScreen('playing');
    this.hud.showLevelBanner(this.currentLevel, this.round);

    if (welcome.phase === 'countdown' && welcome.countdown > 0) {
      this.hud.updateCountdown(welcome.countdown);
      this.audio.playCountdownBeep(false);
    }

    const focusCycle =
      (!this.mpWaitingForNextRound ? this.getLocalCycle() : null) ??
      this.cycles.find((c) => c.alive) ??
      this.cycles[0];

    if (focusCycle) {
      this.observedCycleId = focusCycle.config.id;
      this.cameraController.snapToCycle(
        focusCycle.pos,
        focusCycle.fwd,
        focusCycle.up,
        this.currentLevel
      );
    }
  }

  private applyRoundStart(
    round: number,
    levelId: LevelId,
    countdown: number,
    netCycles: readonly NetCycleMeta[],
    roster: RoomRosterEntry[]
  ): void {
    this.round = round;
    this.mpPhase = 'countdown';
    this.mpElapsed = 0;
    this.countdownRemaining = countdown;
    this.lastCountdownInt = Math.ceil(countdown);
    this.mpIntermissionRemaining = 0;
    this.mpWaitingForNextRound = false;
    this.mpCanForceNextRound = false;
    this.mpRoster = roster;
    this.mpHumansCount = roster.filter((r) => !r.isBot).length;

    this.effects.clear();
    this.spectator.reset();
    this.input.setSpectating(false);
    this.input.resetSteering();
    this.spectateInputLockTimer = 0;

    this.currentLevel = getLevelById(levelId);
    this.arena.setLevel(this.currentLevel);
    this.buildCyclesFromNetMeta(netCycles, this.localPlayerId ?? '');

    this.mode = 'playing';
    this.hud.updateSpectator({
      active: false,
      isHoldingDerez: false,
      isJoiningNextRound: false,
      targetName: null,
      targetColor: null,
      targetControlType: null,
      index: -1,
      total: 0,
      canForceNextRound: false,
      aliveHumansCount: 0,
    });
    this.hud.updateRoster(this.mpRoster, this.mpHumansCount, this.mpMaxPlayers, this.localPlayerId);
    this.hud.setScreen(this.mpMenuOpen ? 'paused' : 'playing');
    this.hud.showLevelBanner(this.currentLevel, this.round);
    this.hud.updateCountdown(countdown);
    this.audio.playCountdownBeep(false);

    const focusCycle = this.getLocalCycle() ?? this.cycles[0];
    if (focusCycle) {
      this.observedCycleId = focusCycle.config.id;
      this.cameraController.snapToCycle(
        focusCycle.pos,
        focusCycle.fwd,
        focusCycle.up,
        this.currentLevel
      );
    }
  }

  private applySnapshot(msg: Extract<ServerMessage, { t: 'snap' }>): void {
    this.mpPhase = msg.phase;
    this.mpElapsed = msg.elapsed;
    this.mpCanForceNextRound = msg.canForceNextRound;

    if (msg.phase === 'countdown') {
      this.countdownRemaining = msg.countdown;
      const nextInt = Math.ceil(msg.countdown);
      if (nextInt > 0 && nextInt < this.lastCountdownInt) {
        this.lastCountdownInt = nextInt;
        this.audio.playCountdownBeep(false);
      }
      if (msg.countdown > 0) {
        this.hud.updateCountdown(msg.countdown);
      }
    } else if (msg.phase === 'intermission') {
      this.mpIntermissionRemaining = msg.intermission;
      this.hud.updateIntermissionCountdown(msg.intermission);
    } else {
      this.countdownRemaining = 0;
    }

    for (const tick of msg.cycles) {
      const c = this.getCycleById(tick[0]);
      if (!c) continue;

      const alive = tick[1] === 1;
      c.alive = alive;
      c.netPos.set(tick[2], tick[3], tick[4]);
      c.netFwd.set(tick[5], tick[6], tick[7]).normalize();
      c.netUp.set(tick[8], tick[9], tick[10]).normalize();
      c.hasNetTarget = true;

      if (c.pos.distanceToSquared(c.netPos) > 144) {
        c.pos.copy(c.netPos);
        c.fwd.copy(c.netFwd);
        c.up.copy(c.netUp);
      }

      c.steerInput = tick[11];
      c.speedMultiplier = tick[12];
      c.boost.active = tick[13] === 1;
      c.boost.remainingSec = tick[14];
      c.boost.charge = tick[15];
      c.activeZoneLabel = tick[16];

      c.mesh.setVisible(c.alive);
      c.mesh.setWallActive(c.alive);
      c.mesh.setBoostActive(c.alive && c.boost.active);
    }

    for (const [cycleId, delta] of Object.entries(msg.trailDeltas)) {
      const c = this.getCycleById(cycleId);
      if (c && c.alive) {
        this.replayTrailPoints(c, delta, msg.elapsed);
      }
    }

    for (const ev of msg.events) {
      this.applySimEvent(ev);
    }
  }

  private applySimEvent(ev: SimEvent): void {
    if (ev.kind === 'countdown_go') {
      this.lastCountdownInt = 0;
      this.countdownRemaining = 0;
      this.audio.playCountdownBeep(true);
      this.hud.showCountdownGo();
      return;
    }

    if (ev.kind === 'boost') {
      this._tmpVecA.set(ev.pos[0], ev.pos[1], ev.pos[2]);
      this._tmpVecB.set(ev.up[0], ev.up[1], ev.up[2]);
      this._rearDir.set(ev.fwd[0], ev.fwd[1], ev.fwd[2]).negate();

      this.effects.spawnPulseRing(this._tmpVecA, this._tmpVecB, ev.colorHex, 5.2, 0.4);
      this.effects.spawnSparks(this._tmpVecA, this._rearDir, ev.colorHex, 20, 18, 0.38);

      if (ev.cycleId === this.observedCycleId) {
        this.cameraController.addShake(0.22);
        this.audio.playBoost();
      }
      return;
    }

    if (ev.kind === 'derez') {
      const c = this.getCycleById(ev.cycleId);
      if (c) {
        c.alive = false;
        c.radarStrokes = [];
        c.mesh.setWallActive(false);
        c.mesh.setBoostActive(false);
        c.mesh.setVisible(false);
        c.trail.startDerezFade();
      }

      this._tmpVecA.set(ev.pos[0], ev.pos[1], ev.pos[2]);
      this._tmpVecB.set(ev.up[0], ev.up[1], ev.up[2]);
      this.effects.spawnPulseRing(this._tmpVecA, this._tmpVecB, ev.colorHex, 9.0, 0.65);
      this.effects.spawnSparks(this._tmpVecA, this._tmpVecB, ev.colorHex, 42, 24, 0.75);

      if (ev.cycleId === this.localPlayerId) {
        this.cameraController.addShake(1.0);
        this.audio.playDerez();
        this.input.resetSteering();
        this.spectateInputLockTimer = 0.25;
        this.spectator.onLocalEliminated(
          ev.killerId,
          this.getParticipantSummaries(),
          this.localPlayerId
        );
      } else if (ev.cycleId === this.observedCycleId) {
        this.cameraController.addShake(0.85);
        this.audio.playDerez();
      }
    }
  }

  private applyRoundEnd(
    serverOutcome: ServerRoundOutcome,
    nextLevelId: LevelId,
    intermission: number,
    roster: RoomRosterEntry[]
  ): void {
    this.mpPhase = 'intermission';
    this.mpIntermissionRemaining = intermission;
    this.mpRoster = roster;
    this.mpHumansCount = roster.filter((r) => !r.isBot).length;
    this.mode = 'gameover';

    this.input.setSpectating(false);
    this.audio.updateEngine(false, false, 0);

    const localStats =
      this.localPlayerId !== null ? serverOutcome.statsById[this.localPlayerId] : undefined;
    const localParticipated = !this.mpWaitingForNextRound && Boolean(localStats);
    const localWon = Boolean(
      localParticipated && this.localPlayerId && serverOutcome.winnerId === this.localPlayerId
    );

    if (localWon) {
      this.audio.playVictory();
    }

    const outcome: RoundOutcome = {
      round: serverOutcome.round,
      winnerId: serverOutcome.winnerId,
      winnerName: serverOutcome.winnerName,
      winnerControlType: serverOutcome.winnerId
        ? serverOutcome.winnerIsBot
          ? 'ai'
          : serverOutcome.winnerId === this.localPlayerId
            ? 'local'
            : 'remote'
        : null,
      winnerColor: serverOutcome.winnerColor,
      localWon,
      localPlacement: localWon ? 1 : localStats?.placement ?? null,
      totalParticipants: serverOutcome.totalParticipants,
      localSurvivalTime: localStats?.survivalTime ?? 0,
      localBoostsUsed: localStats?.boostsUsed ?? 0,
      roundDuration: serverOutcome.roundDuration,
      localParticipated,
    };

    this.hud.updateRoster(this.mpRoster, this.mpHumansCount, this.mpMaxPlayers, this.localPlayerId);
    this.hud.setRoundResult(outcome);
    this.hud.setNextLevelPreview(getLevelById(nextLevelId));
    this.hud.updateIntermissionCountdown(intermission);
    this.hud.setScreen(this.mpMenuOpen ? 'paused' : 'gameover');
  }

  private updateMultiplayer(dt: number, steer: number): void {
    this.hud.tickCountdownGo(dt);

    if (this.mpPhase === 'intermission') {
      this.mpIntermissionRemaining = Math.max(0, this.mpIntermissionRemaining - dt);
      this.hud.updateIntermissionCountdown(this.mpIntermissionRemaining);
      this.audio.setMusicMode('gameover', false);
      this.audio.updateEngine(false, false, 0);
      this.cameraController.updateAttract(
        this.sceneRenderer.camera,
        this.totalTime,
        dt,
        this.currentLevel
      );
      this.arena.update(this.totalTime, this.audio.getBeatPulse(), this.cyclesToArenaData());
      return;
    }

    // Smooth visual extrapolation + convergence toward latest authoritative snapshot
    const blend = 1 - Math.exp(-20 * dt);
    for (const c of this.cycles) {
      if (!c.alive) continue;

      if (this.mpPhase === 'playing' && c.hasNetTarget) {
        const res = stepGroundedOnSurface(
          this.currentLevel,
          c.pos,
          c.fwd,
          c.steerInput,
          BIKE_SPEED * c.speedMultiplier,
          MAX_TURN_RATE,
          dt
        );
        c.pos.copy(res.pos);
        c.fwd.copy(res.fwd);
        c.up.copy(res.up);

        c.pos.lerp(c.netPos, blend);
        this.currentLevel.projectToSurface(c.pos, c.pos);
        c.up.lerp(c.netUp, blend).normalize();
        c.fwd.lerp(c.netFwd, blend);
        c.fwd.addScaledVector(c.up, -c.fwd.dot(c.up));
        if (c.fwd.lengthSq() > 1e-6) {
          c.fwd.normalize();
        }

        this.computeTailPos(c, this._tailPos);
        c.trail.updateLiveTip(this._tailPos, c.up, c.fwd);
      } else if (c.hasNetTarget) {
        c.pos.lerp(c.netPos, blend);
        c.fwd.lerp(c.netFwd, blend).normalize();
        c.up.lerp(c.netUp, blend).normalize();
      }

      const wheelSpeed = this.mpPhase === 'playing' ? BIKE_SPEED * c.speedMultiplier : 0;
      c.mesh.syncTransform(c.pos, c.fwd, c.up, c.steerInput, 0, dt, wheelSpeed);
    }

    const summaries = this.getParticipantSummaries();
    const local = this.getLocalCycle();
    const localActiveInRound = Boolean(!this.mpWaitingForNextRound && local && local.alive);

    if (this.mpPhase === 'playing' && localActiveInRound && !this.mpMenuOpen) {
      this.mpClient.sendInput(steer, false);
    }

    if (this.mpPhase === 'countdown') {
      const focusCycle =
        (!this.mpWaitingForNextRound ? local : null) ??
        this.cycles.find((c) => c.alive) ??
        this.cycles[0];
      if (focusCycle) {
        this.observedCycleId = focusCycle.config.id;
        this.cameraController.updateChase(
          this.sceneRenderer.camera,
          focusCycle.pos,
          focusCycle.fwd,
          focusCycle.up,
          dt,
          this.currentLevel,
          0
        );
        this.sceneRenderer.updateHeroLight(focusCycle.pos, focusCycle.fwd, focusCycle.up);
        this.radar.render(
          this.cycles.map((c) => ({
            pos: c.pos,
            cssColor: c.config.cssColor,
            alive: c.alive,
            isFocused: c.config.id === focusCycle.config.id,
            trailStrokes: c.radarStrokes,
          })),
          focusCycle.fwd,
          focusCycle.up,
          this.currentLevel
        );
      }

      this.audio.setMusicMode('playing', false);
      this.audio.updateEngine(false, false, 0);
      this.hud.updateGameplay({
        round: this.round,
        levelShortName: this.currentLevel.shortName,
        levelAccentCss: this.currentLevel.accentCss,
        zoneLabel: null,
        aliveCount: summaries.filter((s) => s.alive).length,
        totalCount: summaries.length,
        elapsed: 0,
        boostActive: false,
        boostRemaining: 0,
        boostCharge: 1,
        boostLockRemaining: BOOST_START_LOCK_SEC,
        steer: 0,
      });

      if (this.mpWaitingForNextRound) {
        const specTargets = this.spectator.getSpectatableTargets(summaries, null);
        this.hud.updateSpectator({
          active: true,
          isHoldingDerez: false,
          isJoiningNextRound: true,
          targetName: focusCycle?.config.name ?? null,
          targetColor: focusCycle?.config.cssColor ?? null,
          targetControlType: focusCycle?.config.controlType ?? null,
          index: focusCycle ? Math.max(0, specTargets.findIndex((t) => t.id === focusCycle.config.id)) : -1,
          total: specTargets.length,
          canForceNextRound: false,
          aliveHumansCount: summaries.filter((s) => s.alive && s.controlType !== 'ai').length,
        });
      }

      this.arena.update(this.totalTime, this.audio.getBeatPulse(), this.cyclesToArenaData());
      return;
    }

    // mpPhase === 'playing'
    this.spectateInputLockTimer = Math.max(0, this.spectateInputLockTimer - dt);
    const effectiveLocalId = this.mpWaitingForNextRound ? null : this.localPlayerId;
    const specState = this.spectator.update(dt, summaries, effectiveLocalId);
    this.input.setSpectating(specState.isSpectating);
    this.observedCycleId = specState.target?.id ?? null;

    if (specState.targetChanged && specState.target) {
      const nextCycle = this.getCycleById(specState.target.id);
      if (nextCycle) {
        this.cameraController.snapToCycle(
          nextCycle.pos,
          nextCycle.fwd,
          nextCycle.up,
          this.currentLevel
        );
      }
    }

    const observed = this.observedCycleId ? this.getCycleById(this.observedCycleId) : null;
    if (observed && observed.alive) {
      const boostFactor = observed.boost.active
        ? 1.0
        : Math.max(0, Math.min(0.6, (observed.speedMultiplier - 1) / 0.35));
      this.cameraController.updateChase(
        this.sceneRenderer.camera,
        observed.pos,
        observed.fwd,
        observed.up,
        dt,
        this.currentLevel,
        boostFactor
      );
      this.sceneRenderer.updateHeroLight(observed.pos, observed.fwd, observed.up);
    } else {
      this.cameraController.updateDerezHold(this.sceneRenderer.camera, dt, this.currentLevel);
    }

    const observedAlive = Boolean(observed && observed.alive);
    const observedBoosting = Boolean(observedAlive && observed!.boost.active);
    this.audio.setMusicMode('playing', observedBoosting);
    this.audio.updateEngine(
      observedAlive,
      observedBoosting,
      observedAlive ? Math.abs(observed!.steerInput) : 0
    );

    const hudTarget = observed ?? local ?? this.cycles[0];
    const aliveCount = summaries.filter((s) => s.alive).length;
    const boostLockRemaining = Math.max(0, BOOST_START_LOCK_SEC - this.mpElapsed);

    if (hudTarget) {
      this.hud.updateGameplay({
        round: this.round,
        levelShortName: this.currentLevel.shortName,
        levelAccentCss: this.currentLevel.accentCss,
        zoneLabel: observedAlive ? hudTarget.activeZoneLabel : null,
        aliveCount,
        totalCount: this.cycles.length,
        elapsed: this.mpElapsed,
        boostActive: hudTarget.boost.active,
        boostRemaining: hudTarget.boost.remainingSec,
        boostCharge: hudTarget.boost.charge,
        boostLockRemaining,
        steer: observedAlive ? hudTarget.steerInput : 0,
      });

      this.radar.render(
        this.cycles.map((c) => ({
          pos: c.pos,
          cssColor: c.config.cssColor,
          alive: c.alive,
          isFocused: c.config.id === hudTarget.config.id,
          trailStrokes: c.radarStrokes,
        })),
        hudTarget.fwd,
        hudTarget.up,
        this.currentLevel
      );
    }

    this.hud.updateSpectator({
      active: specState.isSpectating,
      isHoldingDerez: specState.isHoldingDerez,
      isJoiningNextRound: this.mpWaitingForNextRound,
      targetName: specState.target?.name ?? null,
      targetColor: specState.target?.cssColor ?? null,
      targetControlType: specState.target?.controlType ?? null,
      index: specState.index,
      total: specState.total,
      canForceNextRound: this.mpCanForceNextRound,
      aliveHumansCount: summaries.filter((s) => s.alive && s.controlType !== 'ai').length,
    });

    this.arena.update(this.totalTime, this.audio.getBeatPulse(), this.cyclesToArenaData());
  }

  private exposeDebugHandle(): void {
    const win = window as unknown as Record<string, unknown>;
    win.__LIGHT_CYCLE__ = {
      setLevel: (idOrIndex: LevelId | number) => {
        const target =
          typeof idOrIndex === 'number'
            ? LEVELS[((Math.floor(idOrIndex) % LEVELS.length) + LEVELS.length) % LEVELS.length]
            : getLevelById(idOrIndex);
        this.startLevelOffset = target.index;
        this.round = 1;
        this.hud.setSelectedLevelChip(target.index);
        this.resetArena();
        if (this.mode === 'playing') {
          this.hud.showLevelBanner(this.currentLevel, this.round);
        }
      },
      getState: () => {
        const p = this.getLocalCycle() ?? this.cycles[0];
        const summaries = this.getParticipantSummaries();
        return {
          mode: this.mode,
          round: this.round,
          levelId: this.currentLevel.id,
          levelName: this.currentLevel.name,
          levelIndex: this.currentLevel.index,
          zoneLabel: p.activeZoneLabel,
          countdownRemaining: this.countdownRemaining,
          boostLockRemaining: Math.max(0, BOOST_START_LOCK_SEC - this.roundManager.getElapsed()),
          elapsed: this.roundManager.getElapsed(),
          aliveCount: summaries.filter((s) => s.alive).length,
          spectating: this.spectator.isActive(),
          observedCycleId: this.observedCycleId,
          canForceNextRound: this.roundManager.canForceNextRound(summaries),
          participants: summaries,
          player: {
            alive: p.alive,
            boostActive: p.boost.active,
            boostRemaining: p.boost.remainingSec,
            boostCharge: p.boost.charge,
            boostsUsed: p.boostsUsed,
            steerInput: p.steerInput,
            speedMultiplier: p.speedMultiplier,
            pos: {
              x: p.pos.x,
              y: p.pos.y,
              z: p.pos.z,
              sdf: this.currentLevel.signedDistance(p.pos),
            },
            trailSegments: p.trail.segments.length,
          },
        };
      },
    };
  }
}
