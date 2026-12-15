# Changelog

## 0.4.1

- The API and this MCP server are open to every plan, Free included: no message, tool description or prompt says the Plus plan is required any more.

## 0.4.0

- Tools still being tried out are listed only for the accounts that have access to them: the API key is sent when the tools are listed, and `derrick_configure` lists them again with the new key (clients are told the tools changed).
- Plan list matches what the MCP sells: MINI removed (Sheets only), FREE and SCALE added.
- derrick_help has a `sources` topic, and a server rule makes Claude answer questions about data providers from it only: it never names, guesses, confirms or denies a provider.
- New tool `derrick_connect_linkedin`: checks the LinkedIn connection and returns a personal 1-hour link that installs the Chrome extension and connects it to the account.
- derrick_upgrade takes an optional `partner_code`: the code of a Derrick partner, applied before the checkout (a discount code lowers its price).
- Billing wording matches what the backend actually charges (checked on 2026-10-05 with a before/after credit balance): most tools are free when nothing is found; only verify_email, website_contact_social, is_hiring and find_gender charge on an empty answer; list imports (google_maps_by_prompt, search_leads_in_companies) charge per item returned. Tool descriptions no longer say "per call".
- find_phone shown at 200 credits (was 150), get_name_from_email shown as free.
- Tool outputs replace U+0085 / U+2028 / U+2029 with `\n`. Older SSE clients (httpx-sse ≤ 0.4.1, used by Claude's connector) split on them and failed with "Failed to parse SSE message" on some LinkedIn descriptions (enrich_companies).

## 0.3.0

- Send an `X-Derrick-Client: mcp` header on every API call so the backend can distinguish MCP usage from raw public-API calls.

## 0.2.1

- Clean `dist/` before each build to avoid shipping stale artifacts.
- Add `CHANGELOG.md` to the published tarball.

## 0.2.0

- Add `title` to every registered tool.
- Add tool annotations (`readOnlyHint`, `destructiveHint`, `openWorldHint`).
- Tool failures now return `isError: true` per the MCP spec.
- Bump `@modelcontextprotocol/sdk` to `^1.29.0`.
- Heartbeat notifications during long-running tool calls (find_email, find_phone) to prevent upstream idle timeouts.

## 0.1.0

- Initial release. Dynamic tool registration from the Derrick API. Static tools: `derrick_configure`, `derrick_account`, `derrick_credits`, `derrick_help`, `derrick_upgrade`.
