import {
  BOOST_COOLDOWN_SEC,
  BOOST_DURATION_SEC,
  BOOST_START_LOCK_SEC,
} from './constants.ts';
import type { ArenaLevel } from './levels/index.ts';
import type { GameMode, RoundOutcome, SpectatorHudState } from './types.ts';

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

  private levelBannerTimer = 0;
  private countdownGoTimer = 0;
  private lastCountdownText = '';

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
  }

  public setScreen(mode: GameMode): void {
    this.titleOverlay.classList.toggle('hidden', mode !== 'title');
    this.pauseOverlay.classList.toggle('hidden', mode !== 'paused');
    this.gameOverOverlay.classList.toggle('hidden', mode !== 'gameover');
    this.hudEl.classList.toggle('hidden', mode === 'title');

    if (mode === 'title' || mode === 'gameover') {
      this.spectatorDockEl.classList.add('hidden');
      this.steerArcWrapEl.classList.remove('hidden');
      this.mobileActionsEl.classList.remove('hidden');
      this.levelBannerEl.classList.add('hidden');
      this.levelBannerTimer = 0;
      this.countdownOverlayEl.classList.add('hidden');
      this.countdownGoTimer = 0;
      this.lastCountdownText = '';
    }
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
    this.mobileActionsEl.classList.toggle('hidden', state.active);

    if (!state.active) return;

    if (state.isHoldingDerez || !state.targetName) {
      this.spectatorStatusEl.textContent = 'DEREZZED · ACQUIRING FEED...';
    } else {
      const base = `SPECTATING ${state.index + 1}/${state.total}`;
      this.spectatorStatusEl.textContent =
        !state.canForceNextRound && state.aliveHumansCount > 0
          ? `${base} · HUMANS ACTIVE`
          : base;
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

    if (state.canForceNextRound) {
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
