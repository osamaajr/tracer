import { afterEach, expect, it, vi } from 'vitest';
import { configuredBaseUrl, fetchTracer } from '../src/config';

afterEach(() => vi.unstubAllGlobals());

it('keeps installation credentials on the release endpoint despite local overrides', () => {
  const origin = 'https://api.tracercart.com';
  for (const value of ['https://other.example', 'http://localhost:4000', 'https://user@other.example', 'bad']) {
    expect(configuredBaseUrl(value, origin)).toBe(origin);
  }
  const dev = 'http://localhost:4000';
  expect(configuredBaseUrl('http://localhost:5000/', dev)).toBe('http://localhost:5000');
  expect(configuredBaseUrl('http://shop.example', dev)).toBe(dev);
});

it('omits cookies, rejects redirects and bounds requests to the API', async () => {
  const request = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal('fetch', request);
  await fetchTracer('https://api.example/api/dashboard', { headers: { 'x-tracer-user-id': 'test' } });
  expect(request.mock.calls[0]?.[1]).toMatchObject({
    credentials: 'omit', redirect: 'error', cache: 'no-store', signal: expect.any(AbortSignal),
  });
});
