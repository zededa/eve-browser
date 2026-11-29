import { createKernel, fetchDistro, directBackend } from "unkernel";
const distro = await fetchDistro("alpine");
console.log("distro", distro);
const vm = await createKernel({ distro, net: directBackend() });
async function sh(cmd) {
  const r = await vm.exec("/bin/sh", ["-c", cmd], { pty: false });
  const out = await new Response(r.stdout).text();
  const err = await new Response(r.stderr).text();
  await r.exited;
  console.log("$ " + cmd + "\n" + out + err);
}
await sh("cat /etc/os-release | head -2; cat /sys/fs/cgroup/cgroup.controllers; echo; ls /proc/sys/net/ipv4 | head -3");
await sh("unshare -n -p -m -f sh -c 'echo ns ok; ip link' 2>&1");
await sh("ip link add veth0 type veth peer name veth1 2>&1 && echo veth ok; ip link add br0 type bridge 2>&1 && echo bridge ok; ip tuntap add dev tun0 mode tun 2>&1 && echo tun ok");
await sh("ls /proc/net/ | tr '\\n' ' '; echo; cat /proc/net/ip_tables_names 2>&1; ls /proc/net/nf_* 2>&1 | head");
await sh("ip addr; cat /etc/resolv.conf");
await sh("wget -qO- https://api.github.com/repos/k3s-io/k3s/releases/latest 2>&1 | grep tag_name");
await vm.exec("/sbin/poweroff", [], {pty:false}).catch(()=>{});
process.exit(0);
