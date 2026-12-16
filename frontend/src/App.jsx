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
import SetupWizard from "./pages/SetupWizard.jsx";
import OnboardingWizard from "./pages/OnboardingWizard.jsx";
import AppShell from "./components/AppShell.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import TripEditor from "./pages/TripEditor.jsx";
import Trips from "./pages/Trips.jsx";

function LegacyTripRedirect() {
  const { id } = useParams();
  return <Navigate to={`/trip-editor/${encodeURIComponent(id)}`} replace />;
}
import Compliance from "./pages/Compliance.jsx";
import Costs from "./pages/Costs.jsx";
import { useFeatures } from "./lib/features.jsx";
import LoginPage from "./pages/LoginPage.jsx";
import PasswordResetPage from "./pages/PasswordResetPage.jsx";
import ExportPage from "./pages/Export.jsx";
import ProfileSettings from "./pages/ProfileSettings.jsx";
import Settings from "./pages/Settings.jsx";
import Statistics from "./pages/Statistics.jsx";
import MonthlyReport from "./pages/MonthlyReport.jsx";
import Vehicles from "./pages/Vehicles.jsx";
import ShareInvitation from "./pages/ShareInvitation.jsx";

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
  );
}
