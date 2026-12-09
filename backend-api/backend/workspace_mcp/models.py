from typing import Annotated, Any, Literal
from uuid import UUID, uuid4

from pydantic import (
    AliasChoices,
    BaseModel,
    ConfigDict,
    Field,
    TypeAdapter,
    field_validator,
)

type BridgeErrorCode = Literal[
    "invalid_request",
    "unauthorized",
    "unavailable",
    "timeout",
    "command_failed",
    "unknown",
]
type NavigationOperation = Literal["create", "add_tabs", "remove_tabs", "rename_tabs"]
type GenerativeWidgetType = Literal["note", "html"]
type DashboardOperation = Literal["create", "read", "update"]
type WorkspaceNavigationOperation = Literal["dashboard", "tab"]
type BackendsOperation = Literal["list", "add", "update", "refresh", "remove"]
type AppsOperation = Literal["list", "read", "instantiate"]
type EndpointHeaderLocation = Literal["headers", "query"]
type BridgePayload = dict[str, Any]
type BridgePayloadList = list[BridgePayload]


def new_request_id() -> str:
    return f"cmd_{uuid4().hex}"


def widget_groups() -> dict[str, list[dict[str, Any]]]:
    return {"primary": [], "secondary": [], "extra": []}


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class BridgeError(Model):
    code: BridgeErrorCode
    message: str
    details: dict[str, Any] | None = None
    retryable: bool = False


class BrowserSessionStartRequest(Model):
    client_name: str = "workspace-ui"
    current_dashboard_id: str | None = None
    current_tab_id: str | None = None


class BrowserSessionContext(Model):
    current_dashboard_id: str | None = None
    current_tab_id: str | None = None


class BrowserSession(Model):
    session_id: str
    client_name: str
    current_dashboard_id: str | None = None
    current_tab_id: str | None = None


class BrowserSessionStartResponse(Model):
    session: BrowserSession
    websocket_url: str


class CopiedFrom(BaseModel):
    widget_uuid: str
    name: str
    created_at: str | None = None


class FromArtifact(BaseModel):
    artifact_uuid: str
    name: str
    created_at: str | None = None
    in_current_chat: bool | None = None


class WidgetInfo(BaseModel):
    widget_uuid: str
    name: str
    copied_from: CopiedFrom | None = None
    from_artifact: FromArtifact | None = None


class TabInfo(BaseModel):
    tab_id: str = "__no_tab__"
    widgets: list[WidgetInfo] | None = None


class DashboardInfo(BaseModel):
    id: str
    name: str
    current_tab_id: str
    tabs: list[TabInfo] | None = None


class WorkspaceState(BaseModel):
    action_history: list[str] | None = None
    current_dashboard_uuid: UUID | None = None
    current_dashboard_info: DashboardInfo | None = None
    current_page_context: str | None = None


class AgentTool(BaseModel):
    server_id: str | None = None
    name: str
    url: str
    endpoint: str | None = None
    description: str | None = None
    input_schema: dict[str, Any] | None = None


class SnapshotAccess(BaseModel):
    user_type: str | None = None
    may_add_connections: bool | None = None
    can_share: bool | None = None


class WorkspaceSnapshot(Model):
    generated_at: int
    workspace_state: WorkspaceState | None = None
    workspace_options: list[str] = Field(default_factory=list)
    dashboards: list[dict[str, Any]] = Field(default_factory=list)
    dashboard_composition: dict[str, Any] | None = None
    widgets: dict[str, list[dict[str, Any]]] = Field(default_factory=widget_groups)
    context: list[dict[str, Any]] = Field(default_factory=list)
    artifacts: list[dict[str, Any]] = Field(default_factory=list)
    files: list[dict[str, Any]] = Field(default_factory=list)
    tools: list[AgentTool] = Field(default_factory=list)
    skills: list[dict[str, Any]] = Field(default_factory=list)
    access: SnapshotAccess | None = None


class WorkspaceWidgetConfig(Model):
    data_args: dict[str, Any] | None = Field(default=None, description="The values of the widget's data parameters.")
    ui_args: dict[str, Any] | None = Field(default=None, description="The values of the widget's interface settings.")


class WidgetDataRequest(Model):
    origin: str = Field(validation_alias=AliasChoices("origin", "backend_name"))
    widget_id: str
    data_args: dict[str, Any] = Field(
        default_factory=dict,
        validation_alias=AliasChoices(
            "data_args",
            "params",
            "input_args",
            "dataArgs",
            "inputArgs",
        ),
    )
    widget_uuid: str | None = None


class ParamOptionsRequest(Model):
    origin: str = Field(validation_alias=AliasChoices("origin", "backend_name"))
    widget_id: str
    param_name: str
    data_args: dict[str, Any] = Field(
        default_factory=dict,
        validation_alias=AliasChoices(
            "data_args",
            "params",
            "options_endpoint_input_args",
            "dataArgs",
            "optionsEndpointInputArgs",
        ),
    )


RequestId = Annotated[
    str | None,
    Field(
        description=(
            "Identifies the request. The result carries the same id, "
            "and a command that is sent again with it receives the stored result."
        )
    ),
]
DashboardId = Annotated[
    str | None,
    Field(description="The dashboard to act on. When it is missing, the dashboard that the tab shows."),
]
WidgetUuid = Annotated[
    str | None,
    Field(description="The widget instance to act on. It is preferred over widget_id."),
]
WidgetIdFallback = Annotated[
    str | None,
    Field(
        description=(
            "The widget type id. It identifies the widget only when exactly one widget of that type is on the dashboard."
        )
    ),
]
Activate = Annotated[
    bool | None,
    Field(description="Whether the tab shows the new dashboard. It does by default."),
]


class GetWidgetDataCommand(Model):
    command: Literal["get_widget_data"]
    request_id: RequestId = None
    data_sources: BridgePayloadList = Field(
        default_factory=list,
        description=(
            "The data sources to fetch. Each has the origin, the widget id, the data arguments "
            "and optionally the widget UUID."
        ),
    )


class ListAvailableWidgetsCommand(Model):
    command: Literal["list_available_widgets"]
    request_id: RequestId = None
    origin: str | None = Field(default=None, description="Lists only the widgets of this origin.")
    backend_id: str | None = Field(default=None, description="Lists only the widgets of this backend.")


class GetWidgetSchemaCommand(Model):
    command: Literal["get_widget_schema"]
    request_id: RequestId = None
    origin: str | None = Field(default=None, description="The origin of the widget.")
    widget_id: str = Field(description="The widget type id.")


class GetWidgetsSchemaCommand(Model):
    command: Literal["get_widgets_schema"]
    request_id: RequestId = None


class GetParamOptionsCommand(Model):
    command: Literal["get_params_options"]
    request_id: RequestId = None
    param_options_queries: BridgePayloadList = Field(
        default_factory=list,
        description="The lookups to make. Each has the origin, the widget id, the parameter name and the data arguments.",
    )


class ReadWidgetCommand(Model):
    command: Literal["read_widget"]
    request_id: RequestId = None
    dashboard_id: DashboardId = None
    widget_uuid: WidgetUuid = None
    widget_id: WidgetIdFallback = None


class CreateWidgetCommand(Model):
    command: Literal["create_widget"]
    request_id: RequestId = None
    dashboard_id: DashboardId = None
    backend_name: str = Field(
        validation_alias=AliasChoices("backend_name", "origin"),
        description="The name of the backend that offers the widget, which is the origin of the widget.",
    )
    widget_id: str = Field(description="The widget type id.")
    config: WorkspaceWidgetConfig | None = Field(
        default=None, description="The data arguments and the interface arguments of the new widget."
    )
    dry_run: bool | None = Field(default=None, description="Validates and previews the change without making it.")


class UpdateWidgetCommand(Model):
    command: Literal["update_widget"]
    request_id: RequestId = None
    dashboard_id: DashboardId = None
    widget_uuid: WidgetUuid = None
    widget_id: WidgetIdFallback = None
    config: WorkspaceWidgetConfig = Field(description="The new data arguments and interface arguments of the widget.")
    dry_run: bool | None = Field(default=None, description="Validates and previews the change without making it.")


class DeleteWidgetCommand(Model):
    command: Literal["delete_widget"]
    request_id: RequestId = None
    dashboard_id: DashboardId = None
    widget_uuid: WidgetUuid = None
    widget_id: WidgetIdFallback = None


class ManageDashboardCommand(Model):
    command: Literal["manage_dashboard"]
    request_id: RequestId = None
    operation: DashboardOperation = Field(description="What to do with the dashboard.")
    dashboard_id: DashboardId = None
    name: str | None = Field(default=None, description="The dashboard's name. Create and update need it.")
    activate: Activate = None


class NavigateWorkspaceCommand(Model):
    command: Literal["navigate_workspace"]
    request_id: RequestId = None
    operation: WorkspaceNavigationOperation = Field(description="Whether to move to a dashboard or to an inner tab.")
    dashboard_id: DashboardId = None
    tab_id: str | None = Field(default=None, description="The inner tab to move to. The operation tab needs it.")


class UpdateDashboardLayoutCommand(Model):
    command: Literal["update_dashboard_layout"]
    request_id: RequestId = None
    dashboard_id: DashboardId = None
    widget_uuid: WidgetUuid = None
    widget_id: WidgetIdFallback = None
    tab_id: str | None = Field(default=None, description="The inner tab that the widget moves to.")
    x: float = Field(description="The column of the widget's left edge on the dashboard grid.")
    y: float = Field(description="The row of the widget's top edge on the dashboard grid.")
    w: float = Field(description="The widget's width in grid columns.")
    h: float = Field(description="The widget's height in grid rows.")
    min_w: float | None = Field(default=None, description="The smallest width that the user may give the widget.")
    min_h: float | None = Field(default=None, description="The smallest height that the user may give the widget.")
    max_w: float | None = Field(default=None, description="The largest width that the user may give the widget.")
    max_h: float | None = Field(default=None, description="The largest height that the user may give the widget.")


class ManageNavigationBarCommand(Model):
    command: Literal["manage_navigation_bar"]
    request_id: RequestId = None
    dashboard_id: DashboardId = None
    operation: NavigationOperation = Field(description="What to do with the navigation tabs.")
    tabs: list[dict[str, Any]] = Field(
        default_factory=list, description="The tabs to create, add or remove, each an object with a name."
    )
    rename_map: dict[str, str] = Field(
        default_factory=dict, description="The new name of each tab to rename, by the id of the tab."
    )


class AddGenerativeWidgetCommand(Model):
    command: Literal["add_generative_widget"]
    request_id: RequestId = None
    dashboard_id: DashboardId = None
    widget_type: GenerativeWidgetType = Field(description="Whether the widget is a note, which is markdown, or HTML.")
    data: str | None = Field(default=None, description="The content of the widget, as text or HTML.")
    name: str | None = Field(default=None, description="The name of the new widget.")
    description: str | None = Field(default=None, description="A short description of the new widget.")
    inner_tab: str | None = Field(default=None, description="An existing inner tab to place the widget on.")


class GetSkillContentCommand(Model):
    command: Literal["get_skill_content"]
    request_id: RequestId = None
    slug: str = Field(description="The slug of the skill.")
    reason: str | None = Field(default=None, description="Why the skill is loaded.")


class GetWorkspaceSnapshotCommand(Model):
    command: Literal["get_workspace_snapshot"]
    request_id: RequestId = None


class BackendEndpointHeader(Model):
    key: str = Field(description="The name of the header or of the query parameter.")
    value: str = Field(description="The value that the backend's endpoints receive.")
    location: EndpointHeaderLocation = Field(
        default="headers", description="Whether it goes in the headers or in the query."
    )


class NavigationTabInput(Model):
    name: str

    @field_validator("name")
    @classmethod
    def _name_must_be_non_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("name must not be blank")
        return value


class ManageBackendsCommand(Model):
    command: Literal["manage_backends"]
    request_id: RequestId = None
    operation: BackendsOperation = Field(description="What to do with the backends.")
    backend_id: str | None = Field(default=None, description="The backend to update, refresh or remove.")
    name: str | None = Field(default=None, description="The name of the backend.")
    url: str | None = Field(default=None, description="The base URL of the backend.")
    endpoint_headers: list[BackendEndpointHeader] | None = Field(
        default=None, description="Headers or query parameters that the backend's endpoints receive."
    )
    validate_widgets: bool | None = Field(
        default=None, description="For add: whether to check that the backend's widgets load. It does by default."
    )


class ManageAppsCommand(Model):
    command: Literal["manage_apps"]
    request_id: RequestId = None
    operation: AppsOperation = Field(description="What to do with the apps.")
    backend_id: str | None = Field(default=None, description="For list: only the apps of this backend.")
    app_name: str | None = Field(
        default=None, description="The app to read or instantiate. The template id can name it instead."
    )
    template_id: str | None = Field(default=None, description="The template of the app, as an alternative to its name.")
    dashboard_name: str | None = Field(default=None, description="For instantiate: the name of the new dashboard.")
    activate: Activate = None


MCP_SERVER_IDS_MAX = 20
SKILL_SLUGS_MAX = 20
PROMPT_IDS_MAX = 50
SKILL_DESCRIPTION_MAX = 500
SKILL_CONTENT_MAX = 20000

LibraryQuery = Annotated[
    str | None,
    Field(
        description=(
            "Keeps only the entries whose name, id or description holds this text. All of them when it is missing."
        )
    ),
]


class McpServerHeader(Model):
    key: str = Field(description="The name of the header that the MCP server receives.")
    value: str | None = Field(
        default=None,
        description="The value of the header. Null deletes the header. A value is never returned.",
    )


class ListMcpServersCommand(Model):
    command: Literal["list_mcp_servers"]
    request_id: RequestId = None
    query: LibraryQuery = None


class SaveMcpServerCommand(Model):
    command: Literal["save_mcp_server"]
    request_id: RequestId = None
    server_id: str | None = Field(
        default=None, description="The user MCP server to change. A new server is added when it is missing."
    )
    name: str | None = Field(default=None, description="The name of the server, unique among the user's servers.")
    url: str | None = Field(default=None, description="The address of the MCP server.")
    headers: list[McpServerHeader] | None = Field(
        default=None,
        description="The headers to set or delete. The headers that the list leaves out stay as they are.",
    )
    enabled: bool | None = Field(default=None, description="Whether the Copilot uses the tools of the server.")


class RemoveMcpServersCommand(Model):
    command: Literal["remove_mcp_servers"]
    request_id: RequestId = None
    server_ids: list[str] = Field(
        min_length=1,
        max_length=MCP_SERVER_IDS_MAX,
        description="The user MCP servers to remove, by id.",
    )


class SearchMcpToolsCommand(Model):
    command: Literal["search_mcp_tools"]
    request_id: RequestId = None
    query: str | None = Field(
        default=None, description="The words to look for in the names and the descriptions of the tools."
    )
    server_id: str | None = Field(default=None, description="Searches only the tools of this MCP server.")


class ExecuteAgentToolCommand(Model):
    command: Literal["execute_agent_tool"]
    request_id: RequestId = None
    server_id: str = Field(description="The MCP server that offers the tool, as search_mcp_tools returns it.")
    tool_name: str = Field(description="The name of the tool, as search_mcp_tools returns it.")
    parameters: dict[str, Any] | None = Field(
        default=None, description="The arguments of the tool, which follow its input schema."
    )


class ListSkillsCommand(Model):
    command: Literal["list_skills"]
    request_id: RequestId = None
    query: LibraryQuery = None


class SaveSkillCommand(Model):
    command: Literal["save_skill"]
    request_id: RequestId = None
    slug: str = Field(description="The slug of the user skill to add or change.")
    description: str | None = Field(
        default=None,
        max_length=SKILL_DESCRIPTION_MAX,
        description="When to use the skill. It stays as it is when it is missing.",
    )
    content: str | None = Field(
        default=None,
        max_length=SKILL_CONTENT_MAX,
        description="The body of the skill, in markdown. It stays as it is when it is missing.",
    )


class DeleteSkillsCommand(Model):
    command: Literal["delete_skills"]
    request_id: RequestId = None
    slugs: list[str] = Field(
        min_length=1,
        max_length=SKILL_SLUGS_MAX,
        description="The user skills to delete, by slug.",
    )


class ListPromptsCommand(Model):
    command: Literal["list_prompts"]
    request_id: RequestId = None
    query: LibraryQuery = None


class SavePromptCommand(Model):
    command: Literal["save_prompt"]
    request_id: RequestId = None
    prompt_id: str | None = Field(
        default=None, description="The saved prompt to change. A new prompt is added when it is missing."
    )
    prompt: str = Field(description="The text of the prompt.")
    widgets: list[str] | None = Field(default=None, description="The widgets that the prompt is for, by widget id.")


class DeletePromptsCommand(Model):
    command: Literal["delete_prompts"]
    request_id: RequestId = None
    prompt_ids: list[str] = Field(
        min_length=1,
        max_length=PROMPT_IDS_MAX,
        description="The saved prompts to delete, by id.",
    )


type WorkspaceCommand = Annotated[
    GetWidgetDataCommand
    | ListAvailableWidgetsCommand
    | GetWidgetSchemaCommand
    | GetWidgetsSchemaCommand
    | GetParamOptionsCommand
    | ReadWidgetCommand
    | CreateWidgetCommand
    | UpdateWidgetCommand
    | DeleteWidgetCommand
    | ManageDashboardCommand
    | UpdateDashboardLayoutCommand
    | NavigateWorkspaceCommand
    | ManageNavigationBarCommand
    | AddGenerativeWidgetCommand
    | GetSkillContentCommand
    | GetWorkspaceSnapshotCommand
    | ManageBackendsCommand
    | ManageAppsCommand
    | ListMcpServersCommand
    | SaveMcpServerCommand
    | RemoveMcpServersCommand
    | SearchMcpToolsCommand
    | ExecuteAgentToolCommand
    | ListSkillsCommand
    | SaveSkillCommand
    | DeleteSkillsCommand
    | ListPromptsCommand
    | SavePromptCommand
    | DeletePromptsCommand,
    Field(discriminator="command"),
]


class WorkspaceCommandResult(Model):
    ok: bool
    command: str
    request_id: str | None = None
    message: str
    data: Any | None = None
    error: BridgeError | None = None
    warnings: list[str] = Field(default_factory=list)


class BrowserCommandResultMessage(Model):
    type: Literal["command_result"]
    result: WorkspaceCommandResult


class BrowserPing(Model):
    type: Literal["ping"]


class BrowserSessionContextChangedMessage(Model):
    type: Literal["session_context_changed"]
    session: BrowserSessionContext


type BrowserMessage = Annotated[
    BrowserCommandResultMessage | BrowserPing | BrowserSessionContextChangedMessage,
    Field(discriminator="type"),
]


class SessionReadyEvent(Model):
    type: Literal["session_ready"]
    session: BrowserSession


class CommandRequestEvent(Model):
    type: Literal["command_request"]
    command: WorkspaceCommand


class ErrorEvent(Model):
    type: Literal["error"]
    error: BridgeError


class PongEvent(Model):
    type: Literal["pong"]


workspace_command_adapter: TypeAdapter[WorkspaceCommand] = TypeAdapter(WorkspaceCommand)
browser_message_adapter: TypeAdapter[BrowserMessage] = TypeAdapter(BrowserMessage)
