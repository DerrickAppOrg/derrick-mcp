import { join } from 'path';
import { homedir } from 'os';

// Which Derrick API this package targets (full base, incl. /api/v1). The
// prod default is deliberate: end users of the published npm package need
// zero config. Server environments hosting the Chat connector set
// DERRICK_API_URL to their own origin — required on staging, so it never
// talks to prod.
export const DERRICK_BASE_URL =
  process.env.DERRICK_API_URL || 'https://app1.derrick-app.com/api/v1';

export const ENV_DIR = join(homedir(), '.derrick-mcp');
export const ENV_FILE = join(ENV_DIR, '.env');

export const HTTP_TIMEOUT = 300_000;

// Marks outbound calls as coming from the MCP package so the server can log
// them as MCP usage (vs raw public-API callers). Sent on every callApi request,
// from both transports (hosted Chat connector and local stdio). The server
// reads this exact header name — keep the two in sync.
export const CLIENT_HEADER = 'X-Derrick-Client';
export const CLIENT_HEADER_VALUE = 'mcp';

// This package's version. Kept in sync with package.json (rootDir is src, so we
// can't import package.json without pulling it into the build). The server
// publishes min/recommended versions in /docs/actions; the client compares
// against this to warn (soft) or block calls (below min).
export const MCP_VERSION = '0.4.0';

// Compares two dot-separated versions. Returns -1 if a < b, 1 if a > b, 0 if
// equal. Missing segments are treated as 0, so "0.3" === "0.3.0". Non-numeric
// segments (e.g. pre-release tags) are ignored beyond their numeric prefix.
export const compareVersions = (a: string, b: string): number => {
  const pa = a.split('.').map((s) => parseInt(s, 10) || 0);
  const pb = b.split('.').map((s) => parseInt(s, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
};

// Strict pattern for identifiers used in tool names. Tools whose slug or
// param names don't match are skipped during dynamic registration.
export const SAFE_IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
