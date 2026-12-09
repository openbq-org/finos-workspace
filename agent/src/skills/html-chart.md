# FINOS Workspace chart colors skill

## Choose a renderer

Use the renderer the user asks for when it is available. For a chart in chat, prefer a component that supports the requested chart unless the user asks for HTML/SVG. Load the components group when it is listed to see the component IDs, then call `get_component_schema` for the component you choose. For example, if `plotly-charts/chart` is offered, use `show_plugin_artifact` with that component for bars, lines, points or pie slices. Follow its schema for the traces and let the component apply its theme.

For a requested HTML/SVG chart, or when no offered component supports the chart, use `create_html_artifact` from the render group. If a named renderer is unavailable, say so and identify an HTML fallback as a static chart. If the user requires that renderer exclusively, explain its availability.

## Draw a static HTML/SVG chart

Use the supplied or queried data. Embed the SVG and its CSS in the HTML. Give the chart a responsive `viewBox`, label the axes and include units when known.

Apply the light theme in CSS by default. Override the colors with `@media (prefers-color-scheme: dark)` inside the artifact. Apply the background to `html`, `body` and the outer chart wrapper, reset the body margin to zero, and give the wrapper full width and at least 100% height.

| Element | Light | Dark |
|---|---|---|
| Chart and wrapper background | `#FFFFFF` | `#0b2432` |
| Axis labels and legend text | `#191D1F` | `#FFFFFF` |
| Gridlines | `#E8E8E9` | `#515153` |

Assign series colors in display order using this fixed cycle in both themes. After the tenth series, start again at the first color. Match each legend swatch to its series, and let the unboxed legend wrap across lines.

1. `#5F8ED6`
2. `#F2A450`
3. `#5D9B5C`
4. `#61BCDD`
5. `#DECD43`
6. `#8F6BC5`
7. `#B5B5B5`
8. `#B060A3`
9. `#846430`
10. `#DD5F58`
