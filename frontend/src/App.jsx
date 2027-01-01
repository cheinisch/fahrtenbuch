import { Suspense } from "react";
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useParams,
} from "react-router-dom";

import AdminRoute from "./auth/AdminRoute.jsx";
import { useAuth } from "./auth/AuthProvider.jsx";
import ProtectedRoute from "./auth/ProtectedRoute.jsx";
import OnboardingGate from "./auth/OnboardingGate.jsx";
import AppShell from "./components/AppShell.jsx";
import { useFeatures } from "./lib/features.jsx";
import { lazyPage } from "./lib/lazyPage.js";
import LoginPage from "./pages/LoginPage.jsx";

// Seiten erst beim Öffnen laden; vor allem die Karte (MapLibre) ist groß
const SetupWizard = lazyPage(() => import("./pages/SetupWizard.jsx"));
const OnboardingWizard = lazyPage(() => import("./pages/OnboardingWizard.jsx"));
const Dashboard = lazyPage(() => import("./pages/Dashboard.jsx"));
const TripEditor = lazyPage(() => import("./pages/TripEditor.jsx"));
const Trips = lazyPage(() => import("./pages/Trips.jsx"));
const Compliance = lazyPage(() => import("./pages/Compliance.jsx"));
const Costs = lazyPage(() => import("./pages/Costs.jsx"));
const PasswordResetPage = lazyPage(() => import("./pages/PasswordResetPage.jsx"));
const ExportPage = lazyPage(() => import("./pages/Export.jsx"));
const ProfileSettings = lazyPage(() => import("./pages/ProfileSettings.jsx"));
const Settings = lazyPage(() => import("./pages/Settings.jsx"));
const Statistics = lazyPage(() => import("./pages/Statistics.jsx"));
const MonthlyReport = lazyPage(() => import("./pages/MonthlyReport.jsx"));
const Vehicles = lazyPage(() => import("./pages/Vehicles.jsx"));
const ShareInvitation = lazyPage(() => import("./pages/ShareInvitation.jsx"));

function LegacyTripRedirect() {
  const { id } = useParams();
  return <Navigate to={`/trip-editor/${encodeURIComponent(id)}`} replace />;
}

function LoginRoute() {
  const { isAuthenticated, loading } = useAuth();
  const location = useLocation();
  const returnTo = typeof location.state?.from === "string" && location.state.from.startsWith("/")
    ? location.state.from
    : "/";

  if (loading) {
    return null;
  }

  if (isAuthenticated) {
    return <Navigate to={returnTo} replace />;
  }

  return <LoginPage />;
}

// Seiten deaktivierter Funktionen: warten, bis die Flags geladen sind, dann ggf. zum Dashboard
function FeatureRoute({ feature, children }) {
  const { loaded, features } = useFeatures();
  if (!loaded) return null;
  return features[feature] ? children : <Navigate to="/" replace />;
}

export default function App() {
  return (
    <Suspense fallback={null}>
    <Routes>
      <Route
        path="/login"
        element={<LoginRoute />}
      />

      <Route
        path="/password-reset"
        element={<PasswordResetPage />}
      />

      <Route element={<ProtectedRoute />}>
        {/* Einrichtungsassistenten: eigenes Vollbild-Layout ohne App-Navigation */}
        <Route path="/setup" element={<SetupWizard />} />
        <Route path="/welcome" element={<OnboardingWizard />} />

        <Route element={<OnboardingGate />}>
        <Route element={<AppShell />}>
          <Route
            index
            element={<Dashboard />}
          />

          <Route
            path="/trip-editor/:id"
            element={<TripEditor />}
          />
          <Route path="/trips" element={<Trips />} />
          {/* Frühere Adresse der Routenkorrektur */}
          <Route
            path="/trip/:id"
            element={<LegacyTripRedirect />}
          />

          <Route
            path="/vehicles"
            element={<Vehicles />}
          />
          <Route
            path="/costs"
            element={<FeatureRoute feature="expenses"><Costs /></FeatureRoute>}
          />
          <Route
            path="/share-invitation"
            element={<ShareInvitation />}
          />

          <Route
            path="/statistics"
            element={<Statistics />}
          />

          <Route
            path="/reports/monthly"
            element={<MonthlyReport />}
          />

          <Route
            path="/export"
            element={<ExportPage />}
          />

          <Route
            path="/compliance"
            element={<Compliance />}
          />

          <Route
            path="/profilesettings"
            element={<ProfileSettings />}
          />

          <Route element={<AdminRoute />}>
            <Route
              path="/settings"
              element={<Settings />}
            />
          </Route>
        </Route>
        </Route>
      </Route>

      <Route
        path="*"
        element={<Navigate to="/" replace />}
      />
    </Routes>
    </Suspense>
  );
}
