export function mapUser(row) {
  return {
    id: row.id,
    email: row.email,
    loginName: row.username ?? null,
    username: row.username ?? null,
    displayName: row.display_name ?? null,
    role: row.role,
    status: row.status,
    locale: row.locale || "de",
    timezone: row.timezone || "Europe/Berlin",
    themeMode: row.theme_mode || "system",
    totpEnabled: Boolean(row.totp_enabled),
    forcePasswordChange: Boolean(row.force_password_change),
    // null = Einrichtungsassistent beim nächsten Login anzeigen
    onboardingCompleted: Boolean(row.onboarding_completed_at),
    lastLoginAt: row.last_login_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapDevice(row) {
  return {
    deviceId: row.external_id || row.id,
    id: row.id,
    deviceName: row.device_name ?? null,
    deviceType: row.device_type ?? null,
    platform: row.platform ?? null,
    appVersion: row.app_version ?? null,
    lastUsedAt: row.last_seen_at || row.created_at,
    lastSeenAt: row.last_seen_at ?? null,
    createdAt: row.created_at,
    revokedAt: row.revoked_at ?? null,
    isCurrent: Boolean(row.is_current),
  };
}

export function mapVehicle(row) {
  return {
    id: row.id,
    name: row.name,
    manufacturer: row.manufacturer ?? null,
    model: row.model ?? null,
    licensePlate: row.license_plate ?? null,
    vin: row.vin ?? null,
    odometerKm:
      row.odometer_meters === null || row.odometer_meters === undefined
        ? null
        : Number(row.odometer_meters) / 1000,
    color: row.color ?? null,
    notes: row.notes ?? null,
    bluetoothMac: row.bluetooth_identifier ?? null,
    isDefault: Boolean(row.is_default),
    // Antriebsart: petrol|diesel|electric|plugin_hybrid|gas, null = nicht festgelegt
    fuelType: row.fuel_type ?? null,
    // Nur bei plugin_hybrid: Kraftstoff des Verbrenners (petrol|diesel|gas)
    secondaryFuelType: row.secondary_fuel_type ?? null,
    acquisitionType: row.acquisition_type || (row.is_leased ? "leasing" : "owned"),
    isLeased: (row.acquisition_type || (row.is_leased ? "leasing" : "owned")) === "leasing",
    leaseStartDate: row.lease_start_date ?? null,
    leaseEndDate: row.lease_end_date ?? null,
    leaseIncludedKm: row.lease_included_km == null ? null : Number(row.lease_included_km),
    leaseExcessToleranceKm: row.lease_excess_tolerance_km == null ? null : Number(row.lease_excess_tolerance_km),
    leaseShortfallToleranceKm: row.lease_shortfall_tolerance_km == null ? null : Number(row.lease_shortfall_tolerance_km),
    leaseExcessRateEur: row.lease_excess_rate_eur == null ? null : Number(row.lease_excess_rate_eur),
    leaseShortfallRateEur: row.lease_shortfall_rate_eur == null ? null : Number(row.lease_shortfall_rate_eur),
    // Kilometergeld des Arbeitgebers (€/km), Standard für neue Dienstfahrten
    businessReimbursementRateEur: row.business_reimbursement_rate_eur == null ? null : Number(row.business_reimbursement_rate_eur),
    isOwner: row.is_owner === undefined ? true : Boolean(row.is_owner),
    accessType: row.access_type ?? (row.is_owner === false ? "shared" : "owner"),
    owner: row.owner_display_name || row.owner_username
      ? {
          displayName: row.owner_display_name ?? null,
          username: row.owner_username ?? null,
        }
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deregisteredAt: row.deregistered_at ?? null,
    isDeregistered: Boolean(row.deregistered_at),
  };
}

export function mapTag(row) {
  return {
    id: row.id,
    name: row.name,
    color: row.color ?? null,
    createdAt: row.created_at ?? undefined,
    updatedAt: row.updated_at ?? undefined,
  };
}

export function mapTrackPoint(row) {
  return {
    id: row.id ?? null,
    tripId: row.trip_id ?? null,
    sequenceNumber:
      row.sequence_number === undefined || row.sequence_number === null
        ? undefined
        : Number(row.sequence_number),
    lat: Number(row.lat),
    lon: Number(row.lon),
    altitude:
      row.altitude_meters === null || row.altitude_meters === undefined
        ? null
        : Number(row.altitude_meters),
    accuracy:
      row.accuracy_meters === null || row.accuracy_meters === undefined
        ? null
        : Number(row.accuracy_meters),
    speed:
      row.speed_mps === null || row.speed_mps === undefined
        ? null
        : Number(row.speed_mps),
    bearing:
      row.bearing_degrees === null || row.bearing_degrees === undefined
        ? null
        : Number(row.bearing_degrees),
    recordedAt: row.recorded_at,
    // gps = gemessen, manual = im Editor gesetzt, routed = vom Routing-Dienst erzeugt
    source: row.point_source ?? "gps",
  };
}

// Erstattung nur für Dienstfahrten; der Satz bleibt sonst gespeichert, zählt aber nicht.
function tripReimbursementEur(row) {
  if (row.type !== "business" || row.reimbursement_rate_eur == null || row.distance_meters == null) {
    return null;
  }
  return Math.round(Number(row.distance_meters) / 1000 * Number(row.reimbursement_rate_eur) * 100) / 100;
}

function mapVehicleData(data) {
  if (!data) return null;
  return {
    source: data.source,
    startBatteryPercent: data.start_battery_percent,
    endBatteryPercent: data.end_battery_percent,
    startFuelPercent: data.start_fuel_percent,
    endFuelPercent: data.end_fuel_percent,
    startRangeKm: data.start_range_km,
    endRangeKm: data.end_range_km,
    energyKwh: data.energy_kwh == null ? null : Number(data.energy_kwh),
    speedAvgKmh: data.speed_avg_kmh == null ? null : Number(data.speed_avg_kmh),
    speedMaxKmh: data.speed_max_kmh == null ? null : Number(data.speed_max_kmh),
    outsideTempC: data.outside_temp_c == null ? null : Number(data.outside_temp_c),
    startPlace: mapPlace(data.start_address, data.start_lat, data.start_lon, data.start_place_at),
    endPlace: mapPlace(data.end_address, data.end_lat, data.end_lon, data.end_place_at),
    placesAppliedAt: data.places_applied_at ?? null,
    updatedAt: data.updated_at,
  };
}

function mapPlace(address, lat, lon, at) {
  return address ? { address, lat: lat ?? null, lon: lon ?? null, reportedAt: at ?? null } : null;
}

export function mapTrip(row) {
  const tags = Array.isArray(row.tags) ? row.tags : [];

  return {
    id: row.id,
    vehicleId: row.vehicle_id,
    vehicleName: row.vehicle_name ?? undefined,
    vehicle: row.vehicle_id
      ? {
          id: row.vehicle_id,
          name: row.vehicle_name ?? null,
          manufacturer:
            row.vehicle_manufacturer ?? null,
          model:
            row.vehicle_model ?? null,
          licensePlate:
            row.vehicle_license_plate ?? null,
          color:
            row.vehicle_color ?? null,
          businessReimbursementRateEur:
            row.vehicle_business_reimbursement_rate_eur == null
              ? null
              : Number(row.vehicle_business_reimbursement_rate_eur),
        }
      : null,
    category: row.type,
    type: row.type,
    specialCategory: row.special_category ?? null,
    status: row.status,
    // Fahrt-ID des aufzeichnenden Geräts (nur bei Fahrten aus der App)
    clientTripId: row.client_trip_id ?? null,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? null,
    // IANA zone of the trip (DST-aware); falls back to the user's time zone
    startTimeZone: row.start_timezone ?? row.user_timezone ?? null,
    endTimeZone: row.end_timezone ?? row.start_timezone ?? row.user_timezone ?? null,
    timeZoneSource: row.start_timezone ? "trip" : (row.user_timezone ? "user" : null),
    startAddress: row.start_address ?? null,
    endAddress: row.end_address ?? null,
    startLat:
      row.start_lat === null || row.start_lat === undefined
        ? null
        : Number(row.start_lat),
    startLon:
      row.start_lon === null || row.start_lon === undefined
        ? null
        : Number(row.start_lon),
    endLat:
      row.end_lat === null || row.end_lat === undefined
        ? null
        : Number(row.end_lat),
    endLon:
      row.end_lon === null || row.end_lon === undefined
        ? null
        : Number(row.end_lon),
    purpose: row.purpose ?? null,
    contact: row.contact ?? null,
    notes: row.notes ?? null,
    distanceKm:
      row.distance_meters === null || row.distance_meters === undefined
        ? null
        : Number(row.distance_meters) / 1000,
    distanceMeters:
      row.distance_meters === null || row.distance_meters === undefined
        ? null
        : Number(row.distance_meters),
    durationSeconds:
      row.duration_seconds === null || row.duration_seconds === undefined
        ? null
        : Number(row.duration_seconds),
    startOdometerKm:
      row.start_odometer_meters == null ? null : Number(row.start_odometer_meters) / 1000,
    endOdometerKm:
      row.end_odometer_meters == null ? null : Number(row.end_odometer_meters) / 1000,
    reimbursementRateEur:
      row.reimbursement_rate_eur == null ? null : Number(row.reimbursement_rate_eur),
    reimbursementEur: tripReimbursementEur(row),
    source: row.source ?? undefined,
    reconciliationStatus: row.reconciliation_status ?? "canonical",
    canonicalTripId: row.canonical_trip_id ?? null,
    reconciliationMetadata: row.reconciliation_metadata ?? {},
    mapMatching: row.map_matching
      ? {
          status: row.map_matching.status,
          provider: row.map_matching.provider,
          matchedAt: row.map_matching.matched_at,
          rawDistanceMeters: row.map_matching.raw_distance_meters == null ? null : Number(row.map_matching.raw_distance_meters),
          matchedDistanceMeters: row.map_matching.matched_distance_meters == null ? null : Number(row.map_matching.matched_distance_meters),
          message: row.map_matching.message ?? null,
        }
      : null,
    version: row.version === undefined ? undefined : Number(row.version),
    vehicleData: mapVehicleData(row.vehicle_data),
    tags,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
