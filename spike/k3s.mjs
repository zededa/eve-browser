import { createKernel, fetchDistro, directBackend, nodeFs } from "unkernel";
const distro = await fetchDistro("alpine");
const vm = await createKernel({ distro, net: directBackend() });

await vm.mount("/work", nodeFs("./share"), { readOnly: true });
async function sh(cmd, log=true) {
  const r = await vm.exec("/usr/bin/sudo", ["/bin/sh", "-c", cmd], { pty: false });
  const out = await new Response(r.stdout).text();
  const err = await new Response(r.stderr).text();
  await r.exited;
  if (log) console.log("$ " + cmd + "\n" + out + err);
}
await sh("ip link add v0 type veth peer name v1 2>&1 && echo veth ok; ip link");
await sh("cp /work/k3s /usr/local/bin/k3s && chmod +x /usr/local/bin/k3s && ls -la /usr/local/bin/k3s");
const t0 = Date.now();
await sh("time k3s --version");
console.log("k3s --version took ms", Date.now()-t0);
await sh("mount -t tmpfs cgfake /sys/fs/cgroup && cd /sys/fs/cgroup && printf 'cpu cpuset memory pids\n' > cgroup.controllers && printf 'cpu cpuset memory pids\n' > cgroup.subtree_control && : > cgroup.procs && : > cgroup.threads && printf 'populated 1\nfrozen 0\n' > cgroup.events && printf 'max 100000\n' > cpu.max && printf 'max\n' > memory.max && printf '0\n' > memory.current && printf 'max\n' > pids.max && printf '0-0\n' > cpuset.cpus.effective && printf '0\n' > cpuset.mems.effective && cat cgroup.controllers");
await sh("nohup k3s server --kubelet-arg=cgroups-per-qos=false --kubelet-arg=enforce-node-allocatable= --kubelet-arg=fail-swap-on=false --flannel-backend=none --disable-kube-proxy --disable-network-policy --disable=coredns,servicelb,traefik,local-storage,metrics-server --snapshotter=native --data-dir=/var/lib/rancher/k3s > /tmp/k3s.log 2>&1 &  echo started");
for (let i=0;i<12;i++){ await new Promise(r=>setTimeout(r,30000)); await sh("echo ===== t+"+(i+1)*30+"s; tail -c 1500 /tmp/k3s.log; echo; k3s kubectl get nodes 2>&1 | tail -3; ps | grep -c containerd"); }
process.exit(0);
