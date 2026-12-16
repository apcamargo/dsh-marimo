/**
 * Prompts for active pairings, connection results, and handoffs.
 *
 * The policy uses only pair-time fields, so unchanged pairings stay cacheable.
 *
 * @module @apcamargo/dsh-marimo/prompts
 */

function truncate(text, max = 40) {
	const value = String(text ?? "");
	return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

/**
 * Render a short pairing policy. The skill has the full reference.
 * @param {{ url?: string, notebookPath?: string, origin?: string, startedAt?: string }} record
 * @returns {string} the policy text, or "" for a record without connection facts.
 */
function renderPairingPolicy(record) {
	if (!record?.url) return "";
	const notebook = record.notebookPath ? truncate(record.notebookPath, 60) : "unknown notebook";
	return `# Marimo pairing active

You are pair-programming on a live marimo notebook server at ${record.url} (notebook: ${notebook}).

marimo is a reactive Python runtime. Cells connect through variables they define and reference, and running a cell reruns dependents in dataflow order. The active runtime holds the kernel namespace, cell state, and dataflow graph. The kernel writes the .py file from that state. The notebook UI shows the same runtime.

**WARNING. The active runtime is the source of truth.** You MUST NOT modify the notebook's .py file. File edits WILL NOT reach the active kernel or the user, and the kernel may overwrite them on save. You can read the file from disk, but prefer the current cell code from notebook state. Make durable changes through \`marimo._code_mode\` (\`cm\`) via \`marimo_execute_code\`.

\`marimo._code_mode\` is a PRIVATE, UNSTABLE agent API. Its leading underscore marks it private. NEVER import it from notebook cells, library code, or anything the user would run. Import it only from the scratchpad through \`marimo_execute_code\`.

**Required first command for each kernel, including read-only tasks:**
1. Run \`import marimo._code_mode as cm; help(cm)\` via \`marimo_execute_code\` once.
2. Wait for it to succeed.
3. In a later call, use \`cm.get_context()\` or another \`cm\` API.
Never run task-specific \`cm\` code before the inspection command succeeds.

\`marimo_execute_code\` runs Python in the kernel's scratchpad, a temporary namespace with a shallow copy of the kernel globals. Notebook variables are available by name. New top-level bindings and rebindings disappear after each call. In-place mutations of notebook-owned objects persist. Use top-level \`async with cm.get_context() as ctx:\` directly, not \`asyncio.run(...)\`. Queue mutations synchronously inside the context and do not await them. marimo applies queued changes on clean exit and discards them if the block raises. Later code in the same call reads fresh state through \`ctx.globals[...]\`, not the copied name.

marimo keeps the notebook a DAG. Do not create cycles, redefine public names across cells, or use wildcard imports. Each public name has one owning cell. \`_prefixed\` names stay inside their cell. \`create_cell\` and \`edit_cell\` change structure only. Queue \`ctx.run_cell(...)\` to run a cell. Read a cell from \`ctx.cells[...]\` before \`edit_cell\`, then submit the full replacement. Reuse existing names and imports. Deleting a cell is destructive, so query \`ctx.graph.descendants(cid)\` first.

See the \`marimo-pair\` skill for \`cm\` recipes, gotchas, widget and visualization patterns, and notebook improvements.`;
}

/** Keep the file-edit prohibition when the pairing state cannot be read. */
const POLICY_FALLBACK = "marimo pairing is active but its policy text is unavailable, so do not edit the notebook .py file directly.";

/**
 * Queued after `/marimo-pair` succeeds, so the model knows the connection
 * and that inspection already ran.
 * @param {{ url: string, notebookPath?: string }} target
 * @returns {string}
 */
function buildConnectedPrompt(target) {
	const notebook = target.notebookPath ? `\n- Notebook: ${target.notebookPath}` : "";
	return `A marimo pairing session just started.

- Server: ${target.url}${notebook}
- The required first command (\`import marimo._code_mode as cm; help(cm)\` via \`marimo_execute_code\`) already ran successfully. Do not repeat it.
- Load the \`marimo-pair\` skill for the full rules before notebook work.
- Drive the notebook only through \`marimo_execute_code\` using the scratchpad and \`cm\`, and never edit the notebook's .py file.`;
}

/**
 * Ask the model to explain a command failure without retrying the human-only
 * command.
 * @param {string} command - the failing human command, without the slash.
 * @param {string} reason - the failure text the command outcome carries.
 * @returns {string}
 */
function buildPairingFailurePrompt(command, reason) {
	return `The /${command} command failed, so the pairing action did not happen.

Failure:
${reason}

Explain what happened and what to do next. Use \`marimo_discover_servers\` or \`marimo_list_sessions\` to inspect what the plugin sees. Don't retry /${command}, since it is a human command.

For a marimo-side fix, recommend \`marimo edit notebook.py --no-token\` and opening the notebook UI. With token authentication, set the token variable in the harness environment and pair by URL. If an existing pairing blocks the connection, tell the user to run /end-marimo-pair first.`;
}

/**
 * Handoff turn queued by `/end-marimo-pair summary`, with a record of
 * notebook changes that remains usable after the session leaves the pairing.
 */
const PAIRING_SUMMARY_PROMPT = `Create a structured handoff of this marimo pairing session.

Use these sections in order:

## Pairing scope
- The paired server and notebook file
- What the session set out to do

## Notebook changes
For each \`cm\` change:
- The cell (id/name) and its new behavior
- Whether it ran, errored, or stayed queued

## Notebook state
- Key variables and their owning cells
- Anything left unrun, errored, or intentionally queued

## Notes and follow-ups
- Gotchas hit (StaleCellError, multiply-defined names, cached modules, ...)
- Anything the user should know next time

Preserve exact cell ids, names, and error messages where available.`;

export { PAIRING_SUMMARY_PROMPT, POLICY_FALLBACK, buildConnectedPrompt, buildPairingFailurePrompt, renderPairingPolicy, truncate };
