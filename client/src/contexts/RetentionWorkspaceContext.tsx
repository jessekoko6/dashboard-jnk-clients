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

type RetentionWorkspaceValue = {
  mode: DataMode;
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
  const mode: DataMode = "live";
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
    enabled: hasCurrentLiveAuth,
    retry: false,
  });

  const dashboardInput = useMemo<DashboardInput>(() => ({ mode }), [mode]);

  const hasLiveAccess =
    hasCurrentLiveAuth &&
    access.isSuccess &&
    access.data?.role !== "pending" &&
    Boolean(access.data);
  const dashboard = useQuery({
    queryKey: retentionKeys.dashboard(dashboardInput, authIdentity),
    queryFn: () => retentionApi.dashboard(dashboardInput),
    enabled: hasLiveAccess,
    retry: false,
  });

  const value = useMemo<RetentionWorkspaceValue>(
    () => ({
      mode,
      auth,
      authIdentity,
      access,
      dashboard,
      hasLiveAccess,
      isHeadCoach:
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
