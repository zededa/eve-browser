// Verify the EVE-K kernel config additions in the freshly built bundle.
// Run inside the build container, from /work/unkernel:
//   node /host/scripts/eve-verify.mjs
// Expects: cgroup controllers cpuset cpu memory pids, bridge creation,
// legacy iptables tables in /proc/net/ip_tables_names, bridge-nf sysctls.
import { createKernel, directBackend } from "/work/unkernel/js/node.ts";

const cpus = Number(process.env.EVE_CPUS ?? 2);
const vm = await createKernel({
  distro: "/work/unkernel/vendor/build/distro/alpine.erofs",
  cpus,
  net: directBackend(),
});

let failed = 0;
async function sh(cmd) {
  const r = await vm.exec("/usr/bin/sudo", ["/bin/sh", "-c", cmd], { pty: false });
  const out = await new Response(r.stdout).text();
  const err = await new Response(r.stderr).text();
  await r.exited;
  return (out + err).trim();
}
async function check(name, cmd, want) {
  const got = await sh(cmd);
  const ok = want instanceof RegExp ? want.test(got) : got.includes(want);
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}\n  $ ${cmd}\n  ${got.split("\n").join("\n  ")}`);
}

await check("smp", "nproc", String(cpus));
await check("cgroup controllers", "cat /sys/fs/cgroup/cgroup.controllers",
  /(?=.*\bcpu\b)(?=.*cpuset)(?=.*memory)(?=.*pids)/s);
await check("cgroup subtree", "echo '+cpu +cpuset +memory +pids' > /sys/fs/cgroup/cgroup.subtree_control && cat /sys/fs/cgroup/cgroup.subtree_control",
  /(?=.*\bcpu\b)(?=.*cpuset)(?=.*memory)(?=.*pids)/s);
await check("bridge", "ip link add br0 type bridge && echo bridge-ok", "bridge-ok");
await check("veth into bridge", "ip link add v0 type veth peer name v1 && ip link set v0 master br0 && echo veth-ok", "veth-ok");
await check("bridge-nf sysctl", "ls /proc/sys/net/bridge/", "bridge-nf-call-iptables");
await check("apk add iptables+nftables", "apk add -q iptables iptables-legacy nftables && echo apk-ok", "apk-ok");
await check("legacy iptables registers tables",
  "iptables-legacy -L -n >/dev/null && iptables-legacy -t nat -L -n >/dev/null && iptables-legacy -t mangle -L -n >/dev/null && cat /proc/net/ip_tables_names | sort | tr '\\n' ' '",
  /filter.*mangle.*nat|filter mangle nat/);
await check("legacy MASQUERADE + matches",
  "iptables-legacy -t nat -A POSTROUTING -s 10.42.0.0/16 -j MASQUERADE && iptables-legacy -A FORWARD -m comment --comment eve -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT && iptables-legacy -A FORWARD -m statistic --mode random --probability 0.5 -m multiport -p tcp --dports 80,443 -j ACCEPT && iptables-legacy -A FORWARD -m addrtype --dst-type LOCAL -m mark --mark 0x4000/0x4000 -j ACCEPT && echo legacy-ok", "legacy-ok");
await check("iptables-nft MASQUERADE (NFT_COMPAT)",
  "iptables -t nat -A POSTROUTING -s 10.43.0.0/16 -j MASQUERADE && iptables -t nat -S POSTROUTING | tail -1", "MASQUERADE");
await check("native nft table/chain/masquerade",
  "nft add table ip eve && nft 'add chain ip eve post { type nat hook postrouting priority 100 ; }' && nft add rule ip eve post ip saddr 10.42.0.0/16 masquerade && nft list ruleset | grep -c masquerade", /[1-9]/);
await check("memcg files", "ls /sys/fs/cgroup/ | grep -E 'memory\\.' | head -3", "memory.");

console.log(failed ? `\n${failed} check(s) FAILED` : "\nall checks passed");
await vm.exec("/sbin/poweroff", [], { pty: false }).catch(() => {});
process.exit(failed ? 1 : 0);
