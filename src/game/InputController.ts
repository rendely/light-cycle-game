export interface InputCallbacks {
  onBoost: () => void;
  onPauseToggle: () => void;
  onRestart: () => void;
  onMuteToggle: () => void;
  onSpectatePrev: () => void;
  onSpectateNext: () => void;
  onForceNextRound: () => void;
  onRosterHold?: (held: boolean) => void;
}

type SteerSource = 'pointer' | 'keyboard' | 'touch' | 'wheel';

export class InputController {
  private readonly canvas: HTMLCanvasElement;
  private readonly touchIndicator: HTMLElement;
  private readonly touchKnob: HTMLElement;
  private readonly callbacks: InputCallbacks;

  private activeTouchId: number | null = null;
  private touchAnchorX = 0;
  private touchAnchorY = 0;
  private touchStartTime = 0;
  private touchMovedFar = false;

  private steerSource: SteerSource = 'pointer';
  private touchSteer = 0;
  private pointerSteer = 0;
  private wheelSteer = 0;
  private keySteer = 0;
  private smoothedSteer = 0;

  private pointerActive = false;
  private lastPointerX: number | null = null;
  private spectating = false;
  private readonly keysDown = new Set<string>();

  constructor(
    canvas: HTMLCanvasElement,
    boostBtn: HTMLButtonElement,
    touchIndicator: HTMLElement,
    touchKnob: HTMLElement,
    callbacks: InputCallbacks
  ) {
    this.canvas = canvas;
    this.touchIndicator = touchIndicator;
    this.touchKnob = touchKnob;
    this.callbacks = callbacks;

    this.bindEvents(boostBtn);
  }

  public getSteer(): number {
    return this.smoothedSteer;
  }

  public setSpectating(active: boolean): void {
    if (this.spectating === active) return;
    this.spectating = active;
    if (active) {
      this.resetSteering();
    }
  }

  public resetSteering(): void {
    this.touchSteer = 0;
    this.pointerSteer = 0;
    this.wheelSteer = 0;
    this.keySteer = 0;
    this.smoothedSteer = 0;
    this.steerSource = 'pointer';
    this.activeTouchId = null;
    this.touchIndicator.classList.add('hidden');
  }

  public update(dt: number): number {
    this.wheelSteer *= Math.exp(-9.5 * dt);
    if (Math.abs(this.wheelSteer) < 0.005) this.wheelSteer = 0;

    const left = this.keysDown.has('ArrowLeft') || this.keysDown.has('KeyA');
    const right = this.keysDown.has('ArrowRight') || this.keysDown.has('KeyD');
    const keyTarget = (right ? 1 : 0) - (left ? 1 : 0);
    const keyRate = keyTarget === 0 ? 22.0 : 18.0;
    this.keySteer += (keyTarget - this.keySteer) * (1 - Math.exp(-keyRate * dt));
    if (keyTarget === 0 && Math.abs(this.keySteer) < 0.005) {
      this.keySteer = 0;
    }

    let raw = 0;
    if (this.activeTouchId !== null) {
      raw = this.touchSteer;
    } else if (this.steerSource === 'keyboard' || keyTarget !== 0) {
      raw = Math.max(-1, Math.min(1, this.keySteer + this.wheelSteer));
    } else if (this.steerSource === 'wheel' && Math.abs(this.wheelSteer) > 0.01) {
      raw = Math.max(-1, Math.min(1, this.wheelSteer));
    } else {
      const pointerPart = this.pointerActive ? this.pointerSteer : 0;
      raw = Math.max(-1, Math.min(1, pointerPart + this.wheelSteer + this.keySteer));
    }

    this.smoothedSteer += (raw - this.smoothedSteer) * (1 - Math.exp(-28 * dt));
    return this.smoothedSteer;
  }

  private bindEvents(boostBtn: HTMLButtonElement): void {
    boostBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onBoost();
    });

    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') {
        if (this.activeTouchId === null) {
          this.activeTouchId = e.pointerId;
          this.touchAnchorX = e.clientX;
          this.touchAnchorY = e.clientY;
          this.touchStartTime = performance.now();
          this.touchMovedFar = false;
          this.touchSteer = 0;
          this.canvas.setPointerCapture(e.pointerId);
          if (!this.spectating) {
            this.steerSource = 'touch';
            this.showTouchIndicator(e.clientX, e.clientY, 0);
          }
        }
      } else if (this.spectating) {
        if (e.button === 0) {
          this.callbacks.onSpectateNext();
        } else if (e.button === 2) {
          e.preventDefault();
          this.callbacks.onSpectatePrev();
        }
      } else if (e.button === 0 || e.button === 2) {
        if (e.button === 2) e.preventDefault();
        this.callbacks.onBoost();
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') {
        if (e.pointerId !== this.activeTouchId) return;
        const dx = e.clientX - this.touchAnchorX;
        const dy = e.clientY - this.touchAnchorY;
        if (dx * dx + dy * dy > 144) {
          this.touchMovedFar = true;
        }
        if (this.spectating) return;
        const maxRadius = 48;
        this.touchSteer = Math.max(-1, Math.min(1, dx / maxRadius));
        this.showTouchIndicator(
          this.touchAnchorX,
          this.touchAnchorY,
          Math.max(-maxRadius, Math.min(maxRadius, dx))
        );
      } else {
        if (this.spectating) return;
        const movedEnough =
          this.lastPointerX === null || Math.abs(e.clientX - this.lastPointerX) > 4;
        this.lastPointerX = e.clientX;

        if (this.steerSource === 'keyboard' && !movedEnough) {
          return;
        }

        const w = window.innerWidth || 1;
        const norm = (e.clientX - w * 0.5) / (w * 0.22);
        const clamped = Math.max(-1, Math.min(1, norm));
        const deadzone = 0.035;
        if (Math.abs(clamped) <= deadzone) {
          this.pointerSteer = 0;
        } else {
          const scaled = (Math.abs(clamped) - deadzone) / (1 - deadzone);
          this.pointerSteer = Math.sign(clamped) * scaled;
        }
        this.pointerActive = true;
        this.steerSource = 'pointer';
      }
    });

    const endTouch = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || e.pointerId !== this.activeTouchId) return;
      const elapsed = performance.now() - this.touchStartTime;
      if (this.spectating) {
        if (e.type === 'pointerup' && !this.touchMovedFar && elapsed < 260) {
          this.callbacks.onSpectateNext();
        }
      } else if (!this.touchMovedFar && elapsed < 190) {
        this.callbacks.onBoost();
      }
      this.activeTouchId = null;
      this.touchSteer = 0;
      this.steerSource = 'pointer';
      this.touchIndicator.classList.add('hidden');
    };

    this.canvas.addEventListener('pointerup', endTouch);
    this.canvas.addEventListener('pointercancel', endTouch);
    this.canvas.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'touch') {
        this.pointerActive = false;
        this.pointerSteer = 0;
      }
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (Math.abs(e.deltaX) > 0.5) {
          this.steerSource = 'wheel';
          this.wheelSteer = Math.max(-1, Math.min(1, this.wheelSteer + e.deltaX * 0.026));
        }
      },
      { passive: false }
    );

    const isTypingInInput = (): boolean => {
      const el = document.activeElement;
      return (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        (el instanceof HTMLElement && el.isContentEditable)
      );
    };

    window.addEventListener('keydown', (e) => {
      if (isTypingInInput()) {
        return;
      }

      if (e.code === 'Tab') {
        if (this.callbacks.onRosterHold) {
          e.preventDefault();
          if (!e.repeat) this.callbacks.onRosterHold(true);
          return;
        }
      }

      if (this.spectating) {
        if (e.code === 'ArrowLeft' || e.code === 'KeyA' || e.code === 'BracketLeft') {
          e.preventDefault();
          if (!e.repeat) this.callbacks.onSpectatePrev();
          return;
        }
        if (e.code === 'ArrowRight' || e.code === 'KeyD' || e.code === 'BracketRight') {
          e.preventDefault();
          if (!e.repeat) this.callbacks.onSpectateNext();
          return;
        }
        if (e.code === 'KeyR' || e.code === 'KeyN' || e.code === 'Enter') {
          e.preventDefault();
          if (!e.repeat) this.callbacks.onForceNextRound();
          return;
        }
        if (e.repeat) return;
        if (e.code === 'KeyP' || e.code === 'Escape') {
          this.callbacks.onPauseToggle();
        } else if (e.code === 'KeyM') {
          this.callbacks.onMuteToggle();
        }
        return;
      }

      const isSteerKey =
        e.code === 'ArrowLeft' ||
        e.code === 'ArrowRight' ||
        e.code === 'KeyA' ||
        e.code === 'KeyD';

      if (isSteerKey) {
        e.preventDefault();
        this.keysDown.add(e.code);
        this.steerSource = 'keyboard';
        this.pointerSteer = 0;
        return;
      }

      if (e.repeat) return;
      this.keysDown.add(e.code);

      if (
        e.code === 'Space' ||
        e.code === 'ArrowUp' ||
        e.code === 'KeyW' ||
        e.code === 'ShiftLeft' ||
        e.code === 'ShiftRight' ||
        e.code === 'KeyE'
      ) {
        e.preventDefault();
        this.callbacks.onBoost();
      } else if (e.code === 'KeyP' || e.code === 'Escape') {
        this.callbacks.onPauseToggle();
      } else if (e.code === 'KeyR') {
        this.callbacks.onRestart();
      } else if (e.code === 'Enter' && !(document.activeElement instanceof HTMLButtonElement)) {
        this.callbacks.onRestart();
      } else if (e.code === 'KeyM') {
        this.callbacks.onMuteToggle();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keysDown.delete(e.code);
      if (e.code === 'Tab' && this.callbacks.onRosterHold) {
        e.preventDefault();
        this.callbacks.onRosterHold(false);
      }
    });

    window.addEventListener('blur', () => {
      this.keysDown.clear();
      this.resetSteering();
      this.callbacks.onRosterHold?.(false);
    });
  }

  private showTouchIndicator(x: number, y: number, offsetX: number): void {
    this.touchIndicator.classList.remove('hidden');
    this.touchIndicator.style.left = `${x}px`;
    this.touchIndicator.style.top = `${y}px`;
    this.touchKnob.style.transform = `translateX(${offsetX}px)`;
  }
}
