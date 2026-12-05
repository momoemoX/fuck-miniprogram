import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventChannel } from '../../packages/engine/src/runtime/api/route';

describe('eventChannel.off 的官方语义', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('按引用移除是空操作，两个监听器都会收到消息', () => {
    // 官方 3.7.12：监听器被包进 try/catch 垫片保存，off(name, fn) 拿 fn.toString()
    // 与垫片源码比较，匹配不上，所以两个回调都还在
    const channel = new EventChannel();
    const seen: string[] = [];
    const removed = () => seen.push('removed');
    channel.on('signal', removed);
    channel.on('signal', () => seen.push('kept'));
    channel.off('signal', removed);
    channel.emit('signal');
    expect(seen).toEqual(['removed', 'kept']);
  });

  it('不带回调的 off(name) 清空该事件的全部监听器，其它事件不受影响', () => {
    const channel = new EventChannel();
    const seen: string[] = [];
    channel.on('signal', () => seen.push('first'));
    channel.on('signal', () => seen.push('second'));
    channel.on('other', () => seen.push('other'));
    channel.off('signal');
    channel.emit('signal');
    const afterSignal = seen.slice();
    channel.emit('other');
    expect(afterSignal).toEqual([]);
    expect(seen.slice(afterSignal.length)).toEqual(['other']);
  });

  it('off(name, fn) 不影响 once 监听器只触发一次', () => {
    const channel = new EventChannel();
    const seen: string[] = [];
    const receive = (value: string) => seen.push(value);
    channel.once('signal', receive);
    channel.on('signal', receive);
    channel.off('signal', receive);
    channel.emit('signal', 'one');
    channel.emit('signal', 'two');
    expect(seen).toEqual(['one', 'one', 'two']);
  });

  it('监听器抛错不会打断同一事件的其它监听器', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const channel = new EventChannel();
    const seen: string[] = [];
    channel.on('signal', () => {
      throw new Error('boom');
    });
    channel.on('signal', () => seen.push('kept'));
    channel.emit('signal');
    expect(seen).toEqual(['kept']);
    expect(consoleError).toHaveBeenCalled();
  });
});
