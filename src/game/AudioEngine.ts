type MusicMode = 'title' | 'playing' | 'paused' | 'gameover';

const BPM = 136;
const STEP_SEC = 60 / BPM / 4; // 16th-note step (~110.29ms)
const LOOKAHEAD_MS = 25;
const SCHEDULE_AHEAD_SEC = 0.12;

// 4-bar D-minor cyber progression (bass frequencies in Hz)
const BAR_ROOTS_HZ = [
  73.42, // Dm (D2)
  58.27, // Bb (Bb1)
  65.41, // C (C2)
  55.0,  // Am (A1) -> turnaround G1 on last half-bar
];

// Fast 16th-note arp chord pools (Hz) per bar
const BAR_ARPS_HZ: readonly (readonly number[])[] = [
  [293.66, 349.23, 440.0, 523.25, 587.33, 659.25, 587.33, 440.0], // Dm9
  [233.08, 293.66, 349.23, 466.16, 587.33, 466.16, 349.23, 293.66], // Bbmaj7
  [261.63, 329.63, 392.0, 523.25, 587.33, 523.25, 392.0, 329.63], // Cadd9
  [220.0, 261.63, 329.63, 440.0, 493.88, 392.0, 329.63, 293.66], // Am -> G6 turnaround
];

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private musicFilter: BiquadFilterNode | null = null;
  private arpDelayIn: GainNode | null = null;

  private engineOsc: OscillatorNode | null = null;
  private engineSubOsc: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private schedulerTimer: number | null = null;
  private nextStepTime = 0;
  private currentStep = 0;
  private lastKickTime = -10;
  private muted = false;
  private musicMode: MusicMode = 'title';
  private isBoosting = false;

  public unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 12;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.16;

      const masterGain = ctx.createGain();
      masterGain.gain.value = this.muted ? 0 : 0.88;
      compressor.connect(masterGain);
      masterGain.connect(ctx.destination);

      const musicFilter = ctx.createBiquadFilter();
      musicFilter.type = 'lowpass';
      musicFilter.frequency.value = this.musicMode === 'playing' ? 14000 : 540;
      musicFilter.Q.value = 0.85;

      const musicGain = ctx.createGain();
      musicGain.gain.value = this.musicMode === 'playing' ? 0.52 : 0.32;
      musicFilter.connect(musicGain);
      musicGain.connect(compressor);

      // Dotted-8th stereo-feel echo bus for the fast neon synth arp
      const delay = ctx.createDelay(1.0);
      delay.delayTime.value = STEP_SEC * 3;
      const delayFilter = ctx.createBiquadFilter();
      delayFilter.type = 'lowpass';
      delayFilter.frequency.value = 2800;
      const delayFeedback = ctx.createGain();
      delayFeedback.gain.value = 0.34;
      const delayWet = ctx.createGain();
      delayWet.gain.value = 0.28;

      const arpDelayIn = ctx.createGain();
      arpDelayIn.gain.value = 1.0;
      arpDelayIn.connect(delay);
      delay.connect(delayFilter);
      delayFilter.connect(delayFeedback);
      delayFeedback.connect(delay);
      delayFilter.connect(delayWet);
      delayWet.connect(musicFilter);

      // Subtle continuous cycle turbine hum beneath the beat
      const engineFilter = ctx.createBiquadFilter();
      engineFilter.type = 'lowpass';
      engineFilter.frequency.value = 280;
      const engineGain = ctx.createGain();
      engineGain.gain.value = 0.0;
      engineFilter.connect(engineGain);
      engineGain.connect(compressor);

      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 82;
      osc.connect(engineFilter);
      osc.start();

      const sub = ctx.createOscillator();
      sub.type = 'triangle';
      sub.frequency.value = 41;
      sub.connect(engineFilter);
      sub.start();

      this.compressor = compressor;
      this.masterGain = masterGain;
      this.musicGain = musicGain;
      this.musicFilter = musicFilter;
      this.arpDelayIn = arpDelayIn;
      this.engineOsc = osc;
      this.engineSubOsc = sub;
      this.engineGain = engineGain;
      this.noiseBuffer = this.createNoiseBuffer(ctx);

      this.nextStepTime = ctx.currentTime + 0.04;
      this.currentStep = 0;
      this.schedulerTimer = window.setInterval(() => this.scheduleSteps(), LOOKAHEAD_MS);
    } catch {
      this.ctx = null;
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.88, this.ctx.currentTime, 0.04);
    }
    return this.muted;
  }

  public setMusicMode(mode: MusicMode, boosting: boolean): void {
    this.musicMode = mode;
    this.isBoosting = boosting;
    if (!this.ctx || !this.musicFilter || !this.musicGain) return;

    const now = this.ctx.currentTime;
    if (mode === 'playing') {
      const targetFreq = boosting ? 15500 : 13800;
      this.musicFilter.frequency.setTargetAtTime(targetFreq, now, 0.12);
      this.musicGain.gain.setTargetAtTime(boosting ? 0.58 : 0.52, now, 0.1);
    } else {
      this.musicFilter.frequency.setTargetAtTime(520, now, 0.18);
      this.musicGain.gain.setTargetAtTime(0.32, now, 0.18);
    }
  }

  public getBeatPulse(): number {
    if (!this.ctx || this.muted) return 0;
    const elapsed = this.ctx.currentTime - this.lastKickTime;
    if (elapsed < 0 || elapsed > 0.45) return 0;
    return Math.exp(-elapsed * 7.5);
  }

  public updateEngine(active: boolean, boosting: boolean, steerAbs: number): void {
    if (!this.ctx || !this.engineGain || !this.engineOsc || !this.engineSubOsc) return;
    const now = this.ctx.currentTime;
    const targetGain = active && !this.muted ? (boosting ? 0.052 : 0.038) : 0;
    this.engineGain.gain.setTargetAtTime(targetGain, now, 0.06);

    const freq = (boosting ? 124 : 80) + steerAbs * 22;
    this.engineOsc.frequency.setTargetAtTime(freq, now, 0.08);
    this.engineSubOsc.frequency.setTargetAtTime(freq * 0.5, now, 0.08);
  }

  public playBoost(): void {
    if (this.muted || !this.ctx || !this.compressor) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(560, now + 0.24);

    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(320, now);
    osc2.frequency.exponentialRampToValueAtTime(920, now + 0.22);

    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);

    osc.connect(gain);
    osc2.connect(gain);
    gain.connect(this.compressor);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + 0.34);
    osc2.stop(now + 0.34);
  }

  public playBoostUnavailable(): void {
    if (this.muted || !this.ctx || !this.compressor) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(115, now);
    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(gain);
    gain.connect(this.compressor);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  public playCountdownBeep(isGo: boolean): void {
    if (this.muted || !this.ctx || !this.compressor) return;
    const now = this.ctx.currentTime;
    if (isGo) {
      for (const freq of [660, 880]) {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
        osc.connect(gain);
        gain.connect(this.compressor);
        osc.start(now);
        osc.stop(now + 0.28);
      }
    } else {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, now);
      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      osc.connect(gain);
      gain.connect(this.compressor);
      osc.start(now);
      osc.stop(now + 0.12);
    }
  }

  public playDerez(): void {
    if (this.muted || !this.ctx || !this.compressor) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(460, now);
    osc.frequency.exponentialRampToValueAtTime(44, now + 0.48);

    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);

    osc.connect(gain);
    gain.connect(this.compressor);
    osc.start(now);
    osc.stop(now + 0.52);

    if (this.noiseBuffer) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(2200, now);
      filter.frequency.exponentialRampToValueAtTime(280, now + 0.42);
      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(0.22, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(this.compressor);
      noise.start(now);
      noise.stop(now + 0.45);
    }
  }

  public playSpectateSwitch(): void {
    if (this.muted || !this.ctx || !this.compressor) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(780, now + 0.065);

    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);

    osc.connect(gain);
    gain.connect(this.compressor);
    osc.start(now);
    osc.stop(now + 0.075);
  }

  public playVictory(): void {
    if (this.muted || !this.ctx || !this.compressor) return;
    const now = this.ctx.currentTime;
    const freqs = [293.66, 440, 587.33, 880];
    freqs.forEach((f, idx) => {
      if (!this.ctx || !this.compressor) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + idx * 0.075);
      gain.gain.setValueAtTime(0.14, now + idx * 0.075);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.075 + 0.42);
      osc.connect(gain);
      gain.connect(this.compressor);
      osc.start(now + idx * 0.075);
      osc.stop(now + idx * 0.075 + 0.44);
    });
  }

  public dispose(): void {
    if (this.schedulerTimer !== null) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }

  private scheduleSteps(): void {
    if (!this.ctx || this.ctx.state !== 'running') return;

    // Catch up cleanly if tab was backgrounded
    if (this.nextStepTime < this.ctx.currentTime - 0.25) {
      this.nextStepTime = this.ctx.currentTime + 0.02;
    }

    while (this.nextStepTime < this.ctx.currentTime + SCHEDULE_AHEAD_SEC) {
      this.triggerStep(this.currentStep, this.nextStepTime);
      this.nextStepTime += STEP_SEC;
      this.currentStep = (this.currentStep + 1) % 64;
    }
  }

  private triggerStep(step: number, time: number): void {
    if (!this.ctx || !this.musicFilter) return;

    const bar = Math.floor(step / 16);
    const barStep = step % 16;

    // 1. Punchy 4-on-the-floor Kick + energetic turnaround pickup on step 62
    if (barStep % 4 === 0 || step === 62) {
      this.triggerKick(time, barStep % 4 === 0 ? 1.0 : 0.72);
      this.lastKickTime = time;
    }

    // 2. Crisp Synth Snare / Clap on beats 2 & 4 (only full energy when playing)
    if (barStep === 4 || barStep === 12) {
      this.triggerSnare(time, this.musicMode === 'playing' ? 0.36 : 0.18);
    }

    // 3. Fast 16th-note hi-hat drive
    const isOpenHat = barStep % 4 === 2;
    const hatAccent = isOpenHat ? 0.16 : barStep % 2 === 1 ? 0.07 : 0.1;
    if (this.musicMode === 'playing' || barStep % 2 === 0) {
      this.triggerHiHat(time, isOpenHat, hatAccent);
    }

    // 4. Rolling 16th-note pumping Tron bassline
    let rootHz = BAR_ROOTS_HZ[bar];
    if (bar === 3 && barStep >= 8) {
      rootHz = 49.0; // G1 turnaround
    }
    const bassFreq = barStep % 4 === 2 ? rootHz * 2 : rootHz;
    const duckedVel = barStep % 4 === 0 ? 0.14 : 0.26;
    if (!this.isBoosting || barStep % 2 === 0) {
      this.triggerBass(time, bassFreq, duckedVel);
    }

    // 5. Fast driving 16th-note Neon Synth Arp during active play
    if (this.musicMode === 'playing') {
      const arpPool = BAR_ARPS_HZ[bar];
      const arpIdx = (barStep + bar * 2) % arpPool.length;
      const skip = barStep === 0 || barStep === 8; // leave crisp breathing room on downbeats
      if (!skip) {
        const arpFreq = arpPool[arpIdx] * (this.isBoosting ? 1.25 : 1.0);
        this.triggerArp(time, arpFreq);
      }
    }
  }

  private triggerKick(time: number, velocity: number): void {
    if (!this.ctx || !this.musicFilter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(155, time);
    osc.frequency.exponentialRampToValueAtTime(42, time + 0.11);

    gain.gain.setValueAtTime(0.56 * velocity, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.16);

    osc.connect(gain);
    gain.connect(this.musicFilter);
    osc.start(time);
    osc.stop(time + 0.18);
  }

  private triggerSnare(time: number, velocity: number): void {
    if (!this.ctx || !this.musicFilter || !this.noiseBuffer) return;

    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(1950, time);
    hp.Q.value = 0.7;

    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(velocity, time);
    nGain.gain.exponentialRampToValueAtTime(0.001, time + 0.13);

    noise.connect(hp);
    hp.connect(nGain);
    nGain.connect(this.musicFilter);
    noise.start(time);
    noise.stop(time + 0.14);

    // Snappy punch body
    const body = this.ctx.createOscillator();
    const bGain = this.ctx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime(210, time);
    body.frequency.exponentialRampToValueAtTime(92, time + 0.07);
    bGain.gain.setValueAtTime(velocity * 0.55, time);
    bGain.gain.exponentialRampToValueAtTime(0.001, time + 0.08);
    body.connect(bGain);
    bGain.connect(this.musicFilter);
    body.start(time);
    body.stop(time + 0.09);
  }

  private triggerHiHat(time: number, open: boolean, velocity: number): void {
    if (!this.ctx || !this.musicFilter || !this.noiseBuffer) return;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(open ? 6800 : 8800, time);

    const gain = this.ctx.createGain();
    const dur = open ? 0.095 : 0.035;
    gain.gain.setValueAtTime(velocity, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    noise.connect(hp);
    hp.connect(gain);
    gain.connect(this.musicFilter);
    noise.start(time);
    noise.stop(time + dur + 0.01);
  }

  private triggerBass(time: number, freq: number, velocity: number): void {
    if (!this.ctx || !this.musicFilter) return;
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc1.type = 'sawtooth';
    osc2.type = 'sawtooth';
    osc1.frequency.setValueAtTime(freq, time);
    osc2.frequency.setValueAtTime(freq * 1.006, time);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(920, time);
    filter.frequency.exponentialRampToValueAtTime(220, time + STEP_SEC * 0.9);
    filter.Q.value = 3.2;

    gain.gain.setValueAtTime(velocity, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + STEP_SEC * 0.92);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(this.musicFilter);

    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + STEP_SEC);
    osc2.stop(time + STEP_SEC);
  }

  private triggerArp(time: number, freq: number): void {
    if (!this.ctx || !this.musicFilter || !this.arpDelayIn) return;
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = 'square';
    osc.frequency.setValueAtTime(freq, time);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(3400, time);
    filter.frequency.exponentialRampToValueAtTime(850, time + STEP_SEC * 0.85);

    gain.gain.setValueAtTime(0.095, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + STEP_SEC * 0.88);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.musicFilter);
    gain.connect(this.arpDelayIn);

    osc.start(time);
    osc.stop(time + STEP_SEC * 0.95);
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.5);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }
}
