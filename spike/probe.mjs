import { createKernel } from "unkernel";
const t0 = Date.now();
const vm = await createKernel({});
console.log("boot ms", Date.now() - t0);
async function sh(cmd) {
  const r = await vm.exec("/bin/sh", ["-c", cmd], { pty: false });
  const out = await new Response(r.stdout).text();
  const err = await new Response(r.stderr).text();
  const code = await r.exited;
  console.log("$ " + cmd + "\n" + out + err + "[exit " + JSON.stringify(code) + "]");
}
await sh("uname -a");
await sh("cat /proc/cpuinfo | head -8; nproc");
await sh("ls /proc/config.gz; zcat /proc/config.gz | grep -E '^CONFIG_(CGROUPS|CGROUP_[A-Z]+|OVERLAY_FS|NETFILTER|NF_TABLES|NF_CONNTRACK|BRIDGE|VETH|NAMESPACES|USER_NS|NET_NS|PID_NS|SECCOMP|IP_NF_IPTABLES|TUN|VXLAN|MEMCG|BLK_CGROUP|CPUSETS|IPVS|NETFILTER_XT|IP_SET)=' ");
await sh("mount; cat /proc/filesystems | tr '\\n' ' '");
await sh("ls /sys/fs/cgroup; cat /proc/self/cgroup");
await sh("free -m; df -h /");
await vm.exec("/sbin/poweroff", [], {pty:false}).catch(()=>{});
process.exit(0);
