// What the extension answers when Claude asks "which tools?" and "run this one".
// Kept apart from index.js (which owns stdio and sign-in) so it can be tested with a
// stand-in for the service.

export const STATUS_TOOL = {
  name: "total_eto_access",
  description:
    "Show who is signed in to the Total ETO tools and what they may see (sales price and margin, free-form queries). Use this when a Total ETO tool is refused or the tools are missing.",
  inputSchema: { type: "object", properties: {} },
};

const text = (value, isError = false) => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  ...(isError ? { isError: true } : {}),
});

const readOnly = (tool) => ({ ...tool, annotations: { readOnlyHint: true } });

export function createHandlers({ client, log = () => {} }) {
  let catalogError = null;

  async function listTools() {
    try {
      const tools = await client.listTools();
      catalogError = null;
      return { tools: [...tools.map(readOnly), readOnly(STATUS_TOOL)] };
    } catch (error) {
      // Still answer, with the one tool that can explain what is wrong: an empty list
      // would leave the person with no tools and no reason.
      catalogError = error instanceof Error ? error.message : String(error);
      log(`could not load the tool list: ${catalogError}`);
      return { tools: [readOnly(STATUS_TOOL)] };
    }
  }

  async function callTool(name, args) {
    try {
      if (name === STATUS_TOOL.name) {
        const me = await client.whoAmI();
        if (!me.ok) return text(me.error, true);
        const lines = [
          `Signed in as ${me.email} (SDC Reports role: ${me.role}).`,
          me.seesSalesPriceAndMargin
            ? "Sales price, margin and customer invoicing: included."
            : "Sales price, margin and customer invoicing: not included for this role.",
          me.mayRunFreeFormQuery ? "Free-form queries: available." : "Free-form queries: not available for this role.",
        ];
        if (catalogError) lines.push(`The tool list could not be loaded earlier: ${catalogError}`);
        return text(lines.join("\n"));
      }

      const result = await client.callTool(name, args);
      if (!result.ok) return text(result.error, true);
      return text(
        result.truncated
          ? { truncatedTo: result.rows.length, rowCount: result.rowCount, rows: result.rows }
          : result.rows,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`tool ${name} failed: ${message}`);
      return text(`The Total ETO tools could not complete this: ${message}`, true);
    }
  }

  return { listTools, callTool };
}
