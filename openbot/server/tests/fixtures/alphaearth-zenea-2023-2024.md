# Recorded Earth Engine contract fixture

The adjacent JSON is a bounded Google Earth Engine value computation response recorded
on 2026-11-11. It contains 156 native 10 m pixel-center samples around Jardín Zenea,
cosine similarities for the 2023 and 2024 annual AlphaEarth embeddings, and the projected
park perimeter. It contains no credentials or private locations.

Source: Google Earth Engine / AlphaEarth Foundations Satellite Embedding V1,
https://developers.google.com/earth-engine/datasets/catalog/GOOGLE_SATELLITE_EMBEDDING_V1_ANNUAL

Boundary: © OpenStreetMap contributors, relation 3236577,
https://www.openstreetmap.org/relation/3236577 — outer perimeter with internal gardens retained.

The fixture protects real provider serialization, half-integer pixel centers, clipped
coverage and an independently verified point similarity. It is not a production fallback.
