export { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";

export const LOGIN_PATH = "/login";

// Send people to the team sign-in page. Google remains available there as a fallback.
export const startLogin = () => {
  window.location.href = LOGIN_PATH;
};

export const startGoogleLogin = () => {
  window.location.href = "/api/auth/google";
};
