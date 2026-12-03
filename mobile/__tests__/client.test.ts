import { ApiError, createClient, kindForStatus, userMessage } from '../src/api/client';

const config = { baseUrl: 'https://agents.example.com/', apiKey: 'op-key', operator: 'lead@example.com' };

type Call = { url: string; init: RequestInit };

function fakeFetch(status: number, body: unknown) {
  const calls: Call[] = [];
  const impl = jest.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  });
  return { calls, impl: impl as unknown as typeof fetch };
}

test('sends the operator key and identity on every request', async () => {
  const { calls, impl } = fakeFetch(200, []);
  await createClient(config, impl).pendingApprovals();
  expect(calls[0].url).toBe('https://agents.example.com/v1/approvals'); // trailing slash removed
  expect(calls[0].init.method).toBe('GET');
  expect(calls[0].init.headers).toEqual({ 'X-API-Key': 'op-key', 'X-Operator': 'lead@example.com' });
});

test('approve sends the reviewed hash and the challenge', async () => {
  const { calls, impl } = fakeFetch(200, { status: 'succeeded' });
  const result = await createClient(config, impl).approve('run1', 'hash1', 'nonce1');
  expect(result).toEqual({ status: 'succeeded' });
  expect(calls[0].url).toBe('https://agents.example.com/v1/runs/run1/approve');
  expect(JSON.parse(calls[0].init.body as string)).toEqual({ actions_hash: 'hash1', challenge: 'nonce1' });
});

test('approve without a challenge leaves it out', async () => {
  const { calls, impl } = fakeFetch(200, { status: 'succeeded' });
  await createClient(config, impl).approve('run1', 'hash1');
  expect(JSON.parse(calls[0].init.body as string)).toEqual({ actions_hash: 'hash1' });
});

test('challenge request is bound to the reviewed hash', async () => {
  const { calls, impl } = fakeFetch(200, { challenge: 'n', expires_in: 60 });
  await createClient(config, impl).requestChallenge('run1', 'hash1');
  expect(calls[0].url).toBe('https://agents.example.com/v1/runs/run1/approval-challenge');
  expect(JSON.parse(calls[0].init.body as string)).toEqual({ actions_hash: 'hash1' });
});

test('reject puts the reason in the query and encodes it', async () => {
  const { calls, impl } = fakeFetch(200, { status: 'rejected' });
  await createClient(config, impl).reject('run1', 'wrong label & tone');
  expect(calls[0].url).toBe('https://agents.example.com/v1/runs/run1/reject?reason=wrong%20label%20%26%20tone');
});

test('device tokens are URL-encoded when unregistering', async () => {
  const { calls, impl } = fakeFetch(200, { registered: false });
  await createClient(config, impl).unregisterDevice('ExponentPushToken[abc]');
  expect(calls[0].url).toBe('https://agents.example.com/v1/devices/ExponentPushToken%5Babc%5D');
  expect(calls[0].init.method).toBe('DELETE');
});

test.each([
  [401, 'unauthorized'],
  [403, 'refused'],
  [404, 'not_found'],
  [409, 'changed'],
  [412, 'changed'],
  [400, 'bad_request'],
  [500, 'server'],
])('status %i becomes %s', (status, kind) => {
  expect(kindForStatus(status)).toBe(kind);
});

test('an error keeps the server detail and the kind', async () => {
  const { impl } = fakeFetch(412, { detail: 'the staged actions changed since they were reviewed' });
  const error = await createClient(config, impl).approve('run1', 'h').catch((e) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect(error.kind).toBe('changed');
  expect(error.status).toBe(412);
  expect(error.message).toBe('the staged actions changed since they were reviewed');
  expect(userMessage(error)).toBe('This run changed. Review it again.');
});

test('an error without a JSON body still has a kind', async () => {
  const { impl } = fakeFetch(401, undefined);
  const error = await createClient(config, impl).pendingApprovals().catch((e) => e);
  expect(error.kind).toBe('unauthorized');
});

test('a network failure is reported as such', async () => {
  const impl = jest.fn(async () => {
    throw new TypeError('Network request failed');
  }) as unknown as typeof fetch;
  const error = await createClient(config, impl).pendingApprovals().catch((e) => e);
  expect(error.kind).toBe('network');
});
