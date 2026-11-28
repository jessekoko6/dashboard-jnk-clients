export { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";

// Navigate to Google sign-in. The server mints the state cookie, so this must
// not run during render.
export const startLogin = () => {
  window.location.href = "/api/auth/google";
};
