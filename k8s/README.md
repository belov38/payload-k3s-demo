# Payload on k3s

Images are built by GitHub Actions and pushed to ghcr.io (`payload-k3s-demo` and `payload-k3s-demo-migrate`).

Auth: Traefik -> oauth2-proxy (Keycloak realm `demo`, client `payload`) -> Payload. Payload has no
password login; users are provisioned on first request from `X-Forwarded-User`/`X-Forwarded-Email`
(`src/auth/oauth2ProxyStrategy.ts`). The Keycloak client CR lives with the Keycloak manifests
(`youtube-2026/k8s/keycloak/43-oidc-client-payload.yaml`).

Generate OIDC secrets once (on the server):

```sh
CS=$(openssl rand -hex 32)
kubectl -n keycloak create secret generic payload-oidc-client --from-literal=client-secret=$CS \
  --dry-run=client -o yaml > /root/keycloak/44-oidc-client-payload-secret.yaml
kubectl -n payload create secret generic oauth2-proxy-payload \
  --from-literal=client-id=payload --from-literal=client-secret=$CS \
  --from-literal=cookie-secret=$(openssl rand -base64 32 | tr -- '+/' '-_') \
  --dry-run=client -o yaml > /root/payload/36-oauth2-proxy-secret.yaml
chmod 600 /root/keycloak/44-oidc-client-payload-secret.yaml /root/payload/36-oauth2-proxy-secret.yaml
```

First deploy:

```sh
kubectl apply -f k8s/00-namespace.yaml -f k8s/10-cnpg-cluster.yaml
cp k8s/20-secret.example.yaml k8s/20-secret.yaml   # set PAYLOAD_SECRET, file is git-ignored
kubectl apply -f k8s/20-secret.yaml
kubectl -n payload wait --for=condition=Ready cluster/payload-db --timeout=300s
kubectl apply -f k8s/30-migrate-job.yaml
kubectl -n payload wait --for=condition=complete job/payload-migrate --timeout=300s
kubectl apply -f k8s/35-oauth2-proxy.yaml -f k8s/36-oauth2-proxy-secret.yaml
kubectl apply -f k8s/40-app.yaml -f k8s/50-ingress.yaml
```

Release: bump the image tags in `30-migrate-job.yaml` and `40-app.yaml`, then

```sh
kubectl replace --force -f k8s/30-migrate-job.yaml
kubectl -n payload wait --for=condition=complete job/payload-migrate --timeout=300s
kubectl apply -f k8s/40-app.yaml
```

Adding a schema change: edit collections, run `pnpm payload migrate:create <name>` locally, commit `src/migrations/`.

URL: https://payload.k3s.belov.ai/admin
