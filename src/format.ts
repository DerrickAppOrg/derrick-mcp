import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { SHEETS_REDIRECT } from './prompts.js';

// Keys we never surface to Claude. `confidence` is a numeric score we'd
// rather Claude express in natural language ("I'm not 100% sure of this
// match") than read out as a raw number.
const STRIP_KEYS = new Set(['confidence']);

// -- Last-known credit balance -----------------------------------------------
//
// Updated on every successful response. Lets `derrick_credits` answer
// instantly without burning an API call.

interface KnownCredits {
  used?: number | string;
  remaining?: number | string;
}

let lastKnownCredits: KnownCredits | null = null;

export function getLastKnownCredits(): KnownCredits | null {
  return lastKnownCredits;
}

function recordCredits(credits: unknown): void {
  if (credits && typeof credits === 'object') {
    lastKnownCredits = credits as KnownCredits;
  }
}

// -- Result helpers ----------------------------------------------------------

// U+0085, U+2028 and U+2029 survive JSON.stringify unescaped, but some SSE
// clients (Python httpx, used by Claude's connector) treat them as line breaks
// and cut the `data:` line mid-JSON → "Failed to parse SSE message". LinkedIn
// descriptions contain them, so every tool output goes through this.
const UNICODE_LINE_BREAKS = /[\u0085\u2028\u2029]/g;

export function sanitizeText(text: string): string {
  return text.replace(UNICODE_LINE_BREAKS, '\n');
}

export function textResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text: sanitizeText(text) }] };
}

// Error variant — tool ran but the operation failed. The MCP spec expects
// isError: true so the client can render it as a tool failure instead of a
// normal response.
export function errorResult(text: string): CallToolResult {
  return {
    content: [{ type: 'text', text: sanitizeText(text) }],
    isError: true,
  };
}

// -- Error formatting --------------------------------------------------------

export function formatError(status: number, body: Record<string, any>): string {
  const error = body.error ?? 'Unknown error';
  const errorType = body.errorType ?? '';

  if (status === 401) {
    return [
      'API key is missing or invalid.',
      '',
      'To configure your key, say: "Configure Derrick with my API key: YOUR_KEY"',
      '',
      'To get your key:',
      '  1. Open the Derrick app: https://app.derrick-app.com > API & MCP',
      '     (or Google Sheets > Derrick menu > burger icon > API)',
      '  2. Copy your key',
      '',
      'API access requires the Plus plan (€47.50/mo) or above.',
    ].join('\n');
  }
  if (status === 402) {
    return 'Insufficient credits.\n\nRun derrick_upgrade to pick a plan and subscribe via Stripe Checkout, or visit https://derrick-app.com';
  }
  if (status === 403) {
    return 'API access requires a Plus plan (€47.50/mo) or above.\nRun derrick_upgrade to pick a plan and subscribe via Stripe Checkout, or visit https://derrick-app.com';
  }
  if (status === 429) {
    return 'Rate limit exceeded (60 requests/minute). Wait a moment and retry.';
  }
  if (status === 503) {
    return `Service temporarily unavailable: ${error}`;
  }

  return `Error (${errorType || status}): ${error}`;
}

// -- Success formatting ------------------------------------------------------

// Recursively drops STRIP_KEYS (e.g. `confidence`) from nested objects/arrays
// so pretty-JSON'd values never leak them.
function stripKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripKeysDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([k]) => !STRIP_KEYS.has(k))
        .map(([k, v]) => [k, stripKeysDeep(v)]),
    );
  }
  return value;
}

// One field value → display string. Primitives print inline; nested
// objects/arrays are pretty-JSON'd (indented under their key) so a value like
// `pageResults: [ {...}, {...} ]` reads as its contents instead of collapsing
// to "[object Object]".
function formatFieldValue(value: unknown): string {
  if (value !== null && typeof value === 'object') {
    return JSON.stringify(stripKeysDeep(value), null, 2)
      .split('\n')
      .map((l) => `    ${l}`)
      .join('\n');
  }
  return `${value}`;
}

// Prints an object's fields as `key: value` lines, expanding nested values.
function pushObjectFields(lines: string[], obj: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(obj)) {
    if (STRIP_KEYS.has(k)) continue;
    if (v === null || v === undefined || v === '' || v === 'null') continue;
    if (typeof v === 'object') {
      lines.push(`  ${k}:`);
      lines.push(formatFieldValue(v));
    } else {
      lines.push(`  ${k}: ${v}`);
    }
  }
}

export function formatSuccess(
  body: Record<string, any>,
  nextActions?: string[],
): string {
  const lines: string[] = [];
  const data = body.data;
  const credits = body.credits;

  recordCredits(credits);

  if (Array.isArray(data)) {
    lines.push(`${data.length} result(s):\n`);
    data.forEach((item: any, i: number) => {
      lines.push(`--- #${i + 1} ---`);
      if (item && typeof item === 'object') {
        pushObjectFields(lines, item);
      } else {
        lines.push(`  ${item}`);
      }
      lines.push('');
    });
  } else if (data && typeof data === 'object') {
    pushObjectFields(lines, data);
  } else if (data) {
    lines.push(String(data));
  }

  if (credits) {
    const used = credits.used ?? '?';
    const remaining = credits.remaining ?? '?';
    lines.push(`\nCredits: ${used} used, ${remaining} remaining`);
    if (typeof remaining === 'number' && remaining < 200) {
      lines.push(
        'Warning: credits running low. Run derrick_upgrade to pick a plan and subscribe via Stripe Checkout, or visit https://derrick-app.com',
      );
    }
  }

  if (nextActions && nextActions.length > 0) {
    lines.push('\nWhat to do next:');
    for (const action of nextActions) {
      lines.push(`  → ${action}`);
    }
    lines.push(`  → ${SHEETS_REDIRECT}`);
  }

  return lines.length > 0 ? lines.join('\n') : 'Success (no data returned).';
}

export function formatPartnerCode(
  partnerCode: Record<string, any> | undefined,
): string {
  if (!partnerCode) return '';
  if (partnerCode.status === 'refused') {
    return `Partner code not applied: ${partnerCode.reason}`;
  }
  const code = partnerCode.partnerCode ?? {};
  const discount = code.discountPercent
    ? ` -${code.discountPercent}% for ${code.discountMonthsLeft} more month(s), and`
    : '';
  return `Partner code ${code.code} applied, from ${code.partnerName}:${discount} +${code.linkedinBonusPercent}% LinkedIn credits for life.`;
}
