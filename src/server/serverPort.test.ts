import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveServerPort } from './serverPort';

test('resolveServerPort prefers explicit --port CLI argument over env.PORT', () => {
  assert.equal(
    resolveServerPort(['node', 'server.ts', '--port', '3000', '--host', '0.0.0.0'], {
      PORT: '8080',
      NGINX_PORT: '8080',
    }),
    3000,
  );
  assert.equal(
    resolveServerPort(['node', 'server.ts', '--port=4100'], { PORT: '8080' }),
    4100,
  );
});

test('resolveServerPort avoids colliding with NGINX_PORT when PORT matches nginx', () => {
  assert.equal(
    resolveServerPort(['node', 'server.ts'], {
      PORT: '8080',
      NGINX_PORT: '8080',
      DEFAULT_APP_PORT: '3000',
    }),
    3000,
  );
});

test('resolveServerPort preserves PORT=0 for ephemeral test ports and normal PORT values', () => {
  assert.equal(resolveServerPort(['node', 'server.ts'], { PORT: '0' }), 0);
  assert.equal(resolveServerPort(['node', 'server.ts'], { PORT: '8080' }), 8080);
  assert.equal(resolveServerPort(['node', 'server.ts'], {}), 3000);
});
