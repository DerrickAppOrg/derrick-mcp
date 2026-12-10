import {
  McpServer,
  RegisteredTool,
} from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  DERRICK_BASE_URL,
  SAFE_IDENTIFIER,
  MCP_VERSION,
  compareVersions,
} from './config.js';
import {
  callApi,
  resolveApiKey,
  saveApiKey,
  setBlockedVersionMessage,
} from './api.js';
import { registerConnectLinkedinTool } from './connectLinkedin.js';
import {
  errorResult,
  formatError,
  formatPartnerCode,
  formatSuccess,
  getLastKnownCredits,
  textResult,
} from './format.js';
import { Listed, planDynamicTools, toolNameOf } from './dynamicToolsPlan.js';
import { PRICING_MSG } from './prompts.js';

// Per-action MCP guidance, authored in the Derrick custom-function config and
// forwarded through /docs/actions as `action.mcp`.
//   - `prompt`      — appended to the auto-generated tool description (workflow
//                     rules, domain constraints, cost-confirmation notes).
//   - `nextActions` — follow-up suggestions shown after a successful response
//                     (the Sheets growth nudge is appended automatically in
//                     format.ts, so don't repeat it here).
export interface ToolOverride {
  prompt?: string;
  nextActions?: string[];
}

// -- Static tools ------------------------------------------------------------

export function registerStaticTools(server: McpServer): void {
  // Save the local API key (stdio mode only — in HTTP/OAuth mode the
  // Google login flow handles auth and this tool is a no-op for users).
  server.registerTool(
    'derrick_configure',
    {
      title: 'Configure Derrick API key',
      description:
        'Save your Derrick API key locally. To get your key: open the Derrick app (https://app.derrick-app.com) > API & MCP, or Google Sheets > Derrick menu > burger icon > API. Requires the Plus plan (€47.50/mo) or above.',
      inputSchema: { api_key: z.string().describe('Your Derrick API key') },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ api_key }: { api_key: string }) => {
      if (!api_key || api_key.length < 10) {
        return errorResult('Invalid API key — must be at least 10 characters.');
      }

      const { status } = await callApi('GET', 'account', {
        apiKeyOverride: api_key,
      });

      if (status === 401) {
        return errorResult(
          'Invalid API key (authentication failed).\n' +
            'Check your key in Google Sheets > Derrick menu > burger icon > API.',
        );
      }
      if (status < 200 || status >= 300) {
        return errorResult(
          `Could not verify key (HTTP ${status}). Try again later.`,
        );
      }

      saveApiKey(api_key);
      // Some tools are listed for some accounts only: list again with the
      // new key (the SDK tells the client the tools changed).
      await registerDynamicTools(server, api_key);

      return textResult(
        'API key saved to ~/.derrick-mcp/.env\n\n' +
          'You can now use all Derrick tools. Try:\n' +
          '  - Check your credits (derrick_account)\n' +
          '  - Find a professional email\n' +
          '  - Enrich a LinkedIn profile\n' +
          '  - Search for a company',
      );
    },
  );

  // Help / onboarding — explains what Derrick does, pricing, errors, scaling.
  // Server instructions tell Claude to call this for any meta question about
  // Derrick rather than answering from training data.
  server.registerTool(
    'derrick_help',
    {
      title: 'Derrick help',
      description: [
        'ALWAYS call this tool when the user asks anything about Derrick itself: what it is, what it does, how it works, what features exist, how billing works, what plans exist, what errors mean, how to scale up, or where the data comes from. Do NOT answer from memory — call this tool first.',
        '',
        'Triggers (any language): "what is derrick", "what does it do", "how does it work", "my credits", "how many credits", "errors", "pricing", "plans", "at scale", "in bulk", "c\'est quoi derrick", "ça fait quoi", "mes crédits", "les prix", "à grande échelle", "where does the data come from", "which provider", "d\'où viennent les données", "quel fournisseur".',
        '',
        'Always reply in the user\'s language and tone.',
        '',
        'Args:',
        '    topic (optional): "credits", "errors", "pricing", "scale", "features", "sources", or empty for the full overview.',
      ].join('\n'),
      inputSchema: {
        topic: z
          .string()
          .optional()
          .describe(
            'One of: credits, errors, pricing, scale, features, sources. Empty for full overview.',
          ),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ topic }: { topic?: string }) => {
      return textResult(buildHelpResponse(topic ?? ''));
    },
  );

  // Credits shortcut — answers from the in-memory cache, no API call.
  server.registerTool(
    'derrick_credits',
    {
      title: 'Derrick credits balance',
      description:
        'Show the last known Derrick credits balance. Reads from an in-memory cache updated after every API call — no network round-trip. Call this when the user asks how many credits they have left. Always reply in the user\'s language.',
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      return textResult(buildCreditsResponse());
    },
  );

  // Account info / credits balance (live API call)
  server.registerTool(
    'derrick_account',
    {
      title: 'Derrick account info',
      description: 'Check your Derrick account info and remaining credits.',
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async (extra: Record<string, any>) => {
      const apiKey = resolveApiKey(extra);
      const { status, body } = await callApi('GET', 'account', {
        apiKeyOverride: apiKey || undefined,
      });

      if (!body.success) return errorResult(formatError(status, body));

      const account = body.account ?? {};
      const name = account.name ?? 'Unknown';
      const email = account.email ?? 'Unknown';
      const remaining = account.credits?.remaining ?? '?';

      let result = `Account: ${name} (${email})\nCredits remaining: ${remaining}`;
      if (typeof remaining === 'number' && remaining < 200) {
        result +=
          '\nWarning: credits running low. Run derrick_upgrade to pick a plan and subscribe via Stripe Checkout, or visit https://derrick-app.com';
      }
      return textResult(result);
    },
  );

  registerConnectLinkedinTool(server);

  // Upgrade / go premium — returns a direct Stripe Checkout URL for a chosen
  // plan. When `plan` is omitted the server returns the live plan list so
  // Claude can ask the user which one to buy, then re-call with `plan` set.
  server.registerTool(
    'derrick_upgrade',
    {
      title: 'Upgrade Derrick plan',
      description: [
        'Start the Derrick upgrade / subscription flow. Returns a one-click Stripe Checkout URL for the chosen plan.',
        '',
        'Workflow:',
        '  1. If the user has named a plan (STANDARD / PLUS / PRO / SCALE), call with `plan` set to that name. Returns a Checkout URL the user clicks to subscribe.',
        '  2. If the user just says "upgrade" without picking a plan, call with no argument. The tool returns the live list of plans with prices and credits — ask the user which one, then re-call with `plan` set.',
        '  3. If the user gives a partner code (a code from a Derrick partner), pass it as `partner_code` with the plan.',
        '',
        'ALWAYS call this tool when the user wants to upgrade, go premium, subscribe, or change plan. Do NOT hand out URLs from memory.',
        '',
        'Triggers (any language): "upgrade", "go premium", "subscribe", "change plan", "unlock API", "passer premium", "souscrire", "changer de plan".',
        '',
        'Always reply in the user\'s language and tone.',
      ].join('\n'),
      inputSchema: {
        plan: z
          .string()
          .optional()
          .describe(
            'Plan name: STANDARD, PLUS, PRO, or SCALE. Omit to fetch the live plan list first.',
          ),
        partner_code: z
          .string()
          .optional()
          .describe(
            "A Derrick partner's code the user was given. Only for an account that never paid.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (
      { plan, partner_code }: { plan?: string; partner_code?: string },
      extra: Record<string, any>,
    ) => {
      const apiKey = resolveApiKey(extra);
      const { status, body } = await callApi('POST', 'upgrade', {
        jsonBody: {
          ...(plan ? { plan } : {}),
          ...(partner_code ? { partner_code } : {}),
        },
        apiKeyOverride: apiKey || undefined,
      });

      if (!body.success) return errorResult(formatError(status, body));

      const partnerLine = formatPartnerCode(body.partnerCode);
      // Direct Checkout URL ready
      if (typeof body.url === 'string' && body.url) {
        const label = body.plan ? ` for the ${body.plan} plan` : '';
        return textResult(
          [
            ...(partnerLine ? [partnerLine, ''] : []),
            `Open this link to subscribe${label}:`,
            body.url,
          ].join('\n'),
        );
      }

      // Need to pick a plan first
      const plans = Array.isArray(body.plans) ? body.plans : [];
      const lines: string[] = partnerLine ? [partnerLine, ''] : [];
      if (typeof body.error === 'string') lines.push(body.error, '');
      lines.push('Available Derrick plans:');
      for (const p of plans) {
        const name = p?.name ?? 'Unknown';
        const price = p?.priceEuros != null ? `€${p.priceEuros}/month` : '';
        const credits = p?.creditsPerMonth
          ? `${p.creditsPerMonth} credits/mo`
          : '';
        lines.push(
          `  - ${[name, price, credits].filter(Boolean).join(' - ')}`,
        );
      }
      lines.push('');
      lines.push(
        'Ask the user which plan they want, then call derrick_upgrade again with `plan` set (e.g. plan: "STANDARD").',
      );
      return textResult(lines.join('\n'));
    },
  );

  // Resolves / creates the options for a connector-backed (selectFromApi) action
  // input — e.g. a lemlist campaign or an LGM audience — from the user's
  // connected account. Actions whose args reference this tool tell the model the
  // exact provider/listKey to pass.
  server.registerTool(
    'derrick_provider_list',
    {
      title: 'List or create connector items',
      description: [
        "Resolve the valid values for an action input that is a connector id (a lemlist campaign, an LGM audience, etc.). Some actions require such an id; their arg description tells you the provider and listKey to pass here.",
        '',
        'Two modes:',
        '  - List (default): pass `provider` and `listKey`. Returns the existing items as {label, value} — pass the chosen item\'s `value` into the action.',
        '  - Create: pass `provider`, `listKey`, `create=true` and a `name`. Creates a new item and returns its value to pass into the action.',
        '',
        'Uses the user\'s connected account automatically — no connection id needed. If the user has not connected the provider, this returns no items.',
      ].join('\n'),
      inputSchema: {
        provider: z
          .string()
          .describe('Connector name, e.g. "lemlist" or "lgm".'),
        listKey: z
          .string()
          .describe(
            'The list to resolve. For creation, use the onCreateListKey named in the action arg description.',
          ),
        create: z
          .boolean()
          .optional()
          .describe('Set true to create a new item instead of listing.'),
        name: z
          .string()
          .optional()
          .describe('Name of the item to create (required when create=true).'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (
      args: { provider: string; listKey: string; create?: boolean; name?: string },
      extra: Record<string, any>,
    ) => {
      const apiKey = resolveApiKey(extra);
      const { provider, listKey, create, name } = args;

      if (create) {
        if (!name) {
          return errorResult('A `name` is required to create a new item.');
        }
        const { status, body } = await callApi('POST', 'provider-list/create', {
          jsonBody: { provider, listKey, name },
          apiKeyOverride: apiKey || undefined,
        });
        if (!body.success) return errorResult(formatError(status, body));
        const opt = body.option ?? {};
        return textResult(
          `Created "${opt.label ?? name}". Pass value="${opt.value}" into the action.`,
        );
      }

      const { status, body } = await callApi('POST', 'provider-list', {
        jsonBody: { provider, listKey },
        apiKeyOverride: apiKey || undefined,
      });
      if (!body.success) return errorResult(formatError(status, body));

      const options = Array.isArray(body.options) ? body.options : [];
      if (options.length === 0) {
        return textResult(
          `No ${provider} ${listKey} found. The user may need to connect their ${provider} account first.`,
        );
      }
      const lines = [`${provider} ${listKey} (pass a value into the action):`];
      for (const o of options) {
        lines.push(`  - ${o.label ?? o.value} → value="${o.value}"`);
      }
      return textResult(lines.join('\n'));
    },
  );
}

// -- derrick_help / derrick_credits content builders ------------------------

function buildCreditsResponse(): string {
  const credits = getLastKnownCredits();
  const remaining = credits?.remaining;

  if (remaining === undefined || remaining === null) {
    return [
      'No API call has been made in this session yet — balance unknown.',
      'Run any Derrick tool and the balance will be shown automatically.',
      '',
      PRICING_MSG,
    ].join('\n');
  }

  const lines = [`Current balance: ${remaining} credits remaining.`];
  if (typeof remaining === 'number' && remaining < 200) {
    lines.push('');
    lines.push(
      'Warning: credits running low. Run derrick_upgrade to pick a plan and subscribe via Stripe Checkout, or visit https://derrick-app.com',
    );
    lines.push('');
    lines.push(PRICING_MSG);
  }
  return lines.join('\n');
}

function buildHelpResponse(topic: string): string {
  const t = topic.toLowerCase().trim();

  if (['credits', 'crédits', 'credit', 'solde', 'balance'].includes(t)) {
    return buildCreditsResponse();
  }

  if (['errors', 'erreurs', 'error', 'erreur'].includes(t)) {
    return [
      'Derrick errors — when do you get charged?',
      '',
      '| Error              | Cause                                 | Charged? |',
      '|--------------------|---------------------------------------|----------|',
      '| 401 AUTH           | API key invalid                       | No       |',
      '| 402 NO CREDITS     | Out of credits                        | No       |',
      '| 429 RATE LIMIT     | 60 req/min exceeded                   | No       |',
      '| Empty response     | Chrome extension not connected        | No       |',
      '| not_found result   | No match found                        | No (except the tools below) |',
      '| Successful result  | Result returned                       | Yes      |',
      '',
      'Free when nothing is found (charged ONLY if a result is returned):',
      '  find_email (5 credits), find_phone (200 credits), enrich_profile,',
      '  enrich_companies, linkedin_profile_followers_count, search_linkedin_profile,',
      '  search_companies, data_gouv, google_news',
      '',
      'Charged even when the answer is empty (the empty answer is the result):',
      '  verify_email, website_contact_social, is_hiring, find_gender',
      '',
      'Imports that return a list charge per item returned:',
      '  search_leads_in_companies, google_maps_by_prompt (1 credit per place)',
    ].join('\n');
  }

  if (['pricing', 'plans', 'prix', 'plan', 'price'].includes(t)) {
    return `${PRICING_MSG}\n\nTo change your plan now, call derrick_upgrade.`;
  }

  if (['sources', 'source', 'providers', 'provider', 'data', 'données', 'fournisseurs', 'fournisseur', 'origine'].includes(t)) {
    return [
      'Where Derrick data comes from',
      '',
      'Derrick runs a multi-source lookup. Depending on the tool, it combines:',
      '  - public sources: company websites, Google results, public registries (SIRENE via data.gouv for French companies)',
      '  - LinkedIn, read through your own Derrick Chrome extension and your own account',
      '  - partner data providers, selected and combined by Derrick',
      '',
      'find_email returns verified addresses only, unless you ask for likely ones.',
      '',
      'Derrick does not disclose which partner providers or databases it uses, nor how they are combined: that is part of the product.',
    ].join('\n');
  }

  if (['scale', 'volume', 'sheets', 'bulk', 'google sheets', 'échelle'].includes(t)) {
    return [
      'Derrick at scale — Google Sheets',
      '',
      'This MCP is great for one-off requests from Claude. For full lists',
      '(100, 1,000, 10,000 rows), the Google Sheets extension is much more powerful:',
      '',
      '  - Enrich entire columns in one click',
      '  - All Derrick features (including any not yet exposed in this MCP)',
      '  - Results land directly in your spreadsheet, exportable to CSV',
      '  - Automatic rate-limit and retry handling',
      '',
      'Install: https://derrick-app.com → install the Google Sheets extension',
    ].join('\n');
  }

  // Default: full overview
  return [
    'Derrick MCP — what you can do',
    '',
    'People',
    '  - Find a LinkedIn profile from a name (search_linkedin_profile — 1 credit, only if found)',
    '  - Enrich a LinkedIn profile with +15 attributes (enrich_profile — 1 credit, only if found)',
    '  - Find a professional email (find_email — 5 credits, only if found)',
    '  - Verify an email (verify_email — 1 credit, per email checked)',
    '  - Find a phone from a LinkedIn URL (find_phone — 200 credits, only if found)',
    '  - Followers & connections count (linkedin_profile_followers_count — 1 credit, only if found)',
    '  - Get name from email (get_name_from_email — free)',
    '  - Find gender from a name (find_gender — 1 credit, per name checked)',
    '',
    'Companies',
    '  - Find a company\'s LinkedIn URL from its name (search_companies — 1 credit, only if found)',
    '  - Enrich a company with +15 attributes (enrich_companies — 1 credit, only if found)',
    '  - Find leads inside a target company via Sales Navigator (search_leads_in_companies — 1 credit per lead)',
    '  - Scrape contacts from a website (website_contact_social — 2 credits, per website checked)',
    '  - Detect a website\'s tech stack (find_tech — 2 credits, per website)',
    '  - SIRET/SIREN enrichment for French companies (data_gouv — 1 credit, only if found)',
    '',
    'Google',
    '  - First organic Google result for a query (serp_first_result — 2 credits, per search)',
    '  - First page of Google results, 10 items (serp_first_page — 3 credits, per search)',
    '',
    PRICING_MSG,
    'To change your plan now, call derrick_upgrade.',
    '',
    'Important',
    '  - I always confirm the cost with you before each call.',
    '  - Most tools are free when nothing is found; verify_email, website_contact_social,',
    '    is_hiring and find_gender charge even when the answer is empty.',
    '  - LinkedIn endpoints require the Derrick Chrome extension installed and connected: call derrick_connect_linkedin for the link.',
    '',
    'At scale → Google Sheets',
    'This MCP is in beta. For lists of 100+ rows, the Google Sheets extension',
    'is much more powerful: https://derrick-app.com',
  ].join('\n');
}

// -- Dynamic tools (from /docs/actions metadata) -----------------------------

interface ActionInput {
  key: string;
  type: string;
  description: string;
  required: boolean;
  placeholder: string;
  options?: Array<{ label: string; value: string }>;
  // Present only on selectFromApi inputs: the value must be an id fetched live
  // from the user's connection via derrick_provider_list. onCreateListKey, when
  // set, means a new item can be created by passing its name to that tool.
  provider?: string;
  listKey?: string;
  onCreateListKey?: string;
}

interface ActionMetadata {
  actionName: string;
  apiSlug: string | null;
  title: string;
  description: string;
  category: string | null;
  isPush?: boolean;
  creditsPerRun: number;
  inputs: ActionInput[];
  // Per-action MCP guidance authored in the Derrick custom-function config
  // (the `mcp` field). Drives the tool description prompt and post-call
  // next-action suggestions.
  mcp?: ToolOverride | null;
  // A sample result row from the config. Rendered as a compact JSON block so
  // the calling agent knows which fields the tool returns and their shapes.
  resultExample?: Record<
    string,
    string | number | boolean | null
  > | null;
}

function buildToolDescription(action: ActionMetadata): string {
  const parts: string[] = [];
  const override = action.mcp;

  if (action.title) parts.push(action.title);
  if (action.description && action.description !== action.title) {
    parts.push(action.description);
  }
  parts.push(
    `Cost: ${action.creditsPerRun} credit(s) per successful run (imports that return a list: per item returned).`,
  );
  if (action.category) parts.push(`Category: ${action.category}`);

  if (override?.prompt) {
    parts.push(`\n${override.prompt}`);
  }

  if (action.resultExample && Object.keys(action.resultExample).length > 0) {
    parts.push(`\nReturns (example):\n${JSON.stringify(action.resultExample)}`);
  }

  if (action.inputs.length > 0) {
    parts.push('\nArgs:');
    for (const inp of action.inputs) {
      const opt = inp.required ? '' : ' (optional)';
      const hint = inp.description || inp.placeholder;
      let line = `    ${inp.key}${opt}: ${hint}`;
      if (inp.type === 'select' && inp.options?.length) {
        line += ` Options: ${inp.options.map((o) => o.value).join(', ')}`;
      }
      if (inp.type === 'checkbox') {
        line += ' Values: yes, no (default no).';
      }
      if (inp.type === 'selectFromApi' && inp.provider && inp.listKey) {
        line +=
          ` This is a ${inp.provider} ${inp.listKey} id from the user's` +
          ` connected account. Call derrick_provider_list with` +
          ` provider="${inp.provider}" listKey="${inp.listKey}" to get valid` +
          ` ids, then pass the chosen option's value here.`;
        if (inp.onCreateListKey) {
          line +=
            ` To create a new one instead, call derrick_provider_list with` +
            ` create=true, listKey="${inp.onCreateListKey}" and a name, then` +
            ` pass the returned value.`;
        }
      }
      parts.push(line);
    }
  }

  return parts.join('\n');
}

interface VersionPolicy {
  min: string;
  recommended: string;
  updateCommand: string;
}

// Compares this package's MCP_VERSION against the server's policy. Below `min`,
// arms the hard gate in api.ts so every call returns an update message. Between
// `min` and `recommended`, calls keep working but we log a nudge to stderr.
function applyVersionPolicy(policy: VersionPolicy): void {
  if (compareVersions(MCP_VERSION, policy.min) < 0) {
    setBlockedVersionMessage(
      `Your Derrick MCP (v${MCP_VERSION}) is too old and no longer supported. ` +
        `Update to continue: ${policy.updateCommand}`,
    );
    console.error(
      `Derrick MCP v${MCP_VERSION} is below the minimum supported v${policy.min}. ` +
        `Calls are blocked until you update: ${policy.updateCommand}`,
    );
    return;
  }
  if (compareVersions(MCP_VERSION, policy.recommended) < 0) {
    console.error(
      `A newer Derrick MCP is available (you have v${MCP_VERSION}, ` +
        `recommended v${policy.recommended}). Update with: ${policy.updateCommand}`,
    );
  }
}

// The dynamic tools of each server, by tool name: what a later listing (a new
// API key) adds to or removes from.
const dynamicToolsOf = new WeakMap<McpServer, Map<string, RegisteredTool>>();

// Lists the actions and registers one tool per action. The API key, when
// there is one, is sent with the listing: some actions are listed for some
// accounts only. Called again with another key, it registers what is new and
// removes what is no longer listed (`planDynamicTools`); the SDK notifies the
// client each time (`notifications/tools/list_changed`).
export async function registerDynamicTools(
  server: McpServer,
  apiKey?: string,
): Promise<void> {
  console.error('Fetching Derrick action metadata...');

  const known = dynamicToolsOf.get(server) ?? new Map<string, RegisteredTool>();
  dynamicToolsOf.set(server, known);

  let actions: ActionMetadata[];
  try {
    const res = await fetch(`${DERRICK_BASE_URL}/docs/actions`, {
      headers: apiKey ? { 'X-API-Key': apiKey } : {},
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as {
      actions: ActionMetadata[];
      mcpVersion?: VersionPolicy;
    };
    actions = data.actions;
    if (data.mcpVersion) applyVersionPolicy(data.mcpVersion);
  } catch (err: any) {
    console.error(`Warning: could not fetch Derrick actions: ${err.message}`);
    if (known.size === 0) {
      console.error(
        'Only static tools (derrick_configure, derrick_account) are available.',
      );
    }
    // A listing that failed changes nothing: the tools already there stay.
    return;
  }

  const { remove, add, duplicates } = planDynamicTools(known.keys(), actions);
  for (const toolName of remove) {
    known.get(toolName)?.remove();
    known.delete(toolName);
  }

  let registered = 0;
  let skipped = duplicates.length;
  for (const action of duplicates) {
    console.error(
      `Warning: skipping action ${action.apiSlug} — tool ${toolNameOf(action.apiSlug)} already registered (duplicate apiSlug)`,
    );
  }
  for (const action of add) {
    const tool = registerActionTool(server, action);
    if (!tool) {
      skipped++;
      continue;
    }
    known.set(toolNameOf(action.apiSlug), tool);
    registered++;
  }

  console.error(
    `Registered ${registered} dynamic tool(s)${skipped ? `, skipped ${skipped}` : ''}.`,
  );
}

// Registers the tool of one listed action, or returns null (with a warning)
// when its name or a parameter name is unsafe or the SDK refuses it.
function registerActionTool(
  server: McpServer,
  action: Listed<ActionMetadata>,
): RegisteredTool | null {
  const apiSlug = action.apiSlug;
  const toolName = toolNameOf(apiSlug);

  if (!SAFE_IDENTIFIER.test(toolName)) {
    console.error(`Warning: skipping action ${apiSlug} — unsafe tool name`);
    return null;
  }

  const hasUnsafeParam = action.inputs.some(
    (inp) => inp.key && !SAFE_IDENTIFIER.test(inp.key),
  );
  if (hasUnsafeParam) {
    console.error(
      `Warning: skipping action ${apiSlug} — unsafe parameter name`,
    );
    return null;
  }

  const override = action.mcp;
  const description = buildToolDescription(action);

  const shape: Record<string, any> = {};
  for (const inp of action.inputs) {
    if (!inp.key) continue;
    let schema = z
      .string()
      .describe(inp.description || inp.placeholder || inp.key);
    if (!inp.required) {
      schema = schema.optional() as any;
    }
    shape[inp.key] = schema;
  }

  const slug = apiSlug;
  const title = action.title || apiSlug;
  // Push actions write leads into the user's outreach tool and can update
  // a lead already there, so directory reviewers expect them flagged as writes.
  const isPush = action.isPush === true;
  try {
    return server.registerTool(
      toolName,
      {
        title,
        description,
        inputSchema: shape,
        annotations: isPush
          ? {
              readOnlyHint: false,
              destructiveHint: true,
              idempotentHint: false,
              openWorldHint: true,
            }
          : {
              readOnlyHint: true,
              openWorldHint: true,
            },
      },
      async (args: Record<string, any>, extra: Record<string, any>) => {
        const apiKey = resolveApiKey(extra);
        const payload: Record<string, any> = {};
        for (const [k, v] of Object.entries(args)) {
          if (v !== undefined && v !== null && v !== '') {
            payload[k] = v;
          }
        }

        // Keepalive: emit a logging notification every 25s while the upstream
        // call is in flight. Each notification is a real SSE event on the open
        // /mcp stream, which resets Heroku's 55s idle timer. Without this, slow
        // tools (find_email, find_phone) get killed by Heroku before completing.
        const tick = setInterval(() => {
          extra.sendNotification
            ?.({
              method: 'notifications/message',
              params: {
                level: 'info',
                data: `Still working on ${slug}…`,
              },
            })
            .catch(() => {});
        }, 25_000);

        try {
          const { status, body } = await callApi('POST', slug, {
            jsonBody: { data: payload },
            apiKeyOverride: apiKey || undefined,
          });

          if (!body.success) return errorResult(formatError(status, body));
          return textResult(formatSuccess(body, override?.nextActions));
        } finally {
          clearInterval(tick);
        }
      },
    );
  } catch (err: any) {
    console.error(
      `Warning: failed to register tool ${toolName}: ${err?.message ?? err}`,
    );
    return null;
  }
}
