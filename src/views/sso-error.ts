/** Login screen messages for the `sso_error` code the SSO callback redirects back with. */
const SSO_ERROR_MESSAGES: Record<string, string> = {
  state: 'Your SSO sign-in session expired or was started in another tab. Please try "Sign in with SSO" again.',
  denied: 'Sign-in was canceled or denied by the IdP.',
  config: 'SSO is disabled or missing required configuration. Please contact your space admin.',
  token: 'Could not receive a token from the IdP. Please try again later or contact your space admin.',
  id_token:
    'Could not verify the ID token received from the IdP. Please ask your space admin to check the SSO settings (Issuer and Client ID).',
  email: 'The IdP did not return a verified email address.',
  account: 'There is no active Tasklog account for this email address. Please ask your space admin to add an account.',
};

export function ssoErrorNotice(search: string): string {
  const code = new URLSearchParams(search).get('sso_error');
  return code ? (SSO_ERROR_MESSAGES[code] ?? SSO_ERROR_MESSAGES.token) : '';
}
