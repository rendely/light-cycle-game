import {
  BOOST_COOLDOWN_SEC,
  BOOST_DURATION_SEC,
  BOOST_START_LOCK_SEC,
  MAX_MULTIPLAYER_PLAYERS,
} from './constants.ts';
import type { ArenaLevel } from './levels/index.ts';
import type { BackendHealthStatus } from './net/MultiplayerClient.ts';
import type {
  GameMode,
  RoomRosterEntry,
  RoundOutcome,
  SpectatorHudState,
} from './types.ts';

export class Hud {
  private readonly hudEl: HTMLElement;
  private readonly roundEl: HTMLElement;
  private readonly levelEl: HTMLElement;
  private readonly aliveEl: HTMLElement;
  private readonly timeEl: HTMLElement;
  private readonly zoneBadgeEl: HTMLElement;
  private readonly levelBannerEl: HTMLElement;
  private readonly levelBannerEyebrowEl: HTMLElement;
  private readonly levelBannerTitleEl: HTMLElement;
  private readonly levelBannerSubEl: HTMLElement;
  private readonly countdownOverlayEl: HTMLElement;
  private readonly countdownValueEl: HTMLElement;
  private readonly countdownCaptionEl: HTMLElement;
  private readonly steerArcWrapEl: HTMLElement;
  private readonly boostHudEl: HTMLElement;
  private readonly mobileActionsEl: HTMLElement;
  private readonly steerPipEl: SVGCircleElement;
  private readonly boostFillEl: HTMLElement;
  private readonly boostValueEl: HTMLElement;
  private readonly boostStatusEl: HTMLElement;
  private readonly mobileBoostBtn: HTMLButtonElement;
  private readonly audioBtn: HTMLButtonElement;

  private readonly spectatorDockEl: HTMLElement;
  private readonly spectatorStatusEl: HTMLElement;
  private readonly spectatorDotEl: HTMLElement;
  private readonly spectatorNameEl: HTMLElement;
  private readonly spectatorRoleEl: HTMLElement;
  private readonly spectatePrevBtn: HTMLButtonElement;
  private readonly spectateNextBtn: HTMLButtonElement;
  private readonly forceNextRoundBtn: HTMLButtonElement;
  private readonly spectatorHintEl: HTMLElement;

  private readonly titleOverlay: HTMLElement;
  private readonly pauseOverlay: HTMLElement;
  private readonly gameOverOverlay: HTMLElement;
  private readonly resultEyebrow: HTMLElement;
  private readonly resultTitle: HTMLElement;
  private readonly resultStats: HTMLElement;
  private readonly nextLevelPreviewEl: HTMLElement;
  private readonly levelChips: NodeListOf<HTMLButtonElement>;

  // Multiplayer HUD & title elements
  private readonly playersBtn: HTMLButtonElement;
  private readonly playersCountEl: HTMLElement;
  private readonly rosterOverlayEl: HTMLElement;
  private readonly rosterMetaEl: HTMLElement;
  private readonly rosterListEl: HTMLElement;
  private readonly mpBoxEl: HTMLElement;
  private readonly mpStatusBadgeEl: HTMLElement;
  private readonly nicknameInputEl: HTMLInputElement;
  private readonly joinMpBtn: HTMLButtonElement;
  private readonly mpErrorEl: HTMLElement;
  private readonly startSoloBtn: HTMLButtonElement;
  private readonly pauseEyebrowEl: HTMLElement;
  private readonly pauseTitleEl: HTMLElement;
  private readonly restartPauseBtn: HTMLButtonElement;
  private readonly nextLevelPauseBtn: HTMLButtonElement;
  private readonly leaveMpPauseBtn: HTMLButtonElement;
  private readonly restartGameOverBtn: HTMLButtonElement;
  private readonly leaveMpGameOverBtn: HTMLButtonElement;
  private readonly mpIntermissionEl: HTMLElement;

  private levelBannerTimer = 0;
  private countdownGoTimer = 0;
  private lastCountdownText = '';
  private mpActive = false;
  private rosterHeld = false;
  private rosterPinned = false;
  private lastPingMs: number | null = null;
  private lastHumansCount = 0;
  private lastMaxPlayers = MAX_MULTIPLAYER_PLAYERS;

  constructor() {
    this.hudEl = document.getElementById('hud')!;
    this.roundEl = document.getElementById('hud-round')!;
    this.levelEl = document.getElementById('hud-level')!;
    this.aliveEl = document.getElementById('hud-alive')!;
    this.timeEl = document.getElementById('hud-time')!;
    this.zoneBadgeEl = document.getElementById('zone-badge')!;
    this.levelBannerEl = document.getElementById('level-banner')!;
    this.levelBannerEyebrowEl = document.getElementById('level-banner-eyebrow')!;
    this.levelBannerTitleEl = document.getElementById('level-banner-title')!;
    this.levelBannerSubEl = document.getElementById('level-banner-sub')!;
    this.countdownOverlayEl = document.getElementById('countdown-overlay')!;
    this.countdownValueEl = document.getElementById('countdown-value')!;
    this.countdownCaptionEl = document.getElementById('countdown-caption')!;
    this.steerArcWrapEl = document.querySelector('.steer-arc-wrap') as HTMLElement;
    this.boostHudEl = document.querySelector('.boost-hud') as HTMLElement;
    this.mobileActionsEl = document.querySelector('.hud-mobile-actions') as HTMLElement;
    this.steerPipEl = document.getElementById('steer-pip') as unknown as SVGCircleElement;
    this.boostFillEl = document.getElementById('boost-bar-fill')!;
    this.boostValueEl = document.getElementById('boost-value')!;
    this.boostStatusEl = document.getElementById('boost-status-badge')!;
    this.mobileBoostBtn = document.getElementById('btn-boost-mobile') as HTMLButtonElement;
    this.audioBtn = document.getElementById('btn-audio') as HTMLButtonElement;

    this.spectatorDockEl = document.getElementById('spectator-dock')!;
    this.spectatorStatusEl = document.getElementById('spectator-status')!;
    this.spectatorDotEl = document.getElementById('spectator-target-dot')!;
    this.spectatorNameEl = document.getElementById('spectator-target-name')!;
    this.spectatorRoleEl = document.getElementById('spectator-target-role')!;
    this.spectatePrevBtn = document.getElementById('btn-spectate-prev') as HTMLButtonElement;
    this.spectateNextBtn = document.getElementById('btn-spectate-next') as HTMLButtonElement;
    this.forceNextRoundBtn = document.getElementById('btn-force-next-round') as HTMLButtonElement;
    this.spectatorHintEl = document.getElementById('spectator-hint')!;

    this.titleOverlay = document.getElementById('overlay-title')!;
    this.pauseOverlay = document.getElementById('overlay-pause')!;
    this.gameOverOverlay = document.getElementById('overlay-gameover')!;
    this.resultEyebrow = document.getElementById('result-eyebrow')!;
    this.resultTitle = document.getElementById('result-title')!;
    this.resultStats = document.getElementById('result-stats')!;
    this.nextLevelPreviewEl = document.getElementById('next-level-preview')!;
    this.levelChips = document.querySelectorAll<HTMLButtonElement>('.level-chip');

    this.playersBtn = document.getElementById('btn-players') as HTMLButtonElement;
    this.playersCountEl = document.getElementById('hud-players-count')!;
    this.rosterOverlayEl = document.getElementById('roster-overlay')!;
    this.rosterMetaEl = document.getElementById('roster-meta')!;
    this.rosterListEl = document.getElementById('roster-list')!;
    this.mpBoxEl = document.getElementById('mp-box')!;
    this.mpStatusBadgeEl = document.getElementById('mp-status-badge')!;
    this.nicknameInputEl = document.getElementById('input-nickname') as HTMLInputElement;
    this.joinMpBtn = document.getElementById('btn-join-mp') as HTMLButtonElement;
    this.mpErrorEl = document.getElementById('mp-error-msg')!;
    this.startSoloBtn = document.getElementById('btn-start') as HTMLButtonElement;
    this.pauseEyebrowEl = document.getElementById('pause-eyebrow')!;
    this.pauseTitleEl = document.getElementById('pause-title')!;
    this.restartPauseBtn = document.getElementById('btn-restart-pause') as HTMLButtonElement;
    this.nextLevelPauseBtn = document.getElementById('btn-next-level-pause') as HTMLButtonElement;
    this.leaveMpPauseBtn = document.getElementById('btn-leave-mp-pause') as HTMLButtonElement;
    this.restartGameOverBtn = document.getElementById('btn-restart') as HTMLButtonElement;
    this.leaveMpGameOverBtn = document.getElementById('btn-leave-mp-gameover') as HTMLButtonElement;
    this.mpIntermissionEl = document.getElementById('mp-intermission-status')!;
  }

  public setScreen(mode: GameMode): void {
    this.titleOverlay.classList.toggle('hidden', mode !== 'title');
    this.pauseOverlay.classList.toggle('hidden', mode !== 'paused');
    this.gameOverOverlay.classList.toggle('hidden', mode !== 'gameover');
    this.hudEl.classList.toggle('hidden', mode === 'title');

    if (mode === 'title' || mode === 'gameover') {
      this.spectatorDockEl.classList.add('hidden');
      this.steerArcWrapEl.classList.remove('hidden');
      this.boostHudEl.classList.remove('hidden');
      this.mobileActionsEl.classList.remove('hidden');
      this.levelBannerEl.classList.add('hidden');
      this.levelBannerTimer = 0;
      this.countdownOverlayEl.classList.add('hidden');
      this.countdownGoTimer = 0;
      this.lastCountdownText = '';
      if (mode === 'title') {
        this.rosterHeld = false;
        this.rosterPinned = false;
        this.syncRosterVisibility();
      }
    }
  }

  public setNicknameValue(value: string): void {
    this.nicknameInputEl.value = value;
  }

  public getNicknameValue(): string {
    return this.nicknameInputEl.value.trim();
  }

  public setMultiplayerAvailability(status: BackendHealthStatus): void {
    if (!status.reachable) {
      this.mpBoxEl.classList.add('hidden');
      this.startSoloBtn.textContent = 'ENTER THE GRID';
      this.startSoloBtn.className = 'primary-btn';
      return;
    }

    const { health, pingMs } = status;
    this.lastPingMs = pingMs;
    this.mpBoxEl.classList.remove('hidden');
    this.startSoloBtn.textContent = 'PLAY SOLO';
    this.startSoloBtn.className = 'secondary-btn';

    if (health.full) {
      this.mpStatusBadgeEl.textContent = `FULL ${health.humans}/${health.maxPlayers} · ${pingMs}ms`;
      this.mpStatusBadgeEl.classList.add('full');
      this.joinMpBtn.disabled = true;
      this.joinMpBtn.textContent = 'ROOM FULL';
    } else {
      this.mpStatusBadgeEl.textContent = `${health.humans}/${health.maxPlayers} · ${pingMs}ms`;
      this.mpStatusBadgeEl.classList.remove('full');
      this.joinMpBtn.disabled = false;
      this.joinMpBtn.textContent = 'PLAY ONLINE';
    }
  }

  public setMultiplayerConnecting(connecting: boolean): void {
    this.joinMpBtn.disabled = connecting;
    this.joinMpBtn.textContent = connecting ? 'CONNECTING...' : 'PLAY ONLINE';
  }

  public setMultiplayerError(message: string | null): void {
    if (message) {
      this.mpErrorEl.textContent = message;
      this.mpErrorEl.classList.remove('hidden');
    } else {
      this.mpErrorEl.textContent = '';
      this.mpErrorEl.classList.add('hidden');
    }
  }

  public setMultiplayerActive(active: boolean): void {
    this.mpActive = active;
    this.playersBtn.classList.toggle('hidden', !active);
    this.restartPauseBtn.classList.toggle('hidden', active);
    this.nextLevelPauseBtn.classList.toggle('hidden', active);
    this.leaveMpPauseBtn.classList.toggle('hidden', !active);
    this.restartGameOverBtn.classList.toggle('hidden', active);
    this.leaveMpGameOverBtn.classList.toggle('hidden', !active);
    this.mpIntermissionEl.classList.toggle('hidden', !active);

    if (active) {
      this.pauseEyebrowEl.textContent = 'ONLINE ARENA // LIVE MATCH';
      this.pauseTitleEl.textContent = 'MENU';
    } else {
      this.pauseEyebrowEl.textContent = 'SIMULATION SUSPENDED';
      this.pauseTitleEl.textContent = 'PAUSED';
      this.rosterHeld = false;
      this.rosterPinned = false;
      this.syncRosterVisibility();
    }
  }

  public setLivePing(pingMs: number): void {
    this.lastPingMs = pingMs;
    this.updateRosterMeta();
  }

  public setRosterHeld(held: boolean): void {
    if (!this.mpActive) return;
    this.rosterHeld = held;
    this.syncRosterVisibility();
  }

  public toggleRosterPinned(): void {
    if (!this.mpActive) return;
    this.rosterPinned = !this.rosterPinned;
    this.syncRosterVisibility();
  }

  private syncRosterVisibility(): void {
    const visible = this.mpActive && (this.rosterHeld || this.rosterPinned);
    this.rosterOverlayEl.classList.toggle('hidden', !visible);
    this.playersBtn.classList.toggle('active', visible);
  }

  private updateRosterMeta(): void {
    const pingText = this.lastPingMs !== null ? ` · ${this.lastPingMs}ms` : '';
    this.rosterMetaEl.textContent = `${this.lastHumansCount}/${this.lastMaxPlayers} HUMANS${pingText}`;
  }

  public updateRoster(
    entries: readonly RoomRosterEntry[],
    humans: number,
    maxPlayers: number,
    localPlayerId: string | null
  ): void {
    this.lastHumansCount = humans;
    this.lastMaxPlayers = maxPlayers;
    this.playersCountEl.textContent = `${humans}/${maxPlayers}`;
    this.updateRosterMeta();

    const frag = document.createDocumentFragment();
    for (const entry of entries) {
      const row = document.createElement('div');
      const isLocal = entry.id === localPlayerId;
      row.className = 'roster-row';
      if (isLocal) row.classList.add('is-local');
      if (entry.status === 'derezzed') row.classList.add('is-derezzed');

      const dot = document.createElement('span');
      dot.className = 'roster-dot';
      dot.style.backgroundColor = entry.cssColor;
      dot.style.color = entry.cssColor;
      row.appendChild(dot);

      const name = document.createElement('span');
      name.className = 'roster-name';
      name.textContent = entry.name;
      row.appendChild(name);

      if (isLocal) {
        const tag = document.createElement('span');
        tag.className = 'roster-tag you';
        tag.textContent = 'YOU';
        row.appendChild(tag);
      } else if (entry.isBot) {
        const tag = document.createElement('span');
        tag.className = 'roster-tag bot';
        tag.textContent = 'BOT';
        row.appendChild(tag);
      }

      const status = document.createElement('span');
      status.className = `roster-status ${entry.status}`;
      status.textContent =
        entry.status === 'alive'
          ? 'ALIVE'
          : entry.status === 'spectating'
            ? 'NEXT RND'
            : 'DEREZZED';
      row.appendChild(status);

      frag.appendChild(row);
    }

    this.rosterListEl.replaceChildren(frag);
  }

  public updateIntermissionCountdown(remainingSec: number): void {
    const secs = Math.max(1, Math.ceil(remainingSec));
    this.mpIntermissionEl.textContent = `NEXT ROUND STARTING IN ${secs}s...`;
  }

  public updateCountdown(remainingSec: number): void {
    const num = Math.max(1, Math.ceil(remainingSec));
    const text = String(num);
    this.countdownGoTimer = 0;
    this.countdownOverlayEl.classList.remove('hidden', 'fading');
    this.countdownValueEl.classList.remove('go');
    this.countdownCaptionEl.classList.remove('hidden');
    if (this.lastCountdownText !== text) {
      this.lastCountdownText = text;
      this.countdownValueEl.textContent = text;
      this.countdownValueEl.classList.remove('pop');
      void this.countdownValueEl.offsetWidth;
      this.countdownValueEl.classList.add('pop');
    }
  }

  public showCountdownGo(): void {
    this.lastCountdownText = 'GO!';
    this.countdownGoTimer = 0.65;
    this.countdownOverlayEl.classList.remove('hidden', 'fading');
    this.countdownValueEl.textContent = 'GO!';
    this.countdownValueEl.classList.add('go');
    this.countdownValueEl.classList.remove('pop');
    void this.countdownValueEl.offsetWidth;
    this.countdownValueEl.classList.add('pop');
    this.countdownCaptionEl.classList.add('hidden');
  }

  public tickCountdownGo(dt: number): void {
    if (this.countdownGoTimer <= 0) return;
    this.countdownGoTimer -= dt;
    if (this.countdownGoTimer <= 0.28) {
      this.countdownOverlayEl.classList.add('fading');
    }
    if (this.countdownGoTimer <= 0) {
      this.countdownGoTimer = 0;
      this.lastCountdownText = '';
      this.countdownOverlayEl.classList.add('hidden');
      this.countdownOverlayEl.classList.remove('fading');
    }
  }

  public setSelectedLevelChip(index: number): void {
    this.levelChips.forEach((chip) => {
      const chipIdx = Number(chip.dataset.levelIndex ?? '-1');
      chip.classList.toggle('selected', chipIdx === index);
    });
  }

  public showLevelBanner(level: ArenaLevel, round: number): void {
    this.levelBannerEyebrowEl.textContent = `ROUND ${String(round).padStart(2, '0')} // ${level.mechanicTag}`;
    this.levelBannerTitleEl.textContent = level.name;
    this.levelBannerSubEl.textContent = level.subtitle;
    this.levelBannerEl.style.borderColor = level.accentCss;
    this.levelBannerTitleEl.style.textShadow = `0 0 18px ${level.accentCss}`;
    this.levelBannerEl.classList.remove('hidden', 'fading');
    this.levelBannerTimer = 3.2;
  }

  public tickLevelBanner(dt: number): void {
    if (this.levelBannerTimer <= 0) return;
    this.levelBannerTimer -= dt;
    if (this.levelBannerTimer <= 0.65) {
      this.levelBannerEl.classList.add('fading');
    }
    if (this.levelBannerTimer <= 0) {
      this.levelBannerTimer = 0;
      this.levelBannerEl.classList.add('hidden');
      this.levelBannerEl.classList.remove('fading');
    }
  }

  public setNextLevelPreview(nextLevel: ArenaLevel): void {
    this.nextLevelPreviewEl.textContent = `NEXT SECTOR: ${nextLevel.name} · ${nextLevel.mechanicTag}`;
    this.nextLevelPreviewEl.style.color = nextLevel.accentCss;
  }

  public updateGameplay(params: {
    round: number;
    levelShortName: string;
    levelAccentCss: string;
    zoneLabel: string | null;
    aliveCount: number;
    totalCount: number;
    elapsed: number;
    boostActive: boolean;
    boostRemaining: number;
    boostCharge: number;
    boostLockRemaining: number;
    steer: number;
  }): void {
    this.roundEl.textContent = String(params.round).padStart(2, '0');
    this.levelEl.textContent = params.levelShortName;
    this.levelEl.style.color = params.levelAccentCss;
    this.aliveEl.textContent = `${params.aliveCount}/${params.totalCount}`;
    this.timeEl.textContent = params.elapsed.toFixed(1).padStart(4, '0');

    if (params.zoneLabel) {
      this.zoneBadgeEl.textContent = params.zoneLabel;
      this.zoneBadgeEl.classList.remove('hidden');
    } else {
      this.zoneBadgeEl.classList.add('hidden');
    }

    const x = 90 + params.steer * 70;
    const t = (params.steer + 1) * 0.5;
    const y = (1 - t) * (1 - t) * 20 + 2 * (1 - t) * t * 2 + t * t * 20;
    this.steerPipEl.setAttribute('cx', x.toFixed(1));
    this.steerPipEl.setAttribute('cy', y.toFixed(1));

    const isLocked = params.boostLockRemaining > 0;
    const isReady = !isLocked && !params.boostActive && params.boostCharge >= 1;

    if (isLocked) {
      const pct = Math.max(
        0,
        Math.min(100, (1 - params.boostLockRemaining / BOOST_START_LOCK_SEC) * 100)
      );
      this.boostFillEl.style.width = `${pct.toFixed(1)}%`;
      this.boostValueEl.textContent = `${params.boostLockRemaining.toFixed(1)}s`;
      this.boostStatusEl.textContent = 'LOCKED';
    } else if (params.boostActive) {
      const pct = Math.max(0, Math.min(100, (params.boostRemaining / BOOST_DURATION_SEC) * 100));
      this.boostFillEl.style.width = `${pct.toFixed(1)}%`;
      this.boostValueEl.textContent = `${params.boostRemaining.toFixed(1)}s`;
      this.boostStatusEl.textContent = 'BOOSTING';
    } else if (isReady) {
      this.boostFillEl.style.width = '100%';
      this.boostValueEl.textContent = 'READY';
      this.boostStatusEl.textContent = 'READY';
    } else {
      const pct = Math.max(0, Math.min(100, params.boostCharge * 100));
      const remSec = Math.max(0, (1 - params.boostCharge) * BOOST_COOLDOWN_SEC);
      this.boostFillEl.style.width = `${pct.toFixed(1)}%`;
      this.boostValueEl.textContent = `${remSec.toFixed(1)}s`;
      this.boostStatusEl.textContent = 'RECHARGING';
    }

    this.boostFillEl.classList.toggle('locked', isLocked);
    this.boostFillEl.classList.toggle('boosting', !isLocked && params.boostActive);
    this.boostFillEl.classList.toggle('ready', isReady);
    this.boostFillEl.classList.toggle('recharging', !isLocked && !params.boostActive && !isReady);

    this.boostStatusEl.classList.toggle('locked', isLocked);
    this.boostStatusEl.classList.toggle('boosting', !isLocked && params.boostActive);
    this.boostStatusEl.classList.toggle('ready', isReady);

    this.mobileBoostBtn.classList.toggle('locked', isLocked);
    this.mobileBoostBtn.classList.toggle('boosting', !isLocked && params.boostActive);
    this.mobileBoostBtn.classList.toggle('ready', isReady);
    this.mobileBoostBtn.classList.toggle(
      'recharging',
      !isLocked && !params.boostActive && !isReady
    );
  }

  public updateSpectator(state: SpectatorHudState): void {
    this.spectatorDockEl.classList.toggle('hidden', !state.active);
    this.steerArcWrapEl.classList.toggle('hidden', state.active);
    this.boostHudEl.classList.toggle('hidden', state.active);
    this.mobileActionsEl.classList.toggle('hidden', state.active);

    if (!state.active) return;

    if (state.isHoldingDerez || !state.targetName) {
      this.spectatorStatusEl.textContent = state.isJoiningNextRound
        ? 'JOINING NEXT ROUND · ACQUIRING FEED...'
        : 'DEREZZED · ACQUIRING FEED...';
    } else {
      const base = `SPECTATING ${state.index + 1}/${state.total}`;
      if (state.isJoiningNextRound) {
        this.spectatorStatusEl.textContent = `${base} · JOINING NEXT ROUND`;
      } else {
        this.spectatorStatusEl.textContent =
          !state.canForceNextRound && state.aliveHumansCount > 0
            ? `${base} · HUMANS ACTIVE`
            : base;
      }
    }

    const dotColor = state.targetColor ?? '#00f0ff';
    this.spectatorDotEl.style.backgroundColor = dotColor;
    this.spectatorDotEl.style.color = dotColor;
    this.spectatorNameEl.textContent = state.targetName ?? '---';

    if (state.targetControlType === 'local' || state.targetControlType === 'remote') {
      this.spectatorRoleEl.textContent = 'PLAYER';
      this.spectatorRoleEl.classList.add('human');
      this.spectatorRoleEl.classList.remove('ai');
    } else if (state.targetControlType === 'ai') {
      this.spectatorRoleEl.textContent = 'AI';
      this.spectatorRoleEl.classList.add('ai');
      this.spectatorRoleEl.classList.remove('human');
    } else {
      this.spectatorRoleEl.textContent = '---';
      this.spectatorRoleEl.classList.remove('ai', 'human');
    }

    const multiTarget = state.total > 1;
    this.spectatePrevBtn.disabled = !multiTarget;
    this.spectateNextBtn.disabled = !multiTarget;

    this.forceNextRoundBtn.classList.toggle('hidden', !state.canForceNextRound);

    const isCompactTouch =
      window.matchMedia('(pointer: coarse)').matches || window.innerWidth <= 600;

    if (isCompactTouch) {
      if (state.canForceNextRound) {
        this.spectatorHintEl.textContent = multiTarget
          ? 'TAP ARENA OR ARROWS TO SWITCH'
          : 'ONLY AI REMAINING';
      } else {
        this.spectatorHintEl.textContent = multiTarget
          ? 'TAP ARENA OR ARROWS TO SWITCH · WAITING FOR ROUND END'
          : 'WAITING FOR ROUND END';
      }
    } else if (state.canForceNextRound) {
      this.spectatorHintEl.textContent = multiTarget
        ? '←/→ OR CLICK TO CYCLE · R / ENTER NEXT ROUND'
        : 'ONLY AI REMAINING · R / ENTER NEXT ROUND';
    } else {
      this.spectatorHintEl.textContent = multiTarget
        ? '←/→ OR CLICK TO CYCLE · WAITING FOR ROUND END'
        : 'WAITING FOR ROUND END';
    }
  }

  public setRoundResult(outcome: RoundOutcome): void {
    if (outcome.localParticipated === false) {
      this.resultEyebrow.textContent = `ROUND ${outcome.round} COMPLETE · JOINING NEXT`;
      this.resultEyebrow.classList.remove('victory', 'defeat');
      this.resultTitle.textContent = outcome.winnerName
        ? `${outcome.winnerName} WINS THE GRID`
        : 'NO SURVIVORS';
      this.resultStats.textContent = `Round ${outcome.roundDuration.toFixed(1)}s · ${outcome.totalParticipants} Riders`;
      return;
    }

    if (outcome.localWon) {
      this.resultEyebrow.textContent = `ROUND ${outcome.round} CLEARED`;
      this.resultEyebrow.classList.add('victory');
      this.resultEyebrow.classList.remove('defeat');
      this.resultTitle.textContent = 'VICTORY ON THE GRID';
      this.resultStats.textContent = `Survival ${outcome.localSurvivalTime.toFixed(1)}s · Boosts ${outcome.localBoostsUsed}`;
    } else if (outcome.winnerName) {
      const rankSuffix = outcome.localPlacement
        ? ` (#${outcome.localPlacement}/${outcome.totalParticipants})`
        : '';
      this.resultEyebrow.textContent = `ROUND ${outcome.round} // DEREZZED${rankSuffix}`;
      this.resultEyebrow.classList.remove('victory');
      this.resultEyebrow.classList.add('defeat');
      this.resultTitle.textContent = `${outcome.winnerName} WINS THE GRID`;
      this.resultStats.textContent = `Your Survival ${outcome.localSurvivalTime.toFixed(1)}s · Round ${outcome.roundDuration.toFixed(1)}s · Boosts ${outcome.localBoostsUsed}`;
    } else {
      this.resultEyebrow.textContent = `ROUND ${outcome.round} // MUTUAL DEREZ`;
      this.resultEyebrow.classList.remove('victory');
      this.resultEyebrow.classList.add('defeat');
      this.resultTitle.textContent = 'NO SURVIVORS';
      this.resultStats.textContent = `Your Survival ${outcome.localSurvivalTime.toFixed(1)}s · Round ${outcome.roundDuration.toFixed(1)}s · Boosts ${outcome.localBoostsUsed}`;
    }
  }

  public setMuted(muted: boolean): void {
    this.audioBtn.classList.toggle('muted', muted);
  }
}
