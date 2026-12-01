// WebAudio music (crossfading loops) + pooled sound effects.
import { url } from './assets';

type Buf = AudioBuffer | null;

class AudioSys {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private musicBus!: GainNode;
  private sfxBus!: GainNode;
  private ambBus!: GainNode;
  private buffers = new Map<string, Promise<Buf>>();
  private current: { name: string; src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private voices = new Map<string, number>();
  private ambient = new Map<string, { src: AudioBufferSourceNode; gain: GainNode }>();
  settings = { master: 0.8, music: 0.55, sfx: 0.8 };
  private wantMusic: string | null = null;

  constructor() {
    try {
      const s = JSON.parse(localStorage.getItem('nizam.audio') || 'null');
      if (s) Object.assign(this.settings, s);
    } catch {
      /* ignore */
    }
  }

  /** Must be called from a user gesture. */
  unlock(): void {
    if (!this.ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.musicBus = this.ctx.createGain();
      this.sfxBus = this.ctx.createGain();
      this.ambBus = this.ctx.createGain();
      // gentle bus compressor to glue big battles
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.ratio.value = 4;
      this.sfxBus.connect(comp);
      this.ambBus.connect(comp);
      comp.connect(this.master);
      this.musicBus.connect(this.master);
      this.applyVolumes();
      if (this.wantMusic) {
        const m = this.wantMusic;
        this.wantMusic = null;
        this.music(m);
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  applyVolumes(): void {
    if (!this.ctx) return;
    this.master.gain.value = this.settings.master;
    this.musicBus.gain.value = this.settings.music;
    this.sfxBus.gain.value = this.settings.sfx;
    this.ambBus.gain.value = this.settings.sfx;
    localStorage.setItem('nizam.audio', JSON.stringify(this.settings));
  }

  private load(name: string): Promise<Buf> {
    let p = this.buffers.get(name);
    if (!p) {
      p = fetch(url(`audio/${name}.ogg`))
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.statusText))))
        .then((ab) => this.ctx!.decodeAudioData(ab))
        .catch((e) => {
          console.warn('audio', name, e);
          return null;
        });
      this.buffers.set(name, p);
    }
    return p;
  }

  preload(names: string[]): void {
    if (!this.ctx) return;
    names.forEach((n) => void this.load(n));
  }

  async music(name: string | null, fade = 2.5): Promise<void> {
    if (!this.ctx) {
      this.wantMusic = name;
      return;
    }
    if (this.current?.name === name) return;
    const t = this.ctx.currentTime;
    if (this.current) {
      const old = this.current;
      old.gain.gain.cancelScheduledValues(t);
      old.gain.gain.setValueAtTime(old.gain.gain.value, t);
      old.gain.gain.linearRampToValueAtTime(0, t + fade);
      old.src.stop(t + fade + 0.1);
      this.current = null;
    }
    if (!name) return;
    const marker = { name };
    this.wantMusic = name;
    const buf = await this.load(name);
    if (!buf || this.wantMusic !== marker.name) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = !name.startsWith('sting');
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    gain.gain.linearRampToValueAtTime(1, this.ctx.currentTime + fade);
    src.connect(gain).connect(this.musicBus);
    src.start();
    this.current = { name, src, gain };
  }

  /** Play a one-shot effect. vol 0..1, pan -1..1 */
  async sfx(name: string, vol = 1, rate = 1, pan = 0, maxVoices = 6): Promise<void> {
    if (!this.ctx || vol <= 0.01) return;
    const n = this.voices.get(name) ?? 0;
    if (n >= maxVoices) return;
    const buf = await this.load(name);
    if (!buf) return;
    this.voices.set(name, (this.voices.get(name) ?? 0) + 1);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate * (0.94 + Math.random() * 0.12);
    const g = this.ctx.createGain();
    g.gain.value = vol;
    let node: AudioNode = src.connect(g);
    if (pan !== 0 && this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      node = node.connect(p);
    }
    node.connect(this.sfxBus);
    src.onended = () => this.voices.set(name, Math.max(0, (this.voices.get(name) ?? 1) - 1));
    src.start();
  }

  /** Looping ambience with smoothly controllable volume. */
  async ambience(name: string, vol: number, ramp = 0.6): Promise<void> {
    if (!this.ctx) return;
    let a = this.ambient.get(name);
    if (!a) {
      if (vol <= 0.001) return;
      const buf = await this.load(name);
      if (!buf || this.ambient.get(name)) return;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      src.connect(gain).connect(this.ambBus);
      src.start(0, Math.random() * buf.duration);
      a = { src, gain };
      this.ambient.set(name, a);
    }
    const t = this.ctx.currentTime;
    a.gain.gain.cancelScheduledValues(t);
    a.gain.gain.setValueAtTime(a.gain.gain.value, t);
    a.gain.gain.linearRampToValueAtTime(vol, t + ramp);
  }

  stopAmbience(fade = 1): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const [k, a] of this.ambient) {
      a.gain.gain.cancelScheduledValues(t);
      a.gain.gain.setValueAtTime(a.gain.gain.value, t);
      a.gain.gain.linearRampToValueAtTime(0, t + fade);
      a.src.stop(t + fade + 0.05);
      this.ambient.delete(k);
    }
  }
}

export const audio = new AudioSys();

export const click = (): void => void audio.sfx('ui_click', 0.5, 1, 0, 3);
