// Retired tool names (perf round 2, RP6.4 / PM-4). Each one was folded into another
// tool. The old tool is still registered, unchanged, so prompts, evals and saved
// workflows that call it keep working, but it is left out of `tools/list`: the list
// is what every session pays for in tokens, whether or not a tool is used.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ListToolsRequestSchema, type ListToolsResult } from '@modelcontextprotocol/sdk/types.js';

/** Retired name -> the tool that does its job now. */
export const RETIRED_TOOLS: Readonly<Record<string, string>> = {
  set_sequence_diagram_title: 'update_sequence_diagram',
  update_message: 'update_messages',
  move_element: 'move_items',
  delete_element: 'delete_items',
  delete_table: 'delete_items',
  delete_relationship: 'delete_items',
  add_arrow: 'connect_items',
  add_shape: 'add_elements',
  add_text: 'add_elements',
  create_presentation: 'add_slides',
  list_changes: 'undo_last_change',
  get_grid_table: 'get_items_detail',
  scale_tables: 'scale_items',
  isolate_morphs: 'set_morph_tag',
};

type Handler = (request: unknown, extra: unknown) => Promise<ListToolsResult>;

/**
 * Drop the retired tools from `tools/list` (they stay callable). Call after every tool
 * is registered: the SDK installs its list handler on the first registration and
 * never again, so wrapping it once covers them all.
 */
export function hideRetiredTools(server: McpServer): void {
  // The SDK keeps handlers in a private map; mcp/src/tool-aliases.spec.ts fails if that changes.
  const handlers = (server.server as unknown as { _requestHandlers: Map<string, Handler> })._requestHandlers;
  const list = handlers.get('tools/list');
  if (!list) throw new Error('hideRetiredTools: no tools/list handler (register the tools first).');
  server.server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    const result = await list(request, extra);
    return { ...result, tools: result.tools.filter((t) => !(t.name in RETIRED_TOOLS)) };
  });
}
