import type { ConnectionStatus } from "~/components/ds/atoms/ConnectionStatusDot";
import type { WorkspaceBridgeStatus } from "~/lib/state/workspaceBridge";

export interface WorkspaceBridgeStatusView {
  isConnected: boolean;
  isConnecting: boolean;
  isDropped: boolean;
  dotStatus: ConnectionStatus;
  statusLabel: string;
}

export function workspaceBridgeStatusView(
  status: WorkspaceBridgeStatus,
  lastError: string | null,
): WorkspaceBridgeStatusView {
  const isConnected = status === "connected";
  const isConnecting = status === "attempting" || status === "reconnecting";
  const isDropped = status === "disabled" && lastError !== null;

  let dotStatus: ConnectionStatus = "disconnected";
  let statusLabel = "Not connected";
  if (isConnected) {
    dotStatus = "connected";
    statusLabel = "Connected";
  } else if (status === "attempting") {
    dotStatus = "connecting";
    statusLabel = "Connecting…";
  } else if (status === "reconnecting") {
    dotStatus = "connecting";
    statusLabel = "Reconnecting…";
  } else if (isDropped) {
    dotStatus = "error";
  }

  return { isConnected, isConnecting, isDropped, dotStatus, statusLabel };
}
