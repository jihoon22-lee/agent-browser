import test from 'node:test';
import assert from 'node:assert/strict';
import { startOpenCodeV2Fixture } from './opencode-v2.mjs';

const client = (fixture) => {
  const headers = { Authorization: 'Basic ' + Buffer.from('opencode:' + fixture.password).toString('base64'), 'Content-Type': 'application/json' };
  return async (path, method = 'GET', body) => {
    const response = await fetch(fixture.origin + path, { headers, method, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  };
};

test('v2 fixture reports MCP status in the real 2.4.5 shape', async t => {
  const fixture = await startOpenCodeV2Fixture(); t.after(() => fixture.close());
  const { body } = await client(fixture)('/api/mcp');
  // Measured on a real 2.4.5 server: data:[{name, status:{status}}].
  assert.deepEqual(body.data, [{ name: 'browser', status: { status: 'connected' } }]);
});
