/**
 * Resolves the HTTP listen port for server.ts.
 *
 * Precedence:
 * 1. Explicit CLI flag (`--port 3000` or `--port=3000`).
 * 2. `env.PORT` — unless it collides with `env.NGINX_PORT` (in containerized dev
 *    environments where nginx owns port 8080 and proxies to `DEFAULT_APP_PORT=3000`).
 * 3. `env.DEFAULT_APP_PORT` if valid, otherwise `3000`.
 *
 * Preserves `PORT=0` so route tests can bind an ephemeral OS port deterministically.
 */
function parseValidPort(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 0 || n > 65_535) return null;
  return n;
}

export function resolveServerPort(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): number {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' && i + 1 < argv.length) {
      const parsed = parseValidPort(argv[i + 1]);
      if (parsed !== null) return parsed;
    } else if (arg.startsWith('--port=')) {
      const parsed = parseValidPort(arg.slice('--port='.length));
      if (parsed !== null) return parsed;
    }
  }

  const envPort = parseValidPort(env.PORT);
  const nginxPort = parseValidPort(env.NGINX_PORT);
  const defaultAppPort = parseValidPort(env.DEFAULT_APP_PORT) ?? 3000;

  if (envPort !== null) {
    if (nginxPort !== null && envPort === nginxPort && envPort !== 0) {
      return defaultAppPort;
    }
    return envPort;
  }

  return defaultAppPort;
}
