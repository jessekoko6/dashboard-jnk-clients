import { useAuth } from "@/_core/hooks/useAuth";
import {
  isLiveRetentionQueryKey,
  retentionApi,
  retentionKeys,
  type DashboardInput,
} from "@/lib/retention-api";
import type { AccessInfo, DashboardData, DataMode } from "@shared/retention";
import {
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

type DemoView = "head" | "coach";

type RetentionWorkspaceValue = {
  mode: DataMode;
  setMode: (mode: DataMode) => void;
  demoView: DemoView;
  setDemoView: (view: DemoView) => void;
  demoCoachId: string | undefined;
  setDemoCoachId: (coachId: string | undefined) => void;
  auth: ReturnType<typeof useAuth>;
  authIdentity: string | null;
  access: UseQueryResult<AccessInfo, Error>;
  dashboard: UseQueryResult<DashboardData, Error>;
  hasLiveAccess: boolean;
  isHeadCoach: boolean;
  refreshWorkspace: () => Promise<void>;
};

const RetentionWorkspaceContext = createContext<RetentionWorkspaceValue | null>(
  null
);

function authenticatedIdentity(user: unknown) {
  if (typeof user !== "object" || user === null) return null;

  const candidate = user as Record<string, unknown>;
  for (const field of ["id", "openId", "email"] as const) {
    const value = candidate[field];
    if (typeof value === "string" && value) return `${field}:${value}`;
    if (typeof value === "number") return `${field}:${value}`;
  }

  return null;
}

export function RetentionWorkspaceProvider({
  children,
}: {
  children: ReactNode;
}) {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<DataMode>("demo");
  const [demoView, setDemoView] = useState<DemoView>("head");
  const [demoCoachId, setDemoCoachId] = useState<string>();
  const authIdentity = useMemo(() => authenticatedIdentity(auth.user), [auth.user]);
  const [settledAuthIdentity, setSettledAuthIdentity] = useState(authIdentity);
  const isAuthIdentityTransition = settledAuthIdentity !== authIdentity;
  const hasCurrentLiveAuth =
    auth.isAuthenticated &&
    !auth.loading &&
    Boolean(authIdentity) &&
    !isAuthIdentityTransition;

  useEffect(() => {
    if (!isAuthIdentityTransition) return;

    queryClient.removeQueries({
      predicate: query => isLiveRetentionQueryKey(query.queryKey),
    });
    setSettledAuthIdentity(authIdentity);
  }, [authIdentity, isAuthIdentityTransition, queryClient]);

  const access = useQuery({
    queryKey: retentionKeys.access(authIdentity),
    queryFn: retentionApi.access,
    enabled: mode === "live" && hasCurrentLiveAuth,
    retry: false,
  });

  const dashboardInput = useMemo<DashboardInput>(() => {
    if (mode === "live") return { mode };
    return {
      mode,
      view: demoView,
      ...(demoView === "coach" && demoCoachId ? { coachId: demoCoachId } : {}),
    };
  }, [demoCoachId, demoView, mode]);

  const hasLiveAccess =
    mode === "live" &&
    hasCurrentLiveAuth &&
    access.isSuccess &&
    access.data?.role !== "pending" &&
    Boolean(access.data);
  const dashboard = useQuery({
    queryKey: retentionKeys.dashboard(dashboardInput, authIdentity),
    queryFn: () => retentionApi.dashboard(dashboardInput),
    enabled: mode === "demo" || hasLiveAccess,
    retry: false,
  });

  const value = useMemo<RetentionWorkspaceValue>(
    () => ({
      mode,
      setMode,
      demoView,
      setDemoView,
      demoCoachId,
      setDemoCoachId,
      auth,
      authIdentity,
      access,
      dashboard,
      hasLiveAccess,
      isHeadCoach:
        mode === "live" &&
        hasCurrentLiveAuth &&
        access.isSuccess &&
        access.data?.role === "head_coach",
      refreshWorkspace: async () => {
        await queryClient.invalidateQueries({ queryKey: ["retention"] });
      },
    }),
    [
      access,
      auth,
      authIdentity,
      dashboard,
      demoCoachId,
      demoView,
      hasCurrentLiveAuth,
      hasLiveAccess,
      mode,
      queryClient,
    ]
  );

  return (
    <RetentionWorkspaceContext.Provider value={value}>
      {children}
    </RetentionWorkspaceContext.Provider>
  );
}

export function useRetentionWorkspace() {
  const value = useContext(RetentionWorkspaceContext);
  if (!value)
    throw new Error(
      "useRetentionWorkspace must be used within RetentionWorkspaceProvider"
    );
  return value;
}
