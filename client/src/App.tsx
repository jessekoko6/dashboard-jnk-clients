import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RetentionShell } from "@/components/RetentionShell";
import { RetentionWorkspaceProvider } from "@/contexts/RetentionWorkspaceContext";
import ActionQueuePage from "@/pages/ActionQueue";
import PulsePage from "@/pages/Pulse";
import CaseDetailPage from "@/pages/CaseDetail";
import FollowUpsPage from "@/pages/FollowUps";
import InsightsPage from "@/pages/Insights";
import MessagesPage from "@/pages/Messages";
import NotFound from "@/pages/NotFound";
import LoginPage from "@/pages/Login";
import ReportsPage from "@/pages/Reports";
import SettingsPage from "@/pages/Settings";
import { Route, Switch } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";

function CareRouter() {
  return (
    <RetentionShell>
      <Switch>
        <Route path="/" component={PulsePage} />
        <Route path="/queue" component={ActionQueuePage} />
        <Route path="/clients/:id" component={CaseDetailPage} />
        <Route path="/follow-ups" component={FollowUpsPage} />
        <Route path="/insights" component={InsightsPage} />
        <Route path="/messages" component={MessagesPage} />
        <Route path="/reports" component={ReportsPage} />
        <Route path="/settings" component={SettingsPage} />
        <Route path="/404" component={NotFound} />
        <Route component={NotFound} />
      </Switch>
    </RetentionShell>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light">
        <TooltipProvider>
          <Toaster position="bottom-right" />
          <Switch>
            <Route path="/login" component={LoginPage} />
            <Route>
              <RetentionWorkspaceProvider>
                <CareRouter />
              </RetentionWorkspaceProvider>
            </Route>
          </Switch>
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
