// Public boot script. It must not include secrets or a hosted-login config object.
export function publicPlatformConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    googleConfigured: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    passcodeConfigured: Boolean(env.DASHBOARD_TEAM_PASSCODE?.trim()),
  };
}

export function publicPlatformScript(env: NodeJS.ProcessEnv = process.env): string {
  const json = JSON.stringify(publicPlatformConfig(env)).replaceAll("<", "\\u003c");
  return `window.__JNK_CONFIG__=${json};`;
}
