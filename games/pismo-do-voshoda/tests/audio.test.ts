import { afterEach, describe, expect, it, vi } from 'vitest';
import { MUSIC_SECONDS, Sfx } from '../src/audio';

class FakeGain {
  gain = {
    value: 1,
    setTargetAtTime: vi.fn((value: number) => { this.gain.value = value; }),
  };
  connect = vi.fn();
}

class FakeSource {
  buffer: unknown = null;
  loop = true;
  onended: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

class FakeContext {
  static instances: FakeContext[] = [];
  static decodeImpl: (bytes: ArrayBuffer) => Promise<{ duration: number }> =
    async () => ({ duration: MUSIC_SECONDS });
  currentTime = 0;
  state: AudioContextState = 'running';
  destination = {};
  sampleRate = 44100;
  sources: FakeSource[] = [];
  gains: FakeGain[] = [];
  suspend = vi.fn(async () => { this.state = 'suspended'; });
  resume = vi.fn(async () => { this.state = 'running'; });
  constructor() { FakeContext.instances.push(this); }
  createGain() {
    const gain = new FakeGain();
    this.gains.push(gain);
    return gain;
  }
  createBuffer(_channels: number, length: number) {
    return { getChannelData: () => new Float32Array(length) };
  }
  createBufferSource() {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  }
  decodeAudioData(bytes: ArrayBuffer) { return FakeContext.decodeImpl(bytes); }
}

function stubBrowser(options: { fetchFails?: boolean; decodeFails?: boolean } = {}) {
  FakeContext.instances = [];
  FakeContext.decodeImpl = options.decodeFails
    ? async () => { throw new Error('bad codec'); }
    : async () => ({ duration: MUSIC_SECONDS });
  vi.stubGlobal('window', { AudioContext: FakeContext });
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (options.fetchFails) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) };
  }));
  const sfx = new Sfx();
  return sfx;
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Музыка победы', () => {
  it('не запускается до победы и стартует один раз ровно на 15 секунд', async () => {
    const sfx = stubBrowser();
    const prepared = sfx.prepareMusic('/assets/music/victory-15s.m4a');
    await prepared;
    sfx.unlock();
    await flush();
    expect(sfx.music).toEqual({ state: 'idle', elapsed: 0, seconds: 15, plays: 0 });
    sfx.startMusic();
    const ctx = FakeContext.instances[0];
    const source = ctx.sources[0];
    expect(sfx.music.state).toBe('playing');
    expect(sfx.music.plays).toBe(1);
    expect(source.loop).toBe(false);
    expect(source.start).toHaveBeenCalledWith(0, 0, 15);
    sfx.startMusic();
    expect(ctx.sources).toHaveLength(1);
    ctx.currentTime = 4.25;
    expect(sfx.music.elapsed).toBe(4.25);
    ctx.currentTime = 99;
    expect(sfx.music.elapsed).toBe(MUSIC_SECONDS);
    source.onended?.();
    expect(sfx.music).toEqual({ state: 'ended', elapsed: 15, seconds: 15, plays: 1 });
    sfx.startMusic();
    expect(ctx.sources).toHaveLength(1);
  });

  it('ждёт первый жест: запрос победы до unlock стартует после декодирования', async () => {
    const sfx = stubBrowser();
    sfx.startMusic();
    expect(sfx.music.state).toBe('loading');
    expect(FakeContext.instances).toHaveLength(0);
    const prepared = sfx.prepareMusic('/track.m4a');
    await prepared;
    sfx.startMusic();
    sfx.unlock();
    await flush();
    expect(FakeContext.instances).toHaveLength(1);
    expect(sfx.music.state).toBe('playing');
    expect(FakeContext.instances[0].sources).toHaveLength(1);
  });

  it('пауза и потеря фокуса замораживают запись, resume продолжает с того же места', async () => {
    const sfx = stubBrowser();
    await sfx.prepareMusic('/track.m4a');
    sfx.unlock();
    await flush();
    sfx.startMusic();
    const ctx = FakeContext.instances[0];
    ctx.currentTime = 2;
    sfx.suspend();
    await flush();
    expect(ctx.state).toBe('suspended');
    expect(sfx.music).toMatchObject({ state: 'playing', elapsed: 2, plays: 1 });
    // Случайный pointerdown не должен возобновить звук на паузе.
    sfx.unlock();
    await flush();
    expect(ctx.state).toBe('suspended');
    sfx.resume();
    await flush();
    expect(ctx.state).toBe('running');
    ctx.currentTime = 3;
    expect(sfx.music.elapsed).toBe(3);
    expect(ctx.sources).toHaveLength(1);
  });

  it('поздний resume не звучит после быстрого focus → blur', async () => {
    const sfx = stubBrowser();
    await sfx.prepareMusic('/track.m4a');
    sfx.unlock();
    await flush();
    sfx.startMusic();
    const ctx = FakeContext.instances[0];
    sfx.suspend();
    await flush();
    expect(ctx.state).toBe('suspended');

    // Chrome меняет state после завершения Promise, а не в момент вызова resume().
    let finishResume: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { finishResume = resolve; });
    ctx.resume = vi.fn(() => gate.then(() => { ctx.state = 'running'; }));
    sfx.resume();
    sfx.suspend();
    await flush();
    expect(ctx.state).toBe('suspended');
    finishResume?.();
    await gate;
    await flush();
    expect(ctx.state).toBe('suspended');
    expect(sfx.music.state).toBe('playing');

    // Последнее намерение всё ещё focus: музыка обязана снова пойти.
    sfx.resume();
    await flush();
    expect(ctx.state).toBe('running');
  });

  it('mute гасит общий gain, не останавливая отсчёт записи', async () => {
    const sfx = stubBrowser();
    await sfx.prepareMusic('/track.m4a');
    sfx.unlock();
    await flush();
    sfx.startMusic();
    const ctx = FakeContext.instances[0];
    sfx.setMuted(true);
    expect(ctx.gains[0].gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 0, 0.012);
    expect(sfx.music).toMatchObject({ state: 'playing', plays: 1 });
    sfx.setMuted(false);
    expect(ctx.gains[0].gain.setTargetAtTime).toHaveBeenLastCalledWith(0.5, 0, 0.012);
  });

  it('stopMusic сбрасывает прохождение и позволяет включить запись на следующем', async () => {
    const sfx = stubBrowser();
    await sfx.prepareMusic('/track.m4a');
    sfx.unlock();
    await flush();
    sfx.startMusic();
    const ctx = FakeContext.instances[0];
    const first = ctx.sources[0];
    sfx.stopMusic();
    expect(first.stop).toHaveBeenCalledOnce();
    expect(first.onended).toBeNull();
    expect(sfx.music).toEqual({ state: 'idle', elapsed: 0, seconds: 15, plays: 1 });
    first.onended?.();
    expect(sfx.music.state).toBe('idle');
    sfx.startMusic();
    expect(ctx.sources).toHaveLength(2);
    expect(sfx.music.plays).toBe(2);
  });

  it('ошибка загрузки или кодека не ломает игру и даёт unavailable без повторов', async () => {
    for (const options of [{ fetchFails: true }, { decodeFails: true }]) {
      const sfx = stubBrowser(options);
      await sfx.prepareMusic('/missing.m4a');
      sfx.unlock();
      await flush();
      sfx.startMusic();
      expect(sfx.music.state).toBe('unavailable');
      expect(sfx.music.plays).toBe(0);
      sfx.startMusic();
      expect(FakeContext.instances[0].sources).toHaveLength(0);
    }
  });

  it('без AudioContext unlock не бросает, а музыка остаётся недоступной', async () => {
    vi.stubGlobal('window', {});
    const sfx = new Sfx();
    expect(() => sfx.unlock()).not.toThrow();
    sfx.startMusic();
    expect(sfx.music.state).toBe('unavailable');
  });
});
