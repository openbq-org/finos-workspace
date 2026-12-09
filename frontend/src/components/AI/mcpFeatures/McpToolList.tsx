import { memo, useMemo } from "react";
import type { WorkspaceToolDefinition } from "~/api/workspaceTools.api";
import { Tag } from "~/components/ds/atoms/Tag";
import { LibraryItem } from "~/components/ds/molecules/LibraryList";
import { CardDescription, FeatureItems, FeatureNote } from "./parts";

type ToolLike = Pick<WorkspaceToolDefinition, "name" | "description" | "annotations">;

const isReadOnly = (tool: ToolLike) => tool.annotations?.readOnlyHint === true;

const rankOf = (tool: ToolLike) => (isReadOnly(tool) ? 0 : 1);

export const McpToolList = memo(
  ({ tools, emptyText }: { tools: readonly ToolLike[]; emptyText: string }) => {
    const ordered = useMemo(
      () => tools.toSorted((a, b) => rankOf(a) - rankOf(b)),
      [tools],
    );
    if (ordered.length === 0) return <FeatureNote>{emptyText}</FeatureNote>;
    return (
      <FeatureItems>
        {ordered.map((tool, index) => (
          <LibraryItem
            key={`${tool.name}-${index}`}
            title={tool.name}
            expandable={true}
            variant="card"
            rightSection={isReadOnly(tool) && <Tag color="grey">Read-only</Tag>}
          >
            {tool.description && <CardDescription content={tool.description} />}
          </LibraryItem>
        ))}
      </FeatureItems>
    );
  },
);
McpToolList.displayName = "McpToolList";
