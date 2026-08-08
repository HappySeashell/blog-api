export interface Config {
  allowedOrigins: Set<string>;
  setupToken: string;
  ipHashSecret: string;
  turnstileSecret: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    allowedOrigins: new Set((env.ALLOWED_ORIGINS || 'http://127.0.0.1:4000,http://localhost:4000').split(',').map(value => value.trim()).filter(Boolean)),
    setupToken: env.MOMENTIDE_SETUP_TOKEN || '',
    ipHashSecret: env.MOMENTIDE_IP_HASH_SECRET || '',
    turnstileSecret: env.TURNSTILE_SECRET_KEY || ''
  };
}

