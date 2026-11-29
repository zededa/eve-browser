// Why does nim not publish usable addresses? Boot, start zedbox+nim, inspect.
import { createKernel, directBackend, nodeFs, openDisk, createImageFromKwsparse } from "/work/unkernel/js/node.ts";
import { existsSync, rmSync, readFileSync } from "node:fs";
import net from "node:net";

net.createServer((c) => {
  const up = net.connect(8080, "host.docker.internal");
  c.pipe(up).pipe(c);
  const drop = () => { c.destroy(); up.destroy(); };
  c.on("error", drop); up.on("error", drop);
}).listen(8080, "127.0.0.1");

const dataImg = "/work/unkernel/vendor/build/evek-eve-data.img";
if (existsSync(dataImg)) rmSync(dataImg);
await createImageFromKwsparse(dataImg, readFileSync("/work/unkernel/vendor/build/disk/kwdata.kwsparse.gz"));

const vm = await createKernel({
  distro: "/work/unkernel/vendor/build/distro/alpine.erofs",
  cpus: 2,
  net: directBackend(),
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
mount -t tmpfs tmpfs /eve/config
cp /work/eve-config/* /eve/config/
chmod 600 /eve/config/onboard.key.pem
cp /etc/resolv.conf /eve/etc/resolv.conf
mkdir -p /eve/persist/log /eve/persist/status /eve/persist/agentdebug /eve/persist/tmp /eve/persist/certs /eve/run/global/DevicePortConfig
printf IMGA > /eve/run/eve.id
cat > /eve/run/global/DevicePortConfig/override.json <<'EOF'
{ "Version": 1, "Ports": [ { "Dhcp": 4, "Free": true, "IfName": "eth0", "IsMgmt": true, "Name": "Management" } ] }
EOF
mkdir -p /sys/fs/cgroup/eve
echo env-ok`, false);
console.log("env ready");

await sh("chroot /eve sh -c 'nohup /opt/zededa/bin/zedbox > /persist/zedbox.log 2>&1 &'; sleep 8; chroot /eve sh -c 'nohup /opt/zededa/bin/nim > /persist/nim.log 2>&1 &'; echo started");
await new Promise((r) => setTimeout(r, 45000));
await sh("ps | grep -E 'zedbox|nim' | grep -v grep");
await sh("tail -30 /eve/persist/zedbox.log");
await sh("grep -viE 'level=(trace|debug)' /eve/persist/nim.log | tail -35");
await sh("ls /eve/run/ /eve/run/nim 2>&1; ls /eve/persist/status/nim/ 2>&1");
await sh("find /eve/run/nim /eve/persist/status/nim -name '*DeviceNetworkStatus*' 2>/dev/null | head; cat /eve/persist/status/nim/DeviceNetworkStatus/global.json 2>/dev/null | head -c 600");
process.exit(0);
