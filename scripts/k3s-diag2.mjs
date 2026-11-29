// Diagnose CreateContainerError + coredns CrashLoopBackOff.
import { createKernel, directBackend, nodeFs, openDisk, createImageFromKwsparse } from "/work/unkernel/js/node.ts";
import { existsSync, rmSync, readFileSync } from "node:fs";

const dataImg = "/work/unkernel/vendor/build/evek-diag.img";
if (existsSync(dataImg)) rmSync(dataImg);
await createImageFromKwsparse(dataImg, readFileSync("/work/unkernel/vendor/build/disk/kwdata.kwsparse.gz"));

const vm = await createKernel({
  distro: "/work/unkernel/vendor/build/distro/alpine.erofs",
  cpus: Number(process.env.EVE_CPUS ?? 2),
  net: directBackend(),
  disks: [await openDisk(dataImg)],
});
await vm.mount("/work", nodeFs("/host/share"), { readOnly: true });

async function sh(cmd) {
  const r = await vm.exec("/usr/bin/sudo", ["/bin/sh", "-c", cmd], { pty: false });
  const out = await new Response(r.stdout).text();
  const err = await new Response(r.stderr).text();
  await r.exited;
  console.log("$ " + cmd + "\n" + (out + err).trim() + "\n");
}

await sh("mkdir -p /data/rancher /var/lib/rancher && mount --bind /data/rancher /var/lib/rancher && echo rancher-on-ext4");
await sh("cp /work/k3s /usr/local/bin/k3s && chmod +x /usr/local/bin/k3s && echo ok");
await sh("nohup k3s server --flannel-backend=host-gw --disable=servicelb,traefik,metrics-server,local-storage --snapshotter=overlayfs --data-dir=/var/lib/rancher/k3s --kubelet-arg=fail-swap-on=false > /tmp/k3s.log 2>&1 & echo started");

// wait until the coredns container has attempted a few starts
for (let i = 0; i < 12; i++) {
  await new Promise((r) => setTimeout(r, 30000));
  console.log(`===== t+${(i + 1) * 30}s`);
  await sh("k3s kubectl get pods -A 2>&1 | tail -3");
  const r = await vm.exec("/usr/bin/sudo", ["/bin/sh", "-c", "k3s kubectl get pods -n kube-system 2>/dev/null | grep -cE 'CrashLoopBackOff|Error|Running'"], { pty: false });
  const n = (await new Response(r.stdout).text()).trim();
  await r.exited;
  if (Number(n) >= 2) break;
}

await sh("k3s kubectl describe pod -n kube-system -l k8s-app=kube-dns 2>&1 | sed -n '/Events:/,$p' | head -25");
await sh("k3s kubectl logs -n kube-system -l k8s-app=kube-dns --previous --tail=30 2>&1 || k3s kubectl logs -n kube-system -l k8s-app=kube-dns --tail=30 2>&1");
await sh("k3s kubectl describe pod -n kube-system -l 'batch.kubernetes.io/job-name' 2>&1 | sed -n '/Events:/,$p' | head -25");
await sh("k3s crictl ps -a 2>&1");
await sh("for c in $(k3s crictl ps -a -q 2>/dev/null | head -3); do echo \"--- logs $c\"; k3s crictl logs --tail 20 $c 2>&1; echo \"--- inspect $c\"; k3s crictl inspect $c 2>/dev/null | grep -E '\"exitCode\"|\"reason\"|\"message\"' | head -5; done");
await sh("tail -c 2500 /var/lib/rancher/k3s/agent/containerd/containerd.log");
await sh("dmesg | tail -20");
process.exit(0);
