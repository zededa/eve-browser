// Step 3: run EVE pillar's onboarding client in the guest, chrooted into
// the pillar rootfs (pillar.erofs) with an EVE-shaped environment:
// /config from share/eve-config, /persist on the data disk, eve cgroup.
// Controller: Adam on the host, reachable from the guest as 10.0.2.2:8080.
import { createKernel, directBackend, nodeFs, openDisk, createImageFromKwsparse, NetStack } from "/work/unkernel/js/node.ts";
import { existsSync, rmSync, readFileSync } from "node:fs";
import net from "node:net";

// The guest reaches this container's loopback as 10.0.2.2; the controller
// runs on the macOS host. Forward container :PORT -> host.docker.internal:PORT.
// EVE_CTRL_PORT=8080 (default) is Adam; 8443 is eve-orchestrator's device API.
// EVE_CONFIG_DIR picks the /config seed under /work (default eve-config);
// EVE_DATA_IMG names the data disk, so controllers don't share a device identity.
const ctrlPort = Number(process.env.EVE_CTRL_PORT ?? 8080);
const cfgDir = process.env.EVE_CONFIG_DIR ?? "eve-config";
net.createServer((c) => {
  const up = net.connect(ctrlPort, "host.docker.internal");
  c.pipe(up).pipe(c);
  const drop = () => { c.destroy(); up.destroy(); };
  c.on("error", drop); up.on("error", drop);
}).listen(ctrlPort, "127.0.0.1", () => console.log(`controller forwarder on :${ctrlPort}`));

const dataImg = "/work/unkernel/vendor/build/" + (process.env.EVE_DATA_IMG ?? "evek-eve-data.img");
// The data disk holds the device identity (/config) and /persist: keep it
// across runs so the node stays the same device. EVE_FRESH=1 wipes it.
if (process.env.EVE_FRESH === "1" && existsSync(dataImg)) rmSync(dataImg);
if (!existsSync(dataImg)) {
  await createImageFromKwsparse(dataImg, readFileSync("/work/unkernel/vendor/build/disk/kwdata.kwsparse.gz"));
}

const vm = await createKernel({
  distro: "/work/unkernel/vendor/build/distro/alpine.erofs",
  // "getty" makes domainmgr skip startGetty (it would chroot /hostfs,
  // which is empty here, and fatal); rest matches the bundled cmdline
  cmdline: "console=hvc0 rdinit=/init getty",
  cpus: Number(process.env.EVE_CPUS ?? 2),
  // hostLoopback maps guest 10.0.2.2 -> this container's 127.0.0.1 (the
  // forwarder to Adam); bare directBackend() leaves it off.
  net: new NetStack({ backend: directBackend(), hostLoopback: true }),
  disks: [await openDisk(dataImg), await openDisk("/host/share/pillar.erofs", { readOnly: true })],
});
await vm.mount("/work", nodeFs("/host/share"), { readOnly: true });
await vm.mount("/out", nodeFs("/host/out"));

async function sh(cmd, log = true) {
  const r = await vm.exec("/usr/bin/sudo", ["/bin/sh", "-c", cmd], { pty: false });
  const out = await new Response(r.stdout).text();
  const err = await new Response(r.stderr).text();
  await r.exited;
  if (log) console.log("$ " + cmd + "\n" + (out + err).trim() + "\n");
  return out + err;
}

// pillar rootfs: erofs (wdc) + writable overlay upper on the data disk
await sh("mkdir -p /mnt/pillar /data/eve/upper /data/eve/work /eve && mount -t erofs -o ro /dev/wdc /mnt/pillar && mount -t overlay overlay -olowerdir=/mnt/pillar,upperdir=/data/eve/upper,workdir=/data/eve/work /eve && echo pillar-root-ok");

// EVE-shaped environment
await sh(`
set -e
mkdir -p /data/persist /eve/persist /eve/config /eve/run /eve/dev /eve/proc /eve/sys /eve/tmp /eve/hostfs
mount --bind /data/persist /eve/persist
mount -t tmpfs tmpfs /eve/run
mkdir -p /eve/run/global
mount --rbind /dev /eve/dev
mount -t proc proc /eve/proc
mount --rbind /sys /eve/sys
# /config persists on the data disk (device identity); seed it once
mkdir -p /data/eve-config
mount --bind /data/eve-config /eve/config
if [ ! -s /eve/config/server ]; then
  cp /work/${cfgDir}/* /eve/config/
  chmod 600 /eve/config/onboard.key.pem
  echo config-seeded
fi
cp /etc/resolv.conf /eve/etc/resolv.conf
# eve cgroup with the controllers pillar reads (memory.max etc.)
mkdir -p /sys/fs/cgroup/eve
echo '+cpu +memory +pids' > /sys/fs/cgroup/cgroup.subtree_control || true
# EVE's own init enables routing; zedrouter's NAT from the app bridge to
# the uplink (app Internet access) is dead without it
echo 1 > /proc/sys/net/ipv4/ip_forward
echo eve-env-ok`);

// persist layout + partition markers device-steps would have made
await sh(`
mkdir -p /eve/persist/log /eve/persist/status /eve/persist/agentdebug /eve/persist/tmp /eve/persist/certs /eve/run/global
# Our DPC is a static override; nim's DpcManager parks after restoring a
# non-empty persisted DPCL (no re-test, no DNS publish), so start it empty.
rm -rf /eve/persist/status/nim/DevicePortConfigList
# stale crash markers from earlier experiment runs make nodeagent report
# BootReasonFatal, which sends zedagent to its backup config
rm -f /eve/persist/reboot-reason* /eve/persist/reboot-stack* /eve/persist/log/reboot-* /eve/persist/agentdebug/*/fatal-* 2>/dev/null
rm -rf /eve/persist/agentdebug 2>/dev/null
printf IMGA > /eve/run/eve.id
# containers flavor: domainmgr probes the hypervisor from /run/eve-hv-type;
# without it it defaults to kvm and waits forever for capabilities
printf null > /eve/run/eve-hv-type
# zboot facade: baseosmgr needs partdev/partstate for IMGA/IMGB (no real
# EVE partitions here). Loop devices back them; a shim answers the API.
[ -f /data/eve/imga.img ] || dd if=/dev/zero of=/data/eve/imga.img bs=1M count=8 2>/dev/null
[ -f /data/eve/imgb.img ] || dd if=/dev/zero of=/data/eve/imgb.img bs=1M count=8 2>/dev/null
losetup /dev/loop0 2>/dev/null || losetup /dev/loop0 /data/eve/imga.img
losetup /dev/loop1 2>/dev/null || losetup /dev/loop1 /data/eve/imgb.img
[ -f /eve/usr/bin/zboot.real ] || mv /eve/usr/bin/zboot /eve/usr/bin/zboot.real
cat > /eve/usr/bin/zboot <<'ZEOF'
#!/bin/sh
cmd="$1"; shift 2>/dev/null || true
case "$cmd" in
  curpart) echo IMGA ;;
  partdev) [ "$1" = IMGB ] && echo /dev/loop1 || echo /dev/loop0 ;;
  partdevsize) echo 8388608 ;;
  partstate) [ "$1" = IMGA ] && echo active || echo unused ;;
  set_partstate|reset|poweroff|*) exit 0 ;;
esac
ZEOF
chmod +x /eve/usr/bin/zboot
# container runtime for domainmgr/volumemgr: EVE ships containerd in a
# separate package container; use Alpine's (same upstream) inside the chroot
grep -q community /etc/apk/repositories || sed -n 's#/main$#/community#p' /etc/apk/repositories >> /etc/apk/repositories
apk update 2>&1 | tail -1
apk add containerd runc 2>&1 | tail -2
apk add containerd-ctr 2>&1 | tail -1 || true
found=""
for b in /usr/bin/containerd /usr/bin/containerd-shim-runc-v2 /usr/bin/ctr /usr/bin/runc /sbin/runc /usr/sbin/runc; do
  [ -f "$b" ] && cp -f "$b" /eve/usr/bin/ && found="$found $b"
done
echo "runtime copied:$found"
ls -la /eve/usr/bin/containerd /eve/usr/bin/ctr /eve/usr/bin/runc 2>&1 | head -4
# pillar's libxt_CONNMARK.so has only the match, not the CONNMARK target
# (-j CONNMARK --restore-mark fails to parse); use Alpine's full xtables
apk add iptables ip6tables 2>&1 | tail -1
cp -f /usr/sbin/xtables-nft-multi /eve/usr/sbin/xtables-nft-multi 2>/dev/null
cp -f /usr/lib/xtables/*.so /eve/usr/lib/xtables/ 2>/dev/null
for l in /usr/lib/libmnl.so* /usr/lib/libnftnl.so* /usr/lib/libxtables.so*; do
  [ -e "$l" ] && cp -fn "$l" /eve/usr/lib/ 2>/dev/null
done
echo xtables-updated
# OCI prestart hooks run "/bin/eve exec pillar <script>"; here pillar IS
# the root, so the dom0 helper reduces to running the command directly
cat > /eve/bin/eve <<'EVEOF'
#!/bin/sh
if [ "$1" = exec ]; then shift 2; exec "$@"; fi
exit 0
EVEOF
chmod +x /eve/bin/eve
# domainmgr fatals if it cannot spawn a console getty: stub it
printf '#!/bin/sh\nexec sleep 2147483647\n' > /eve/usr/bin/getty && chmod +x /eve/usr/bin/getty
# containerd state from earlier (uncleanly stopped) runs can leave a torn
# bolt meta.db that hangs open; start the CAS fresh each boot
rm -rf /eve/persist/containerd /eve/persist/containerd-user /eve/persist/vault/containerd /run/containerd* 2>/dev/null
# the CAS wipe must take volumemgr's persisted state with it, or it will
# believe volumes still exist and domainmgr mounts ghosts
rm -rf /eve/persist/status/volumemgr /eve/persist/vault/volumes /eve/persist/checkpoint/volumes 2>/dev/null
mkdir -p /eve/persist/containerd /eve/persist/vault/containerd /eve/persist/vault/volumes
cat > /eve/etc/containerd/config.toml <<'CEOF'
version = 2
root = "/persist/containerd"
state = "/run/containerd"
[grpc]
  address = "/run/containerd/containerd.sock"
[debug]
  level = "info"
CEOF
printf 17.14.0-evek > /eve/run/eve-release
echo persist-ok`);

// software device cert, then the extra security certs (no TPM); like
// device-steps.sh, generate only once — the cert IS the device identity
await sh("chroot /eve sh -c '[ -s /config/device.cert.pem ] && echo device-cert-exists || timeout 120 /opt/zededa/bin/tpmmgr createSoftDeviceCert 2>&1 | tail -3'; ls -la /eve/config/device.* 2>&1");
await sh("chroot /eve sh -c '[ -s /persist/certs/ecdh.cert.pem ] && echo soft-certs-exist || timeout 120 /opt/zededa/bin/tpmmgr createSoftCerts 2>&1 | tail -3'");

// nim provides DeviceNetworkStatus; give it a management DPC for eth0
await sh(`
mkdir -p /eve/run/global/DevicePortConfig
cat > /eve/run/global/DevicePortConfig/override.json <<EOF
{
    "Version": 1, "TimePriority": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
    "Ports": [
        { "Dhcp": 4, "Free": true, "IfName": "eth0", "IsMgmt": true, "Name": "Management" }
    ]
}
EOF
mkdir -p /eve/run/watchdog/file /eve/run/watchdog/pid
echo onboot:
chroot /eve sh -c '/opt/zededa/bin/onboot.sh 2>&1 | grep -viE "level=(trace|debug)" | tail -25'
chroot /eve sh -c 'nohup /opt/zededa/bin/zedbox > /persist/zedbox.log 2>&1 &' ; echo zedbox-started
sleep 8
chroot /eve sh -c 'nohup /opt/zededa/bin/nim > /persist/nim.log 2>&1 &' ; echo nim-started`);
await new Promise((r) => setTimeout(r, 40000));
await sh("ps | grep -cE 'zedbox' ; grep -iE 'usable|dpc.*state|fatal' /eve/persist/zedbox.log | grep -viE 'level=(trace|debug)' | tail -10; ip addr show eth0 | grep inet");

// onboarding: selfRegister with the onboard cert, then fetch our UUID
const t0 = Date.now();
await sh("chroot /eve sh -c 'cd / && timeout 240 /opt/zededa/bin/client selfRegister getUuid 2>&1 | grep -viE \"level=(trace|debug)\" | tail -30'");
console.log(`client took ${Math.round((Date.now() - t0) / 1000)}s`);
await sh("cat /eve/persist/status/uuid 2>/dev/null; echo");

// zedagent's Run() gates its config task on, in order: onboarded (uuid),
// NodeAgentStatus (nodeagent), GlobalConfig, ZbootStatus with restarted
// flag (baseosmgr!), and DeviceNetworkStatus (nim). vaultmgr feeds the
// cipher contexts. Start them all, then zedagent.
await sh(`
# pillar spawns the user containerd ITSELF (/usr/bin/containerd --config
# /etc/containerd/user.toml) and Fatalfs all of zedbox if it exits, so:
# never start our own user instance, and strip the [cgroup] join section
# in place so pillar's spawn survives in the chroot.
[ -f /eve/etc/containerd/user.toml.orig ] || cp /eve/etc/containerd/user.toml /eve/etc/containerd/user.toml.orig
sed -e "/^.cgroup.\$/,+1d" -e "s#/persist/vault/containerd#/persist/containerd-user#" /eve/etc/containerd/user.toml.orig > /eve/etc/containerd/user.toml
mkdir -p /eve/persist/containerd-user
chroot /eve sh -c "nohup /usr/bin/containerd -c /etc/containerd/config.toml > /persist/containerd-sys.log 2>&1 &"
sleep 6
ls /eve/run/containerd/containerd.sock 2>&1`);
await sh("echo USER-LOG:; cat /eve/persist/containerd-user.log 2>&1 | tail -6; ps | grep containerd | grep -v grep | head -3");
// phase 1: the lean set that is known to attest and fetch config
await sh("chroot /eve sh -c 'for a in vaultmgr tpmmgr nodeagent baseosmgr zedagent; do nohup /opt/zededa/bin/$a > /dev/null 2>&1 & sleep 2; done; echo lean-agents-started'");
let fresh = false;
for (let i = 0; i < 10; i++) {
  await new Promise((r) => setTimeout(r, 30000));
  const t = (await sh("[ /eve/persist/checkpoint/lastconfig -nt /eve/run/eve.id ] && echo FRESH || echo stale", false)).trim();
  console.log(`t+${(i + 1) * 30}s config checkpoint: ${t}`);
  if (t.includes("FRESH")) { fresh = true; break; }
}
console.log(fresh ? "fresh config fetched from Adam" : "no fresh config yet; starting app agents anyway");
// phase 2: the app pipeline
await sh("chroot /eve sh -c 'for a in zedmanager zedrouter volumemgr downloader verifier domainmgr msrv; do nohup /opt/zededa/bin/$a > /dev/null 2>&1 & sleep 2; done; echo app-agents-started'");
await new Promise((r) => setTimeout(r, 420000));
// export the full logs for host-side analysis
await sh("P=$(cat /eve/run/zedbox.pid 2>/dev/null); kill -QUIT $P 2>/dev/null; sleep 6; cp /eve/persist/zedbox.log /eve/persist/containerd-*.log /out/ 2>/dev/null; ls -la /out/ | head -6");
// if the config task wedged, SIGUSR1 makes agentlog dump all goroutine stacks
await sh("mkdir -p /eve/persist/agentdebug/zedbox; P=$(cat /eve/run/zedbox.pid 2>/dev/null); kill -USR1 $P 2>/dev/null; sleep 6; ls -la /eve/persist/agentdebug/zedbox/ 2>&1");
await sh("F=$(ls -t /eve/persist/agentdebug/zedbox/* 2>/dev/null | head -1); [ -n \"$F\" ] && grep -aB2 -A18 'configTimerTask\\|requestConfigByURL\\|SendOnAllIntf' $F | head -60 || grep -aB2 -A16 'configTimerTask' /eve/persist/zedbox.log | tail -40");
await sh("chroot /eve sh -c 'ctr -a /run/containerd/containerd.sock ns ls; ctr -a /run/containerd-user/containerd.sock ns ls' 2>&1 | head -8");
await sh("chroot /eve sh -c 'for ns in $(ctr -a /run/containerd-user/containerd.sock ns ls -q) ; do echo ns=$ns; ctr -a /run/containerd-user/containerd.sock -n $ns tasks ls; done' 2>&1 | head -10");
await sh("for f in /eve/run/zedmanager/AppInstanceStatus/*.json; do grep -aoE '\"(DisplayName|State|Activated|Error)\"[^,}]*' $f 2>/dev/null | head -6; done; ls /eve/run/zedmanager/AppInstanceStatus/ 2>&1");
await sh("for d in VolumeStatus ContentTreeStatus; do echo == $d; for f in /eve/run/volumemgr/$d/*.json /eve/persist/status/volumemgr/$d/*.json; do [ -f $f ] && grep -aoE '\"(DisplayName|State|Progress|Error|TotalSize)\"[^,}]*' $f | head -5; done; done 2>/dev/null");
await sh("grep -a 'source.:.volumemgr' /eve/persist/zedbox.log | grep -avE 'level=.(trace|debug)' | tail -5 | cut -c1-280");
await sh("grep -a 'source.:.downloader' /eve/persist/zedbox.log | grep -avE 'level=.(trace|debug)' | tail -4 | cut -c1-280");
await sh("ps | grep -E 'nginx|dnsmasq' | grep -v grep; ip link | grep -E 'bn|nbu' | head -4");
await sh("grep -aE 'source.:.(volumemgr|downloader|domainmgr|zedmanager)' /eve/persist/zedbox.log | grep -aiE 'error|fail' | grep -viE 'level=(trace|debug)' | tail -8 | cut -c1-300");
await sh("ls -la /eve/persist/checkpoint/ 2>/dev/null | head -5; ls /eve/run/zedagent/AppInstanceConfig/ /eve/run/zedagent/VolumeConfig/ 2>&1 | head -8");
await sh("grep -ac 'requestConfigByURL\\|getLatestConfig' /eve/persist/zedbox.log; grep -a 'Device integrity token mismatch' /eve/persist/zedbox.log | wc -l; grep -aE 'source.:.(vaultmgr)' /eve/persist/zedbox.log | grep -aiE 'fatal|vault.*status' | tail -3 | cut -c1-250");
await sh("grep -aE 'source.:.zedagent' /eve/persist/zedbox.log | grep -aiE 'configurl|getconfig|config.*(fetch|request|reply|url)|publishdeviceinfo|send.*info' | grep -viE 'level=(trace|debug)' | tail -10");
await sh("ps | grep -c zedbox");
process.exit(0);
