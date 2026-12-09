import { memo, useCallback } from "react";
import { getWorkspaceMcpEndpoint } from "~/api/workspaceBridge.api";
import { ToolDescriptionMarkdown } from "~/components/AI/McpToolsDropdown";
import { Button } from "~/components/ds/atoms/Button";
import { ConnectionStatusDot } from "~/components/ds/atoms/ConnectionStatusDot";
import { Input } from "~/components/ds/atoms/Input";
import { workspaceBridgeStatusView } from "~/components/LayoutAuth/workspaceBridgeStatusView";
import { useShallowWorkspaceBridgeStore } from "~/lib/state/workspaceBridge";
import { FeatureNote } from "./parts";

export const WorkspaceToolsAbout = memo(
  ({ name, instructions }: { name: string; instructions: string | null }) => {
    const { status, lastError, setModalOpen } = useShallowWorkspaceBridgeStore(
      (state) => ({
        status: state.status,
        lastError: state.lastError,
        setModalOpen: state.setModalOpen,
      }),
    );
    const view = workspaceBridgeStatusView(status, lastError);
    const endpoint = getWorkspaceMcpEndpoint();
    const openCompanion = useCallback(() => setModalOpen(true), [setModalOpen]);

    return (
      <div className="flex min-w-0 flex-col gap-3">
        <span className="pt-1 wrap-anywhere body-xs-medium text-ds-text-heading">
          {name}
        </span>
        {instructions ? (
          <ToolDescriptionMarkdown content={instructions} />
        ) : (
          <FeatureNote className="py-0">The server gives no instructions.</FeatureNote>
        )}
        <hr className="border-surface-divider" />
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 items-center justify-between gap-3">
            <span className="body-xs-medium text-ds-text-heading">MCP Companion</span>
            <ConnectionStatusDot status={view.dotStatus} label={view.statusLabel} />
          </div>
          <p className="body-xs-regular text-ds-text-caption">
            Outside AI apps reach these tools through the companion endpoint while this
            session is connected.
          </p>
          <Input
            size="sm"
            readOnly
            copiable
            value={endpoint}
            inputClassName="font-mono"
          />
          <div>
            <Button size="xs" variant="secondary" onClick={openCompanion}>
              Set up MCP Companion
            </Button>
          </div>
        </div>
      </div>
    );
  },
);
WorkspaceToolsAbout.displayName = "WorkspaceToolsAbout";
