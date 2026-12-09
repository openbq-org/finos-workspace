import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { getWorkspaceMcpEndpoint } from "~/api/workspaceBridge.api";
import { ConnectionStatusDot } from "~/components/ds/atoms/ConnectionStatusDot";
import { Input } from "~/components/ds/atoms/Input";
import { Switch } from "~/components/ds/atoms/Switch";
import { BaseDialog } from "~/components/ds/dialogs/BaseDialog";
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "~/components/ds/dialogs/Dialog";
import { Notice } from "~/components/ds/molecules/Notice";
import SettingsMenu from "~/components/ds/molecules/SettingsMenu";
import { docsUrl } from "~/lib/docsUrl";
import { useShallowWorkspaceBridgeStore } from "~/lib/state/workspaceBridge";
import { McpActiveTokens } from "./McpActiveTokens";
import { workspaceBridgeStatusView } from "./workspaceBridgeStatusView";

const docsHref = docsUrl("agents/workspace-mcp-overview");

export const McpCompanionModal = memo(() => {
  const { status, lastError, isModalOpen, setModalOpen, connect, disconnect } =
    useShallowWorkspaceBridgeStore((state) => ({
      status: state.status,
      lastError: state.lastError,
      isModalOpen: state.isModalOpen,
      setModalOpen: state.setModalOpen,
      connect: state.connect,
      disconnect: state.disconnect,
    }));
  const previousStatusRef = useRef(status);
  const endpoint = getWorkspaceMcpEndpoint();

  useEffect(() => {
    const previousStatus = previousStatusRef.current;
    if (status === "connected" && previousStatus === "attempting") {
      toast.success("FINOS Workspace MCP companion connected", {
        description: "Your agent can now access this session via MCP.",
      });
    }
    previousStatusRef.current = status;
  }, [status]);

  const view = useMemo(
    () => workspaceBridgeStatusView(status, lastError),
    [status, lastError],
  );

  const handleToggle = useCallback(
    (next: boolean) => {
      if (next) connect();
      else disconnect();
    },
    [connect, disconnect],
  );

  const handleClose = useCallback(() => {
    if (status === "attempting" || status === "reconnecting") {
      disconnect();
    }
    setModalOpen(false);
  }, [disconnect, setModalOpen, status]);

  return (
    <BaseDialog
      open={isModalOpen}
      onClose={handleClose}
      className="max-w-[440px] sm:max-w-[440px]"
    >
      <DialogHeader>
        <DialogTitle>FINOS Workspace MCP Companion</DialogTitle>
        <DialogDescription>
          Connect this FINOS Workspace session so an external MCP agent can reach it.
          Toggle the connection on, then create a token for your agent.{" "}
          {docsHref && (
            <a
              href={docsHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-link-color hover:underline"
            >
              Learn how to get started
            </a>
          )}
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-3 py-2">
        <SettingsMenu
          title="Endpoint"
          rightElement={
            <div className="flex items-center gap-2.5">
              <ConnectionStatusDot
                status={view.dotStatus}
                label={view.statusLabel}
                coloredLabel={true}
              />
              <Switch
                checked={view.isConnected || view.isConnecting}
                onCheckedChange={handleToggle}
              />
            </div>
          }
        >
          <Input
            size="sm"
            readOnly
            copiable
            value={endpoint}
            inputClassName="font-mono"
          />

          {view.isDropped && (
            <Notice variant="warning" title="Bridge disconnected">
              {lastError}
            </Notice>
          )}
        </SettingsMenu>

        <McpActiveTokens isConnected={view.isConnected} endpoint={endpoint} />
      </div>
    </BaseDialog>
  );
});
McpCompanionModal.displayName = "McpCompanionModal";
