import sqlalchemy as sa

import api.models.model_helpers
from alembic import op  # type: ignore

revision = "6cee88bfed00"
down_revision = "1750756e528e"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("mcp_servers", schema=None) as batch_op:
        batch_op.add_column(sa.Column("disabled_workspace_tools", api.models.model_helpers.JSONType(), nullable=True))


def downgrade():
    with op.batch_alter_table("mcp_servers", schema=None) as batch_op:
        batch_op.drop_column("disabled_workspace_tools")
