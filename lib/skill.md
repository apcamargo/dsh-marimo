# Driving a live marimo notebook

marimo is a reactive Python runtime for reproducible notebooks. Cells connect
through variables they define and reference, and running a cell reruns its
dependents in dataflow order. The active runtime holds the kernel namespace,
cell state, and dataflow graph. During a session, the kernel writes the
notebook (`.py` file) from that state and shows it in the notebook UI.

**WARNING. The active runtime is the source of truth.** During a session, you
MUST NOT modify the associated `.py` file. File edits WILL NOT reach the active
kernel or user, and the kernel may overwrite them on save. You can read the
file from disk, but prefer the current cell code from notebook state. Make
durable changes through `marimo._code_mode` (`cm`) via `marimo_execute_code`.
This applies to every file tool: use `ctx.edit_cell(...)` instead.

## The tools

- `marimo_execute_code` runs Python in the live kernel's scratchpad. `code` is
  required. Optional `url`, `file`, and `session` overrides default to the
  paired server.
- `marimo_discover_servers` lists servers in the local registry. Read-only.
- `marimo_list_sessions` lists active sessions (open notebooks) on the paired
  server or a given `url`.

The `/marimo-pair` command pairs this session, and `/end-marimo-pair` leaves
the pairing. Ask the user to run them because they are human commands.

## Required first kernel command

Run this inspection command once for each kernel, including read-only work:

```
marimo_execute_code code="import marimo._code_mode as cm; help(cm)"
```

Wait for it to succeed before using `cm.get_context()` or another `cm` API in
a later call. Never run task-specific `cm` code before the inspection command
succeeds.

`marimo._code_mode` is a private, unstable agent API with no versioning
guarantees. The leading underscore marks it as private, and the API can change
or disappear without notice. Never import it from notebook cells, library
code, or anything a user would run. Keep every `import marimo._code_mode as cm`
in the scratchpad.

## Connecting to a notebook

`/marimo-pair` discovers a server, resolves the active session, runs the
required inspection command, and pairs the session with it. Once paired,
`marimo_execute_code` targets that server automatically.

If no server is running and the user wants a notebook, start marimo yourself
(see "Starting marimo" below), ask them to open the notebook UI, and run
`/marimo-pair` again. `marimo_discover_servers` lists live servers.
`marimo_list_sessions` lists the notebooks open on one.

## Scratchpad scope

`marimo_execute_code` evaluates Python in marimo's scratchpad, a temporary
namespace with a shallow copy of the kernel globals. Notebook variables are
available by name. Each call discards new top-level bindings and rebindings.
In-place mutations to notebook-owned objects can persist because those names
still reference live objects.

Each call reports scratchpad stdout and stderr plus console output from cells
it triggers, including reactive descendants.

### Ordinary Python

Use ordinary Python in the scratchpad to inspect data, test transformations,
probe APIs, check imports, and read widget state.

```python
print(df.head())

x = 10
print(x)
```

`df` comes from notebook globals. `x` is local to this call and WILL NOT enter
notebook globals.

### Persist with `cm`

To persist changes, including new variables, submit them through
`marimo._code_mode` (`cm`). Open a context to queue notebook changes:

```python
import marimo._code_mode as cm

async with cm.get_context() as ctx:
    cid = ctx.create_cell("x = df.head()")
    ctx.run_cell(cid)
```

Use `async with` directly, not `asyncio.run(...)`, which can conflict with the
kernel event loop.

After the block exits and the cell runs, later calls can read `x` by name.
Within the same call, read `ctx.globals["x"]` instead. The scratchpad copied
its namespace before the cell ran.

Queued mutation methods are synchronous, so call them without `await`. On a
clean exit, marimo applies queued package changes, validates and applies
structural cell changes, then runs queued cells and any dependents. If the
block raises, it discards the queue. Validation checks structure only because
runs can still fail. `create_cell` and `edit_cell` change structure only.
`run_cell` executes the cell.

`create_cell` defaults to `hide_code=True`, hiding the code editor in the UI.
Pass `hide_code=False` to keep new cells visible without expanding them. It
also accepts `before`/`after` (position), `name`, `column`, `expand_output`,
and `disabled`.

For read-only work, `cm.get_context()` works outside the context manager too.
Set `ctx = cm.get_context()`, then read `ctx.cells`, `ctx.graph`, or
`ctx.globals`.

### Two built-in guards

- `edit_cell` raises `StaleCellError` if the cell changed since you last read
  it. Re-read `ctx.cells[...]` and retry. Never set `skip_staleness_check=True`
  just to overwrite blindly. Use it only when the user explicitly wants to
  discard the prior content.
- When the context exits, a dry-run compile check catches syntax errors,
  multiply-defined names, and cycles *before* marimo changes the graph. It's
  cheap, so leave it on most of the time. Set `skip_validation=True` only to
  insert code that would fail validation, such as an incomplete stub the user
  plans to fix by hand.

## Marimo rules

marimo keeps a notebook a directed acyclic graph (DAG), so cells follow a few
rules:

- Cells cannot depend on each other in a cycle.
- Only one cell can define a public name.
- `import *` hides definitions from static analysis, so wildcard imports are
  not allowed.

When `cm` submits a cell, it parses its top-level definitions and references.
Public names enter the graph, while `_`-prefixed names stay local to the cell.
Breaking these rules returns a validation error.

## The notebook's shape

A notebook is an ordered collection of cells. `ctx.cells` is the document view
and `ctx.graph` is the dataflow view.

```python
for cell in ctx.cells:
    cell  # .id, .code, .name, .config, .status, .errors

ctx.cells["setup"]         # by name
ctx.cells[0]               # by position
list(ctx.cells.keys())     # all IDs, in notebook order
```

The notebook or `cm` returns opaque cell IDs:

```python
cid = ctx.create_cell("df = pd.read_csv('data.csv')")
print(cid)   # e.g. 'Hbol'
```

Cells can also be referenced by `name`. The graph shows a cell's dataflow
role.

```python
for cid, impl in ctx.graph.cells.items():
    impl  # .defs, .refs   (sets of public names)

ctx.graph.descendants(cid)   # cells that re-run when this one changes
ctx.graph.ancestors(cid)     # cells this one depends on
```

Deleting a cell is destructive, so query its descendants first to understand
the impact.

## Writing notebook changes

Passing the graph checks does not guarantee a useful notebook. Keep committed
cells readable, rerunnable, and editable. Reuse the notebook's names, imports,
dependencies, and UI model instead of patching around them.

### Cell bodies

- `create_cell` and `edit_cell` take cell contents, not saved-file `@app.cell`
  wrappers.
- Read the current body from `ctx.cells[...]` and submit the full replacement.
  Another editor may change the cell between calls, and marimo raises
  `StaleCellError` if yours is stale.
- If `np` exists, use it or edit its owner. Don't add `import numpy as _np`
  just to bypass the graph.
- Each public name belongs to one cell. Redefining it elsewhere raises
  `Multiply-defined names`. Edit the owner or choose a new name.

### Cell boundaries

Cells are also rerun boundaries. Put expensive or reusable work upstream of
the presentation so edits to the view stay cheap, and keep cheap view-specific
work with it. Use `mo.vstack` and `mo.hstack` only when composition belongs in
the UI. An adjacent markdown cell often reads better for narrative.

### Prefer `cm`-managed changes

Use `cm` APIs when they exist.

- Never use a file tool on the notebook during a live session. Use
  `ctx.edit_cell(...)` even for small changes.
- Use `ctx.packages.add()` or `ctx.packages.remove()` instead of `uv` or
  `pip`, and confirm non-obvious dependency changes.
- Persisted cells should not depend on `/tmp/...` unless the work is
  intentionally transient.
- Deleting a cell removes the globals it defines. Reuse empty cells when
  convenient, and delete cells left empty after edits.

### UI and widgets

Inspect a UI object before changing it. Different objects update through
different paths.

- For `mo.ui.*`, use `ctx.set_ui_value(element, value)` inside
  `cm.get_context()`.
- Synced anywidget traitlets are Python attributes. Set them directly, for
  example `widget.value = 5`.

## Starting marimo

marimo registers only servers started with `--no-token`. For a token server,
set `MARIMO_TOKEN` in the harness process environment before pairing by URL.

```sh
marimo edit notebook.py --no-token [--sandbox]
```

Start in edit mode without `--headless` unless the user asks for a headless
server. The tools need an open notebook UI in a browser. With headless, give
the user the local URL and wait for them to open it before running code.

### Where the registry lives

A registering server writes one JSON file per instance and removes it on clean
exit: `$XDG_STATE_HOME/marimo/servers` (default
`~/.local/state/marimo/servers`) on Linux and macOS,
`%USERPROFILE%\.marimo\servers` on Windows. Discovery reads only the current
platform's directory. Cross-OS (WSL) registry discovery is out of scope.

### Notebooks with PEP 723 metadata require `--sandbox`

Before choosing a runner, check the notebook for a PEP 723 header:

```python
# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "marimo",
#     "polars",
# ]
# ///
```

This block marks a self-contained sandboxed script, so open it with
`--sandbox`. Otherwise marimo uses the ambient environment and ignores the
inline dependencies, so imports fail or resolve to a different version than
the author pinned.

`--sandbox` overrides project context. Inside a uv project, `uv run marimo edit
notebook.py --no-token --sandbox` builds the environment from the PEP 723
block, not the project's `.venv`.

### Inside a Python project

If `pyproject.toml` exists here or in a parent, check for `marimo` in
`[project.dependencies]`, `[project.optional-dependencies]`,
`[dependency-groups]` (dev deps), `[tool.pixi.dependencies]`, or the project's
`.venv` before using its runner.

```sh
# uv-managed project
uv run marimo edit notebook.py --no-token
# pixi-managed project
pixi run marimo edit notebook.py --no-token
```

If marimo is in a named dependency group, specify it:
`uv run --group notebooks marimo edit notebook.py --no-token`. Skip
`--sandbox` because the project manages dependencies. If `pyproject.toml`
exists but marimo is **not** in its deps, treat this as "outside a project"
(below).

### Outside a Python project

Prefer `--sandbox`. It creates an isolated environment and writes the
dependencies into the notebook as inline PEP 723 metadata.

```sh
# With uv available (preferred)
uvx marimo@latest edit notebook.py --no-token --sandbox

# With marimo installed globally
marimo edit notebook.py --no-token --sandbox
```

### Global marimo install

Code mode requires marimo v0.21.1 or newer. If the global install is older,
ask the user to upgrade before proceeding.

### Nothing found

If there is no project marimo, no `uv`/`uvx`, and no global `marimo` on PATH,
tell the user to install `uv`
(<https://docs.astral.sh/uv/getting-started/installation/>).

## Troubleshooting

Use this for connection, targeting, and code errors.

### Targeting

- The tools pass the paired `url` through unchanged. `null` means no address
  was reachable.
- With one open notebook, the tools resolve its session.
- `file` re-resolves on every call, so it survives browser reconnects.
- `session` targets an exact active ID and goes stale on reconnect.
- `file` and `session` are mutually exclusive. Preserve supplied values and
  never guess.

### Auth

For token authentication, set `MARIMO_TOKEN` in the harness process
environment. The plugin reads it at call time, never from a tool argument, and
never sends it to `/health`. On macOS, a Finder-launched app needs
`launchctl setenv MARIMO_TOKEN ...` or a shell that exports it. Restart the
harness after setting it. A 401 means the server requires the token.

### Common errors

- When `marimo_discover_servers` returns `[]`, the registry is empty. Only
  servers started with `--no-token` register. Ask for the URL, or start marimo
  with the project's usual tooling.
- If no sessions are active, open the notebook in the browser.
- If no active session matches `file`, check the path against the listed
  sessions.
- If several sessions are open, pass the listed `file` path or `session` id.
- If the connection fails, check the URL, token, and whether the server is
  still running.
- If execution doesn't complete, the server ended the stream without a result.
  Retry with `file` to resolve the current session. With `session`, the id is
  probably stale after a page refresh. Retry without it.
- Under WSL, 127.0.0.1 is the distro's loopback, not the Windows host's. Run
  `marimo_discover_servers` and use the URL it reports. If needed, restart
  marimo on the host with `--host 0.0.0.0`.
- A `SyntaxError` means the submitted Python was malformed. Fix it and resubmit.
- For an `ImportError`, diagnose it in the notebook kernel. Install packages
  through `cm` when needed.

## Gotchas

### Private variables are cell-scoped

Variables with a `_` prefix are **private to their defining cell**. Other cells
raise `NameError` if they reference them.

```python
# Cell A
_df = pd.DataFrame(results)   # _df is private to this cell

# Cell B: FAILS
mo.ui.table(_df)               # NameError: name '_df' is not defined
```

To fix this, merge both into one cell or use a non-private name such as `df`.

### Redefining a public name across cells

Each public name has one owning cell. If another cell defines it again,
marimo raises `Multiply-defined names`. Incremental edits often trigger this
when reassigning `df`, `results`, `data`, and so on.

```python
# Cell A
df = pd.read_csv("data.csv")

# Cell B: FAILS because df is already defined in Cell A
df = df.dropna()               # Multiply-defined names: df
```

To fix it, choose one:

- Edit the owning cell if the step belongs there (`ctx.edit_cell`).
- Use a new name when later cells need the result (`clean = df.dropna()`).

`ctx.graph.cells[cid].defs` shows what a cell already owns.

### Duplicate public imports across cells

Imports follow the same rule. Only one cell can own `pd`, so two cells that
both run `import pandas as pd` fail validation with `Multiply-defined names`.

To fix it, reference the existing `pd` or edit the owning cell
(`ctx.edit_cell`) if the import belongs there. If several cells need imports,
consolidate them into the setup cell or a shared import-only cell (see "Setup
cell" below).

### Deleting and recreating the same names

Deleting a cell and creating a replacement with the same names can fail the
compile check because the old definitions remain. Prefer `edit_cell`.

### `inspect.getsource()` on methods is indented

`inspect.getsource()` preserves a class method's indentation, so `ast.parse()`
fails with `IndentationError`.

```python
# FAILS
src = inspect.getsource(SomeClass.some_method)
tree = ast.parse(src)  # IndentationError: unexpected indent

# FIX
import textwrap
src = textwrap.dedent(inspect.getsource(SomeClass.some_method))
tree = ast.parse(src)
```

### Cached module availability

Some libraries cache optional-dependency availability at import time, so
`ctx.packages.add()` mid-session may not take effect. Try known workarounds
first. A kernel restart may be necessary.

#### Polars + pyarrow

`df.to_pandas()` fails with `ModuleNotFoundError: pa.Table requires 'pyarrow'`.

If this happens after installing pyarrow, run this in the scratchpad through
`marimo_execute_code`, not in a cell. It mutates the cached module object in
the running kernel, so it doesn't need to persist.

```python
import pyarrow as _pa
import polars.dataframe.frame as _frame_mod
_frame_mod.pa = _pa
```

Then rerun the failing cell.

## Notebook improvements

When the user asks to improve, optimize, or clean up a notebook, consider
these changes. Don't force them. Ask if you're unsure.

### Cell names

Leave this alone unless the user asks. marimo auto-names `setup` and cells
that define functions or classes. Other names are optional. Naming a markdown
cell exposes its normally hidden header and clutters the UI.

### Review dataflow names

Review names once the cells work and their dependencies are visible.

- Keep values consumed by later cells public.
- Inline small one-use bindings.
- Move dense procedural work into a function.
- Use a private top-level binding when it makes one cell easier to read.

Many private names may hide a useful stage or mean one cell does too much.
Treat that as a hint to inspect, not a rule to enforce.

### Setup cell

marimo calls the setup cell `"setup"`, and it runs before every other cell.
Put module imports there so every cell can rely on them.

The setup cell cannot reference variables from other cells. Keep its imports,
constants, and definitions self-contained. A name from elsewhere, such as `df`
or a UI element, fails with `The setup cell cannot have references`.

Keep the setup cell import-only when possible. marimo skips rerunning
descendants when an edited cell contains only imports, which matters most for
`setup` because every cell depends on it. If setup holds a constant or other
definition, editing it reruns the entire notebook. Put setup-time constants in
a separate cell downstream.

To create a missing setup cell, gather the scattered imports into it.
`name="setup"` positions it first, so no `before`/`after` is needed:

```python
cid = ctx.create_cell('''import polars as pl
import marimo as mo
import anywidget
import traitlets''', name="setup")
ctx.run_cell(cid)
```

If a setup cell already exists, `create_cell(name="setup")` raises
`ValueError`. Use `ctx.edit_cell("setup", code=...)` and
`ctx.run_cell("setup")` instead.

### Lift reusable functions into their own cells

A function or class that references no variables from other cells can be a
standalone definition reused outside the notebook. It can still use setup
imports.

Look for library-worthy code: data loading, transforms, parsers, domain logic,
custom widgets. If someone might `import` it, give it its own cell. Keep UI
layout, display logic, and cell orchestration local. Use `_prefix` for
cell-only helpers.

```python
# before: useful logic buried in a larger cell
objects = pl.read_csv("https://example.com/objects.csv")
artists = pl.read_csv("https://example.com/artists.csv")

def top_counts(df, col, n=5):
    return df.group_by(col).len().sort("len", descending=True).head(n)

result = top_counts(objects.join(artists, on="id"), "category")
```

```python
# after: top_counts is general-purpose, so give it its own cell

# cell 1
def top_counts(df, col, n=5):
    return df.group_by(col).len().sort("len", descending=True).head(n)
```

```python
# cell 2
result = top_counts(df, "category")
```

### `mo.persistent_cache`

`@mo.persistent_cache` caches a function's result on disk across kernel
restarts.

```python
@mo.persistent_cache
def load_data():
    objects = pl.read_csv("https://example.com/objects.csv")
    artists = pl.read_csv("https://example.com/artists.csv")
    return objects.join(artists, on="id", how="left")

df = load_data()
```

Good candidates are data loading, ETL, and expensive computation that rarely
changes. If you're unsure, suggest it rather than apply it.

## Rich representations

Custom visual encodings for data beyond standard charts and tables.

### Guiding principles

A tailored encoding can show data in ways tables and charts cannot. Help users
shape their own views instead of only consuming library charts.

Use current HTML, CSS, and JavaScript. Avoid build steps unless needed.

marimo clips cell output at about 610px and scrolls. Keep output compact, or
give it a fixed-height scrolling container for more space.

A widget works best as a thin layer over data: one purpose, a few traitlets,
and a small `_esm`. Compose small widgets with other cells, UI elements, and
views. Don't over-engineer.

### Choosing an approach

| Need | Approach |
|------|----------|
| Custom output or interaction | anywidget, from display-only to interactive |
| Tiny static HTML representation | `_display_()` or `mo.Html` |
| Built-in control (slider, dropdown) | `mo.ui.*` |

### anywidget

[anywidget](https://anywidget.dev) bridges Python and JavaScript through
traitlets. `.tag(sync=True)` syncs a traitlet both ways. Setting a trait in
Python reaches JS. In JS, call `model.set()` then `model.save_changes()` to
send a value back to Python. `_css` adds optional global CSS.

marimo does not render traditional Jupyter widgets
(`application/vnd.jupyter.widget-view+json`). Libraries like jscatter and
ipyvolume often return one at the top level. Look for the underlying anywidget
instance, which marimo does support, often at `.widget`:

```python
# jscatter example: Scatter is not renderable, but .widget is an anywidget
scatter = jscatter.Scatter(data=df, x="x", y="y")
scatter.widget  # use this in the cell output
```

Check in the scratchpad when unsure:

```python
import anywidget
obj = scatter.widget  # or whatever accessor the library provides
print(isinstance(obj, anywidget.AnyWidget))  # True means marimo can render it
```

#### `_esm` lifecycle

Most widgets only need to render:

```js
function render({ model, el }) { /* ... */ }
export default { render };
```

For shared state across views and one-time setup, use `initialize` and
`render`:

```js
export default () => {
  return {
    initialize({ model }) {
      // Once per widget instance: timers, connections, shared handlers
      return () => { /* cleanup */ };
    },
    render({ model, el }) {
      // Once per view: display in 3 cells means 3 renders
      return () => { /* cleanup DOM listeners */ };
    }
  };
};
```

- `model.on()` is auto-cleaned when a view is removed.
- DOM `addEventListener` is **not**, so clean up with `AbortController`.

#### Timer example (initialize + render)

`initialize` owns one interval. Each rendered view displays it.

```python
import anywidget
import traitlets

_TIMER_ESM = """
export default () => {
  return {
    initialize({ model }) {
      const id = setInterval(() => {
        if (model.get("running")) {
          model.set("seconds", model.get("seconds") + 1);
          model.save_changes();
        }
      }, 1000);
      return () => clearInterval(id);
    },
    render({ model, el }) {
      const controller = new AbortController();
      const { signal } = controller;

      const span = document.createElement("span");
      span.style.cssText = "font: 24px monospace;";

      const btn = document.createElement("button");
      btn.style.cssText = "margin-left: 8px; cursor: pointer;";

      function update() {
        const s = model.get("seconds");
        const mm = String(Math.floor(s / 60)).padStart(2, "0");
        const ss = String(s % 60).padStart(2, "0");
        span.textContent = `${mm}:${ss}`;
        btn.textContent = model.get("running") ? "⏸" : "▶";
      }

      model.on("change:seconds", update);
      model.on("change:running", update);

      btn.addEventListener("click", () => {
        model.set("running", !model.get("running"));
        model.save_changes();
      }, { signal });

      update();
      el.append(span, btn);
      return () => controller.abort();
    }
  };
};
"""

class Timer(anywidget.AnyWidget):
    seconds = traitlets.Int(0).tag(sync=True)
    running = traitlets.Bool(True).tag(sync=True)
    _esm = _TIMER_ESM
```

#### Composing with the notebook

To connect a traitlet to `mo.state`, create the widget and its observer in one
cell, then read the getter in another.

```python
# Cell 1: widget + observer
timer = Timer()

get_seconds, set_seconds = mo.state(timer.seconds)
timer.observe(lambda _: set_seconds(timer.seconds), names=["seconds"])

timer  # display the widget
```

```python
# Cell 2: reacts to changes
seconds = get_seconds()
mo.md(f"Timer is at **{seconds}s**, {'running' if seconds > 0 else 'stopped'}")
```

#### CDN dependencies

Import JS libraries from [esm.sh](https://esm.sh) without a build step:

```js
import * as d3 from "https://esm.sh/d3@7";
import { tableFromIPC } from "https://esm.sh/@uwdata/flechette@2";
```

#### DataFrames and binary data

Aggregate, filter, or sample in Python so the widget gets only what it needs.
Prefer small lists or dicts as traitlets. For row-level access to large
tabular data (over 2k rows), send Arrow IPC bytes instead of JSON when the
volume justifies the extra complexity.

Serialize in Python:

```python
# Polars (native, no pyarrow needed)
_ipc = df.write_ipc(None).getvalue()

# Any __arrow_c_stream__ source (pandas, narwhals, pyarrow, etc.)
import io, pyarrow as pa, pyarrow.feather as feather

def to_arrow_ipc(data) -> bytes:
    table = pa.RecordBatchReader.from_stream(data).read_all()
    sink = io.BytesIO()
    feather.write_feather(table, sink, compression="uncompressed")
    return sink.getvalue()
```

In JavaScript, deserialize with `@uwdata/flechette`:

```js
import { tableFromIPC } from "https://esm.sh/@uwdata/flechette@2";
const table = tableFromIPC(new Uint8Array(model.get("_ipc").buffer));
// table.numRows, table.numCols, table.get(i), table.getChild("col_name")
```

Use `traitlets.Any().tag(sync=True)` for the IPC bytes traitlet.

### Reactive anywidgets in marimo

When an anywidget trait such as selection, value, or zoom should drive a
downstream cell, use the `mo.state()` and `.observe()` pattern above on that
trait.

Initialize `mo.state()` with the widget's current trait value, not a hardcoded
default. Read the trait directly off the widget in the lambda. Don't use
`change["new"]` or `allow_self_loops=True`.

Choose one strategy per widget. Don't mix them:

| Strategy | Reactivity | Good for |
|----------|-----------|----------|
| `mo.state` + `.observe()` | Specific traits you pick | Only named traits trigger downstream cells |
| `mo.ui.anywidget(widget)` | All synced traits as one `.value` dict | Observe all synced traits at once |

### Programmatic widget control (scratchpad)

Read or set widget state from the scratchpad:

```python
print(timer.seconds)    # read
timer.seconds = 0       # set: frontend updates automatically
```

For `mo.ui.*` elements, call `ctx.set_ui_value(...)` from code mode.
Anywidgets take direct assignment.

### `_display_()` protocol

Any object with a `_display_()` method renders richly in marimo. Return
anything marimo can render, such as `mo.Html`, `mo.md()`, a chart, or a
string.

marimo checks `_display_()` first, then built-in formatters, `_mime_()`, and
IPython `_repr_*_()` methods.

```python
from dataclasses import dataclass
import marimo as mo

@dataclass
class ColorSwatch:
    colors: list[str]

    def _display_(self):
        divs = "".join(
            f'<div style="width:40px;height:40px;background:{c};border-radius:4px;"></div>'
            for c in self.colors
        )
        return mo.Html(f'<div style="display:flex;gap:8px;">{divs}</div>')
```

For inline `<script>` tags, use `document.currentScript.previousElementSibling`
to scope the script to the element. Avoid hardcoded IDs, since they break when
the element appears more than once.

### Avoid layout shift (CLS)

Give the outer container a `min-height` or `aspect-ratio`. That reserves space
before content loads and when the widget changes size.
