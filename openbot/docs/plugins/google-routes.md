# Google Routes

The `google-routes` connector exposes `compute_route_with_traffic` through the usual
plugin grants, action policy and audit trail. It uses Google's Compute Routes REST API
with `DRIVE` and `TRAFFIC_AWARE_OPTIMAL`.

An unsuccessful calculation tries Azure Maps and then Amazon Location Service.
The existing connector grant remains the entry point. The server uses
`OPENDUET_AZURE_MAPS_KEY` for Azure Maps and `OPENDUET_AWS_LOCATION_REGION` for
Amazon Location Routes V2. AWS uses the server's credential chain, with
`OPENDUET_AWS_LOCATION_PROFILE` or the existing Bedrock profile when configured.
The AWS identity needs `geo-routes:CalculateRoutes` and, for addresses,
`geo-places:Geocode`. Google Place IDs need an address or coordinates for
another provider to calculate the route.

Grant the connector action and the `ruta-con-trafico` skill to a Bot. The command accepts
an origin and destination as an address, coordinates or `place_id:ID`. Omit departure time
to use current traffic. Future departures use Google's prediction. Results include the
query time, distance, estimated durations and a Google Maps link.

Enable `routes.googleapis.com` in the deployment's Google Cloud project. Create a server
API key restricted to that service, the ComputeRoutes method and the server's public
egress IP. Store it as an encrypted `mcp` credential, then enable `google-routes` with that
credential. A changed public IP requires updating the key restriction.

Set the provider's project quota `routes.googleapis.com/compute_routes_requests`, unit
`1/d/{project}`, to the desired daily limit. The initial local installation uses 100
requests per Google quota day. This quota covers all ComputeRoutes calls in the project,
survives application restarts and is enforced by Google. Review the effective limit after
changing the consumer override. Budget alerts alone do not impose this cap.

The adapter reports quota, authentication and network failures without automatic retries.
One invocation makes at most one route request to each provider it reaches, stopping
at the first usable result. Backups may use up to two address lookup requests
to resolve endpoints for that provider. Provider quotas stay independently enforced.
The response identifies the provider and query time for the returned estimate.
The link opens Google Maps, which recalculates the trip when opened. Returned estimates
and Maps content should be handled according to Google's attribution and storage rules.

- [Compute Routes](https://developers.google.com/maps/documentation/routes/compute_route_directions)
- [Live traffic](https://developers.google.com/maps/documentation/routes/config_trade_offs)
- [Usage and quotas](https://developers.google.com/maps/documentation/routes/usage-and-billing)
