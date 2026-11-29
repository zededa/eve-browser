import { createKernel, fetchDistro, directBackend } from "unkernel";
const distro = await fetchDistro("alpine");
const vm = await createKernel({ distro, net: directBackend() });
async function sh(cmd) {
  const r = await vm.exec("/usr/bin/sudo", ["/bin/sh", "-c", cmd], { pty: false });
  const out = await new Response(r.stdout).text();
  const err = await new Response(r.stderr).text();
  await r.exited;
  console.log("$ " + cmd + "\n" + out + err);
}
await sh("id; unshare -n -p -m -f sh -c 'echo ns ok; ip link | head -2' 2>&1; unshare -U -r sh -c 'echo userns ok' 2>&1");
await sh("ip link add veth0 type veth peer name veth1 2>&1 && echo veth ok; ip link add br0 type bridge 2>&1 && echo bridge ok; ip link add vx0 type vxlan id 1 2>&1 && echo vxlan ok");
await sh("echo +pids > /sys/fs/cgroup/cgroup.subtree_control 2>&1; cat /sys/fs/cgroup/cgroup.controllers; mkdir /sys/fs/cgroup/t && echo cg ok");
await sh("mkdir -p /tmp/l /tmp/u /tmp/w /tmp/m && mount -t overlay overlay -olowerdir=/tmp/l,upperdir=/tmp/u,workdir=/tmp/w /tmp/m 2>&1 && echo overlay ok; mount -t tmpfs none /mnt && echo tmpfs ok");
await sh("wget -S -T 20 -O /dev/null https://github.com/ 2>&1 | head -5; nslookup github.com 2>&1 | tail -3");
await vm.exec("/sbin/poweroff", [], {pty:false}).catch(()=>{});
process.exit(0);
