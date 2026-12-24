import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HEARTBEAT_MS, openLiveChannel, RETRY_FIRST_MS } from './liveChannel';

class FakeSocket {
  static all: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: { topic: string; event: string; payload: unknown }[] = [];
  closed = false;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send(s: string) {
    this.sent.push(JSON.parse(s));
  }
  close() {
    this.closed = true;
  }
  say(topic: string, event: string, payload: unknown = {}) {
    this.onmessage?.({ data: JSON.stringify({ topic, event, payload }) });
  }
}
const TO = { url: 'https://ref.supabase.co', key: 'pub key', topic: 'orbit:abc' };
const T = 'realtime:orbit:abc';
const last = () => FakeSocket.all.at(-1)!;
const join = (s = last()) => {
  s.onopen?.();
  s.say(T, 'phx_reply', { status: 'ok' });
};

describe('openLiveChannel', () => {
  const news = vi.fn();
  let live: ReturnType<typeof openLiveChannel>;
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    news.mockClear();
    live = openLiveChannel(TO, news, FakeSocket as unknown as typeof WebSocket);
  });
  afterEach(() => {
    live.close();
    vi.useRealTimers();
  });

  it('joins the channel and tells of each change on it, and of nothing else', () => {
    expect(last().url).toBe('wss://ref.supabase.co/realtime/v1/websocket?apikey=pub%20key&vsn=1.0.0');
    expect(live.on()).toBe(false);
    join();
    expect(last().sent[0]).toMatchObject({ topic: T, event: 'phx_join' });
    expect(live.on()).toBe(true);
    expect(news).not.toHaveBeenCalled();
    last().say(T, 'broadcast', { event: 'changed' });
    last().say('realtime:other', 'broadcast', { event: 'changed' });
    last().onmessage?.({ data: 'not json' });
    expect(news).toHaveBeenCalledTimes(1);
  });

  it('comes back after the socket closes, and looks for what it missed', () => {
    join();
    last().onclose?.();
    expect(live.on()).toBe(false);
    vi.advanceTimersByTime(RETRY_FIRST_MS * 1.3);
    expect(FakeSocket.all).toHaveLength(2);
    join();
    expect(live.on()).toBe(true);
    expect(news).toHaveBeenCalledTimes(1);
  });

  it('gives up a socket whose heartbeat is not answered', () => {
    join();
    vi.advanceTimersByTime(HEARTBEAT_MS);
    last().say('phoenix', 'phx_reply', { status: 'ok' });
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(FakeSocket.all[0]!.closed).toBe(true);
    expect(live.on()).toBe(false);
  });

  it('closes for good', () => {
    join();
    live.close();
    expect(last().closed).toBe(true);
    vi.advanceTimersByTime(600_000);
    expect(FakeSocket.all).toHaveLength(1);
  });
});
