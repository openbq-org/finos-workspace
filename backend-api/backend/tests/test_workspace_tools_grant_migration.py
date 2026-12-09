import os
import subprocess
import sys
from uuid import uuid4

import pytest
import sqlalchemy as sa
import sqlalchemy_utils

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BEFORE = "c4d81f6a2e95"
REVISION = "1750756e528e"
WORKSPACE_TOOLS = "workspace://tools"
OTHER = "https://mcp.example.com/mcp"

UUID = sqlalchemy_utils.types.uuid.UUIDType()

entity = sa.table(
    "entity",
    sa.column("uuid", UUID),
    sa.column("name", sa.String),
    sa.column("require_authenticator", sa.Boolean),
)
role = sa.table(
    "role",
    sa.column("uuid", UUID),
    sa.column("name", sa.String),
    sa.column("description", sa.Text),
    sa.column("entity_uuid", UUID),
)
role_mcp_access = sa.table(
    "role_mcp_access",
    sa.column("uuid", UUID),
    sa.column("role_uuid", UUID),
    sa.column("server_url", sa.String),
    sa.column("tool_name", sa.String),
)


def _alembic(db_path: str, *args: str) -> None:
    env = {
        **os.environ,
        "MODE": "test",
        "DATABASE_TYPE": "sqlite",
        "DB_PATH": db_path,
        "REDIS_HOST": "127.0.0.1",
        "STORAGE_PROVIDER": "aws",
    }
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-m", "alembic", *args],
        cwd=BACKEND_DIR,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert result.returncode == 0, f"alembic {args} failed:\n{result.stderr}"


@pytest.fixture
def database(tmp_path):
    db_path = str(tmp_path / "workspace_tools_grant.db")
    _alembic(db_path, "upgrade", BEFORE)
    engine = sa.create_engine(f"sqlite:///{db_path}")
    yield db_path, engine
    engine.dispose()


def _seed(engine: sa.Engine) -> dict:
    ids = {name: uuid4() for name in ("entity", "everything", "narrowed", "nothing", "elsewhere")}
    grants = [
        ("everything", "http://localhost:8000/app/workspace-tools", "*"),
        ("everything", "https://ws.example.com/api/app/workspace-tools", "*"),
        ("everything", OTHER, "*"),
        ("narrowed", "http://localhost:8000/app/workspace-tools", "read_widget"),
        ("narrowed", "http://localhost:8000/app/workspace-tools", "delete_widget"),
        ("narrowed", WORKSPACE_TOOLS, "read_widget"),
        ("elsewhere", OTHER, "fetch"),
    ]
    with engine.begin() as conn:
        conn.execute(entity.insert().values(uuid=ids["entity"], name="Org", require_authenticator=False))
        conn.execute(
            role.insert(),
            [
                {"uuid": ids[name], "name": name, "description": "", "entity_uuid": ids["entity"]}
                for name in ("everything", "narrowed", "nothing", "elsewhere")
            ],
        )
        conn.execute(
            role_mcp_access.insert(),
            [
                {"uuid": uuid4(), "role_uuid": ids[name], "server_url": url, "tool_name": tool}
                for name, url, tool in grants
            ],
        )
    return ids


def _grants(engine: sa.Engine, role_uuid) -> list[tuple[str, str]]:
    with engine.connect() as conn:
        return sorted(
            tuple(row)
            for row in conn.execute(
                sa.select(role_mcp_access.c.server_url, role_mcp_access.c.tool_name).where(
                    role_mcp_access.c.role_uuid == role_uuid
                )
            )
        )


def test_the_grants_of_the_workspace_tools_move_to_the_stable_key(database):
    db_path, engine = database
    ids = _seed(engine)

    _alembic(db_path, "upgrade", REVISION)

    assert _grants(engine, ids["everything"]) == [(OTHER, "*"), (WORKSPACE_TOOLS, "*")]
    assert _grants(engine, ids["narrowed"]) == [(WORKSPACE_TOOLS, "delete_widget"), (WORKSPACE_TOOLS, "read_widget")]
    with engine.connect() as conn:
        assert (
            conn.execute(
                sa.select(sa.func.count()).where(role_mcp_access.c.server_url.like("%/app/workspace-tools"))
            ).scalar()
            == 0
        )


def test_a_role_without_a_grant_of_the_workspace_tools_gets_all_of_them(database):
    db_path, engine = database
    ids = _seed(engine)

    _alembic(db_path, "upgrade", REVISION)

    assert _grants(engine, ids["nothing"]) == [(WORKSPACE_TOOLS, "*")]
    assert _grants(engine, ids["elsewhere"]) == [(OTHER, "fetch"), (WORKSPACE_TOOLS, "*")]


def test_running_it_again_changes_nothing(database):
    db_path, engine = database
    ids = _seed(engine)
    _alembic(db_path, "upgrade", REVISION)
    before = {name: _grants(engine, ids[name]) for name in ("everything", "narrowed", "nothing", "elsewhere")}

    _alembic(db_path, "downgrade", BEFORE)
    _alembic(db_path, "upgrade", REVISION)

    assert {name: _grants(engine, ids[name]) for name in before} == before
