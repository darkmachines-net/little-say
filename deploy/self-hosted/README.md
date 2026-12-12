# Legacy self-hosted deployment

The [GCP deployment](../gcp/README.md) handles hosted releases. The shared release toolkit does not call the homelab webhook. Keep the existing protections and credentials on `self-hosted-testing` isolated from Development and Release.

The private service accepts an empty authenticated `POST /deploy/little-say`. Only HTTP 200 with `{"service":"little-say","status":"succeeded","healthy":true}` confirms service health. The service pulls its configured image, recreates the existing service and checks Docker health. It accepts no arbitrary commands or Compose paths. The response proves health, not an exact image digest.

| Environment variable | Existing value contract |
| --- | --- |
| `DEPLOY_HOST` | Private IPv4 of the HTTPS endpoint |
| `DEPLOY_URL` | `https://deployer.darkmachines.net/deploy/little-say` |
| `DEPLOY_WG_ADDRESS` | Little Say runner IPv4 without CIDR suffix |
| `DEPLOY_WG_PUBLIC_KEY` | WireGuard server public key |

| Environment secret | Existing value contract |
| --- | --- |
| `DEPLOY_WG_ENDPOINT` | Reachable VPN host and UDP port |
| `DEPLOY_WG_PRIVATE_KEY` | Little Say runner peer private key |
| `DEPLOY_TOKEN` | Little Say's scoped deployment token |

Keep the Little Say peer, address and token separate from other repositories.

A timeout can leave the homelab operation running. Check service health and the deployer logs before retrying.
