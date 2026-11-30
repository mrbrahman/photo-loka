# Geo Resolution

## Overview

Geo resolution turns an item's GPS coordinates into a place: city, region,
country and a formatted address. It fills the `geo_` columns of the `metadata`
table, which are used for search (FTS), grouping and display.

The work lives in package `geo` (cache checks, field derivation, geonames
calls). The indexing pipeline runs it as four stages and owns queueing and the
geonames rate limit. See [indexing-pipeline.md](indexing-pipeline.md).

## Flow

```mermaid
flowchart TD
    A["exiftool geolocation<br>(stored in geo_lookups at index time)"] --> C["geo-cache<br>local, no API"]
    C -->|no GPS| S1["NO_GPS"]
    C -->|non-US| S2["RESOLVED_FROM_EXIFTOOL"]
    C -->|US, exact or proximity match| S3["FOUND_DB_EXACT_MATCH<br>FOUND_DB_PROXIMITY_MATCH"]
    C -->|US cache miss| L["geo-lookup-addr<br>geonames findNearestAddress, rate-gated"]
    L -->|no address| S4["NO_ADDRESS_FOUND"]
    L -->|placename present| S5["FOUND_VIA_API"]
    L -->|placename empty,<br>postal code present| CC["geo-city-cache<br>local postal-code cache"]
    CC -->|hit| S5
    CC -->|miss| LC["geo-lookup-city<br>geonames postalCodeLookup, rate-gated"]
    LC --> S5
```

Each API stage makes exactly one geonames call per dispatch, and a cache hit
never spends rate budget.

## APIs Used

| API | When | Endpoint |
|-----|------|----------|
| geonames findNearestAddress | US items, no cache hit | `api.geonames.org/findNearestAddressJSON?lat=&lng=&username=` |
| geonames postalCodeLookup | US items where findNearestAddress returns an empty placename | `api.geonames.org/postalCodeLookupJSON?postalcode=&country=&username=` |

Both APIs are US-only and share one request budget (hourly and daily limits,
set in the runtime config). See the geo rate gater in
[indexing-pipeline.md](indexing-pipeline.md).

## Field Derivation

### US items (geonames findNearestAddress)

| metadata field | Source | JSON path |
|---|---|---|
| `geo_city` | findNearestAddress placename, or postalCodeLookup if empty | `$.address.placename` / `$.postalcodes[0].placeName` |
| `geo_region` | findNearestAddress | `$.address.adminName1` |
| `geo_country` | exiftool geolocation (geonames does not give the full country name) | `$.GeolocationCountry` |
| `geo_country_code` | findNearestAddress | `$.address.countryCode` |
| `geo_address` | Composite from findNearestAddress | See below |

`geo_address` (US):
```
[streetNumber] [street], [city OR adminName2], [adminName1], [countryCode]
```
Empty parts are dropped; the rest are joined with `, `.

### Non-US items (exiftool geolocation)

| metadata field | Source | JSON path |
|---|---|---|
| `geo_city` | exiftool geolocation | `$.GeolocationCity` |
| `geo_region` | exiftool geolocation | `$.GeolocationRegion` |
| `geo_country` | exiftool geolocation | `$.GeolocationCountry` |
| `geo_country_code` | exiftool geolocation | `$.GeolocationCountryCode` |
| `geo_address` | Composite from exiftool | See below |

`geo_address` (non-US):
```
[City], [Subregion], [Region], [CountryCode], [Country]
```
Empty parts are dropped; the rest are joined with `, `.

### Cache hits

All `geo_` fields are copied from the matched row. Nothing is re-derived.

## Database

### geo_lookups

Raw responses from every geo source, one row per `(uuid, api_name)`. The
exiftool row is written at index time and is the input for non-US items. The
geonames rows double as the postal-code cache.

| Column | Meaning |
|--------|---------|
| `uuid` | item |
| `source` | `exiftool` or `geonames` |
| `api_name` | `geolocation`, `findNearestAddress` or `postalCodeLookup` |
| `request_params` | JSON, used as the cache key and for debugging |
| `response_json` | raw response |
| `fetched_at` | timestamp |

### metadata (geo_ columns)

| Column | Purpose |
|--------|---------|
| `geo_address` | Formatted address string (in FTS for search) |
| `geo_city` | City or placename (grouping) |
| `geo_region` | State or province (grouping) |
| `geo_country` | Full country name (grouping) |
| `geo_country_code` | ISO 3166-1 alpha-2 (filtering) |
| `geo_status` | How the item was resolved (below) |
| `geo_matched_uuid` | Item whose row was reused on a cache hit (null otherwise) |

## geo_status Values

| Status | Meaning |
|--------|---------|
| `FOUND_VIA_API` | Resolved with a geonames call (or the postal-code cache) |
| `FOUND_DB_EXACT_MATCH` | Copied from another item at the same coordinates (4 decimal places) |
| `FOUND_DB_PROXIMITY_MATCH` | Copied from another item within 10 m |
| `RESOLVED_FROM_EXIFTOOL` | Non-US, built from exiftool data |
| `NO_GPS` | Item has no GPS coordinates |
| `NO_EXIFTOOL_DATA` | Non-US item with no stored exiftool geolocation |
| `NO_ADDRESS_DATA` | Exiftool data had no usable address parts |
| `NO_ADDRESS_FOUND` | Geonames returned no address |

## Cache Design

### Address cache (metadata table)

Before calling the API for a US item, the `geo-cache` stage looks for another
item that already has resolved `geo_` fields:

1. **Exact match**: `ROUND(gps_lat, 4) = ROUND(?, 4)` and the same for longitude
   (a grid of about 11 m).
2. **Proximity match**: haversine distance under 10 m. (TODO: consider
   increasing to 50-100 m.)

A hit copies all `geo_` fields and costs no API call.

### Postal-code cache (geo_lookups table)

The `geo-city-cache` stage checks whether any `geo_lookups` row already has the
same `(postalcode, country)` in its `request_params`:

```sql
WHERE api_name = 'postalCodeLookup'
AND json_extract(request_params, '$.postalcode') = ?
AND json_extract(request_params, '$.country') = ?
```

## Rate Limiting

Geonames has hourly and daily request limits, configurable in the runtime
config. The geo rate gater in the pipeline holds the budget. It closes the two
API stages when a limit is reached and reopens them at the next hour or day
boundary. Counters are persisted to `rate_limit_state.json` in the data
directory.
