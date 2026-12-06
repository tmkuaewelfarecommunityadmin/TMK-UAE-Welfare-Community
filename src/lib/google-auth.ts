import { OAuth2Client } from 'google-auth-library';

export const GOOGLE_CLIENT_ID = (
  process.env.GOOGLE_CLIENT_ID ||
  process.env.VITE_GOOGLE_CLIENT_ID ||
  '187598253016-r6fd7vkljnh9k3564ia26h60lbf31bq3.apps.googleusercontent.com'
).trim();

const oauthClient = new OAuth2Client(GOOGLE_CLIENT_ID);

export interface VerifiedGoogleIdentity {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
  auth_time?: number;
  aud: string;
  iss: string;
}

export async function verifyGoogleIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
  if (!GOOGLE_CLIENT_ID) {
    throw new Error('GOOGLE_CLIENT_ID is not configured.');
  }
  const ticket = await oauthClient.verifyIdToken({
    idToken,
    audience: GOOGLE_CLIENT_ID,
  });
  const payload = ticket.getPayload();
  if (!payload || !payload.sub || !payload.email) {
    throw new Error('Invalid Google ID token payload.');
  }
  if (
    payload.iss !== 'https://accounts.google.com' &&
    payload.iss !== 'accounts.google.com'
  ) {
    throw new Error('Invalid Google token issuer.');
  }
  if (payload.aud !== GOOGLE_CLIENT_ID) {
    throw new Error('Google OAuth client audience mismatch.');
  }
  return {
    sub: payload.sub,
    email: payload.email,
    email_verified: payload.email_verified === true,
    name: payload.name,
    auth_time: typeof payload.iat === 'number' ? payload.iat : undefined,
    aud: String(payload.aud),
    iss: String(payload.iss),
  };
}
