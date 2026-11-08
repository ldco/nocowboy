"""add org"""

from alembic import op
import sqlalchemy as sa


def upgrade():
    op.add_column("users", sa.Column("org_id", sa.Integer(), nullable=True))
