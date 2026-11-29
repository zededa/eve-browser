// Watch nim's DPC state machine on a persisted data disk: boot, start
// zedbox+nim, print DPC/test/usable lines every 30 s. No client.
import { createKernel, directBackend, nodeFs, openDisk, createImageFromKwsparse, NetStack } from "/work/unkernel/js/node.ts";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";

net.createServer((c) => {
  const up = net.connect(8080, "host.docker.internal");
  c.pipe(up).pipe(c);
  const d = () => { c.destroy(); up.destroy(); };
  c.on("error", d); up.on("error", d);
}).listen(8080, "127.0.0.1");

const dataImg = "/work/unkernel/vendor/build/evek-eve-data.img";
if (!existsSync(dataImg)) {
  await createImageFromKwsparse(dataImg, readFileSync("/work/unkernel/vendor/build/disk/kwdata.kwsparse.gz"));
}
const vm = await createKernel({
  distro: "/work/unkernel/vendor/build/distro/alpine.erofs",
  cpus: 2,
  net: new NetStack({ backend: directBackend(), hostLoopback: true }),
  disks: [await openDisk(dataImg), await openDisk("/host/share/pillar.erofs", { readOnly: true })],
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

await sh(`
set -e
mkdir -p /mnt/pillar /data/eve/upper /data/eve/work /eve
mount -t erofs -o ro /dev/wdc /mnt/pillar
mount -t overlay overlay -olowerdir=/mnt/pillar,upperdir=/data/eve/upper,workdir=/data/eve/work /eve
mkdir -p /data/persist /eve/persist /eve/config /eve/run
mount --bind /data/persist /eve/persist
mount -t tmpfs tmpfs /eve/run
mount --bind /dev /eve/dev
mount -t proc proc /eve/proc
mount --bind /sys /eve/sys
mkdir -p /data/eve-config && mount --bind /data/eve-config /eve/config
cp /etc/resolv.conf /eve/etc/resolv.conf
mkdir -p /eve/run/global/DevicePortConfig /eve/run/watchdog/file /eve/run/watchdog/pid /sys/fs/cgroup/eve
cat > /eve/run/global/DevicePortConfig/override.json <<EOF
{ "Version": 1, "TimePriority": "$(date -u +%Y-%m-%dT%H:%M:%SZ)", "Ports": [ { "Dhcp": 4, "Free": true, "IfName": "eth0", "IsMgmt": true, "Name": "Management" } ] }
EOF
printf IMGA > /eve/run/eve.id
echo env-ok`, false);
await sh("ls /data/persist/status 2>/dev/null | head -6; ls /data/persist/netdump 2>/dev/null | head -3", true);
await sh("chroot /eve sh -c '/opt/zededa/bin/onboot.sh > /persist/onboot.log 2>&1; nohup /opt/zededa/bin/zedbox > /persist/zedbox.log 2>&1 &'; sleep 8; chroot /eve sh -c 'nohup /opt/zededa/bin/nim > /dev/null 2>&1 &'; echo started");

for (let i = 0; i < 6; i++) {
  await new Promise((r) => setTimeout(r, 30000));
  console.log(`===== t+${(i + 1) * 30}s`);
  await sh("grep -aE 'source.:.nim' /eve/persist/zedbox.log | grep -aiE 'dpcmanager|testing|verify|RunDhcp|dhcpcd|usable' | grep -viE 'level=(trace|debug)' | tail -5");
  await sh("ps | grep -E 'dhcpcd' | grep -v grep; ip addr show eth0 | grep inet; echo '--- DNS pubsub:'; head -c 500 /eve/run/nim/DeviceNetworkStatus/global.json 2>/dev/null; echo");
}
await sh("ls /eve/var/db/dhcpcd/ 2>/dev/null; cat /eve/persist/status/nim/DevicePortConfigList/global.json 2>/dev/null | head -c 900; echo");
await sh("grep -aE 'source.:.nim' /eve/persist/zedbox.log | grep -aiE 'error|warn|fail' | grep -viE 'level=(trace|debug)|ip6tables|rfkill|IPv6Rule' | tail -8");
process.exit(0);
