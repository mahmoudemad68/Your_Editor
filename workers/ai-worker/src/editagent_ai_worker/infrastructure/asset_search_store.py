"""PostgreSQL side of the asset search vectors (migration 0040)."""

from __future__ import annotations

import time
from collections.abc import Sequence
from typing import Any

import psycopg

from editagent_ai_worker.domain.asset_search import (
    EmbeddingModel,
    PendingAsset,
    PendingQuery,
    Vector,
)

QUERY_JOB_TYPE = "asset.embed-query.v1"
# Much longer than the time limit of a search, so a query in use is never deleted. One minute less
# than the documented ten, for the time until the next look and for a look that fails.
QUERY_LIFETIME_MS = 540_000

_NEXT_ASSET = """
SELECT * FROM (
  SELECT a.id::text, a.category, a.name, a.description, a.tags, a.moods,
    NOT EXISTS (
      SELECT 1 FROM asset_embeddings e WHERE e.asset_id = a.id AND e.kind = 'text'
        AND e.model = %(text_model)s AND e.revision = %(text_revision)s
    ) AS needs_text,
    EXISTS (SELECT 1 FROM asset_frames f WHERE f.asset_id = a.id) AND NOT EXISTS (
      SELECT 1 FROM asset_embeddings e WHERE e.asset_id = a.id AND e.kind = 'image'
        AND e.model = %(picture_model)s AND e.revision = %(picture_revision)s
    ) AS needs_picture
  FROM assets a
  WHERE a.id <> ALL (%(skip)s::uuid[])
  ORDER BY a.created_at, a.id
) pending
WHERE needs_text OR needs_picture
LIMIT 1
"""


class PostgresAssetSearchStore:
    def __init__(self, database_url: str) -> None:
        self._database_url = database_url

    def next_asset(
        self, text: EmbeddingModel, picture: EmbeddingModel, skip: Sequence[str]
    ) -> PendingAsset | None:
        with self._connect() as connection:
            row = connection.execute(
                _NEXT_ASSET,
                {
                    "text_model": text.name,
                    "text_revision": text.revision,
                    "picture_model": picture.name,
                    "picture_revision": picture.revision,
                    "skip": list(skip),
                },
            ).fetchone()
        if row is None:
            return None
        asset_id, category, name, description, tags, moods, needs_text, needs_picture = row
        return PendingAsset(
            asset_id=asset_id,
            category=category,
            name=name,
            description=description,
            tags=tuple(tags),
            moods=tuple(moods or ()),
            needs_text=needs_text,
            needs_picture=needs_picture,
        )

    def frame(self, asset_id: str) -> bytes:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT pixels FROM asset_frames WHERE asset_id = %s", (asset_id,)
            ).fetchone()
        if row is None:
            raise LookupError("The frame of the asset is gone")
        return bytes(row[0])

    def save_text(self, asset_id: str, model: EmbeddingModel, vector: Vector) -> None:
        self._save(asset_id, "text", model, vector)

    def save_picture(self, asset_id: str, model: EmbeddingModel, vector: Vector) -> None:
        self._save(asset_id, "image", model, vector)

    def _save(self, asset_id: str, kind: str, model: EmbeddingModel, vector: Vector) -> None:
        with self._connect() as connection:
            # Two workers can compute the same vector. An asset can also be deleted meanwhile.
            connection.execute(
                "INSERT INTO asset_embeddings (asset_id, kind, model, revision, embedding,"
                " created_at) SELECT id, %s, %s, %s, %s::vector, %s FROM assets WHERE id = %s"
                " ON CONFLICT DO NOTHING",
                (kind, model.name, model.revision, _literal(vector), _now_ms(), asset_id),
            )

    def query(self, query_id: str) -> PendingQuery | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT text, pictures FROM asset_search_queries"
                " WHERE id = %s AND text IS NOT NULL",
                (query_id,),
            ).fetchone()
        return None if row is None else PendingQuery(text=row[0], pictures=row[1])

    def answer_query(
        self,
        query_id: str,
        text: tuple[EmbeddingModel, Vector],
        picture: tuple[EmbeddingModel, Vector] | None,
    ) -> None:
        with self._connect() as connection:
            connection.execute(
                "UPDATE asset_search_queries SET text = NULL, text_model = %s, text_revision = %s,"
                " text_embedding = %s::vector, image_model = %s, image_revision = %s,"
                " image_embedding = %s::vector WHERE id = %s AND text IS NOT NULL",
                (*_columns(text), *_columns(picture), query_id),
            )

    def delete_expired_queries(self) -> None:
        with self._connect() as connection:
            connection.execute(
                "DELETE FROM asset_search_queries WHERE created_at < %s",
                (_now_ms() - QUERY_LIFETIME_MS,),
            )

    def validate_query_job(self, envelope: dict[str, Any]) -> None:
        """The queue message must be the job that was stored, for the Project of the query."""
        with self._connect() as connection:
            row = connection.execute(
                "SELECT job_type, payload, subject_kind, subject_id::text, timeout_ms,"
                " max_attempts FROM jobs WHERE id = %s",
                (envelope["jobId"],),
            ).fetchone()
        if row is None or row != (
            QUERY_JOB_TYPE,
            envelope["payload"],
            "project",
            envelope["subject"]["id"],
            envelope["timeoutMs"],
            envelope["maxAttempts"],
        ):
            raise ValueError("Invalid durable query intent")

    def _connect(self) -> psycopg.Connection[tuple[Any, ...]]:
        return psycopg.connect(
            self._database_url,
            connect_timeout=3,
            options="-c statement_timeout=3000 -c lock_timeout=3000",
        )


def _columns(embedded: tuple[EmbeddingModel, Vector] | None) -> tuple[str | None, ...]:
    if embedded is None:
        return (None, None, None)
    model, vector = embedded
    return (model.name, model.revision, _literal(vector))


def _literal(vector: Vector) -> str:
    return "[" + ",".join(map(repr, vector)) + "]"


def _now_ms() -> int:
    return int(time.time() * 1000)
