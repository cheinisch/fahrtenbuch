# Changelog (dev)

Changes in the `:dev` image since 0.6.19 that are not released yet.

## [Unreleased] - 2026-12-16

### Added

- Optional MCP endpoint `/mcp` for AI clients with read-only tools (vehicles, trips, statistics). Off by default, enabled in the administration.
- API tokens in the profile (`fbtk_…`, shown once, read or read/write, optional expiry and allowed addresses).
- `MCP_ALLOWED_NETWORKS`, `MCP_BLOCKED_NETWORKS` and `TRUSTED_PROXIES` restrict MCP access by address.
- Migration `0056` runs automatically on start.
- Clicking a trip on `/trips` opens a dialog with a mini map, trip data, trip type, purpose, contact and note, with arrows to the previous and next trip. **Edit route** opens the trip editor (replace missing points, remove outliers, follow roads) directly on top of the list.
- Vehicle data per trip (`vehicleData` in the API): battery, range, energy, speed and outside temperature from TeslaMate; battery, fuel level and range from the Škoda API (matched from snapshots before and after the trip). Existing TeslaMate imports are fetched once again to fill in the data.
- Page **Trips** (`/trips`): trip list grouped by day with search, date range and minimum distance filters, totals, start and end odometer (missing values calculated from readings and trip distances, marked with `~`), and estimated fuel use and cost based on recorded refuelings.
- **BMW CarData** (BMW and MINI): connect with your own client ID in the profile; the odometer is read at 00:01 and up to 24 times a day (BMW allows 50 requests per day).
- **TeslaMate import**: connect a TeslaMateApi instance in the profile and drives are imported hourly as unclassified trips with addresses, distance and odometer values. Existing trips of the same time are not duplicated.
- Profile tab **Vehicle APIs** with a connection to the official MyŠkoda Public API (API key, up to 5 VINs, 1–20 requests per hour per vehicle). One odometer reading per day, queried at 00:01 local time in addition to the chosen interval; manual readings are never overwritten.
- VINs can be assigned to vehicles, both in the Škoda settings dialog and in the vehicle settings.
- Measurement log for the Škoda API: every new report with odometer and parking position, shown in the profile and downloadable as JSON. Disconnecting deletes the log.
- Start and end odometer of a trip can be viewed and edited in the trip details and are shown in the trip list.

### Changed

- The web app loads pages and languages on demand: signing in loads about 170 kB instead of 925 kB (gzip), the map only comes with the pages that show one.
- Pages no longer reload completely every 15 minutes when the access token is renewed.
- Updated `maplibre-gl`, `react-router-dom` and `vite` to versions without known vulnerabilities.
- If a page cannot be displayed, a message with a reload button appears instead of a blank page.
- **Fill from Dawarich** in the trip editor moves the end (and start) along: when the last point is a real GPS fix, later Dawarich points are appended and the last of them becomes the new end point instead of the route jumping back to the old one. Manually set start and destination points stay where they are.
- The trip editor always offers **Fill from Dawarich** next to the route buttons (only when Dawarich is set up), not only in the gap notice.
- With the Škoda API, trips take their data directly from the vehicle: start and destination (parking position before and after the trip), start and end odometer (real readings from the parked car, no longer calculated) and the driven distance as the difference of the two. The app's GPS points only draw the route. If the difference is far off the GPS distance (probably an unrecorded trip in between), the GPS distance is kept. Values set by hand are never overwritten.
- Five and fifteen minutes after a trip ends the connected vehicle APIs (Škoda, BMW, TeslaMate) are queried once more, so the end reading and position do not wait for the next interval.
- TeslaMate drives that match a trip recorded by the app now also provide places, odometer readings and the driven distance (distance only if it fits the GPS distance); values set by hand are kept.
- Leasing forecast always counts from the contract start: the first reading stands in for the odometer at contract start, so the forecast no longer depends on the date of that reading.
- Fixed unreadable texts in the trip editor in the light theme (header, plausibility list, selection).
- The **Vehicle APIs** tab only lists APIs that have been activated (button **Activate APIs**); connected APIs are always listed.
- The vehicle manufacturer is selected from a list (BMW, MINI, Skoda, Tesla or Other with free text).
- Splitting and merging trips carries the odometer values along; the export continues counting from a value stored on a trip.
- Internal cleanup: shared helpers for date and distance formatting, downloads, data transfer and home/work location routes.

### API

- `PUT /trips/{id}/odometer`; trips now return `startOdometerKm` and `endOdometerKm`.
- `GET/PUT/DELETE /users/me/skoda`, `POST /users/me/skoda/poll`, `GET /users/me/skoda/measurements`.
- `GET/PUT/DELETE /users/me/teslamate`, `POST /users/me/teslamate/sync`.
- `GET /vehicles/manufacturers` with the selectable manufacturers.
- `GET/PUT/DELETE /users/me/bmw`, `POST /users/me/bmw/auth`, `/auth/complete`, `/poll`.

### Upgrade notes

- Migrations `0047` to `0050` run automatically on start.
- Automatic polling needs the background worker (Redis). "Query now" and "Import now" work without it.
- Imported TeslaMate trips have no GPS track. Protect TeslaMateApi (for example with Basic auth on a reverse proxy); it has no authentication of its own for reading.

### Fixed

- Unsaved input was lost when the access token was renewed after 15 minutes, for example in the trip editor, when adding a trip by hand or in the export filters.
- A short outage, a server restart or an error of the reverse proxy no longer signs the user out of the web app.
- With several tabs open, renewing the session in one tab led to "session no longer valid" in the others.
- Signing out after more than 15 minutes of inactivity left the session open on the server and in the device list.
- Over plain HTTP every sign-in created a new device in the device list.
- After merging trips or adding one by hand, the details form still showed type, tags and odometer values of the previously selected trip and could save them to the new one.
- Driver list and type suggestions of a previously selected trip could appear on the current trip.
- Trip details were partly saved when the odometer value was invalid.
- Statistics: the current year can be selected before its first odometer reading; quickly switching vehicle or year no longer shows the values of the previous choice (also on the costs page).
- Archiving a vehicle did not show it in the archive until the page was reloaded.
- The map's source note was always in German, and a temporary map error stayed on screen.
