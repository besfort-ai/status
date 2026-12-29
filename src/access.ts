import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface AccessEnv {
  /** The team name in Cloudflare Zero Trust, without .cloudflareaccess.com. */
  ACCESS_TEAM?: string;
  /** The audience tag of the Access application in front of /checks. */
  ACCESS_AUD?: string;
  /** The one address that may sign in. */
  ACCESS_EMAIL?: string;
}

/** The keys of the team they were read for. They are kept until the settings name another team. */
let known: { issuer: string; keys: JWTVerifyGetKey } | undefined;

/** Whether the right person is signed in with Cloudflare Access. The Worker checks the signature itself. */
export async function signedIn(request: Request, env: AccessEnv): Promise<boolean> {
  const { ACCESS_TEAM: team, ACCESS_AUD: audience, ACCESS_EMAIL: email } = env;
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!team || !audience || !email || !token) return false;
  const issuer = `https://${team}.cloudflareaccess.com`;
  if (known?.issuer !== issuer) {
    known = { issuer, keys: createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)) };
  }
  try {
    const { payload } = await jwtVerify(token, known.keys, {
      issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp', 'email'],
    });
    return String(payload.email).toLowerCase() === email.toLowerCase();
  } catch {
    return false;
  }
}
