"""Computes the vectors of the asset search. The search itself is SQL, in the tool SDK."""

from collections.abc import Sequence

from editagent_ai_worker.domain.asset_search import (
    AssetEmbedder,
    AssetSearchStore,
    PendingAsset,
    asset_text,
)


def next_asset(
    store: AssetSearchStore, embedder: AssetEmbedder, skip: Sequence[str]
) -> PendingAsset | None:
    """The oldest asset without a vector of the current models. This finds new assets, assets that
    an outage left behind, and every asset after a change of the model."""
    return store.next_asset(embedder.text_model, embedder.picture_model, skip)


def embed_asset(store: AssetSearchStore, embedder: AssetEmbedder, asset: PendingAsset) -> None:
    if asset.needs_text:
        store.save_text(asset.asset_id, embedder.text_model, embedder.text(asset_text(asset)))
    if asset.needs_picture:
        pixels = store.frame(asset.asset_id)
        store.save_picture(asset.asset_id, embedder.picture_model, embedder.picture(pixels))


def embed_query(store: AssetSearchStore, embedder: AssetEmbedder, query_id: str) -> None:
    query = store.query(query_id)
    if query is None:
        # The search gave up, or an earlier attempt of this job has answered it.
        return
    store.answer_query(
        query_id,
        (embedder.text_model, embedder.text(query.text)),
        (embedder.picture_model, embedder.picture_query(query.text)) if query.pictures else None,
    )
