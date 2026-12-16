# Changelog (dev)

Changes in the `:dev` image since 0.6.19 that are not released yet.

## [Unreleased] - 2026-12-16

### Added

- Page **Trips** (`/trips`): trip list grouped by day with search, date range and minimum distance filters, totals, start and end odometer, and estimated fuel use and cost based on recorded refuelings.
- **TeslaMate import**: connect a TeslaMateApi instance in the profile and drives are imported hourly as unclassified trips with addresses, distance and odometer values. Existing trips of the same time are not duplicated.
- Profile tab **Vehicle APIs** with a connection to the official MyŠkoda Public API (API key, up to 5 VINs, 1–20 requests per hour per vehicle). One odometer reading per day, queried at 00:01 local time in addition to the chosen interval; manual readings are never overwritten.
- VINs can be assigned to vehicles, both in the Škoda settings dialog and in the vehicle settings.
- Measurement log for the Škoda API: every new report with odometer and parking position, shown in the profile and downloadable as JSON. Disconnecting deletes the log.
- Start and end odometer of a trip can be viewed and edited in the trip details and are shown in the trip list.

### Changed

- The vehicle manufacturer is selected from a list (Skoda or Other with free text).
- Splitting and merging trips carries the odometer values along; the export continues counting from a value stored on a trip.
- Internal cleanup: shared helpers for date and distance formatting, downloads, data transfer and home/work location routes.

### API

- `PUT /trips/{id}/odometer`; trips now return `startOdometerKm` and `endOdometerKm`.
- `GET/PUT/DELETE /users/me/skoda`, `POST /users/me/skoda/poll`, `GET /users/me/skoda/measurements`.
- `GET/PUT/DELETE /users/me/teslamate`, `POST /users/me/teslamate/sync`.

### Upgrade notes

- Migrations `0047` to `0049` run automatically on start.
- Automatic polling needs the background worker (Redis). "Query now" and "Import now" work without it.
- Imported TeslaMate trips have no GPS track. Protect TeslaMateApi (for example with Basic auth on a reverse proxy); it has no authentication of its own for reading.
