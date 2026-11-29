// Step 2: k3s to Ready on the EVE kernel. Run inside the build container:
//   node /host/scripts/k3s-ready.mjs
// Boots Alpine on the fresh bundle (SMP, 2 CPUs), copies k3s from /host/share,
// starts k3s server with the network stack on (flannel host-gw over the
// bridge CNI, kube-proxy iptables, coredns), then polls for node Ready and
// coredns Running. No cgroup workaround kubelet args: the controllers exist.
import { createKernel, directBackend, nodeFs, openDisk, createImageFromKwsparse } from "/work/unkernel/js/node.ts";
import { existsSync, rmSync, readFileSync } from "node:fs";

// 4 GiB sparse ext4 data disk: the root overlay's upper and /var/lib/rancher
// live there instead of the ~1 GiB RAM rootfs (ENOSPC otherwise).
const dataImg = "/work/unkernel/vendor/build/evek-data.img";
if (process.env.EVE_KEEP_DATA !== "1" && existsSync(dataImg)) rmSync(dataImg);
if (!existsSync(dataImg)) {
  await createImageFromKwsparse(dataImg, readFileSync("/work/unkernel/vendor/build/disk/kwdata.kwsparse.gz"));
  console.log("data disk created:", dataImg);
}

const vm = await createKernel({
  distro: "/work/unkernel/vendor/build/distro/alpine.erofs",
  cpus: Number(process.env.EVE_CPUS ?? 2),
  net: directBackend(),
  disks: [await openDisk(dataImg)],
});
vm.mount && await vm.mount("/work", nodeFs("/host/share"), { readOnly: true });

async function sh(cmd, log = true) {
  const r = await vm.exec("/usr/bin/sudo", ["/bin/sh", "-c", cmd], { pty: false });
  const out = await new Response(r.stdout).text();
  const err = await new Response(r.stderr).text();
  await r.exited;
  if (log) console.log("$ " + cmd + "\n" + (out + err).trim());
  return out + err;
}

await sh("df -h / /data | tail -3; mkdir -p /data/rancher /var/lib/rancher && mount --bind /data/rancher /var/lib/rancher && echo rancher-on-ext4");
await sh("cp /work/k3s /usr/local/bin/k3s && chmod +x /usr/local/bin/k3s && k3s --version");
await sh("cat /sys/fs/cgroup/cgroup.controllers");
// cgroup delegation for the k3s cgroup driver under Alpine (no systemd)
await sh("echo '+cpu +cpuset +memory +pids' > /sys/fs/cgroup/cgroup.subtree_control; echo delegated");

const flags = [
  "server",
  "--flannel-backend=host-gw",
  "--disable=servicelb,traefik,metrics-server,local-storage",
  `--snapshotter=${process.env.EVE_SNAPSHOTTER ?? "overlayfs"}`,
  "--data-dir=/var/lib/rancher/k3s",
  "--kubelet-arg=fail-swap-on=false",
].join(" ");
await sh(`nohup k3s ${flags} > /tmp/k3s.log 2>&1 & echo k3s started`);

const t0 = Date.now();
const deadline = t0 + (Number(process.env.EVE_TIMEOUT_MIN ?? 12)) * 60000;
let ready = false;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 30000));
  const t = Math.round((Date.now() - t0) / 1000);
  console.log(`===== t+${t}s`);
  const nodes = await sh("k3s kubectl get nodes 2>&1 | tail -2", false);
  const pods = await sh("k3s kubectl get pods -A 2>&1 | tail -8", false);
  console.log(nodes.trim() + "\n" + pods.trim());
  if (/\bReady\b/.test(nodes) && !/NotReady/.test(nodes)) {
    ready = true;
    if (/coredns-[a-z0-9-]+\s+1\/1\s+Running/.test(pods)) {
      console.log(`\nNODE READY + COREDNS RUNNING after ${t}s`);
      break;
    }
    console.log("(node Ready, waiting for coredns)");
  } else {
    await sh("tail -c 1200 /tmp/k3s.log", true);
  }
}
if (!ready) {
  console.log("\nTIMEOUT: node never Ready; last log:");
  await sh("tail -c 4000 /tmp/k3s.log");
}
await sh("k3s kubectl get nodes -o wide 2>&1; k3s kubectl get pods -A 2>&1", true);
process.exit(ready ? 0 : 1);
