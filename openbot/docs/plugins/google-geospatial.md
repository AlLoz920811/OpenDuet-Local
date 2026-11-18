# Google Maps and Earth AI

`google-maps` uses Google's official Maps Experience agent tools MCP endpoint,
`https://mapstools.googleapis.com/mcp`. An encrypted deployment credential is passed in
`X-Goog-Api-Key`. Restrict its key to `mapstools.googleapis.com` and the server's public
egress IPs. Enable the service in the intended Cloud project before adding the connector.

The reviewed read allowlist contains `search_places`, `search_along_route`,
`lookup_weather`, `resolve_names` and `resolve_maps_urls`. Grants remain per Bot. New
remote tools require review. The `google-maps` and `medioambiente-google` skills explain
when to use each action, attribution, missing data and how to handle quota errors.

Keep live traffic on `google-routes/compute_route_with_traffic`, whose integration and
daily quota are described in [google-routes.md](google-routes.md). Maps' basic
`compute_routes` is not granted in the local installation and has a zero daily quota,
so it cannot silently replace live traffic with a traffic-unaware estimate.

The initial Maps installation sets project-wide daily consumer overrides of 100 on
each non-routing Maps Tools metric. These are separate per-metric caps, not one shared
100-request pool. Review the effective provider limits after configuring overrides.
Search uses at most five places and no extended details. Pro options require additional
Google access and may have different pricing. Do not describe them as enabled by this
connector. The integration returns data and links, not an embedded 3D map or GPS UI.

## Earth AI scope and access

Earth AI is a family of models, data and products, not one public API. Environmental
conditions available through Maps' `lookup_weather` are useful inputs for geospatial
analysis; they do not by themselves enable satellite interpretation or disaster models.
The live MCP schema offers WEATHER, AIR_QUALITY and POLLEN capabilities; availability
depends on the service, date and location and must be checked in actual responses.

| Area | Integration path | Requirement before claiming it works |
| --- | --- | --- |
| Places, accessibility and travel | Maps tools plus Routes API | Successful native plugin calls and grants |
| Weather, air and pollen | Maps `lookup_weather` capabilities | Successful live response for each capability/location |
| Annual surface characteristics, point comparison and Jardín Zenea difference map | `google-earth-engine` and AlphaEarth Foundations Satellite Embedding V1 | Registered Cloud project and a bounded read identity; currently implemented |
| Vegetation, water and historical imagery | Earth Engine datasets and processing | Same registration/authentication and dataset-specific validation |
| Solar potential | Solar API | Separate API, credential, quota and location coverage |
| Flood, wildfire and specialized forecasts | Relevant Earth AI model/product | Published endpoint, model access, regional coverage and cost controls |
| Geospatial Reasoning and planetary prediction | Google's experimental access program | Google approval and an available integration contract |

## AlphaEarth connector

`google-earth-engine` exposes `sample_alphaearth` and `compare_alphaearth`. These use
explicit coordinates and annual observations from 2017–2024. They list at most two
public tiles per requested year and compute one point, all 64 bands, at nominal 10 m
resolution. A comparison computes both years in one bounded request and returns cosine
similarity. Arbitrary expressions, user-supplied regions, provider exports, other datasets and batch jobs are
not accepted. Missing coverage or masked bands are errors, not evidence of no change.

`compare_alphaearth_area` accepts only `area: "jardin-zenea"` and ascending years
within 2017–2024. It samples the complete native 10 m grid around the park, with a
512-cell request limit, and intersects cells with the outer perimeter of
[OpenStreetMap relation 3236577](https://www.openstreetmap.org/relation/3236577).
Interior gardens remain included. This public perimeter is approximate, not cadastral.
The mean is weighted by the portion of each cell inside the perimeter. Masked or absent
pixels remain missing and reduce reported coverage. Edge pixels may mix park and street.

In chat, `/earth-ai` can compare the complete garden and automatically render the
interactive map: `Compara todo el Jardín Zenea entre 2023 y 2024 y muestra el mapa`.
Each cell shows cosine similarity and distance (`1 - similarity`), with zoom, keyboard
pan, reset, grid toggle and fixed/observed color scales. The observed scale stretches
local differences; it is not a risk classification. The SVG export captures the current
view. The GeoJSON export contains the WGS84 perimeter and pixel-center points with values
and intersected areas, not falsely reconstructed geographic cell polygons. Both exports
are created locally; no Earth Engine export job or asset storage is used.

Annual embedding differences are not percent land change. A map alone does not identify
tree loss, construction or a cause; those need independent imagery and validation.

The local project is registered commercially on the **Limited** plan: no monthly
platform fee, with usage-based compute charges. Google's effective daily EECU quota is
60 seconds. The monthly EECU quota is fixed by the provider and cannot be overridden;
the daily control is not a guaranteed monetary spending limit and may overshoot during
in-flight computations. No asset storage or exports are created by the connector.

Authentication is keyless. The encrypted connector configuration contains `projectId`
and `serviceAccount`, not a Google access token. The account name must be
`openduet-earth-reader@PROJECT_ID.iam.gserviceaccount.com`. It receives only
`roles/earthengine.viewer` and `roles/serviceusage.serviceUsageConsumer`. The local
operator can impersonate this specific account through `roles/iam.serviceAccountTokenCreator`.
No service-account JSON key is created.

Each tool call obtains a short-lived, read-only Cloud token using the host's existing
Google Cloud CLI login and the fixed impersonation target. `OPENDUET_GCLOUD_BIN` can
select the installed executable; otherwise the standard local Windows installation or
`gcloud` on PATH is used. The CLI must be available to the API process and its active
account must retain impersonation permission. A Docker deployment needs its own
supported identity configuration; copying only these source files does not provision it.

The `earth-ai` skill exposes these tools and Maps place search to the Bot. Annual
embeddings describe surface characteristics; they are not a live satellite feed or a
guarantee of a specific land-use class or hazard. Classifying land, identifying a cause,
or attributing a cause across an area needs additional analysis and validation. Disaster forecasts and
experimental Geospatial Reasoning remain separate integrations requiring model access.

Flood Forecasting currently requires admission to Google's pilot/waitlist. Google's
Geospatial Reasoning agent API is an experimental A2A service with an access program.
Registering Earth Engine does not enroll this project in either program. No forecast
connector or access application has been submitted. Wildfire prediction is not exposed
by the tools installed here.

- [Maps tools and authentication](https://developers.google.com/maps/ai/maps-experience-agent-tools)
- [Google Earth AI](https://ai.google/earth-ai/)
- [Earth Engine access](https://developers.google.com/earth-engine/guides/access)
- [Earth Engine pricing](https://cloud.google.com/earth-engine/pricing)
- [AlphaEarth dataset](https://developers.google.com/earth-engine/datasets/catalog/GOOGLE_SATELLITE_EMBEDDING_V1_ANNUAL)
- [Flood Forecasting access](https://support.google.com/flood-hub/answer/16364306?hl=en)
- [Geospatial Reasoning agent access](https://research.google/blog/putting-earth-ai-to-work-geospatial-agents-for-our-planets-biggest-challenges/)
