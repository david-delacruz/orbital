import { describe, test, expect, afterEach } from 'vitest';
import { startFakeSlackStub, type FakeSlackStubHandle } from './fake-slack-stub.js';

describe('startFakeSlackStub', () => {
  let handle: FakeSlackStubHandle;
  afterEach(async () => {
    await handle?.close();
  });

  test('captures a POSTed JSON body and responds 200', async () => {
    handle = await startFakeSlackStub();
    const res = await fetch(handle.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    expect(res.status).toBe(200);
    expect(handle.received).toEqual([{ text: 'hello' }]);
  });

  test('captures multiple sequential POSTs in order', async () => {
    handle = await startFakeSlackStub();
    await fetch(handle.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'first' }),
    });
    await fetch(handle.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'second' }),
    });
    expect(handle.received).toEqual([{ text: 'first' }, { text: 'second' }]);
  });
});
