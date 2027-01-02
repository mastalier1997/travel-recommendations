import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSaveQueue, openSaveQueue, settlePlan, type PlanDoc, type Save } from './saveQueue';
import type { SaveResult } from './saveState';

// Only the references matter to the queue, so an empty plan per edit is enough.
const doc = (): PlanDoc => ({ places: [], route: null, savedItems: [] });
const ok = (version: number): SaveResult => ({ ok: true, version });

/** A save whose answers the test hands out itself. */
function manualSave() {
  const calls: { input: PlanDoc & { version: number }; answer: (r: SaveResult) => void }[] = [];
  const save: Save = (input) => new Promise((answer) => calls.push({ input, answer }));
  return { calls, save };
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('createSaveQueue', () => {
  it('writes the latest change once, after the debounce', async () => {
    const { calls, save } = manualSave();
    const queue = createSaveQueue(doc(), 1, save);
    queue.update(doc());
    const last = doc();
    queue.update(last);
    await wait(1500);
    expect(calls).toHaveLength(1);
    expect(calls[0].input.places).toBe(last.places);
  });

  it('saves when only the links and notes changed', async () => {
    const { calls, save } = manualSave();
    const start = doc();
    const queue = createSaveQueue(start, 1, save);
    queue.update({ ...start, savedItems: [] });
    await wait(1500);
    expect(calls).toHaveLength(1);
  });

  it('runs one save at a time, the second on the version the first returned', async () => {
    const { calls, save } = manualSave();
    const queue = createSaveQueue(doc(), 1, save);
    queue.update(doc());
    await wait(1500);
    const newer = doc();
    queue.update(newer);
    await wait(5000);
    expect(calls).toHaveLength(1);

    calls[0].answer(ok(2));
    await wait(1500);
    expect(calls).toHaveLength(2);
    expect(calls[1].input).toMatchObject({ version: 2 });
    expect(calls[1].input.places).toBe(newer.places);
  });

  it('flush sends without waiting, also right after the save in flight', async () => {
    const { calls, save } = manualSave();
    const queue = createSaveQueue(doc(), 1, save);
    queue.update(doc());
    queue.flush();
    expect(calls).toHaveLength(1);

    queue.update(doc());
    queue.flush();
    calls[0].answer(ok(2));
    await wait(0);
    expect(calls).toHaveLength(2);
  });

  it('keeps a change whose save was rejected, and sends it on the next flush', async () => {
    const save = vi.fn<Save>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(ok(2));
    const queue = createSaveQueue(doc(), 1, save);
    queue.update(doc());
    await wait(1500);
    expect(queue.getState()).toMatchObject({ status: 'error', version: 1 });
    expect(queue.unsaved()).toBe(true);

    queue.flush();
    await wait(0);
    expect(queue.getState().status).toBe('saved');
    expect(queue.unsaved()).toBe(false);
  });

  it('sends again when a save never answers', async () => {
    const { calls, save } = manualSave();
    const queue = createSaveQueue(doc(), 1, save);
    queue.update(doc());
    await wait(1500 + 20_000);
    expect(calls).toHaveLength(2);
    calls[1].answer(ok(2));
    await wait(0);
    expect(queue.getState().status).toBe('saved');
    expect(queue.unsaved()).toBe(false);
  });

  it('gives up after one resend', async () => {
    const { calls, save } = manualSave();
    const queue = createSaveQueue(doc(), 1, save);
    queue.update(doc());
    await wait(120_000);
    expect(calls).toHaveLength(2);
    expect(queue.getState().status).toBe('error');
  });

  it('drops the error when a given-up save turns out to have landed', async () => {
    const { calls, save } = manualSave();
    const queue = createSaveQueue(doc(), 1, save);
    queue.update(doc());
    await wait(120_000);
    calls[0].answer(ok(2));
    await wait(0);
    expect(queue.getState()).toMatchObject({ status: 'saved', version: 2, error: null });
    expect(queue.unsaved()).toBe(false);
  });

  it('does not report a conflict with its own slow save', async () => {
    const { calls, save } = manualSave();
    const queue = createSaveQueue(doc(), 1, save);
    queue.update(doc());
    await wait(1500 + 20_000);
    calls[0].answer(ok(2)); // late
    calls[1].answer({ ok: false, conflict: true });
    await wait(0);
    expect(queue.getState()).toMatchObject({ status: 'saved', version: 2 });
  });
});

describe('openSaveQueue', () => {
  beforeEach(() => void vi.stubGlobal('window', {}));

  it('keeps the newer copy when handed an older one', async () => {
    const save = vi.fn<Save>().mockResolvedValue(ok(2));
    const first = openSaveQueue('older', doc(), 1, save);
    first.update(doc());
    await wait(1500);
    expect(openSaveQueue('older', doc(), 1, save)).toBe(first);
  });

  it('takes a server copy that has moved on', () => {
    const save = vi.fn<Save>();
    const first = openSaveQueue('newer', doc(), 1, save);
    expect(openSaveQueue('newer', doc(), 2, save)).not.toBe(first);
  });

  it('keeps an unwritten change even if the server has moved on', () => {
    const save = vi.fn<Save>();
    const first = openSaveQueue('unwritten', doc(), 1, save);
    first.update(doc());
    expect(openSaveQueue('unwritten', doc(), 2, save)).toBe(first);
  });
});

describe('settlePlan', () => {
  beforeEach(() => void vi.stubGlobal('window', {}));

  it('waits for the writes under way and returns the version they end on', async () => {
    const { calls, save } = manualSave();
    const queue = openSaveQueue('settle', doc(), 1, save);
    queue.update(doc());
    queue.flush();
    queue.update(doc());

    let settled: unknown;
    void settlePlan('settle').then((r) => (settled = r));
    calls[0].answer(ok(2));
    await wait(0);
    expect(settled).toBeUndefined();
    calls[1].answer(ok(3));
    await wait(0);
    expect(settled).toEqual({ saved: true, version: 3 });
  });

  it('says so when a change could not be written', async () => {
    const save = vi.fn<Save>().mockRejectedValue(new Error('offline'));
    openSaveQueue('settle-failed', doc(), 1, save).update(doc());
    expect(await settlePlan('settle-failed')).toEqual({ saved: false, version: 1 });
  });

  it('has nothing to wait for on a plan that was never opened', async () => {
    expect(await settlePlan('unopened')).toEqual({ saved: true, version: 0 });
  });
});
