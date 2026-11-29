# Controller seeds

A seed is what EVE reads from `/config`: the controller address and the
certificates it needs to onboard. The page copies the seed for the chosen
controller profile from `share/<dir>/`.

| Directory | Controller | In git |
|---|---|---|
| `eve-config-zedcloud/` | ZEDEDA orchestration service | yes: EVE's standard onboarding cert (the same one as `conf/` in [lf-edge/eve](https://github.com/lf-edge/eve)) and public CA roots |
| `eve-config/` | Adam (local lab) | no: generate it locally |
| `eve-config-orch/` | eve-orchestrator (local lab) | no: generate it locally |

The lab seeds hold onboarding private keys issued by your own controller
install, so they stay on your machine (both are gitignored).

## Adam (`share/eve-config/`)

1. Controller PKI: run `scripts/gen-adam-pki.sh` (see its header). It
   writes Adam's server/signing/encrypt certs and puts the CA into the
   seed as `root-certificate.pem` and `v2tlsbaseroot-certificates.pem`.
2. Onboarding cert, then register it with Adam (`adam admin onboard add --help`):

   ```bash
   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
     -subj /CN=evek-onboard -days 730 \
     -keyout share/eve-config/onboard.key.pem -out share/eve-config/onboard.cert.pem
   ```
3. Address: `printf 10.0.2.2:8080 > share/eve-config/server` (the guest
   reaches the relay host's loopback at 10.0.2.2).

## eve-orchestrator (`share/eve-config-orch/`)

Copy the onboarding cert and key and the CA bundle that your orchestrator
install generated (it creates its own CAs on first start) into
`onboard.cert.pem`, `onboard.key.pem`, `root-certificate.pem` and
`v2tlsbaseroot-certificates.pem`, then
`printf 10.0.2.2:8443 > share/eve-config-orch/server`.
