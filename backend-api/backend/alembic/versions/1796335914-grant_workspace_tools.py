from datetime import UTC, datetime
from uuid import uuid4

import sqlalchemy as sa
import sqlalchemy_utils

from alembic import op  # type: ignore

revision = "1750756e528e"
down_revision = "c4d81f6a2e95"
branch_labels = None
depends_on = None

UUID = sqlalchemy_utils.types.uuid.UUIDType()

WORKSPACE_TOOLS = "workspace://tools"
LEGACY_PATH = "/app/workspace-tools"
ALL = "*"

role = sa.table("role", sa.column("uuid", UUID))
role_mcp_access = sa.table(
    "role_mcp_access",
    sa.column("uuid", UUID),
    sa.column("role_uuid", UUID),
    sa.column("server_url", sa.String),
    sa.column("tool_name", sa.String),
    sa.column("created_date", sa.DateTime),
    sa.column("updated_date", sa.DateTime),
)


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def _rewrite_legacy_grants(bind: sa.Connection) -> None:
    granted = {
        (row.role_uuid, row.tool_name)
        for row in bind.execute(
            sa.select(role_mcp_access.c.role_uuid, role_mcp_access.c.tool_name).where(
                role_mcp_access.c.server_url == WORKSPACE_TOOLS
            )
        )
    }
    legacy = bind.execute(
        sa.select(role_mcp_access.c.uuid, role_mcp_access.c.role_uuid, role_mcp_access.c.tool_name)
        .where(role_mcp_access.c.server_url.like(f"%{LEGACY_PATH}"))
        .order_by(role_mcp_access.c.role_uuid, role_mcp_access.c.tool_name, role_mcp_access.c.server_url)
    ).all()
    for row in legacy:
        key = (row.role_uuid, row.tool_name)
        if key in granted:
            bind.execute(role_mcp_access.delete().where(role_mcp_access.c.uuid == row.uuid))
            continue
        bind.execute(
            role_mcp_access.update()
            .where(role_mcp_access.c.uuid == row.uuid)
            .values(server_url=WORKSPACE_TOOLS, updated_date=_now())
        )
        granted.add(key)


def _grant_roles_without_any(bind: sa.Connection) -> None:
    with_grant = set(
        bind.execute(
            sa.select(role_mcp_access.c.role_uuid).where(role_mcp_access.c.server_url == WORKSPACE_TOOLS)
        ).scalars()
    )
    now = _now()
    rows = [
        {
            "uuid": uuid4(),
            "role_uuid": role_uuid,
            "server_url": WORKSPACE_TOOLS,
            "tool_name": ALL,
            "created_date": now,
            "updated_date": now,
        }
        for role_uuid in bind.execute(sa.select(role.c.uuid)).scalars()
        if role_uuid not in with_grant
    ]
    if rows:
        bind.execute(role_mcp_access.insert(), rows)


def upgrade():
    bind = op.get_bind()
    _rewrite_legacy_grants(bind)
    _grant_roles_without_any(bind)


def downgrade():
    ...
