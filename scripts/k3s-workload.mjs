// Workload smoke test: nginx pod + ClusterIP service, then DNS lookup and
// HTTP fetch from a second pod (kube-proxy NAT + bridge + cluster DNS).
import { createKernel, directBackend, nodeFs, openDisk, createImageFromKwsparse } from "/work/unkernel/js/node.ts";
import { existsSync, rmSync, readFileSync } from "node:fs";

const dataImg = "/work/unkernel/vendor/build/evek-data.img";
if (process.env.EVE_KEEP_DATA !== "1" && existsSync(dataImg)) rmSync(dataImg);
if (!existsSync(dataImg)) {
  await createImageFromKwsparse(dataImg, readFileSync("/work/unkernel/vendor/build/disk/kwdata.kwsparse.gz"));
}

const vm = await createKernel({
  distro: "/work/unkernel/vendor/build/distro/alpine.erofs",
  cpus: Number(process.env.EVE_CPUS ?? 2),
  net: directBackend(),
  disks: [await openDisk(dataImg)],
});
await vm.mount("/work", nodeFs("/host/share"), { readOnly: true });

async function sh(cmd, log = true) {
  const r = await vm.exec("/usr/bin/sudo", ["/bin/sh", "-c", cmd], { pty: false });
  const out = await new Response(r.stdout).text();
  const err = await new Response(r.stderr).text();
  await r.exited;
  if (log) console.log("$ " + cmd + "\n" + (out + err).trim() + "\n");
  return out + err;
}

await sh("mkdir -p /data/rancher /var/lib/rancher && mount --bind /data/rancher /var/lib/rancher && echo ok", false);
await sh("cp /work/k3s /usr/local/bin/k3s && chmod +x /usr/local/bin/k3s", false);
await sh("nohup k3s server --flannel-backend=host-gw --disable=servicelb,traefik,metrics-server,local-storage --snapshotter=overlayfs --data-dir=/var/lib/rancher/k3s --kubelet-arg=fail-swap-on=false > /tmp/k3s.log 2>&1 & echo k3s started");

// wait for Ready + coredns
for (let i = 0; i < 12; i++) {
  await new Promise((r) => setTimeout(r, 20000));
  const pods = await sh("k3s kubectl get pods -n kube-system 2>&1", false);
  if (/coredns-[a-z0-9-]+\s+1\/1\s+Running/.test(pods)) { console.log(`cluster up after ~${(i + 1) * 20}s`); break; }
}

await sh("k3s kubectl run web --image=nginx:alpine --port=80 && k3s kubectl expose pod web --port=80 --name=web");
for (let i = 0; i < 10; i++) {
  await new Promise((r) => setTimeout(r, 15000));
  const s = await sh("k3s kubectl get pod web 2>&1", false);
  console.log(s.trim());
  if (/1\/1\s+Running/.test(s)) break;
}
await sh("k3s kubectl get svc web");
const t0 = Date.now();
await sh("k3s kubectl run client --image=busybox:1.36 --restart=Never --command -- sh -c 'nslookup web.default.svc.cluster.local 2>&1; echo ---; wget -qO- -T 20 http://web | head -4'");
let done = false;
for (let i = 0; i < 12; i++) {
  await new Promise((r) => setTimeout(r, 15000));
  const s = await sh("k3s kubectl get pod client 2>&1", false);
  if (/Completed|Error/.test(s)) { done = true; break; }
}
console.log(`client pod finished after ~${Math.round((Date.now() - t0) / 1000)}s`);
await sh("k3s kubectl logs client");
const logs = await sh("k3s kubectl logs client", false);
const pass = /Welcome to nginx|<title>/i.test(logs);
console.log(pass ? "WORKLOAD SMOKE TEST PASSED" : "WORKLOAD SMOKE TEST FAILED");
await sh("k3s kubectl get pods -A -o wide 2>&1", true);
process.exit(pass ? 0 : 1);
