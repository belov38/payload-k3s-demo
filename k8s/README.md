# Payload on k3s

Images are built by GitHub Actions and pushed to ghcr.io (`payload-k3s-demo` and `payload-k3s-demo-migrate`).

First deploy:

```sh
kubectl apply -f k8s/00-namespace.yaml -f k8s/10-cnpg-cluster.yaml
cp k8s/20-secret.example.yaml k8s/20-secret.yaml   # set PAYLOAD_SECRET, file is git-ignored
kubectl apply -f k8s/20-secret.yaml
kubectl -n payload wait --for=condition=Ready cluster/payload-db --timeout=300s
kubectl apply -f k8s/30-migrate-job.yaml
kubectl -n payload wait --for=condition=complete job/payload-migrate --timeout=300s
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
