import type { ReactNode } from "react";
import type { EntityRolePermissions } from "~/api/entity_roles.api";
import type { SharingLevel } from "~/lib/state/access";

export interface RoleSettings {
  sharing: SharingLevel;
  copilot_calls_day: number | null;
  copilot_tokens_day: number | null;
  upload_size_gb: number | null;
  search_web: boolean;
  fetch_from_web: boolean;
}

export interface RoleT extends RoleSettings {
  uuid: string;
  name: string;
  description: string;
  users: string[];
  createdAt: number;
}

export type ActivityLogEntry = {
  uuid: string;
  role: string;
  performedBy: string;
  activityType: string;
  timestamp: number;
  detailsMsg: string;
  details: Record<string, unknown>;
};

type RoleAuditAction =
  | "create"
  | "update"
  | "delete"
  | "restore"
  | "assign"
  | "remove"
  | "add";

type RoleResourceType =
  | "role"
  | "backend"
  | "file"
  | "prompt"
  | "user"
  | "widget_plugin";

export const ROLE_RESOURCE_LABELS: Record<RoleResourceType, string> = {
  role: "role",
  backend: "backend",
  file: "file",
  prompt: "prompt",
  user: "user",
  widget_plugin: "widget plugin",
};

export type RoleAuditLogReturn = {
  uuid: string;
  created_at: string;
  entity_uuid: string;
  role_uuid: string | null;
  action: RoleAuditAction;
  resource_type: RoleResourceType;
  resource_uuid: string;
  performed_by_email: string;
  details: Record<string, unknown>;
  role_name: string;
  details_msg: string | null;
};

export interface PermissionItem {
  uuid: string;
  name: string;
  description?: string;
  category?: "backend" | "file" | "prompt" | "template";
  access?: "no-access" | "access";
  isChecked?: boolean;
  status?: "success" | "error";
  widgets?: PermissionItem[];
  templates?: PermissionItem[];
  appWidgetsIds?: string[];
  isOpen?: boolean;
  parentBackend?: string;
  parentUuid?: string;
  parentTemplate?: string;
  parentAccess?: "access" | "no-access";
}

export interface EditPermissionsDialogProps {
  open: boolean;
  setOpen: (value: boolean) => void;
  role: RoleT | null;
  permissions: EntityRolePermissions[];
  roleSelector?: ReactNode;
}

export const PERMISSION_TABS = [
  {
    value: "templates",
    label: "Apps",
    icon: "dashboard-icon",
  },
  {
    value: "data-connectors",
    label: "Connections",
    icon: "data-connectors-icon",
  },
  {
    value: "prompts",
    label: "Prompt Library",
    icon: "message-text-square-02",
  },
] as const;

export type PossibleTabValues = (typeof PERMISSION_TABS)[number]["value"];

export const ACCESS_TABS = [
  {
    value: "agents",
    label: "Agents",
    icon: "sparkles-icon",
  },
  {
    value: "mcp",
    label: "MCP servers",
    icon: "mcp",
  },
  {
    value: "plugins",
    label: "Widget plugins",
    icon: "cube-01",
  },
] as const;

export type AccessTabValue = (typeof ACCESS_TABS)[number]["value"];
