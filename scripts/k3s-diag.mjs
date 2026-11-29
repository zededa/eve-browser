// Diagnose pods stuck in ContainerCreating: start k3s, wait, then dump
// pod events, containerd log, CNI config and image store.
import { createKernel, directBackend, nodeFs } from "/work/unkernel/js/node.ts";

const vm = await createKernel({
  distro: "/work/unkernel/vendor/build/distro/alpine.erofs",
  cpus: Number(process.env.EVE_CPUS ?? 2),
  net: directBackend(),
});
await vm.mount("/work", nodeFs("/host/share"), { readOnly: true });

async function sh(cmd) {
  const r = await vm.exec("/usr/bin/sudo", ["/bin/sh", "-c", cmd], { pty: false });
  const out = await new Response(r.stdout).text();
  const err = await new Response(r.stderr).text();
  await r.exited;
  console.log("$ " + cmd + "\n" + (out + err).trim() + "\n");
}

await sh("cp /work/k3s /usr/local/bin/k3s && chmod +x /usr/local/bin/k3s && echo ok");
await sh("nohup k3s server --flannel-backend=host-gw --disable=servicelb,traefik,metrics-server,local-storage --snapshotter=native --data-dir=/var/lib/rancher/k3s --kubelet-arg=fail-swap-on=false > /tmp/k3s.log 2>&1 & echo started");

// give the sandbox creation a few minutes to get stuck
for (let i = 0; i < 8; i++) {
  await new Promise((r) => setTimeout(r, 30000));
  const t = (i + 1) * 30;
  console.log(`===== t+${t}s`);
  await sh("k3s kubectl get pods -A 2>&1 | tail -4");
}

await sh("k3s kubectl describe pod -n kube-system -l k8s-app=kube-dns 2>&1 | sed -n '/Events:/,$p'");
await sh("tail -c 3000 /var/lib/rancher/k3s/agent/containerd/containerd.log 2>/dev/null || ls /var/lib/rancher/k3s/agent/containerd/");
await sh("ls /var/lib/rancher/k3s/agent/etc/cni/net.d/ 2>/dev/null && cat /var/lib/rancher/k3s/agent/etc/cni/net.d/* 2>/dev/null | head -40");
await sh("k3s ctr images ls 2>&1 | awk '{print $1, $4}' | head -10");
await sh("k3s crictl ps -a 2>&1 | head; k3s crictl pods 2>&1 | head");
await sh("ip addr show 2>&1 | grep -E 'cni|flannel|^[0-9]+:' ; ip route");
await sh("grep -iE 'error|fail' /tmp/k3s.log | grep -ivE 'ErrorHandler|no error' | tail -15");
process.exit(0);
