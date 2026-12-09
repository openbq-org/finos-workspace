# Show a table in FINOS Workspace

For a table in chat, prefer a plugin component that can display the requested rows and supports the features the user needs. Check the component catalog for a table or grid. Load the components group to inspect a possible match or see entries omitted from the summary. If the catalog offers only charts, use the static table directly. Honor an explicit choice of component or output format.

Call `get_component_schema` for the selected component, then call `show_plugin_artifact` once with it. For rows the user supplied, follow its `data` schema directly. For a loaded table, pass `from_table_id` or a filtering or aggregating `sql` query and set `rows_key` to the array property its schema expects. For `ag-grid/table`, use `rowData` for the rows and include a `columnDefs` entry with the exact `field` key for each displayed column. This also displays the columns on older versions of the plugin. If rows need extraction from pasted prose, call `create_table_from_text` with `render: false` and pass the returned table name as `from_table_id` to the component. Let the plugin style the table. If you limit the rows to fit the component, label the preview with the number shown and the total when known.

For a static HTML table or when no offered component fits, use `create_artifact` in the SQL group. To show a loaded table unchanged, use this call with its actual table ID, name and description:

```json
{"from_table_id": "shipments", "artifact": {"type": "table", "name": "Monthly shipments", "description": "Parcels sent each month"}}
```

For a subset or aggregation, supply `sql` as the source. For rows supplied by the user, use `data`. The static table displays up to 500 rows and reports both counts when it shows a preview. Once a table card is delivered, summarize it briefly. For requested Markdown, write the table in the answer. If a specifically required component is unavailable, tell the user. For file exports, describe what the export tool delivered or what the user can export from the component.

## Styling a static HTML table

1. **Fix the outer wrapper first**: Apply the theme background to the
outermost element (`html`, `body`, `#root`, or top-level container) — not
just to an inner card. Also reset `margin: 0` on `html`/`body`, and make
the wrapper `width: 100%`, `min-height: 100%`. Keep the wrapper's own
padding small (`8px 12px`) — the table should sit close to the widget's
edges, not float inside a large margin.

2. **Use these exact colors** (sampled from the real FINOS Workspace UI):

Light theme:

- Background (odd rows): `#FFFFFF`
- Alternating rows: `#F6F6F6`
- Header background: `#EBEBED`
- Text: `#191D1F`
Dark theme:
- Background (odd rows): `#1F1E23`
- Alternating rows: `#2A2A31`
- Header background: `#36363E`
- Text: `#FFFFFF`
- Outer wrapper background: `#0b2432`

3. **No borders**: the workspace table has no visible divider lines
between rows or columns. Rely only on the alternating row background for
separation — don't add border colors.

4. For an HTML table, apply the light colors in its embedded CSS. Override
the wrapper, rows, header and text in `@media (prefers-color-scheme: dark)`
so the table follows the theme shown in the iframe.

5. **No in-content title**: FINOS Workspace already renders the widget's
`name` in its own title bar/chrome above the widget. Do not add an
`<h1>`/header element repeating that name inside the HTML — it shows up
twice. A short subtitle (e.g. "illustrative sample data") is fine on its
own, without repeating the title above it.

## Output Format

- Table matches the currently active theme using only the colors listed
above.
- No white or unstyled space visible anywhere around the table in dark
mode.
- No border lines between rows/columns.
- No title/heading duplicating the widget's own name inside the HTML
content.
