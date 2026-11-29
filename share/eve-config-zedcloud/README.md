# zedcloud /config seed (no `server` file: the page writes it from the profile)

- onboard.cert.pem/.key.pem: EVE's standard onboarding pair
  (lf-edge/eve 17.14.0 conf/, CN 5d0767ee-0547-4569-b530-387e526f8cb9 =
  ZEDEDA's default onboarding key). NOTE: the certificate is long
  expired (2020) — zedcloud matches it by identity; verify at the first
  live test and swap for an account-issued onboarding cert if refused.
- root-certificate.pem: from the same conf/.
- v2tlsbaseroot-certificates.pem: the public CA store (zedcloud's TLS
  is publicly trusted; real installers ship a per-cluster bundle).
  Verify at the first live test.
