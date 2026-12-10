import { planDynamicTools } from './dynamicToolsPlan';

// Who sees the beta tools after a key change rests on this plan: a key that
// lists more actions must gain their tools, a key that lists fewer must lose
// them, and a listing that did not change must not churn the client's tools.
// A failed listing keeps every tool: that is `registerDynamicTools`, which
// returns before planning; it is not tested here because tools.ts imports
// the MCP SDK and `.js` paths the root Jest does not resolve.
const action = (apiSlug: string | null) => ({ apiSlug });
const slugs = (actions: { apiSlug: string | null }[]) =>
  actions.map((a) => a.apiSlug);

describe('planDynamicTools', () => {
  it('adds the tools of a new key with beta actions', () => {
    const plan = planDynamicTools(
      ['derrick_find_email'],
      [action('find_email'), action('send_message')],
    );
    expect(plan.remove).toEqual([]);
    expect(slugs(plan.add)).toEqual(['send_message']);
  });

  it('removes the beta tools when the new key is not a beta user', () => {
    const plan = planDynamicTools(
      ['derrick_find_email', 'derrick_send_message'],
      [action('find_email')],
    );
    expect(plan.remove).toEqual(['derrick_send_message']);
    expect(plan.add).toEqual([]);
  });

  it('changes nothing when the same list comes back', () => {
    const plan = planDynamicTools(
      ['derrick_find_email', 'derrick_send_message'],
      [action('find_email'), action('send_message')],
    );
    expect(plan).toEqual({ remove: [], add: [], duplicates: [] });
  });

  it('adds a duplicated apiSlug once and reports the extra one', () => {
    const plan = planDynamicTools(
      [],
      [action('find_email'), action('find_email')],
    );
    expect(slugs(plan.add)).toEqual(['find_email']);
    expect(slugs(plan.duplicates)).toEqual(['find_email']);
  });

  it('keeps a known tool listed twice, reporting the duplicate', () => {
    const plan = planDynamicTools(
      ['derrick_find_email'],
      [action('find_email'), action('find_email')],
    );
    expect(plan.remove).toEqual([]);
    expect(plan.add).toEqual([]);
    expect(slugs(plan.duplicates)).toEqual(['find_email']);
  });

  it('gives no tool to an action without apiSlug', () => {
    const plan = planDynamicTools(
      ['derrick_find_email'],
      [action(null), action('find_email')],
    );
    expect(plan).toEqual({ remove: [], add: [], duplicates: [] });
  });
});
