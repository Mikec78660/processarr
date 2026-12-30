# Plugin API

ProcessArr plugins are plain JavaScript bodies pasted in the server WebUI (or a local plugin created inline in the flow editor). There is no per-plugin folder layout or legacy plugin type: one file body, one contract, compiled when pasted.

## Contract

The code runs in `new Function('require', 'module', 'exports', 'ctx', 'inputs', code)` with Node's `require` available for built-ins such as `fs`, `path`, `child_process`. It must **return an object** (or assign `module.exports`) with:

```js
return {
  name: 'Log File',
  description: 'Logs the working file path and continues.',
  kind: 'step',                 // 'step' (default), 'start' or 'end'
  inputs: [                     // 'settings' is accepted as an alias
    {
      name: 'prefix',           // required unique key
      label: 'Log prefix',
      type: 'text',             // text | number | checkbox | select | textarea
      default: 'Processing',
      required: false,
      help: 'Text added before the file path.',
      options: []               // only for select: strings or {value,label}
    }
  ],
  outputs: [                    // default [{number:1,label:'Continue'}]
    { number: 1, label: 'Continue' }
  ],
  async run(ctx, inputs) {
    ctx.log(inputs.prefix + ': ' + (ctx.workingFile || ctx.filePath));
    return { output: 1 };
  }
};
```

Validation rules enforced when previewing/saving a plugin:

- Code must compile; a syntax error is shown in the live preview.
- `run(ctx, inputs)` (or `process`/`execute` alias) must be a function.
- `inputs`/`settings` must be an array; every input needs a name; names must be unique.
- Output numbers must be positive integers and unique.
- Missing `kind` defaults to `step`.

## Flow validation

`@processarr/core` `validateFlow()` requires a non-empty `steps` array, unique step ids, existing plugins and:

- first step plugin `kind === 'start'`
- last step plugin `kind === 'end'`
- no other start or end plugins in the flow

Local plugins may declare `kind: 'start'|'end'`, but the built-in Start and End are the intended basics.

## Inputs / settings

Step settings are merged with the plugin's declared defaults by `resolveInputs()`:

- `checkbox` values are coerced to booleans (`true`, `'true'`, `'on'`, `1`).
- `number` values are coerced to numbers, invalid values fall back to the default or 0.
- `required` inputs with an empty value throw before `run()` is called.

The flow editor renders inputs from the plugin metadata automatically (text, number, checkbox, select options, textarea), and the live preview shows defaults and current values. Plugin modals/editors also show a **flow canvas node preview**: a rounded rectangle with an input port on the left and numbered output ports on the right, plus inputs/outputs/settings and code.

## Flow and plugin JSON export/import

Both plugins and flows can be exported as JSON and imported individually or in bulk from the Flows/Plugins tabs. Payloads are self-describing and versioned:

- Plugin: `{ "format": "processarr-plugin", "version": 1, "plugin": { name, description, kind, code, inputs, outputs } }`
- Plugin bundle: `{ "format": "processarr-plugins", "version": 1, "plugins": [...] }`
- Flow: `{ "format": "processarr-flow", "version": 1, "flow": { name, description, steps, layout } }`
- Flow bundle: `{ "format": "processarr-flows", "version": 1, "flows": [...] }`

A flow step includes `pluginId`, a snapshot `pluginName`, `inputs`, and `note`. On import the server remaps steps by `pluginName` to the matching local/built-in plugin, so flows can be moved between installations after importing their plugins. Flow `layout` positions are preserved.

Import accepts a single item, an array, or a bundle; the UI file picker allows multiple files at once. When an imported name already exists, the caller chooses **rename** (default: append ` (1)`, ` (2)`, …) or **overwrite** (replace the existing local record; built-ins are never overwritten). Per-item results report `created`, `renamed`, `overwritten`, or an `error`; one bad item does not block the rest of the batch.

## Runtime context (`ctx`)

| Field | Meaning |
|-------|---------|
| `ctx.filePath` | Original source file path for the job. |
| `ctx.workingFile` | Current working file; Start sets it to `filePath`; plugins that write a new file should assign it. |
| `ctx.librarySourcePath` | Library source folder from library settings. |
| `ctx.libraryImportPath` | Library import folder from library settings. |
| `ctx.library` | Library object (`id`, `name`, `media_type`, `source_path`, `import_path`, `flow_id`, ...). |
| `ctx.variables` | Job variables (`job.variables`, plus fields plugins add). Use `ctx.variables` / `result.variables` to pass metadata between steps. |
| `ctx.log(message)` | Adds a line to the job log and streams it to the server during the run. |
| `ctx.progress(pct)` | Reports progress (0–100) to the server (throttled by the node agent). |
| `ctx.logs` | Array of log lines emitted so far. |

Return shapes:

- `{ output: 1 }` — continue to the next step.
- `{ output: 2, message: '...' }` — cleanly skip the rest of the flow; job status becomes `skipped`.
- optionally `{ variables: { ... } }` — merged into `ctx.variables`.
- Any other output number is rejected by the basic linear runner.

Throw an `Error` to fail the job; the error and logs are stored and shown in the server Queue and node Recent jobs.

## Built-in plugins

### Start (`builtin-start`)

- kind: `start`
- inputs: `label` (text, optional) — logged if provided
- outputs: 1 Continue
- behavior: `ctx.workingFile = ctx.filePath`, logs the source path.

### Copy File To Folder (`builtin-copy`)

- kind: `step`
- inputs:
  - `destFolder` (text, required, default `{{library.importPath}}`) — destination folder. `{{library.importPath}}` and the alias `@libraryImportPath` take the value from the job's library import folder.
  - `mode` (select: `copy` default, `move`, `hardlink`) — hardlink falls back to copy; move falls back to copy+unlink.
  - `overwrite` (checkbox, default true) — throw if destination exists and false.
  - `preserveSubfolders` (checkbox, default false) — preserve path relative to `ctx.librarySourcePath` when true; otherwise basename only.
- outputs: 1 File copied
- sets `ctx.workingFile` and `ctx.variables.stagedPath` to the destination; logs `Copied to <path> (<size> bytes)`.

### End (`builtin-end`)

- kind: `end`
- inputs: none
- outputs: 1 Done
- behavior: logs `Flow complete: <working file>`.

## Examples

### Skip files below a size threshold

```js
return {
  name: 'Skip Small Files',
  description: 'Skips files under a size limit; output 2 ends the flow cleanly.',
  kind: 'step',
  inputs: [
    { name: 'minMb', label: 'Minimum size (MB)', type: 'number', default: 50 }
  ],
  outputs: [
    { number: 1, label: 'Continue' },
    { number: 2, label: 'Skip (too small)' }
  ],
  async run(ctx, inputs) {
    const fs = require('fs');
    const size = fs.statSync(ctx.workingFile || ctx.filePath).size;
    if (size < Number(inputs.minMb) * 1024 * 1024) {
      return { output: 2, message: `File is ${(size / 1048576).toFixed(1)} MB, below ${inputs.minMb} MB` };
    }
    return { output: 1 };
  }
};
```

### Record metadata in variables

```js
return {
  name: 'Record Profile Target',
  description: 'Copies Arr profile target metadata into job logs and variables.',
  kind: 'step',
  inputs: [],
  outputs: [{ number: 1, label: 'Continue' }],
  async run(ctx) {
    const target = ctx.variables.target || {};
    ctx.variables.recordedTarget = target;
    ctx.log('Profile target: ' + JSON.stringify(target));
    return { output: 1, variables: { hasProfileTarget: Object.keys(target).length > 0 } };
  }
};
```

## Security

Pasted plugin code runs with the node process's privileges and Node `require` access. Only trusted operators should create plugins. The server validates compilation and metadata but does not sandbox execution.
