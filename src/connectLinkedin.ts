import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { callApi, resolveApiKey } from './api.js';
import { errorResult, formatError, textResult } from './format.js';

const formatConnectLink = (connectUrl: string): string =>
  [
    'Give the user this link, to open in Chrome:',
    connectUrl,
    '',
    'It installs the Derrick Chrome extension (or finds the installed one) and connects it to this Derrick account. The extension then connects the LinkedIn account they are logged in to in that browser.',
    'The link works for 1 hour. It gives access to their Derrick account: tell them not to share it.',
    'Once they say it is done, call derrick_connect_linkedin again to check.',
  ].join('\n');

export function registerConnectLinkedinTool(server: McpServer): void {
  server.registerTool(
    'derrick_connect_linkedin',
    {
      title: 'Connect LinkedIn to Derrick',
      description: [
        'Check whether LinkedIn is connected to Derrick, and get the personal link that installs the Derrick Chrome extension and connects it. Free.',
        '',
        'Call it when the user wants to connect or reconnect LinkedIn or the Chrome extension, when a LinkedIn tool fails on credentials or comes back empty, and again once the user says they have connected, to check. Do NOT hand out extension URLs from memory.',
        '',
        "Always reply in the user's language and tone.",
      ].join('\n'),
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async (extra: Record<string, any>) => {
      const apiKey = resolveApiKey(extra);
      const { status, body } = await callApi('GET', 'linkedin-connection', {
        apiKeyOverride: apiKey || undefined,
      });

      if (!body.success) return errorResult(formatError(status, body));

      const account = `Derrick account: ${body.email ?? 'Unknown'}`;
      if (body.status === 'connected') {
        const name = body.userName ? ` (${body.userName})` : '';
        // Also here: a session pasted by hand has no extension to renew it.
        return textResult(
          [
            account,
            `LinkedIn is connected${name}.`,
            '',
            'Only if the user asks for the extension or wants to reconnect:',
            formatConnectLink(body.connectUrl),
          ].join('\n'),
        );
      }
      const state =
        body.status === 'expired'
          ? 'The LinkedIn session has expired.'
          : 'LinkedIn is not connected.';
      return textResult(
        [account, state, '', formatConnectLink(body.connectUrl)].join('\n'),
      );
    },
  );
}
