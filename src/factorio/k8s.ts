import * as k8s from '@kubernetes/client-node'

export type KubeClients = {
  objects: k8s.KubernetesObjectApi
  apps: k8s.AppsV1Api
  core: k8s.CoreV1Api
}

let cached: KubeClients | null = null

// In-cluster ServiceAccount when deployed; local kubeconfig during development.
export function getKubeClients(): KubeClients {
  if (!cached) {
    const kc = new k8s.KubeConfig()
    kc.loadFromDefault()
    cached = {
      objects: k8s.KubernetesObjectApi.makeApiClient(kc),
      apps: kc.makeApiClient(k8s.AppsV1Api),
      core: kc.makeApiClient(k8s.CoreV1Api),
    }
  }
  return cached
}
