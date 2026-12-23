import { defineHandler } from 'void';
import { randomHex } from '#server/auth.ts';
import { apiContext } from '#server/context.ts';
import { error } from '#server/http.ts';
import { loadReadySso, pkceChallenge, ssoFlowCookie } from '#server/sso.ts';

// OpenID Connect authorization code flow with PKCE: GET /api/auth/sso/login sends the browser to the identity provider.
export const GET = defineHandler(async (c) => {
  const { env, url } = apiContext(c);
  const sso = await loadReadySso(env.DB);
  if (!sso) {
    return error(
      'SSO is not enabled or its configuration is incomplete. Please check Single Sign-On in Organization settings.',
      503,
      'SSO_NOT_CONFIGURED'
    );
  }
  const flow = { state: randomHex(16), nonce: randomHex(16), verifier: randomHex(32) };
  const authUrl = new URL(sso.sso_login_url);
  authUrl.searchParams.set('client_id', sso.sso_client_id);
  authUrl.searchParams.set('redirect_uri', `${url.origin}/api/auth/sso/callback`);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', 'openid email profile');
  authUrl.searchParams.set('state', flow.state);
  authUrl.searchParams.set('nonce', flow.nonce);
  authUrl.searchParams.set('code_challenge', await pkceChallenge(flow.verifier));
  authUrl.searchParams.set('code_challenge_method', 'S256');
  return new Response(null, { status: 302, headers: { Location: authUrl.toString(), 'Set-Cookie': ssoFlowCookie(flow) } });
});
