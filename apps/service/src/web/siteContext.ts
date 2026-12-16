import { createContext, useContext } from 'hono/jsx';

/** What pages may know about the community's portal; never the launch secret. */
export interface SitePortal {
  /** `PORTAL_NAME`, for example "Portal". */
  name: string;
  /** `PORTAL_URL`: where a member starts a launch. */
  url: string;
}

/** Null when this deployment has no portal (`PORTAL_ISSUER` unset): then no page mentions one. */
export const PortalContext = createContext<SitePortal | null>(null);

export const usePortal = (): SitePortal | null => useContext(PortalContext);
